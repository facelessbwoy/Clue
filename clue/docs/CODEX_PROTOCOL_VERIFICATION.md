# CLUE Phase 5, Step 1 — Codex App Server Protocol Verification Report

> **Scope:** Pinned Protocol Verification & Contract Reconciliation (`clue/docs/CODEX_PROTOCOL_VERIFICATION.md`)  
> **Pinned Version:** `@openai/codex@0.173.0` (`codex-cli 0.173.0`, tag `rust-v0.173.0`)  
> **Verification Method:** Exact npm package install, pinned CLI schema generation (`generate-ts`, `generate-json-schema`), and `rust-v0.173.0` upstream schema/spec inspection. **Zero live `codex app-server` daemon processes were spawned in this step.**
>
> **Phase 5.5 Addendum (2026-12-03):** Sections 3, 5, 6, 8, 9, and 10 were corrected against the pinned `rust-v0.173.0` source tree (`codex-rs/app-server`, `codex-rs/app-server-protocol`, `codex-rs/app-server-transport`) and the generated JSON Schema bundles. The handwritten contracts in `clue/backend/src/api/codex-protocol.contracts.ts` are now compared with those bundles by an automated conformance check; see `clue/docs/CODEX_PROTOCOL_CONFORMANCE.md` and §11.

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
  - `RequestId` is `string | i64`: any string (including `""`) or an integer.
  - `JSONRPCMessage` is `#[serde(untagged)]` with the variant order `Request`, `Notification`, `Response`, `Error`; the first matching variant wins, so a frame carrying both `id` and `method` is a request.
  - None of the four envelope structs uses `deny_unknown_fields` (`codex-rs/app-server-protocol/src/rpc.rs`), so unknown members are ignored by the server. `result` is required but may be any JSON value, including `null`.
- **Initialization Sequence:**
  1. Client sends request `"initialize"` with `InitializeParams`:
     - `clientInfo: { name: string, version: string, title?: string | null }` (`name` and `version` are required).
     - `capabilities?: { experimentalApi?: boolean, requestAttestation?: boolean, requiredHumanApproval?: boolean, explicitGatewayOauth?: boolean, mcpServerOpenaiFormElicitation?: boolean, optOutNotificationMethods?: string[] | null, extensions?: object | null } | null`. `experimentalApi` and `requestAttestation` are optional booleans that default to `false`; the object is open (`additionalProperties: true`).
     - CLUE always sends `experimentalApi: false` and `requestAttestation: false` inside a **closed** capabilities object (`codexHandshakeCapabilitiesSchema`, `CLUE_CODEX_HANDSHAKE_CAPABILITIES`) so it can never advertise a capability it does not implement. `requiredHumanApproval` is deliberately never advertised.
  2. Server responds with `InitializeResponse`:
     - `{ userAgent: string, codexHome: AbsolutePathBuf, platformFamily: string, platformOs: string }`; unknown members are tolerated.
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
  - Graceful shutdown rejects new admission with JSON-RPC `-32600` ("Server is draining; retry after reconnecting") and `data: { "reason": "serverShuttingDown" }`. Unknown methods and bad params are answered with `-32600` ("Invalid request: …"); responses to unknown request `id`s are dropped.
  - **Overload (`-32001`)** is defined in `codex-rs/app-server/src/error_code.rs` (`OVERLOADED_ERROR_CODE`) and emitted with `data: null` when a request is rejected before it reaches a handler: a full inbound request queue (`CHANNEL_CAPACITY = 128`, `codex-rs/app-server-transport/src/transport/mod.rs`), full in-process queues (`codex-rs/app-server/src/in_process.rs`; a closed channel yields `-32603` instead), concurrent feedback uploads (`feedback_processor.rs`), and more than 64 MCP event streams (`mcp_event_stream.rs`). The pinned protocol carries **no retry, backoff, or idempotency metadata** for it: the Codex TUI retries once after 250 ms and the Python SDK raises `ServerBusyError` only when `data` says `server_overloaded`. CLUE records the code (`CODEX_JSON_RPC_ERROR_CODES.overloaded`) and implements no retry behaviour in Phase 5.
  - `TurnError.codexErrorInfo` surfaces typed domain errors (`serverOverloaded`, `rateLimitExceeded`, `usageLimitExceeded`, `apiKeySpendLimitExceeded`, `sessionBudgetExceeded`, `contextWindowExceeded`, `httpConnectionFailed`, `responseStreamDisconnected`, `unauthorized`, `badRequest`, `sandboxError`, etc.).

