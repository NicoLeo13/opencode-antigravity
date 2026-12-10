import { access, chmod, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { unzipSync } from "fflate";
import { acquireFileLock } from "./file-lock.js";
import { compareRuntimeVersions, fetchRuntimeCatalog, latestManifestRelease, manifestPlatformKey, type RuntimeRelease, type RuntimeReleaseAsset } from "./runtime-catalog.js";
import { warn } from "./log.js";

export const ACP_VERSION = "1.5.2";

/**
 * SHA-256 of the official zip for each `${platform}-${arch}` key.
 *
 * To re-pin after bumping ACP_VERSION, download
 * https://dl.google.com/agy-extensions/releases/<os>/agy-acp-server-<version>-<platform>-<cpu>.zip
 * (os: macos|windows|linux, cpu: x86_64|arm64) and run sha256sum on it.
 */
export const ACP_ARTIFACT_SHA256: Record<string, string> = {
  // 1.5.2 archive hashes from the signed Pi runtime catalog
  // (pi-antigravity-acp-provider runtime-manifest.json, release 1.5.2).
  "darwin-arm64": "123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845",
  "darwin-x64": "92addb5580577b5356d35484d72d1a113d9c5312ad766bcb304983aa8e3fbb06",
  "linux-arm64": "e729e05ef54ef0763e48900032466b47fa7c9939cde257f93ba49410ab577acb",
  "linux-x64": "99dd8612450805011619d7b8447ce374c289e00549d8557f36790e1dd6256852",
  "win32-arm64": "8a4b2ea8df2ffefae33309348752e9119d21a6d36090c0eb48631c2e8f5781ab",
  "win32-x64": "5cbadd4f4df698572473d8890fc26ec2dc1724501f06e3a963941daec2bd21d6",
};

export function acpDistribution(platform = process.platform, arch = process.arch) {
  const os = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : platform === "linux" ? "linux" : undefined;
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "arm64" : undefined;
  if (!os || !cpu) throw new Error(`No official Antigravity distribution for ${platform}-${arch}`);
  return {
    url: `https://dl.google.com/agy-extensions/releases/${os}/agy-acp-server-${ACP_VERSION}-${platform === "win32" ? "windows" : platform}-${cpu}.zip`,
    executable: platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par",
    companion: platform === "win32" ? "localharness_external.exe" : "localharness_external",
    sha256: ACP_ARTIFACT_SHA256[`${platform}-${arch}`],
  };
}

export function acpInstallDirectory(version: string = ACP_VERSION): string {
  return join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "opencode-antigravity", `acp-server-${version}`);
}

export type RuntimeUpdateMode = "automatic" | "notify" | "manual";

/** Pi parity (`runtimeUpdates`): automatic installs the newest signed-catalog
 * release, notify keeps the newest installed runtime (or the pinned fallback)
 * and only reports the newer release, manual always uses the pinned fallback. */
export function runtimeUpdateMode(environment: NodeJS.ProcessEnv = process.env): RuntimeUpdateMode {
  const value = environment.OPENCODE_ANTIGRAVITY_RUNTIME_UPDATE?.trim().toLowerCase();
  return value === "notify" || value === "manual" ? value : "automatic";
}

async function pairReady(directory: string, executable: string, companion: string): Promise<boolean> {
  try {
    await Promise.all([executable, companion].map((name) =>
      access(join(directory, name), process.platform === "win32" ? constants.F_OK : constants.X_OK),
    ));
    return true;
  } catch { return false; }
}

/** Newest already-installed managed runtime directory, if any. */
export async function newestInstalledRuntime(): Promise<{ directory: string; version: string; executableName: string; companionName: string } | undefined> {
  const base = join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "opencode-antigravity");
  let entries: string[];
  try { entries = await readdir(base); } catch { return undefined; }
  const distribution = acpDistribution();
  const versions = entries
    .filter((name) => /^acp-server-\d+\.\d+\.\d+$/u.test(name))
    .map((name) => ({ directory: join(base, name), version: name.slice("acp-server-".length) }))
    .sort((left, right) => compareRuntimeVersions(right.version, left.version));
  for (const candidate of versions) {
    if (await pairReady(candidate.directory, distribution.executable, distribution.companion)) {
      return { ...candidate, executableName: distribution.executable, companionName: distribution.companion };
    }
  }
  return undefined;
}

/** Reject an archive whose SHA-256 does not match the pinned official value. */
export function verifyAcpArchive(bytes: Uint8Array, expected: string): void {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) {
    throw new Error(`Official ACP archive checksum mismatch: expected ${expected}, got ${actual}`);
  }
}

