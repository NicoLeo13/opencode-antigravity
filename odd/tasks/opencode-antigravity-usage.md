# opencode-antigravity usage measurement fix

Fork: `~/Projects/antigravity/opencode-antigrvity` (branch `test/local`, origin NicoLeo13/opencode-antigravity). Objective: replace the occupancy-fallback usage reporting with the Pi provider's authoritative method and correct quota limits. Test runner: `bun run check` (build + `bun test test`). Route: inline (single unit, no writer trigger).

## Specs

- S1: "desinstalar ese que instalaste" — uninstall the opencode-antigrvity plugin installed in OpenCode (done: config entries removed on laptop + fedora-dev, 0 antigravity models).
- S2: "tratar de replicar para opencode el funcionamiento del pi-antigravity-acp-provider de nuestro fork"
- S3: "Tambien incluir alli los limites de uso como bien intenta hacer opencode-antigravity, pero de manera correcta"
- S4: "Creo que lo tenemos en uno de los proyectos aqui como es que hay que medir: /home/nicolas/Projects/antigravity/"

## Tasks

- T1 (S2,S4, inline, done): Map usage paths — fork `src/proxy.ts` fallback (occupancy → input_tokens, output=0), Pi `src/stream/usage.ts` resolver (standard usage + `_meta.quota.token_count`, cache/thoughts resolved against `totalTokens`), Pi `src/acp/usage-quota.ts` `/usage` parser + `quota.ts` exhaustion/429 tracker, 60s cache; bridge via `gentle-antigravity-usage` (event only, quota authority = Pi provider).
- T2 (S2, inline): Port Pi usage resolver into fork; never report context occupancy as billed input tokens.
- T3 (S3,S4, inline): Port quota limits parsing (groups/buckets % remaining + reset), exhaustion notice, 429 tracker, 60s cache snapshot; publish through existing telemetry RPC.
- T4 (S2,S3, inline): Unit tests for resolver (ACP 1.5.0, legacy 1.4.3, gross/net cache variants, _meta fallback) and quota parser; `bun run check` green.
- T5 (S2, inline): Commit + push fork; reinstall in OpenCode on laptop + fedora-dev; measure OK task usage (authoritative, output > 0).

## Log

- L1 (2026-12-10, user verbatim): "Fijate que creo que es viejo como opencode-antigravity mide el usage. Podriamos desinstalar ese que instalaste y tratar de replicar para opencode el funcionamiento del pi-antigravity-acp-provider de nuestro fork? Tambien incluir alli los limites de uso como bien intenta hacer opencode-antigravity, pero de manera correcta. Creo que lo tenemos en uno de los proyectos aqui como es que hay que medir: /home/nicolas/Projects/antigravity/"
- L2: Decision (user chose "Parchear el fork"): patch the existing fork in place (runtime admission, session pool, host-tools MCP, prompt contract, telemetry RPC already present); delta localized to usage reporting (proxy/telemetry) and quota (quota.ts/quota-runtime.ts).
- L3: Evidence: fork `docs/development.md` states the fallback (occupancy reported as input_tokens, output 0 when ACP usage absent) — confirmed live: OK task reported input=21,587 output=0 on both machines. Pi resolver at `pi-antigravity-acp-provider/src/stream/usage.ts:16-79`; quota parser at `src/acp/usage-quota.ts:14-42`; exhaustion/429 at `src/acp/quota.ts`.
- L4 (done): T2/T3 implemented — `usageFromPromptResponse` merges standard fields with `_meta.quota.token_count` per-field (Pi semantics, incl. no-total ACP 1.5.0+ behavior); occupancy no longer reported as billed usage in proxy (streaming, tool_use, non-streaming); `quotaExhaustion` notice → quota error in `collectTurn`; `ResourceExhaustionTracker` wired to ACP stderr in `acp-process` (abort + quota error); quota cache TTL 60s. Commits da5cb5f (resolver/quota) + 77a0dea (runtime bump) on `test/local`, pushed to NicoLeo13/opencode-antigravity.
- L5 (done): Root cause of remaining zero usage was the pinned runtime: fork pinned ACP server 1.3.0 (no prompt-response usage) vs Pi catalog latest 1.5.2. Bumped ACP_VERSION to 1.5.2 (archive hashes from Pi signed manifest; linux-x64 pair verified by download), alignment of initialize clientCapabilities + session _meta with Pi. Live measurement after reinstall (OK task, gemini-4-hydrogen): laptop input=32,778 output=2 reasoning=197; fedora-dev input=30,771 output=2 reasoning=449 — authoritative accounting on both. Old acp-server-1.3.0 runtime dirs deleted on both machines. `bun run check`: 261 pass, 10 skip, 0 fail.
