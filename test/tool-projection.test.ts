import { expect, test } from "bun:test";
import { planHostToolProjection, toolBridgeMode, type ToolOmission } from "../src/tool-projection.js";
import type { HostTool } from "../src/host-tools.js";

const tool = (name: string): HostTool => ({ name, description: name, input_schema: { type: "object" } });
const names = (tools: readonly HostTool[]) => tools.map((entry) => entry.name);

test("ecosystem mode omits core host tools but never memory tools", () => {
	const input = [tool("read"), tool("bash"), tool("write"), tool("mem_search"), tool("engram_memory"), tool("webfetch"), tool("task")];
	const { tools, omissions } = planHostToolProjection(input, "ecosystem", {});
	expect(names(tools)).toEqual(["mem_search", "engram_memory", "webfetch", "task"]);
	expect(omissions.map((omission: ToolOmission) => omission.name)).toEqual(["read", "bash", "write"]);
	expect(omissions[0]!.reason).toContain("ecosystem");
});

test("all mode keeps every tool", () => {
	const input = [tool("read"), tool("bash"), tool("mem_search")];
	const { tools, omissions } = planHostToolProjection(input, "all", {});
	expect(names(tools)).toEqual(["read", "bash", "mem_search"]);
	expect(omissions).toEqual([]);
});

test("always-bridge env list protects named tools even in ecosystem mode", () => {
	const input = [tool("read"), tool("bash")];
	const { tools, omissions } = planHostToolProjection(input, "ecosystem", { OPENCODE_ANTIGRAVITY_ALWAYS_BRIDGE_TOOLS: "read" });
	expect(names(tools)).toEqual(["read"]);
	expect(omissions.map((omission: ToolOmission) => omission.name)).toEqual(["bash"]);
});

test("toolBridgeMode defaults to ecosystem and parses all", () => {
	expect(toolBridgeMode({})).toBe("ecosystem");
	expect(toolBridgeMode({ OPENCODE_ANTIGRAVITY_TOOL_BRIDGE: "all" })).toBe("all");
	expect(toolBridgeMode({ OPENCODE_ANTIGRAVITY_TOOL_BRIDGE: "bogus" })).toBe("ecosystem");
});
