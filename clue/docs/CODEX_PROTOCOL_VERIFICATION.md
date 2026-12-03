# CLUE Phase 5, Step 1 — Codex App Server Protocol Verification Report

> **Scope:** Pinned Protocol Verification & Contract Reconciliation (`clue/docs/CODEX_PROTOCOL_VERIFICATION.md`)  
> **Pinned Version:** `@openai/codex@0.173.0` (`codex-cli 0.173.0`, tag `rust-v0.173.0`)  
> **Verification Method:** Exact npm package install, pinned CLI schema generation (`generate-ts`, `generate-json-schema`), and `rust-v0.173.0` upstream schema/spec inspection. **Zero live `codex app-server` daemon processes were spawned in this step.**

---

## 1. Exact Pinned Codex Version & Distribution Strategy

- **npm Package:** `@openai/codex` pinned strictly to exact version `"0.173.0"` in `clue/backend/package.json` (`--save-exact`, no `^`, `~`, or `"latest"`).
- **Verified CLI Output:** `./clue/node_modules/.bin/codex --version` -> `codex-cli 0.173.0`.
- **Distribution Strategy:** `@openai/codex@0.173.0` resolves native platform binaries via npm `optionalDependencies` (`@openai/codex-linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`), Node `>=16`. Locked deterministically in `clue/package-lock.json`.
- **Required App Server Capabilities Confirmed Present:** `codex app-server` (`stdio://`, `unix://`, `ws://`), `generate-ts`, `generate-json-schema`, `--strict-config`, `--print-startup-config`, and `--startup-sign-out`.

---

## 2. Official Source References

1. **GitHub Release (`rust-v0.173.0`, published `2026-12-02T02:16:28Z`):** `https://github.com/openai/codex/releases/tag/rust-v0.173.0`
2. **npm Registry Package (`0.173.0`):** `https://www.npmjs.com/package/@openai/codex/v/0.173.0`
3. **App Server Protocol Notes (`rust-v0.173.0`):** `https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/app-server/README.md`
4. **Codex TOML Configuration JSON Schema (`rust-v0.173.0`):** `https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/core/config.schema.json`
5. **On-Demand Generated Protocol Bindings (gitignored):** `clue/backend/protocol/codex/` (reproducible via `npm --workspace=@clue/backend run codex:generate-schemas`)

---

## 3. Verified Protocol Handshake & Wire Framing

Verified against `JSONRPCMessage.json`, `InitializeParams.ts`, `InitializeCapabilities.ts`, `InitializeResponse.ts`, and `ClientNotification.ts`:

- **Wire Framing (`JSONRPCMessage.json`):**
  - `"jsonrpc": "2.0"` is **omitted** on the generated wire definitions (`JSONRPCRequest`, `JSONRPCNotification`, `JSONRPCResponse`, `JSONRPCError`).
  - `JSONRPCRequest`: `{ id: string | number, method: string, params?: unknown, trace?: { traceparent?: string | null, tracestate?: string | null } | null }`.
  - `JSONRPCNotification`: `{ method: string, params?: unknown }`.
  - `JSONRPCResponse`: `{ id: string | number, result: unknown }`.
  - `JSONRPCError`: `{ id: string | number, error: { code: integer, message: string, data?: unknown } }`.
- **Initialization Sequence:**
  1. Client sends request `"initialize"` with `InitializeParams`:
     - `clientInfo: { name, title, version }`
     - `capabilities: { experimentalApi: boolean, requestAttestation: boolean, optOutNotificationMethods?: string[] | null, ... } | null`
     - CLUE sends `experimentalApi: false` and `requestAttestation: false`.
  2. Server responds with `InitializeResponse`:
     - `{ userAgent: string, codexHome: AbsolutePathBuf, platformFamily: string, platformOs: string }`.
     - **Security Note:** `InitializeResponse.codexHome` exposes the server host's `$CODEX_HOME` filesystem path and **must remain strictly backend-internal**.
  3. Client sends `ClientNotification` `{ "method": "initialized" }` before issuing `thread/*` or `turn/*` requests.

---

## 4. Verified Request & Notification Methods (`v0.173.0`)

Verified against generated `ClientRequest.ts`, `ServerRequest.ts`, `ServerNotification.ts`, `v2/Thread.ts`, `v2/Turn.ts`, and `v2/ThreadItem.ts`:

- **Thread Methods:** `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, `thread/turns/list`, `thread/items/list`, `thread/list`, `thread/archive`, `thread/unarchive`, `thread/name/set`, `thread/delete`, `thread/compact/start`.
  - `Thread` identity fields:
    - `id` (UUIDv7) — changes when forked via `thread/fork`.
    - `sessionId` — shared by threads belonging to the same session tree.
    - `forkedFromId` — source `thread.id` for forked threads (`null` otherwise).
    - `parentThreadId` — parent thread ID for subagents (`null` otherwise).
  - Full-history hydration (`turns` array in `thread/read`/`thread/resume`/`thread/fork`) is marked **deprecated for paginated threads**; `excludeTurns: true` + `thread/turns/list` + `thread/items/list` is preferred.
- **Turn Methods & Statuses:** `turn/start`, `turn/steer`, `turn/interrupt`.
  - `TurnStatus`: `"completed" | "interrupted" | "failed" | "inProgress"` (note camelCase `"inProgress"`).
  - `Turn` includes `id`, `rootTurnId`, `items`, `itemsView`, `status`, `error`, `startedAt`, `completedAt`, `durationMs`.
- **Core Item & Delta Notifications:**
  - `item/started`, `item/completed`, `turn/started`, `turn/completed`, `turn/diff/updated`, `turn/plan/updated`, `thread/tokenUsage/updated`, `error`.
  - Streaming deltas: `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `item/commandExecution/terminalInteraction`, `item/fileChange/patchUpdated`, `item/mcpToolCall/progress`, `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded`, `item/reasoning/textDelta`, `item/plan/delta` (annotated experimental; concatenated deltas may not match completed plan item).
  - **`item/fileChange/outputDelta` is DEPRECATED** and no longer emitted by the server (`FileChangeOutputDeltaNotification.ts`); `item/fileChange/patchUpdated` carries live `FileUpdateChange[]` patches.
- **Error & Shutdown Semantics:**
  - Graceful shutdown rejects new admission with JSON-RPC `-32600` and `data: { "reason": "serverShuttingDown" }`.
  - `TurnError.codexErrorInfo` surfaces typed domain errors (`serverOverloaded`, `rateLimitExceeded`, `usageLimitExceeded`, `apiKeySpendLimitExceeded`, `sessionBudgetExceeded`, `contextWindowExceeded`, `httpConnectionFailed`, `responseStreamDisconnected`, `unauthorized`, `badRequest`, `sandboxError`, etc.).

---

## 5. Verified Approval Payload & User-Input Structures

Verified against `ServerRequest.ts`, `v2/CommandExecutionRequestApprovalParams.ts`, `v2/CommandExecutionApprovalDecision.ts`, `v2/FileChangeRequestApprovalParams.ts`, `v2/FileChangeApprovalDecision.ts`, and `v2/ToolRequestUserInputParams.ts`:

- **`item/commandExecution/requestApproval`:**
  - Params: `{ kind: CommandExecutionApprovalKind, threadId, turnId, itemId, startedAtMs, approvalId?: string | null, environmentId: string | null, reason?, networkApprovalContext?, command?, cwd?, commandActions?, proposedExecpolicyAmendment?, proposedNetworkPolicyAmendments? }`.
  - `CommandExecutionApprovalKind` is exactly `"command" | "humanCommand" | "writeStdin"`. Verified against three artifacts of the pinned version: generated `v2/CommandExecutionApprovalKind.ts` (`codex app-server generate-ts`), generated `codex_app_server_protocol.schemas.json` -> `definitions.CommandExecutionApprovalKind` (`["command","writeStdin"]` | `["humanCommand"]`), and upstream `rust-v0.173.0` `codex-rs/app-server-protocol/schema/typescript/v2/CommandExecutionApprovalKind.ts` (byte-identical to the generated file) together with its Rust definition in `codex-rs/app-server-protocol/src/protocol/v2/item.rs` (`Command`, `HumanCommand`, `WriteStdin`). `"mcpElicitation"` and `"stdin"` are **not** command-approval kinds: MCP elicitations are the separate `mcpServer/elicitation/request` method, and stdin approvals use `"writeStdin"`.
  - `kind` is `#[serde(default)]` and defaults to `"command"` for older servers. `humanCommand` requires the `requiredHumanApproval` initialize capability (which itself requires `experimentalApi`) and allows only `accept`, `decline`, `cancel`.
  - Note: `params.approvalId` is a Codex callback UUID used when multiple zsh-exec-bridge subcommand or stdin approvals share one `itemId`; CLUE keeps its own `clueApprovalId` mapped to the JSON-RPC `id` and tracks `codexApprovalCallbackId` separately.
  - Decision (`CommandExecutionApprovalDecision`): `"accept"` | `"acceptForSession"` | `{ acceptWithExecpolicyAmendment }` | `{ applyNetworkPolicyAmendment }` | `"decline"` | `"cancel"`.
- **`item/fileChange/requestApproval`:**
  - Params: `{ threadId, turnId, itemId, startedAtMs, reason?, grantRoot? }`.
  - Decision (`FileChangeApprovalDecision`): `"accept"` | `"acceptForSession"` | `"decline"` | `"cancel"`.