---

## 5. Verified Approval Payload & User-Input Structures

Verified against `ServerRequest.ts`, `v2/CommandExecutionRequestApprovalParams.ts`, `v2/CommandExecutionApprovalDecision.ts`, `v2/FileChangeRequestApprovalParams.ts`, `v2/FileChangeApprovalDecision.ts`, and `v2/ToolRequestUserInputParams.ts`:

- **`item/commandExecution/requestApproval`:**
  - Params: required `threadId`, `turnId`, `itemId`, `startedAtMs`; `kind: CommandExecutionApprovalKind` defaults to `"command"` and `environmentId: string | null` defaults to `null`; optional/nullable `approvalId`, `reason`, `networkApprovalContext`, `command`, `cwd`, `commandActions`, `proposedExecpolicyAmendment`, `proposedNetworkPolicyAmendments`.
  - `CommandExecutionApprovalKind` is exactly `"command" | "humanCommand" | "writeStdin"`. Verified against three artifacts of the pinned version: generated `v2/CommandExecutionApprovalKind.ts` (`codex app-server generate-ts`), generated `codex_app_server_protocol.schemas.json` -> `definitions.CommandExecutionApprovalKind` (`["command","writeStdin"]` | `["humanCommand"]`), and upstream `rust-v0.173.0` `codex-rs/app-server-protocol/schema/typescript/v2/CommandExecutionApprovalKind.ts` (byte-identical to the generated file) together with its Rust definition in `codex-rs/app-server-protocol/src/protocol/v2/item.rs` (`Command`, `HumanCommand`, `WriteStdin`). `"mcpElicitation"` and `"stdin"` are **not** command-approval kinds: MCP elicitations are the separate `mcpServer/elicitation/request` method, and stdin approvals use `"writeStdin"`.
  - `kind` is `#[serde(default)]` and defaults to `"command"` for older servers.
  - `humanCommand` (managed human command checkpoints) is routed **only** to connections that initialized with both `experimentalApi: true` and `requiredHumanApproval: true` (`codex-rs/app-server/src/request_processors/initialize_processor.rs`); responses from other connections are ignored and the command is rejected when no capable connection exists. Only `accept`, `decline`, and `cancel` are valid (`codex-rs/core/src/tools/approvals.rs`; `codex-rs/core/src/state/turn.rs` replaces any other decision with a denial). CLUE advertises neither capability, so `isCodexCommandApprovalKindSupported` reports `humanCommand` unsupported for CLUE's handshake and `validateCodexCommandApprovalDecision` refuses to answer such a request (`unsupported_approval_kind`).
  - The shared wire decision enum represents all six variants for every request. Pinned core explicitly restricts `humanCommand`, while its `writeStdin` prompt offers only `accept` and `cancel` (`codex-rs/core/src/tools/approvals.rs`). CLUE restricts those kinds accordingly; `command` retains all six wire variants when no offered list is available, including `decline`.
  - Source-only experimental `availableDecisions` is the ordered list of **complete decisions** the client may present (`app-server-protocol/src/protocol/v2/item.rs`). Pinned core populates it for its prompts: ordinary command defaults to `accept`, optionally the proposed execpolicy amendment, and `cancel`; network prompts additionally offer `acceptForSession` and optionally an allow-network amendment; additional-permission prompts offer `accept` and `cancel` (`protocol/src/approvals.rs`, `core/src/session/mod.rs`). The app-server response handler does not enforce list membership, and core only kind-restricts `humanCommand` (`app-server/src/bespoke_event_handling.rs`, `core/src/session/handlers.rs`, `core/src/state/turn.rs`). CLUE's guard applies the intersection of its per-kind restriction and the supplied list, comparing amendment payloads as well as variants; malformed lists fail closed. Pass the preserved request params as the fourth argument to `validateCodexCommandApprovalDecision`; the guard also validates that the request's `kind` matches the explicit kind argument, applying the protocol default of `command` when `kind` is omitted. Mismatched or malformed request kinds fail closed. If the list is absent or null, the guard uses the kind set, not the narrower core prompt defaults.
  - Although generated schema/TypeScript omit `availableDecisions`, the pinned app-server builds it and its non-experimental outbound filter strips only `additionalPermissions`, not `availableDecisions` (`app-server/src/transport.rs`, `app-server-protocol/src/protocol/v2/item.rs`). CLUE preserves it in passthrough params and validates it at decision time.
  - Note: `params.approvalId` is a Codex callback UUID used when multiple zsh-exec-bridge subcommand or stdin approvals share one `itemId`; CLUE keeps its own `clueApprovalId` mapped to the JSON-RPC `id` and tracks `codexApprovalCallbackId` separately.
  - Decision (`CommandExecutionApprovalDecision`): `"accept"` | `"acceptForSession"` | `{ acceptWithExecpolicyAmendment }` | `{ applyNetworkPolicyAmendment }` | `"decline"` | `"cancel"`.
