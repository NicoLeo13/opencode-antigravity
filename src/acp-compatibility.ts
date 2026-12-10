import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { dirname, join } from "node:path";
import { AgyError } from "./errors.js";
import { acpDistribution } from "./acp-install.js";

// Official Google distribution inspected for tool-filter implementation and
// verified against the official 1.5.2 archives. The Windows PyInstaller
// bytecode was reviewed for ToolFilterConfig -> _create_agent_config wiring:
// an empty enabledTools list disables built-ins and subagents, including the
// safe_view_file substitute. Windows runtime inference is not yet verified.
// Version strings alone are not a compatibility profile. Only the Linux x64
// 1.5.2 pair is reviewed so far (extracted-file hashes below, cross-checked
// against the upstream-pinned values); other platforms fail closed until
// their 1.5.2 pairs are reviewed the same way.
const profiles: Record<string, [string, string]> = {
  "linux-x64": ["f472860b79c4816a32817e589afdb01cec0ca731e5fa428eae873b14be12387f", "072fc497e7814b0e25a7d80109bceddacd815eb351d2e48ce579a05510e0cfdf"],
};
async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function assertHostToolCompatibility(executable: string, platform = process.platform, arch = process.arch): Promise<void> {
  const profile = profiles[`${platform}-${arch}`];
  try {
    if (profile && await sha256(executable) === profile[0] && await sha256(join(dirname(executable), acpDistribution(platform, arch).companion)) === profile[1]) return;
  } catch { /* Missing companion or unknown executable fails closed. */ }
  throw new AgyError("unsupported", `This ACP executable pair does not match a reviewed host-tool isolation profile for ${platform}-${arch}. Use the official Antigravity 1.5.2 Linux x64 distribution, including its platform-specific companion. Other platforms/builds require a reviewed profile; version text and executable overrides are not sufficient.`, { code: "agy_acp_compatibility" });
}
