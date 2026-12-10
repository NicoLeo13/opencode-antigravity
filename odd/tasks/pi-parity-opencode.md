# Pi parity port for opencode-antigravity fork

Fork: `~/Projects/antigravity/opencode-antigrvity` (branch `test/local`). Reference: `~/Projects/antigravity/pi-antigravity-acp-provider`. Test runner: `bun run check`. Route: inline, phased work-unit commits.

## Specs

- S1: "Para las tools, hagamos lo mismo que el de Pi si es que eso es mas seguro para los ToS."
- S2: "Para el auth, impementa lo mismo en el fork."
- S3: "Para los updates del runtime, hace lo mismo que para Pi."
- S4: "En definitiva, hacelo identico al de Pi, pero para opencode."

## Tasks

- T1 (S1, inline): Tools decision with evidence. Pi: session `_meta.antigravity.disabledTools=["run_workflow"]` only (agy built-ins stay enabled; Pi default permission mode `yolo`). Fork: `_meta.agy.enabledTools=[]` (all server built-ins/subagents off; everything through host tools + OpenCode permissions) + `disabledTools:["run_workflow"]`. ToS risk (upstream warning) targets third-party harness + consumer OAuth, not tool-bridging mode; Pi way is not safer and widens server-side execution surface. Recommendation: keep fork isolation unless user overrides.
- T2 (S3, inline): Runtime updates like Pi — signed manifest catalog (Ed25519 verify, bundled fallback), latest-release selection, modes automatic (default) / notify / manual, managed versioned install dir; keep env/path overrides and compatibility-profile gate for non-catalog runtimes.
- T3 (S2, inline): Auth API-key mode — stage `api_key` auth (env GEMINI_API_KEY/GOOGLE_API_KEY or OpenCode auth store) into ACP profile settings instead of forcing `oauth-personal`; scope hashing already includes the key.
- T4 (S2, inline): Interactive OAuth — browser flow driven by ACP server with headless capture relay (fake xdg-open capture + manual paste mode, env `OPENCODE_ANTIGRAVITY_OAUTH_MODE=manual|browser`), wired into OpenCode V2 auth registration; logout removes staged credential.
- T5 (S2, inline): Credential storage parity — force file-backed ACP env (`AGY_ACP_FORCE_FILE_STORAGE=1`, profile `GEMINI_HOME`) like Pi `credential-storage.ts` (Linux path).
- T6 (S2,S3, inline): Verify — `bun run check` green; reinstall laptop + fedora-dev; models list, OK-task usage, quota RPC, auth modes smoke (manual mode must not download runtimes).

## Log

- L1 (2026-12-10, user verbatim): "Para las tools, hagamos lo mismo que el de Pi si es que eso es mas seguropara los ToS. Para el auth, impementa lo mismo en el fork. Para los updates del runtime, hace lo mismo que para Pi. En definitiva, hacelo identico al de Pi, pero para opencode."
- L2: Mapping evidence — Pi auth: `src/provider.ts` login flows (browser OAuth via server, `/login` API key, GEMINI_API_KEY env), `src/acp/headless-oauth.ts` relay (fake xdg-open capture, 30s), `src/acp/credential-storage.ts` (file-backed env forcing). Pi updates: `src/config.ts` defaults `runtimeUpdates: "automatic"`, `src/acp/runtime-manifest.ts` signed catalog (raw.githubusercontent.com/zacbemis/... + bundled `runtime-manifest.json`, latest 1.5.2), `test/runtime-manifest.test.ts` + `test/runtime-updates.test.ts`. Fork today: `src/auth-bridge.ts` (agy CLI token bridge only, no interactive login; local marker auth), `src/acp-install.ts` single pinned ACP_VERSION + archive hashes, `src/acp-compatibility.ts` pair profiles (linux-x64 1.5.2 only).
- L3: Tools recommendation pending user decision (see T1): keep `enabledTools: []` isolation; Pi's disabledTools-only approach enables server built-ins under Pi's default `yolo` permission mode, which is less supervised, and Google's stated concern is harness+OAuth, not tool mode.
- L4: User decision (2026-12-10): "Igualar a Pi (disabledTools)" — override the T1 recommendation; parity wins. Implemented session `_meta.antigravity.disabledTools=["run_workflow"]` (native workflows opt-in via `OPENCODE_ANTIGRAVITY_NATIVE_WORKFLOWS=1`), dropping `agy.enabledTools: []`.
- L5 (done): Runtime catalog ported (signed manifest, automatic/notify/manual, bundled fallback, catalog source marker skipping pair-profile gate for signed installs). Auth: API-key env bridges without CLI staging; interactive OAuth login via headless capture relay registered as OpenCode OAuth integration method (+env method); refresh re-stages token; file-backed credential storage forced in worker env. Commits on test/local pushed. `bun run check`: 272 pass, 10 skip, 0 fail.