/** Extract only the two official executables, never archive-supplied paths. */
export function unpackAcpArchive(bytes: Uint8Array, names: string[]): Record<string, Uint8Array> {
  const files = unzipSync(bytes, { filter: (file) => names.includes(basename(file.name)) });
  const result: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) {
    const name = basename(path);
    if (result[name]) throw new Error(`Duplicate executable in ACP archive: ${name}`);
    if (!content.length) throw new Error(`Empty executable in ACP archive: ${name}`);
    result[name] = content;
  }
  if (names.some((name) => !result[name])) throw new Error("Official ACP archive is missing a required executable");
  return result;
}

async function publishArchive(directory: string, loadBytes: () => Promise<Uint8Array>, executableName: string, companionName: string, marker?: Record<string, unknown>): Promise<string> {
  const executable = join(directory, executableName);
  const ready = () => pairReady(directory, executableName, companionName);
  if (await ready()) return executable;
  await mkdir(directory, { recursive: true });
  const release = await acquireFileLock(join(directory, ".install.lock"), 180_000);
  let staging: string | undefined;
  try {
    if (await ready()) return executable;
    const bytes = await loadBytes();
    const files = unpackAcpArchive(bytes, [executableName, companionName]);
    staging = await mkdtemp(join(directory, ".install-"));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(staging, name), content, { mode: 0o755 });
      await chmod(join(staging, name), 0o755);
    }
    if (marker) await writeFile(join(staging, ".runtime-source.json"), JSON.stringify(marker), { mode: 0o644 });
    // Publish the companion first, and the discoverable ACP executable last.
    for (const name of [companionName, executableName]) {
      await rename(join(staging, name), join(directory, name));
    }
    if (marker) await rename(join(staging, ".runtime-source.json"), join(directory, ".runtime-source.json")).catch(() => undefined);
    return executable;
  } finally {
    try { if (staging) await rm(staging, { recursive: true, force: true }); }
    finally { await release(); }
  }
}

async function installPinned(directory: string, download: typeof fetch): Promise<string> {
  const distribution = acpDistribution();
  if (await pairReady(directory, distribution.executable, distribution.companion)) return join(directory, distribution.executable);
  return publishArchive(directory, async () => {
    const response = await download(distribution.url, { signal: AbortSignal.timeout(120_000), redirect: "error" });
    if (!response.ok) throw new Error(`Official ACP download failed: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (distribution.sha256) verifyAcpArchive(bytes, distribution.sha256);
    return bytes;
  }, distribution.executable, distribution.companion);
}

/** Lazy first-request installation; shared across sessions and server processes.
 * An explicit directory keeps the legacy pinned flow (used by tests). */
export async function installAcpServer(directory?: string, download: typeof fetch = fetch, catalogFetcher?: typeof fetch): Promise<string> {
  if (directory !== undefined) return installPinned(directory, download);
  const mode = runtimeUpdateMode();
  if (mode !== "manual") {
    try {
      const catalog = await fetchRuntimeCatalog(catalogFetcher);
      const release = latestManifestRelease(catalog);
      const asset: RuntimeReleaseAsset | undefined = release.platforms[manifestPlatformKey()];
      if (asset) {
        const catalogDirectory = acpInstallDirectory(release.version);
        if (mode === "notify") {
          const installed = await newestInstalledRuntime();
          if (installed) {
            if (compareRuntimeVersions(release.version, installed.version) > 0) {
              warn("A newer Antigravity ACP runtime is available; staying on the installed release (runtimeUpdates=notify)", { available: release.version, installed: installed.version });
            }
            return join(installed.directory, installed.executableName);
          }
        }
        if (mode === "automatic") {
          if (await pairReady(catalogDirectory, asset.binaryName, asset.harnessName)) return join(catalogDirectory, asset.binaryName);
          return publishArchive(catalogDirectory, async () => {
            const response = await download(asset.archive, { signal: AbortSignal.timeout(600_000), redirect: "error" });
            if (!response.ok) throw new Error(`Official ACP download failed: HTTP ${response.status}`);
            const bytes = new Uint8Array(await response.arrayBuffer());
            verifyAcpArchive(bytes, asset.archiveSha256);
            return bytes;
          }, asset.binaryName, asset.harnessName, { source: "catalog", version: release.version, archiveSha256: asset.archiveSha256 });
        }
      }
    } catch (error) {
      warn("Signed runtime catalog unavailable; falling back to the pinned ACP runtime", { cause: error instanceof Error ? error.message : String(error) });
    }
  }
  return installPinned(acpInstallDirectory(), download);
}
