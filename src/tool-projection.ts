import type { HostTool } from "./host-tools.js";

// Tool projection ported from pi-antigravity-acp-provider
// (planToolProjection there): in ecosystem mode the ACP server's native
// equivalents are preferred for core file/shell tools, so the host copies
// are omitted from the bridge (their schemas would otherwise be counted
// in every inference). Memory tools are never omitted: engram is the
// host-owned memory layer and must stay available in every ACP session.

export type ToolBridgeMode = "all" | "ecosystem";

export function toolBridgeMode(environment: NodeJS.ProcessEnv = process.env): ToolBridgeMode {
	return environment.OPENCODE_ANTIGRAVITY_TOOL_BRIDGE?.trim().toLowerCase() === "all" ? "all" : "ecosystem";
}

export const CORE_OPENCODE_TOOLS: ReadonlySet<string> = new Set(["read", "write", "edit", "bash", "grep", "glob", "list"]);

export interface ToolOmission {
	name: string;
	reason: string;
}

function isMemoryTool(name: string): boolean {
	return /^mem_/u.test(name) || /engram/iu.test(name);
}

function alwaysBridgeNames(environment: NodeJS.ProcessEnv): Set<string> {
	const raw = environment.OPENCODE_ANTIGRAVITY_ALWAYS_BRIDGE_TOOLS ?? "";
	return new Set(raw.split(",").map((entry) => entry.trim()).filter(Boolean));
}

export function planHostToolProjection(
	tools: readonly HostTool[],
	mode: ToolBridgeMode = "ecosystem",
	environment: NodeJS.ProcessEnv = process.env,
): { tools: HostTool[]; omissions: ToolOmission[] } {
	const omissions: ToolOmission[] = [];
	if (mode !== "ecosystem") return { tools: [...tools], omissions };
	const always = alwaysBridgeNames(environment);
	const projected: HostTool[] = [];
	for (const tool of tools) {
		if (CORE_OPENCODE_TOOLS.has(tool.name) && !isMemoryTool(tool.name) && !always.has(tool.name)) {
			omissions.push({ name: tool.name, reason: "native Antigravity tool preferred (toolBridge=ecosystem)" });
			continue;
		}
		projected.push(tool);
	}
	return { tools: projected, omissions };
}
