import { describe, expect, test } from "bun:test";
import { collectTurn, usageFromPromptResponse } from "../src/translate.js";
import { quotaExhaustion, ResourceExhaustionTracker } from "../src/quota-signals.js";
import { DEFAULT_QUOTA_CACHE_TTL_MS, parseUsageToQuotaV1 } from "../src/quota.js";
import { AgyError } from "../src/errors.js";

describe("prompt-response usage (Pi-style authoritative accounting)", () => {
	test("standard ACP usage wins per field", () => {
		expect(usageFromPromptResponse({
			stopReason: "end_turn",
			usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
			_meta: { quota: { token_count: { input_tokens: 999, output_tokens: 888 } } },
		} as never)).toEqual({ input_tokens: 100, output_tokens: 20 });
	});

	test("falls back to _meta.quota.token_count when standard usage is absent", () => {
		expect(usageFromPromptResponse({
			stopReason: "end_turn",
			_meta: { quota: { token_count: { input_tokens: 49330, output_tokens: 54 } } },
		} as never)).toEqual({ input_tokens: 49330, output_tokens: 54 });
	});

	test("mixed sources resolve per field, explicit zeros preserved", () => {
		expect(usageFromPromptResponse({
			stopReason: "end_turn",
			usage: { outputTokens: 7 },
			_meta: { quota: { token_count: { input_tokens: 0, output_tokens: 99 } } },
		} as never)).toEqual({ input_tokens: 0, output_tokens: 7 });
	});

	test("no usage anywhere stays undefined (never occupancy)", () => {
		expect(usageFromPromptResponse({ stopReason: "end_turn" } as never)).toBeUndefined();
		expect(usageFromPromptResponse({ stopReason: "end_turn", usage: { used: 30_000, size: 100_000 } } as never)).toBeUndefined();
	});
});

describe("quota exhaustion notice", () => {
	const now = Date.UTC(2026, 11, 10, 12, 0, 0);
	test("parses relative reset", () => {
		const hit = quotaExhaustion("Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 2 hours, 15 minutes.", now);
		expect(hit?.resetAt).toBe(new Date(now + 2 * 3_600_000 + 15 * 60_000).toISOString());
	});
	test("parses absolute reset", () => {
		const hit = quotaExhaustion("Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset on Dec 11, 2026 08:30 UTC.", now);
		expect(hit?.resetAt).toBe("2026-12-11T08:30:00.000Z");
	});
	test("ignores ordinary replies", () => {
		expect(quotaExhaustion("Usage Limit Reached soon, keep going", now)).toBeUndefined();
		expect(quotaExhaustion("all done", now)).toBeUndefined();
	});
	test("collectTurn surfaces it as a quota error with reset", async () => {
		const notice = "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 1 hour.";
		const events = (async function* () {
			yield { event: "update", sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: notice } } } as never;
			yield { event: "result", sessionId: "s", result: { stopReason: "end_turn" } } as never;
		})();
		const failure = await collectTurn(events).catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(AgyError);
		expect((failure as AgyError).kind).toBe("quota");
		expect((failure as AgyError).message).toContain("resets at");
	});
});

describe("resource exhaustion tracker", () => {
	const err429 = "Error 429, Message: quota exceeded, Status: RESOURCE_EXHAUSTED";
	const retry = (delay: string) => `Encountered retryable api error. retrying in ${delay}`;
	test("fires after the grace delay is exceeded", () => {
		const seen: string[] = [];
		const tracker = new ResourceExhaustionTracker((message) => seen.push(message));
		tracker.noteStderrLine(err429); tracker.noteStderrLine(retry("10s"));
		expect(seen).toHaveLength(0);
		tracker.noteStderrLine(err429); tracker.noteStderrLine(retry("10s"));
		expect(seen).toHaveLength(1);
		expect(seen[0]).toContain("429 RESOURCE_EXHAUSTED");
		tracker.dispose();
	});
	test("fires after more than two retries", () => {
		const seen: string[] = [];
		const tracker = new ResourceExhaustionTracker((message) => seen.push(message));
		for (let i = 0; i < 3; i++) { tracker.noteStderrLine(err429); tracker.noteStderrLine(retry("1s")); }
		expect(seen).toHaveLength(1);
		tracker.dispose();
	});
	test("progress resets the count; non-429 retries never arm it", () => {
		const seen: string[] = [];
		const tracker = new ResourceExhaustionTracker((message) => seen.push(message));
		tracker.noteStderrLine("Error 500, Message: boom, Status: INTERNAL");
		tracker.noteStderrLine(retry("10s"));
		tracker.noteStderrLine(err429); tracker.noteStderrLine(retry("10s"));
		tracker.noteProgress();
		tracker.noteStderrLine(err429); tracker.noteStderrLine(retry("10s"));
		expect(seen).toHaveLength(0);
		tracker.dispose();
	});
});

describe("quota limits parsing and cache", () => {
	test("parses groups, windows, percent and reset", () => {
		const reply = [
			"### Quota Limits",
			"- **Gemini Models**",
			"  - **Five Hour:** 42% remaining (resets Dec 10, 2026, 14:30 UTC)",
			"  - **Weekly:** 87% remaining (resets Dec 14, 2026, 00:00 UTC)",
			"- **Claude & GPT Models**",
			"  - **Five Hour:** 10% remaining",
		].join("\n");
		const parsed = parseUsageToQuotaV1(reply);
		expect(parsed.version).toBe("quota-v1");
		expect(parsed.entries).toHaveLength(3);
		expect(parsed.entries[0]).toMatchObject({ percentRemaining: 42, resetTimeIso: "2026-12-10T14:30:00.000Z" });
		expect(parsed.entries[0]!.label).toContain("5h");
		expect(parsed.entries[1]).toMatchObject({ percentRemaining: 87 });
		expect(parsed.entries[1]!.label).toContain("Weekly");
		expect(parsed.entries[2]).toMatchObject({ percentRemaining: 10 });
		expect(parsed.entries[2]!.label).toContain("Claude & GPT");
	});
	test("default quota cache TTL matches the Pi provider (60s)", () => {
		expect(DEFAULT_QUOTA_CACHE_TTL_MS).toBe(60_000);
	});
});