- **`item/fileChange/requestApproval`:**
  - Params: required `threadId`, `turnId`, `itemId`, `startedAtMs`; optional/nullable `reason`, `grantRoot`.
  - Decision (`FileChangeApprovalDecision`): `"accept"` | `"acceptForSession"` | `"decline"` | `"cancel"`.
- **Additional Server Approval / Input Requests:**
  - `item/permissions/requestApproval` (granular permission requests).
  - `mcpServer/elicitation/request` (`McpServerElicitationRequestParams`) is a separate server-originated request for MCP server elicitations. It is not a command-approval kind.
  - `item/tool/requestUserInput` is explicitly marked **EXPERIMENTAL** (`{ threadId, turnId, itemId, questions, isBlocking, autoResolutionMs /* deprecated */ }`). Kept disabled when `experimentalApi: false`.
  - Legacy v1 requests (`applyPatchApproval`, `execCommandApproval`) still exist in `ServerRequest` union for backwards compatibility.

---

## 6. Verified Model & Provider Configuration Behavior

Verified against `rust-v0.173.0/codex-rs/core/config.schema.json`, `v2/Config.ts`, `v2/ProviderSettings.ts`, `v2/ModelProviderListResponse.ts`, `v2/CustomGatewaySettingsParams.ts`, and `codex_app_server_protocol.v2.schemas.json` (`ProviderSettings`, `GatewayAuth`, `ProviderSettingsPatch`, `ModelProviderSummary`):

- **`WireApi` Constraint:** `config.schema.json` defines `WireApi` strictly as `enum: ["responses"]` (`/v1/responses`). Legacy `wire_api = "chat"` (OpenAI Chat Completions) is **not supported** in `0.173.0`.
- **Built-In vs. Custom Providers in `0.173.0`:**
  - `ProviderSettings` variants: `{ type: "openai" }`, `{ type: "customGateway", auth: GatewayAuth }`, `{ type: "bedrock", profile?, region? }`, and `{ type: "gcp", projectId?, location?, credentialFile? }`. A `customGateway` **settings** entry carries only `auth`; `baseUrl` and `envKey` are **not** members of it.
  - `GatewayAuth`: `{ mode: "none" }` | `{ mode: "environmentVariable", envKey }` | `{ mode: "externallyConfigured", envKey? }`.
  - `ProviderSettingsPatch` (the `modelProvider/config/write` body; its gateway variant is `CustomGatewaySettingsParams` in the generated TypeScript and exists only there, not in the JSON Schema) is the strict union that carries `providerId`, `name`, `baseUrl`, and `envKey` for `customGateway`; an omitted member is preserved and `null` clears it. `ModelProviderSummary` reports `baseUrl?: string | null`.
  - App Server RPC methods exist for provider management: `modelProvider/list`, `modelProvider/config/write`, `modelProvider/default/set`, `modelProvider/capabilities/read`.
  - `ModelProviderInfo` in `config.toml` (`[model_providers.<id>]`) supports `base_url`, `env_key`, `env_http_headers`, `http_headers`, `query_params`, `wire_api = "responses"`, `requires_openai_auth`, `supports_websockets`, `model_catalog_url`.
