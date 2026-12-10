import { access, readdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import { AgyProcessError } from "./errors.js";
import { installAcpServer } from "./acp-install.js";
import { compareRuntimeVersions } from "./runtime-catalog.js";

export type AcpServerDetection = {
  executable: string;
  args: string[];
  platform: string;
  /** How the admitted runtime was obtained; catalog installs skip the pair-profile gate. */
  source?: "catalog" | "installed" | "path" | "configured";
};

type AcpServerSearchOptions = {
  home?: string;
  path?: string;
};

function executableNames(): string[] {
  if (process.platform === "win32") return ["agy_acp_server.exe", "agy_acp_server.par"];
  return ["agy_acp_server.par", "agy_acp_server"];
}

function defaultArgs(): string[] {
  // The registry manifest requires an empty uid argument on Linux. Other
  // platform distributions accept no extra argument.
  return process.platform === "linux" ? ["--uid="] : [];
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function acpServerArgs(): string[] {
  const raw = process.env.OPENCODE_ANTIGRAVITY_ACP_ARGS?.trim();
  if (!raw) return defaultArgs();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== "string")) {
      throw new Error("must be a JSON array of strings");
    }
    return parsed.slice(0, 32) as string[];
  } catch (error) {
    throw new AgyProcessError(
      `OPENCODE_ANTIGRAVITY_ACP_ARGS must be a JSON string array: ${error instanceof Error ? error.message : "invalid value"}`,
    );
  }
}

async function installedRuntimeDirs(dataHome: string): Promise<string[]> {
  const base = join(dataHome, "opencode-antigravity");
  let entries: string[];
  try { entries = await readdir(base); } catch { return []; }
  return entries
    .filter((name) => /^acp-server-\d+\.\d+\.\d+$/u.test(name))
    .sort((left, right) => compareRuntimeVersions(right.slice("acp-server-".length), left.slice("acp-server-".length)))
    .map((name) => join(base, name));
}

async function isCatalogInstall(directory: string): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(join(directory, ".runtime-source.json"), "utf8")) as { source?: unknown };
    return marker.source === "catalog";
  } catch { return false; }
}

async function resolveDetailed(preferred?: string, options: AcpServerSearchOptions = {}): Promise<{ path: string; source: NonNullable<AcpServerDetection["source"]> }> {
  const configured = preferred?.trim() || process.env.OPENCODE_ANTIGRAVITY_ACP_PATH?.trim();
  if (configured) {
    const path = isAbsolute(configured) ? configured : resolve(configured);
    if (await isExecutable(path)) return { path, source: "configured" };
    throw new AgyProcessError(`Configured Antigravity server was not found: ${path}`);
  }

  const names = executableNames();
  const home = options.home ?? homedir();
  const pathEntries = (options.path ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const dataHome = process.env.XDG_DATA_HOME?.trim() || join(home, ".local", "share");
  const companionName = process.platform === "win32" ? "localharness_external.exe" : "localharness_external";
  const installedDirs = await installedRuntimeDirs(dataHome);
  const candidates: Array<{ path: string; source: NonNullable<AcpServerDetection["source"]>; needsCompanion: boolean }> = [
    ...pathEntries.flatMap((entry) => names.map((name) => ({ path: join(entry, name), source: "path" as const, needsCompanion: false }))),
    ...installedDirs.flatMap((directory) => names.map((name) => ({ path: join(directory, name), source: "installed" as const, needsCompanion: true }))),
    ...names.flatMap((name) => [
      { path: join(dataHome, "opencode-antigravity", name), source: "path" as const, needsCompanion: false },
      { path: join(home, ".local", "bin", name), source: "path" as const, needsCompanion: false },
      { path: join(home, ".local", "share", "antigravity", name), source: "path" as const, needsCompanion: false },
    ]),
  ];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate.path || seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    if (await isExecutable(candidate.path)) {
      if (candidate.needsCompanion && !await isExecutable(join(dirname(candidate.path), companionName))) continue;
      const source = candidate.source === "installed" && await isCatalogInstall(dirname(candidate.path)) ? "catalog" : candidate.source;
      return { path: candidate.path, source };
    }
  }

  throw new AgyProcessError(
    "The official Antigravity server was not found. Install agy_acp_server.par from the ACP registry or set OPENCODE_ANTIGRAVITY_ACP_PATH.",
  );
}

export async function resolveAcpExecutable(preferred?: string, options: AcpServerSearchOptions = {}): Promise<string> {
  return (await resolveDetailed(preferred, options)).path;
}

export async function detectAcpServer(preferred?: string): Promise<AcpServerDetection> {
  const { path, source } = await resolveDetailed(preferred);
  return { executable: path, args: acpServerArgs(), platform: `${process.platform}-${process.arch}`, source };
}

export async function ensureAcpServer(preferred?: string): Promise<AcpServerDetection> {
  try {
    return await detectAcpServer(preferred);
  } catch (error) {
    // Never silently ignore a user's explicit override.
    if (preferred?.trim() || process.env.OPENCODE_ANTIGRAVITY_ACP_PATH?.trim()) throw error;
    const executable = await installAcpServer();
    const source = await isCatalogInstall(dirname(executable)) ? "catalog" : "installed";
    return { executable, args: acpServerArgs(), platform: `${process.platform}-${process.arch}`, source };
  }
}
