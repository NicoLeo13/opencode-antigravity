import { expect, test } from "bun:test";
import {
	archiveNameMatchesVersion,
	compareRuntimeVersions,
	latestManifestRelease,
	manifestPlatformKey,
	parseTrustedRuntimeManifest,
	readBundledRuntimeManifest,
	validateGoogleArchiveUrl,
} from "../src/runtime-catalog.js";
import { ACP_ARTIFACT_SHA256, runtimeUpdateMode } from "../src/acp-install.js";

test("bundled signed manifest verifies and selects 1.5.2", async () => {
	const manifest = await readBundledRuntimeManifest();
	const latest = latestManifestRelease(manifest);
	expect(latest.version).toBe("1.5.2");
	const asset = latest.platforms[manifestPlatformKey("linux", "x64")];
	expect(asset?.archiveSha256).toBe(ACP_ARTIFACT_SHA256["linux-x64"]);
});

test("tampered manifest payload fails signature verification", async () => {
	const fs = await import("node:fs/promises");
	const text = await fs.readFile(new URL("../runtime-manifest.json", import.meta.url), "utf8");
	const tampered = text.replace('"version": "1.5.2"', '"version": "1.5.3"');
	expect(tampered).not.toBe(text);
	expect(() => parseTrustedRuntimeManifest(tampered)).toThrow(/signature is invalid/);
});

test("compareRuntimeVersions orders numeric triples", () => {
	expect(compareRuntimeVersions("1.5.2", "1.5.10")).toBeLessThan(0);
	expect(compareRuntimeVersions("1.6.0", "1.5.9")).toBeGreaterThan(0);
	expect(compareRuntimeVersions("1.5.2", "1.5.2")).toBe(0);
	expect(() => compareRuntimeVersions("1.5", "1.5.2")).toThrow(/Invalid Antigravity ACP version/);
});

test("archive URL trust rejects non-Google and mismatched-version URLs", () => {
	expect(() => validateGoogleArchiveUrl("https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.2-linux-x86_64.zip", "1.5.2")).not.toThrow();
	expect(() => validateGoogleArchiveUrl("https://evil.example/agy-extensions/releases/linux/agy-acp-server-1.5.2-linux-x86_64.zip", "1.5.2")).toThrow(/trusted Google release URL/);
	expect(() => validateGoogleArchiveUrl("http://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.5.2-linux-x86_64.zip", "1.5.2")).toThrow(/trusted Google release URL/);
	expect(() => validateGoogleArchiveUrl("https://dl.google.com/agy-extensions/releases/linux/agy-acp-server-1.4.1-linux-x86_64.zip", "1.5.2")).toThrow(/does not match/);
});

test("archive name matching accepts shipped naming variants", () => {
	expect(archiveNameMatchesVersion("agy-acp-server-1.5.2-linux-x86_64.zip", "1.5.2")).toBe(true);
	expect(archiveNameMatchesVersion("agy-acp-server-agy_acp_server_1.1.1-linux-x86_64.zip", "1.1.1")).toBe(true);
	expect(archiveNameMatchesVersion("agy-acp-server-1.5.20-linux-x86_64.zip", "1.5.2")).toBe(false);
});

test("platform keys map node platform/arch to manifest keys", () => {
	expect(manifestPlatformKey("linux", "x64")).toBe("linux-x86_64");
	expect(manifestPlatformKey("darwin", "arm64")).toBe("darwin-aarch64");
	expect(manifestPlatformKey("win32", "x64")).toBe("windows-x86_64");
});

test("runtime update mode defaults to automatic and parses known values", () => {
	expect(runtimeUpdateMode({})).toBe("automatic");
	expect(runtimeUpdateMode({ OPENCODE_ANTIGRAVITY_RUNTIME_UPDATE: "notify" })).toBe("notify");
	expect(runtimeUpdateMode({ OPENCODE_ANTIGRAVITY_RUNTIME_UPDATE: "manual" })).toBe("manual");
	expect(runtimeUpdateMode({ OPENCODE_ANTIGRAVITY_RUNTIME_UPDATE: "bogus" })).toBe("automatic");
});