- **Compatibility Implications for CLUE Providers:**
  - **`google/`:** Built-in `gcp` targets Vertex AI via Google ADC (`credential_file` / `GOOGLE_APPLICATION_CREDENTIALS`)—this is **not** Google Gemini Developer API key auth (`generativelanguage.googleapis.com`). Gemini API and Vertex AI compatibility with Codex `0.173.0` remains **Unverified** pending Phase 6 gateway/endpoint testing.
  - **`nvidia/`:** NVIDIA NIM is not a built-in Codex provider and would require a `[model_providers.<id>]` entry with verified `wire_api = "responses"` support (configured through `modelProvider/config/write` as a `customGateway` provider) or a separately tested compatibility gateway. Remains **Unverified** until Phase 6.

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

After generation, the handwritten contracts are compared with the generated JSON Schema bundles:

```bash
npm --prefix clue --workspace=@clue/backend run codex:check-conformance
```

CI runs both commands in the **"Generate pinned Codex protocol schemas"** step, so any drift between `codex-protocol.contracts.ts` and the pinned schemas fails the build. The comparison model, the mapping manifest, and the deliberately altered negative fixtures are documented in `clue/docs/CODEX_PROTOCOL_CONFORMANCE.md`.

---

## 9. Differences Between Existing Architecture Assumptions & Actual `0.173.0` Protocol

| Area | Earlier Phase 4 Assumption | Actual `0.173.0` Protocol Behavior | Reconciled Action |
| :--- | :--- | :--- | :--- |
| **`InitializeCapabilities`** | Assumed `{ experimentalApi, optOutNotificationMethods }` sufficient | `experimentalApi` and `requestAttestation` are optional booleans defaulting to `false`; the object also accepts `requiredHumanApproval`, `explicitGatewayOauth`, `mcpServerOpenaiFormElicitation`, and `extensions` | `codexHandshakeCapabilitiesSchema` is closed and pins `experimentalApi: false`, `requestAttestation: false`; the difference is declared intentional in the conformance manifest. |
| **JSON-RPC Envelope Tolerance** | Phase 5 contracts rejected unknown envelope fields | Pinned envelope structs do not deny unknown fields; `JSONRPCMessage` is untagged with order Request, Notification, Response, Error; `id` is `string \| i64`; `result` is required but may be `null` | Envelope split into request/notification/response/error variants that preserve unknown members; variant order is checked by the conformance manifest. |
| **Thread Lineage Fields** | `forkedFromId` / `parentThreadId` assumed always present | Generated `Thread` schema requires only `id` and `sessionId`; lineage fields are `string \| null` and may be absent | `codexThreadIdentityWireSchema` makes them optional and nullable and preserves the remaining `Thread` members. |
| **Approval Params Requiredness** | `kind` and `environmentId` assumed required | Generated schema requires only `threadId`, `turnId`, `itemId`, `startedAtMs`; `kind` defaults to `"command"` and `environmentId` to `null` | Approval param contracts apply the same defaults and preserve unmodelled optional members. |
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
3. **`thread/fork` Live `sessionId` Persistence & Overload `-32001` Timing:** The wire shapes and the `-32001` emission sites are verified from the pinned source (§4) and enforced by the conformance check; live `sessionId` persistence across process restarts and the timing of `-32001` under load still require Phase 7 process integration testing against the pinned binary.

---

## 11. Phase 5.5 — Conformance Closure

- **Conformance gate:** `clue/backend/src/protocol/` compares every mapped contract with the generated JSON Schema of the pinned CLI. A mapping passes only when every structural difference is declared intentional in `codex-conformance-manifest.ts` and no declaration is stale. CI runs it immediately after schema generation; `backend/src/tests/codex-conformance.test.ts` additionally proves that deliberately altered copies of the generated artifacts fail.
- **Contract corrections:** tolerant JSON-RPC envelope variants (`codexJsonRpcRequestSchema`, `codexJsonRpcNotificationSchema`, `codexJsonRpcResponseSchema`, `codexJsonRpcErrorSchema`), `CODEX_JSON_RPC_ERROR_CODES`, the `initialize` handshake schemas, optional thread lineage fields, defaulting approval params, and per-kind approval decision validation.
- **Documentation corrections:** handshake capabilities (§3), overload semantics (§4), approval requiredness and `humanCommand` routing (§5), `ProviderSettings` vs. `ProviderSettingsPatch` (§6), and the unverified ledger (§10).
- **Still deferred:** live runtime verification (§10 items 1–3).