- **Additional Server Approval / Input Requests:**
  - `item/permissions/requestApproval` (granular permission requests).
  - `mcpServer/elicitation/request` (`McpServerElicitationRequestParams`) is a separate server-originated request for MCP server elicitations. It is not a command-approval kind.
  - `item/tool/requestUserInput` is explicitly marked **EXPERIMENTAL** (`{ threadId, turnId, itemId, questions, isBlocking, autoResolutionMs /* deprecated */ }`). Kept disabled when `experimentalApi: false`.
  - Legacy v1 requests (`applyPatchApproval`, `execCommandApproval`) still exist in `ServerRequest` union for backwards compatibility.

---

## 6. Verified Model & Provider Configuration Behavior

Verified against `rust-v0.173.0/codex-rs/core/config.schema.json`, `v2/Config.ts`, `v2/ProviderSettings.ts`, `v2/ModelProviderListResponse.ts`, and `v2/CustomGatewaySettingsParams.ts`:

- **`WireApi` Constraint:** `config.schema.json` defines `WireApi` strictly as `enum: ["responses"]` (`/v1/responses`). Legacy `wire_api = "chat"` (OpenAI Chat Completions) is **not supported** in `0.173.0`.
- **Built-In vs. Custom Providers in `0.173.0`:**
  - `ProviderSettings` variants: `openai`, `customGateway` (`baseUrl`, `envKey`), `bedrock` (`profile`, `region`), and `gcp` (`projectId`, `location`, `credentialFile`).
  - App Server RPC methods exist for provider management: `modelProvider/list`, `modelProvider/config/write`, `modelProvider/default/set`, `modelProvider/capabilities/read`.
  - `ModelProviderInfo` in `config.toml` (`[model_providers.<id>]`) supports `base_url`, `env_key`, `env_http_headers`, `http_headers`, `query_params`, `wire_api = "responses"`, `requires_openai_auth`, `supports_websockets`, `model_catalog_url`.
- **Compatibility Implications for CLUE Providers:**
  - **`google/`:** Built-in `gcp` targets Vertex AI via Google ADC (`credential_file` / `GOOGLE_APPLICATION_CREDENTIALS`)—this is **not** Google Gemini Developer API key auth (`generativelanguage.googleapis.com`). Gemini API and Vertex AI compatibility with Codex `0.173.0` remains **Unverified** pending Phase 6 gateway/endpoint testing.
  - **`nvidia/`:** NVIDIA NIM is not a built-in Codex provider and would require `[model_providers.<id>]` (`customGateway`) with verified `wire_api = "responses"` support or a separately tested compatibility gateway. Remains **Unverified** until Phase 6.

---

## 7. Authentication & `CODEX_HOME` Findings

Verified from `InitializeResponse.ts`, `AuthMode.ts`, `v2/LoginAccountParams.ts`, `GetAuthStatusResponse.ts`, `config.schema.json`, and `codex app-server --help`:

- `AuthMode`: `"apikey" | "chatgpt" | "chatgptAuthTokens" | "headers" | "agentIdentity" | "personalAccessToken" | "bedrockApiKey" | "bedrockAccessKeys"`.
- `account/login/start` accepts discriminated `type`: `"apiKey"`, `"chatgpt"`, `"chatgptDeviceCode"`, `"chatgptAuthTokens"`, `"amazonBedrock"`, `"amazonBedrockAccessKeys"`. Calling `"apiKey"` persists to `$CODEX_HOME/auth.json`.
- `InitializeResponse.codexHome` returns the server's resolved `$CODEX_HOME` path on every connection.
- CLI flags `--startup-sign-out`, `--print-startup-config`, and `--strict-config` exist in `0.173.0` for isolated pre-flight validation without persisting shared `auth.json` state.
- **Confirmed Unverified at Runtime:** Live runtime precedence inside `codex app-server` between injected `OPENAI_API_KEY`, `CODEX_API_KEY`, and `$CODEX_HOME/auth.json` (and whether `--startup-sign-out` + `OPENAI_API_KEY` runs turns without `account/login/start`) was **not executed** because spawning `codex app-server` processes is disallowed in Phase 5 Step 1. Must be verified at the start of Phase 7 runtime testing.

---

## 8. Generated Schema Strategy & Generation Commands

The pinned `@openai/codex@0.173.0` schema generators produce **1,134** third-party `.ts` and `.json` files. To avoid repository and AI Studio sync bloat while preserving deterministic reproducibility, those raw generated files are **not** committed to source control (ignored via `clue/.gitignore` -> `backend/protocol/codex/`).

Exact schemas can be regenerated on demand from the pinned binary using:

```bash
npm --prefix clue --workspace=@clue/backend run codex:generate-schemas
```

Which executes:

```bash
codex app-server generate-ts --out protocol/codex/ts
codex app-server generate-json-schema --out protocol/codex/json-schema
```

- Verified TypeScript reconciliation contracts & Zod runtime validators live in `clue/backend/src/api/codex-protocol.contracts.ts`.

---

## 9. Differences Between Existing Architecture Assumptions & Actual `0.173.0` Protocol

| Area | Earlier Phase 4 Assumption | Actual `0.173.0` Protocol Behavior | Reconciled Action |
| :--- | :--- | :--- | :--- |
| **`InitializeCapabilities`** | Assumed `{ experimentalApi, optOutNotificationMethods }` sufficient | `capabilities` requires both `experimentalApi: boolean` and `requestAttestation: boolean` | Updated `CodexHandshakeCapabilities` contract in `codex-protocol.contracts.ts`. |
| **`InitializeResponse`** | Mentioned `userAgent` and capabilities metadata | Returns `{ userAgent, codexHome, platformFamily, platformOs }` (`codexHome` is host path) | Explicitly keep `codexHome` backend-internal; never leak to `@clue/shared`. |
| **File Change Streaming** | Referenced `item/fileChange/outputDelta` | `item/fileChange/outputDelta` is **deprecated & no longer emitted**; replaced by `item/fileChange/patchUpdated` | Documented replacement; Phase 7 `EventMapper` will consume `item/fileChange/patchUpdated`. |
| **Turn Status Enum** | Used mixed conceptual statuses | Wire `TurnStatus` is `"completed" | "interrupted" | "failed" | "inProgress"` | Added `codexTurnStatusWireSchema` matching exact camelCase `"inProgress"`. |
| **Command Approvals** | Assumed 4 decisions and single `itemId` mapping | 6 decision variants (includes `acceptWithExecpolicyAmendment` & `applyNetworkPolicyAmendment`) plus optional callback `approvalId` | Public `@clue/shared` keeps 4 CLUE `ApprovalDecision` values; backend tracks `codexApprovalCallbackId` & amendment ceiling. |
| **Command Approval `kind`** | Wire enum contained `"mcpElicitation"` and `"stdin"` | `CommandExecutionApprovalKind` is exactly `"command"` \| `"humanCommand"` \| `"writeStdin"`; MCP elicitations are the separate `mcpServer/elicitation/request` method | Corrected `codexCommandApprovalParamsWireSchema.kind` to the pinned enum and added `codexCommandApprovalKindWireSchema` in `codex-protocol.contracts.ts` (Phase 5.3). |
| **User Input Elicitation** | Treated `item/tool/requestUserInput` as possibly stable | Tagged **`EXPERIMENTAL`** in `0.173.0` (`isBlocking`, deprecated `autoResolutionMs`) | Kept gated behind `experimentalApi: false` initially. |
| **Thread Hydration** | Emphasized `thread/read` full turn hydration | Full-history hydration deprecated in favor of `excludeTurns: true` + `thread/turns/list` + `thread/items/list` | Documented pagination path for Phase 7 `ThreadCoordinator`. |
| **Provider `wire_api`** | Mentioned checking whether `"chat"` vs `"responses"` existed | `WireApi` enum in `0.173.0` is strictly `["responses"]`; built-in `gcp` uses Vertex ADC (`credentialFile`), not Gemini API key | Locked `CodexWireApi = 'responses'` in `provider-compatibility.contracts.ts`. |
| **Preliminary `backend/src/api/index.ts`** | Pre-verification `CodexAgentContract` draft | Missing `ExecutionPrincipal`, `forkSession`, `ApprovalDecision`, `turnId` separation, backend sandbox/approval policies | Reconciled in `clue/backend/src/api/index.ts` as `CodexOrchestratorPort`. |

---

## 10. Remaining Unverified Issues (Deferred to Phase 6 / Phase 7 Execution)

1. **Live `OPENAI_API_KEY` vs. `CODEX_API_KEY` vs. `$CODEX_HOME/auth.json` Precedence:** Requires live execution check with `codex app-server` / `--print-startup-config` under isolated `$CODEX_HOME` in Phase 7 before production credential wiring.
2. **Google Gemini / Vertex AI / NVIDIA NIM Live Wire Compatibility:** Requires Phase 6 verification of whether Google Vertex AI (`gcp` / ADC), Google Gemini endpoints, or NVIDIA NIM endpoints satisfy Codex `0.173.0`'s `/v1/responses` contract or require a separately tested compatibility gateway.
3. **`thread/fork` Live `sessionId` Persistence & Overload `-32001` Timing:** Requires Phase 7 process integration testing against the pinned binary.
