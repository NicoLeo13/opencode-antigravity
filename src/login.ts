import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createAcpWorker } from "./acp-process.js";
import { ensureAcpServer } from "./acp-detect.js";
import { logoutAntigravity } from "./auth-bridge.js";
import { geminiHome } from "./cli-credentials.js";
import { HeadlessOAuthRelay, shouldUseHeadlessOAuth, type CapturedOAuthAuthorization } from "./headless-oauth.js";
import { AgyError } from "./errors.js";

// Interactive Antigravity OAuth login, mirroring pi-antigravity-acp-provider
// (loginGoogle there): an explicit login never silently reuses the old
// account, the server drives the browser flow, and on headless hosts the
// authorization URL is captured (fake xdg-open) and the browser callback is
// relayed to the server's loopback listener.

export const LOGIN_INSTRUCTIONS =
	"Open this URL in a browser on your local machine. After Google redirects to localhost, the page may fail to load; copy the complete localhost URL from the browser address bar and paste it below.";

export type AntigravityLoginSession = {
	authorizationUrl: string;
	instructions: string;
	complete: (callbackUrl: string) => Promise<{ refreshToken: string }>;
	cancel: () => Promise<void>;
};

export type BeginAntigravityLoginOptions = {
	cwd: string;
	environment?: NodeJS.ProcessEnv;
	executable?: string;
	executableArgs?: string[];
	signal?: AbortSignal;
};

async function stagedRefreshToken(environment: NodeJS.ProcessEnv): Promise<string | undefined> {
	try {
		const parsed = JSON.parse(await readFile(join(geminiHome(environment), "antigravity-acp", "acp_token.json"), "utf8")) as { refresh_token?: unknown };
		return typeof parsed.refresh_token === "string" && parsed.refresh_token.trim() ? parsed.refresh_token : undefined;
	} catch { return undefined; }
}

function raceAuthentication<T>(promise: Promise<T>, authentication: Promise<unknown>): Promise<{ authenticated: true } | { authenticated: false; value: T }> {
	const authTagged = authentication.then((): { authenticated: true } => ({ authenticated: true }));
	const valueTagged = promise.then((value): { authenticated: false; value: T } => ({ authenticated: false, value }));
	return Promise.race([authTagged, valueTagged]);
}

export async function beginAntigravityLogin(options: BeginAntigravityLoginOptions): Promise<AntigravityLoginSession> {
	const baseEnv: NodeJS.ProcessEnv = { ...process.env, ...options.environment };
	// An explicit OAuth login must not authenticate via an ambient API key.
	delete baseEnv.GEMINI_API_KEY;
	delete baseEnv.GOOGLE_API_KEY;
	await logoutAntigravity(baseEnv);

	const manual = shouldUseHeadlessOAuth(baseEnv);
	const relay = manual ? new HeadlessOAuthRelay(baseEnv) : undefined;
	const detection = options.executable
		? { executable: options.executable, args: options.executableArgs }
		: await ensureAcpServer().catch((error: unknown) => { relay?.dispose(); throw error; });
	let worker: Awaited<ReturnType<typeof createAcpWorker>> | undefined;
	let disposed = false;
	const cleanup = async () => {
		if (disposed) return;
		disposed = true;
		relay?.dispose();
		await worker?.stop(true).catch(() => undefined);
	};
	try {
		worker = await createAcpWorker({
			cwd: options.cwd,
			executable: detection.executable,
			executableArgs: detection.args,
			deferSession: true,
			allowExternalBrowser: true,
			skipCliAuthentication: true,
			environment: relay?.env ?? baseEnv,
		}, options.signal);
		const method = worker.authMethods.find((candidate) =>
			/log\s*in\s+with\s+google|google\s+account|oauth-personal/iu.test(`${candidate.id} ${candidate.name ?? ""}`),
		);
		if (!method) throw new AgyError("auth", "Antigravity ACP did not advertise Google login", { code: "agy_oauth_no_method" });
		const authentication = worker.authenticate(method.id, options.signal);
		void authentication.catch(() => undefined);
		let captured: CapturedOAuthAuthorization | undefined;
		if (relay) {
			const raced = await raceAuthentication(relay.waitForAuthorization(options.signal), authentication);
			if (!raced.authenticated) captured = raced.value;
		}
		const authorizationUrl = captured?.url ?? "https://accounts.google.com/";
		return {
			authorizationUrl,
			instructions: LOGIN_INSTRUCTIONS,
			complete: async (callbackUrl: string) => {
				try {
					if (relay && captured) {
						const entered = await raceAuthentication(Promise.resolve(callbackUrl), authentication);
						if (!entered.authenticated) await relay.forwardCallback(entered.value, captured, options.signal);
					}
					await authentication;
					await worker!.openDeferredSession(options.signal);
					const refreshToken = await stagedRefreshToken(baseEnv);
					if (!refreshToken) throw new AgyError("auth", "Antigravity did not save a Google login for this profile", { code: "agy_oauth_not_saved" });
					return { refreshToken };
				} finally {
					await cleanup();
				}
			},
			cancel: cleanup,
		};
	} catch (error) {
		await cleanup();
		throw error;
	}
}
