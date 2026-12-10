import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeadlessOAuthRelay, shouldUseHeadlessOAuth } from "../src/headless-oauth.js";
import { beginAntigravityLogin } from "../src/login.js";

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

test("headless relay captures the authorization URL and forwards a validated callback", async () => {
	const port = await freePort();
	const seen: Array<URL> = [];
	const callbackServer = createServer((request, response) => {
		seen.push(new URL(request.url ?? "/", `http://127.0.0.1:${port}`));
		response.writeHead(200, { "content-type": "text/plain" });
		response.end("ok");
	});
	await new Promise<void>((resolve) => callbackServer.listen(port, "127.0.0.1", resolve));
	const relay = new HeadlessOAuthRelay({ ...process.env });
	try {
		const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(`http://127.0.0.1:${port}/callback`)}&state=state-123&client_id=fake`;
		execFileSync(relay.env.BROWSER!, [authUrl], { env: relay.env });
		const captured = await relay.waitForAuthorization();
		expect(captured.state).toBe("state-123");
		expect(new URL(captured.url).searchParams.get("prompt")).toContain("select_account");
		await expect(relay.forwardCallback(`http://127.0.0.1:${port}/callback?code=x&state=wrong`, captured)).rejects.toThrow(/does not match|state/);
		await relay.forwardCallback(`http://127.0.0.1:${port}/callback?code=the-code&state=state-123`, captured);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.searchParams.get("code")).toBe("the-code");
		expect(seen[0]!.searchParams.get("state")).toBe("state-123");
	} finally {
		relay.dispose();
		await new Promise<void>((resolve) => callbackServer.close(() => resolve()));
	}
});

test("shouldUseHeadlessOAuth honors mode override, SSH, and display detection", () => {
	expect(shouldUseHeadlessOAuth({ OPENCODE_ANTIGRAVITY_OAUTH_MODE: "manual" }, "linux")).toBe(true);
	expect(shouldUseHeadlessOAuth({ OPENCODE_ANTIGRAVITY_OAUTH_MODE: "browser" }, "linux")).toBe(false);
	expect(shouldUseHeadlessOAuth({ SSH_CONNECTION: "x" }, "linux")).toBe(true);
	expect(shouldUseHeadlessOAuth({ DISPLAY: ":0" }, "linux")).toBe(false);
	expect(shouldUseHeadlessOAuth({}, "linux")).toBe(true);
	expect(shouldUseHeadlessOAuth({}, "darwin")).toBe(false);
});

test("interactive login captures the URL, relays the callback, and stages the refresh token", async () => {
	const home = await mkdtemp(join(tmpdir(), "agy-login-"));
	const port = await freePort();
	const environment = {
		...process.env,
		GEMINI_HOME: home,
		OPENCODE_ANTIGRAVITY_OAUTH_MODE: "manual",
		FAKE_ACP_AUTHENTICATE_FLOW: "1",
		FAKE_ACP_CALLBACK_PORT: String(port),
		FAKE_ACP_REFRESH_TOKEN: "fake-refresh",
	};
	delete environment.GEMINI_API_KEY;
	delete environment.GOOGLE_API_KEY;
	try {
		const login = await beginAntigravityLogin({
			cwd: home,
			environment,
			executable: join(import.meta.dir, "fixtures/fake-acp.mjs"),
		});
		expect(login.authorizationUrl).toContain("accounts.google.com/o/oauth2/v2/auth");
		const completed = await login.complete(`http://127.0.0.1:${port}/callback?code=fake-code&state=fake-state`);
		expect(completed.refreshToken).toBe("fake-refresh");
		const staged = JSON.parse(await readFile(join(home, "antigravity-acp/acp_token.json"), "utf8")) as { refresh_token?: unknown };
		expect(staged.refresh_token).toBe("fake-refresh");
		expect((await stat(join(home, "antigravity-acp/acp_token.json"))).mode & 0o777).toBe(0o600);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
