import { access, chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { unzipSync } from "fflate";
import { acquireFileLock } from "./file-lock.js";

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

export function acpInstallDirectory(): string {
  return join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "opencode-antigravity", `acp-server-${ACP_VERSION}`);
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

/** Lazy first-request installation; shared across sessions and server processes. */
export async function installAcpServer(directory = acpInstallDirectory(), download: typeof fetch = fetch): Promise<string> {
  const distribution = acpDistribution();
  const executable = join(directory, distribution.executable);
  const ready = async () => {
    try {
      await Promise.all([distribution.executable, distribution.companion].map((name) =>
        access(join(directory, name), process.platform === "win32" ? constants.F_OK : constants.X_OK),
      ));
      return true;
    } catch { return false; }
  };
  if (await ready()) return executable;
  await mkdir(directory, { recursive: true });
  const release = await acquireFileLock(join(directory, ".install.lock"), 180_000);
  let staging: string | undefined;
  try {
    if (await ready()) return executable;
    const response = await download(distribution.url, { signal: AbortSignal.timeout(120_000), redirect: "error" });
    if (!response.ok) throw new Error(`Official ACP download failed: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (distribution.sha256) verifyAcpArchive(bytes, distribution.sha256);
    const files = unpackAcpArchive(bytes, [distribution.executable, distribution.companion]);
    staging = await mkdtemp(join(directory, ".install-"));
    for (const [name, bytes] of Object.entries(files)) {
      await writeFile(join(staging, name), bytes, { mode: 0o755 });
      await chmod(join(staging, name), 0o755);
    }
    // Publish the companion first, and the discoverable ACP executable last.
    for (const name of [distribution.companion, distribution.executable]) {
      await rename(join(staging, name), join(directory, name));
    }
    return executable;
  } finally {
    try { if (staging) await rm(staging, { recursive: true, force: true }); }
    finally { await release(); }
  }
}
