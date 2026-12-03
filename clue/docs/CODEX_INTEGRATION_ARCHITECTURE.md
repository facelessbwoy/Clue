# CLUE Phase 4 — Codex App Server Integration Architecture

> **Scope:** Phase 4 / 4.1 Architecture & Contract Design (`clue/docs/CODEX_INTEGRATION_ARCHITECTURE.md`)  
> **Invariant:** OpenAI Codex (`codex app-server`) is CLUE's **exclusive** AI agent orchestration engine.  
> **Status:** Design Specification (Updated in Phase 4.1; no Codex runtime, MCP server, transport, or endpoints implemented yet).

---

## 1. Research Summary: OpenAI Codex App Server Protocol

Verified against official OpenAI Codex documentation (`developers.openai.com/codex`) and `openai/codex` (`codex-rs/app-server/README.md`).

### 1.1 Installation, Runtime & Schema Tooling
- **Runtime Binary:** Installed via `@openai/codex` (`codex` CLI binary from `codex-rs`), invoked as `codex app-server`.
- **Default Transport:** Newline-delimited JSON (JSONL) over `stdio` (`stdin`/`stdout`). Optional remote listener (`codex app-server --listen ws://127.0.0.1:<port>`).
- **Wire Framing:** Bidirectional JSON-RPC 2.0 semantics (requests with `id`, responses with `id`, notifications without `id`), **with explicit `"jsonrpc": "2.0"` commonly omitted on the wire** in JSONL mode. Clients must parse both with and without the `"jsonrpc"` header.
- **Schema Pinning:** CLI provides `codex app-server generate-ts --out <dir>` and `codex app-server generate-json-schema --out <dir>` to extract exact schemas for the installed binary version.

### 1.2 Stable vs. Experimental Protocol Surface

| Surface Area | Classification | Protocol Primitives | Notes |
| :--- | :--- | :--- | :--- |
| **Handshake** | **Stable** | `initialize` (request) -> `initialized` (notification) | Must complete before any `thread/*` or `turn/*` call. `capabilities.experimentalApi` defaults to `false`. |
| **Threads** | **Stable** | `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, `thread/list`, `thread/archive`, `thread/unarchive` | `thread/start` subscribes the connection to that thread's notifications (`thread/started`, etc.). |
| **Turns** | **Stable** | `turn/start`, `turn/interrupt`, `turn/started`, `turn/completed` | `turn/completed` carries terminal status (`completed`, `interrupted`, `failed`). |
| **Core Items & Deltas** | **Stable** | `item/started`, `item/completed`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `item/fileChange/outputDelta`, `item/reasoning/*`, `item/plan/delta` | Item types: `userMessage`, `agentMessage`, `reasoning`, `plan`, `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch`. `item/completed` is authoritative. |
| **Approvals** | **Stable** | Server-originated `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` | Client responds with JSON-RPC `id` and decision (`accept`, `acceptForSession`, `decline`, `cancel`). |
| **Auth & Models** | **Stable** | `account/read`, `account/login/start`, `account/rateLimits/read`, `model/list` | Supports `apiKey` and `chatgpt` / `chatgptAuthTokens`. Calling `account/login/start` with `apiKey` mutates `$CODEX_HOME/auth.json`. |
| **MCP Tooling** | **Stable** | `[mcp_servers.<name>]` config (`stdio` & Streamable HTTP), `mcpToolCall` items | Standard MCP tools surfaced as `item/started` / `item/completed` (`mcpToolCall`) without enabling `experimentalApi`. |
| **Experimental Features** | **Experimental (`experimentalApi: true`)** | `item/tool/call` (dynamic client tools), `item/tool/requestUserInput`, `mcpServerOpenaiFormElicitation`, `requestAttestation`, WebSocket remote transport (`--listen ws://...`) | Rejected by server unless `capabilities.experimentalApi: true` is sent in `initialize`. **Kept disabled (`false`) in CLUE.** |

### 1.3 Verified Codex Auth, Identity & MCP Behavior (Phase 4.1 Audit)

1. **Authentication & `CODEX_HOME` Behavior (Confirmed vs. Phase 5 Binary Check):**
   - `CODEX_HOME` (default `~/.codex`) stores `config.toml`, `auth.json`, `session_index.jsonl`, and thread rollout logs.
   - `auth.json` stores persisted OAuth or API-key credentials. Calling `account/login/start` with `apiKey` has documented risk of writing/overwriting `$CODEX_HOME/auth.json`.
   - `OPENAI_API_KEY` is Codex's standard API-key environment variable across CLI/server/provider workflows, whereas `CODEX_API_KEY` is documented specifically for non-interactive `codex exec` runs.
   - **Mandatory Phase 5 Pinned-Binary Check:** Before implementing runtime auth wiring in Phase 5, verify against the exact pinned `@openai/codex` binary (`codex app-server`): (a) exact precedence between `OPENAI_API_KEY`, `CODEX_API_KEY`, and `$CODEX_HOME/auth.json`, and (b) whether `app-server` honors `OPENAI_API_KEY` directly from child env without `account/login/start` or requires explicit login provisioning inside the user's isolated `CODEX_HOME`.
2. **Thread ID vs. Session ID Semantics (`thread.id` vs. `thread.sessionId`):**
   - `thread.id` uniquely identifies a conversation thread and **changes when a thread is forked** (`thread/fork` produces a new `thread.id`).
   - `thread.sessionId` identifies the underlying runtime session / root lineage identifier returned by Codex (root threads commonly report `thread.sessionId === thread.id`, whereas forked threads preserve/track root lineage while having a distinct `thread.id`).
   - CLUE must treat both `thread.id` and `thread.sessionId` as **server-assigned opaque identifiers** and **never assume `thread.id === thread.sessionId` or equate either with CLUE's `clueSessionId`**. Exact `thread/fork` wire fields (`sessionId` / `forkedFromId`) must be verified via `codex app-server generate-json-schema` on the pinned Phase 5 binary.
3. **Standard MCP Configuration Primitives:**
   - Codex supports `[mcp_servers.<name>]` in `$CODEX_HOME/config.toml` via local `stdio` (`command`, `args`, `env`, `env_vars`, `cwd`) or Streamable HTTP (`url`, `bearer_token_env_var`, `http_headers`, `env_http_headers`).
   - Indirection fields (`bearer_token_env_var`, `env_http_headers`, `env_vars`) reference environment variable names so bearer secrets are injected strictly via child process environment rather than written to disk in `config.toml`.

---

## 2. Deliverable 1 — Proposed Codex Subsystem Directory Tree

Location: `clue/backend/src/services/orchestration/codex/`

```text
clue/backend/src/services/orchestration/codex/
├── index.ts                          # Controlled public subsystem exports + CODEX_MODULE_METADATA
├── codex-module.ts                   # IClueModule adapter integrating with ModuleManager & DI Container
├── codex-orchestrator.ts             # Public orchestration facade implementing CodexOrchestratorPort
├── config/
│   ├── codex-config.ts               # Codex runtime config schema (binary path, timeouts, limits, CODEX_HOME root)
│   ├── compatibility.ts              # CLI version check, pinned auth/schema checks, experimentalApi: false gate
│   └── mcp-registration.ts           # Generates per-user isolated $CODEX_HOME/config.toml MCP entries (no literal secrets)
├── process/
│   ├── process-manager.ts            # Single child process supervision, isolated CODEX_HOME, controlled env, SIGTERM->SIGKILL
│   └── process-pool.ts               # One process per user registry, global/user limits, idle TTL reaper, resource accounting
├── transport/
│   ├── transport-contract.ts         # Internal transport abstraction (stdio primary, future WS adapter)
│   └── stdio-jsonl-transport.ts      # Line-delimited JSON framing over stdin/stdout + stderr log capture
├── protocol/
│   ├── json-rpc-client.ts            # Bidirectional JSON-RPC correlation, pending requests, timeout, -32001 backoff
│   ├── handshake.ts                  # Strict initialize -> initialized handshake state machine
│   └── wire-schemas.ts               # Zod schemas & TypeScript types aligned with `codex app-server generate-ts`
├── session/
│   ├── thread-coordinator.ts         # Maps clueSessionId <-> (userId, workspace, codexThreadId, codexSessionId)
│   ├── turn-coordinator.ts           # Tracks active codexTurnId per thread, turn/start, turn/interrupt, terminal states
│   └── approval-coordinator.ts       # Tracks server-originated approval requests, ownership & policy validation
└── mapping/
    ├── event-mapper.ts               # Translates Codex notifications (thread/*, turn/*, item/*) -> CLUE EventEnvelope
    └── error-translator.ts           # Translates JSON-RPC errors (-32001, etc.) & process exits -> ClueError
```

### Encapsulation Rule
- Other backend modules (e.g., `backend/src/api/`, session services, future HTTP/WS servers) **must import exclusively** from `services/orchestration/codex/index.ts` or via DI `BackendTokens` registered during module initialization.
- Internal directories (`process/`, `transport/`, `protocol/`, `mapping/`) are private to the `codex` subsystem.

---

## 3. Deliverable 2 — Component Responsibility & Ownership Matrix

### 3.1 Internal Codex Subsystem Components

| Component | Single Responsibility |
| :--- | :--- |
| `codex-module.ts` | Implements `IClueModule` (`id: 'backend.orchestration.codex'`). Registers subsystem services in DI `IContainer`, subscribes/unsubscribes on `IEventBus`, starts/stops `ProcessPool` cleanly within Phase 3 lifecycle hooks. |
| `codex-orchestrator.ts` | Implements CLUE's public orchestration contract. Enforces user ownership check via `ThreadCoordinator`, delegates execution to `TurnCoordinator`, delegates approval decisions to `ApprovalCoordinator`. Never runs an LLM loop. |
| `config/codex-config.ts` | Validates Codex binary path, default sandbox policy (`workspace-write` / `read-only`), default approval policy (`on-request`), `CODEX_HOME` base root, process/idle limits, and request timeouts. Never holds or logs raw API/MCP secrets. |
| `config/compatibility.ts` | Validates installed `codex --version` against minimum supported version, enforces `experimentalApi: false` (`optOutNotificationMethods`), and verifies server handshake capabilities. |
| `config/mcp-registration.ts` | Renders per-user `$CODEX_HOME/config.toml` `[mcp_servers.clue_tools]` registration using env-var indirection (`bearer_token_env_var` / `env_http_headers` or scoped `stdio` env). Never writes secrets to disk. |
| `process/process-manager.ts` | Supervises a single `codex app-server` child process with isolated `CODEX_HOME`, controlled allowlisted environment (platform API key + scoped MCP token), graceful shutdown (`SIGTERM` + drain timeout -> `SIGKILL`), and exit diagnostics. |
| `process/process-pool.ts` | Enforces **one `codex app-server` process + isolated `CODEX_HOME` per CLUE user**. Enforces global/per-user limits, runs idle TTL cleanup, and tracks per-user memory/CPU/turn resource accounting. |
| `transport/stdio-jsonl-transport.ts` | Reads/writes newline-delimited JSON objects on `stdin`/`stdout` with backpressure handling and structured capture of `stderr` via CLUE `ILogger`. |
| `protocol/json-rpc-client.ts` | Manages monotonic JSON-RPC request IDs, correlates responses, distinguishes server-originated requests (has `id` + `method`) from notifications (`method` only), enforces request timeouts, and handles `-32001` overload responses (Phase 7; the pinned protocol defines no retry semantics, so backoff is limited to idempotent/safe operations). |
| `protocol/handshake.ts` | Enforces `uninitialized -> initializing -> ready -> closed` protocol state per process; guarantees no `thread/*` or `turn/*` message is sent before `initialize` + `initialized` complete. |
| `session/thread-coordinator.ts` | Owns the authoritative mapping `{ clueSessionId, ownerUserId, workspaceRoot, codexThreadId, codexSessionId }`. Executes `thread/start`, `thread/resume`, `thread/fork`, `thread/archive` after verifying user ownership and workspace authorization. |
| `session/turn-coordinator.ts` | Tracks active `codexTurnId` per `codexThreadId`, enforces concurrency limits per user/thread, invokes `turn/start` and `turn/interrupt`, records turn/token metering, and deduplicates late notifications. |
| `session/approval-coordinator.ts` | Registers pending server-originated requests (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`), assigns a CLUE `approvalId` bound to `(userId, clueSessionId, codexThreadId, codexTurnId, jsonRpcId)`, enforces CLUE security policy, and sends JSON-RPC responses back to Codex. |
| `mapping/event-mapper.ts` | Pure mapper converting validated Codex notifications (`thread/started`, `turn/started`, `item/started`, `item/*/delta`, `item/completed`, `turn/completed`) into `EventEnvelope<CodexDomainEvent>` for CLUE's `EventBus`. |
| `mapping/error-translator.ts` | Translates process failures, handshake rejections, invalid JSONL frames, and JSON-RPC error codes (`-32001`, `-32600`..`-32603`) into sanitized `ClueError` instances (`@clue/shared`). |

### 3.2 Platform Ownership Boundaries

| Domain | Owner | Explicit Rules |
| :--- | :--- | :--- |
| Reasoning, planning, prompt/context assembly, tool selection & execution loop | **Codex App Server** | CLUE never constructs a parallel reasoning loop or tool planner. |
| Turn execution & item lifecycle (`item/started`, deltas, `item/completed`) | **Codex App Server** | `item/completed` and `turn/completed` from Codex are authoritative for agent state. |
| User identity, authentication, session ACLs & workspace authorization | **CLUE Backend** | Process ownership does not imply workspace access; CLUE verifies `userId` ownership and workspace authorization before every RPC and MCP tool call. |
| Credentials, usage/cost metering & process quotas | **CLUE Backend** | Platform-managed OpenAI API credentials stay in backend config/env only; CLUE meters tokens/turns/CPU per `userId` and enforces process/idle limits. |
| Custom CLUE tool exposure & policy enforcement | **CLUE Backend (MCP Server)** | Exposed via standard `mcp_servers` registration (`experimentalApi: false`). CLUE MCP server authenticates scoped tokens and enforces ACL/sandbox policies on every tool invocation. |
| Sandbox policy & approval policy selection | **CLUE Backend** | Frontend cannot specify arbitrary `danger-full-access` or `never` approval policies; CLUE backend computes allowed `sandboxPolicy` & `approvalPolicy`. |
| Approval presentation, timeout, & decision routing | **CLUE Backend** | Codex pauses on server-originated request; CLUE routes prompt to owning user and enforces policy limits before responding. |
| Durable session index, 4-ID lineage, audit logs & UI history | **CLUE Backend** | CLUE persists `(userId, clueSessionId, codexThreadId, codexSessionId, lastTurnId, status)` so recovery and forked lineage survive restarts. |
| Cross-platform contracts, schemas, & sanitized errors | **CLUE Shared (`@clue/shared`)** | Zero runtime/process/Codex-wire-format details; contains only platform-neutral contracts & Zod schemas. |

### 3.3 Remaining Pin-Time Verifications Before Phase 5 Implementation
1. **Pinned Binary Auth Precedence Verification:** Confirm exact precedence and behavior of `OPENAI_API_KEY` vs. `CODEX_API_KEY` vs. `$CODEX_HOME/auth.json` inside the exact pinned `@openai/codex` `codex app-server` binary before writing `ProcessManager` auth wiring.
2. **Thread History & Fork Schema Verification:** Run `codex app-server generate-json-schema` against the pinned Phase 5 binary to lock exact wire fields for `thread.id`, `thread.sessionId` (especially on `thread/fork`), `thread/read` pagination, and usage/token payloads.
3. **Interactive Elicitation (`item/tool/requestUserInput`):** Remains gated behind `experimentalApi: false` initially; revisit only after pinned schema validation.

### 3.4 Provider-to-Codex Compatibility Boundary
- **Codex Exclusivity:** Adding plug-and-play providers (`backend/src/services/providers/`) never introduces a second orchestration loop. Only Codex executes agent turns.
- **Explicit Compatibility Contract:** Codex communicates with custom upstream endpoints strictly through verified `[model_providers.*]` settings (`wire_api`, `base_url`, `env_key`) in isolated `$CODEX_HOME/config.toml` (where current Codex releases mandate `wire_api = "responses"`).
- **Non-Interchangeability & Tiered Status:** Google Gemini, Vertex AI, NVIDIA NIM, OpenAI Chat Completions, and OpenAI Responses are not interchangeable. Each provider's compatibility status (*Directly Codex-compatible*, *Usable via verified compatibility gateway*, *CLUE-connectable only*, or *Not usable by Codex*) must be verified in Phases 5–6 against the pinned Codex schema; any translation gateway must be a separately tested subsystem (see `./MASTER_ROADMAP.md` Section 3.2).

---

## 4. Deliverable 3 — Dependency & Communication Diagram

```text
+-------------------------------------------------------------------------+
|                         @clue/frontend (Client UI)                      |
|   Submits UserMessage, ApprovalDecision, CancelTurn via CLUE API / WS   |
+------------------------------------+------------------------------------+
                                     | Shared Contracts (@clue/shared)
                                     v
+-------------------------------------------------------------------------+
|                    @clue/backend (CLUE Application Host)                |
|                                                                         |
|  +---------------------------+     +---------------------------------+  |
|  |   Backend API / Gateway   |---->|  Security Policy & Auth Guard   |  |
|  +-------------+-------------+     +----------------+----------------+  |
|                |                                    |                   |
|                v (DI Token: CodexOrchestrator)      v                   |
|  +-------------------------------------------------------------------+  |
|  |         services/orchestration/codex (Codex Module)               |  |
|  |                                                                   |  |
|  |  CodexOrchestrator --> ThreadCoordinator / TurnCoordinator        |  |
|  |         |                     |                    ^              |  |
|  |         v                     v                    |              |  |
|  |  ApprovalCoordinator    EventMapper & ErrorTranslator             |  |
|  |         |                     ^                    ^              |  |
|  |         +----------+----------+                    |              |  |
|  |                    v                               |              |  |
|  |             JsonRpcClient & Handshake              |              |  |
|  |                    |                               |              |  |
|  |                    v                               |              |  |
|  |   StdioJsonlTransport & ProcessPool (1 proc/user) -+              |  |
|  +--------------------+-------------------------------+--------------+  |
|                       |                               |                 |
|                       v                               v                 |
|               [ CLUE EventBus ]               [ CLUE Logger / Store ]   |
|                                                       ^                 |
|  +----------------------------------------------------+--------------+  |
|  |  CLUE MCP Server Endpoint (Auth + Workspace/ACL Policy Guard)     |  |
|  +----------------------------------------------------+--------------+  |
+-----------------------+----------------------------------^-----------------+
                        |                                  |
                        | JSONL/stdio                      | MCP (bearer_token_env_var
                        | (Isolated CODEX_HOME/user,       |      / scoped stdio)
                        |  Allowlisted Env + API Key)      |
                        v                                  |
+----------------------------------------------------------+--------------+
|            Child Process: `codex app-server` (1 per user)               |
|   Owns: Reasoning Loop, Planning, Tool Orchestration, Sandbox Runtime   |
+-------------------------------------------------------------------------+
```

**Dependency Direction Rule:**
- `services/orchestration/codex/` -> `@clue/backend/core/*` (`container`, `events`, `logging`, `modules`, `configuration`) & `@clue/shared`.
- `backend/src/core/*` -> `@clue/shared` ONLY (core never imports `codex/`).
- `frontend/` -> `@clue/shared` ONLY (frontend never imports `backend/` or Codex wire schemas).

---

## 5. Deliverable 4 — User Message to Codex Execution Sequence

```text
User / Frontend         CLUE API / Auth        CodexOrchestrator       Thread/TurnCoord       JsonRpcClient         codex app-server
      |                        |                       |                       |                    |                       |
      |-- submitMessage ------>|                       |                       |                    |                       |
      |   (sessionId, text)    |-- verifyUserAcl() --->|                       |                    |                       |
      |                        |   (userId owns sess)  |                       |                    |                       |
      |                        |                       |-- ensureThread() ---->|                    |                       |
      |                        |                       |                       |-- get/start/resume |                       |
      |                        |                       |                       |   (if new:         |                       |
      |                        |                       |                       |    thread/start) ->|-- JSONL request ----->|
      |                        |                       |                       |                    |<-- {thread.id,      |
      |                        |                       |                       |                    |     sessionId}     |
      |                        |                       |                       |<- bind codex IDs --|                       |
      |                        |                       |-- startTurn() ------->|                    |                       |
      |                        |                       |   (apply CLUE         |-- turn/start ----->|-- JSONL request ----->|
      |                        |                       |    approvalPolicy &   |   {threadId,input, |   (enters agent loop) |
      |                        |                       |    sandboxPolicy)     |    approvalPolicy, |                       |
      |                        |                       |                       |    sandboxPolicy}  |                       |
      |                        |                       |                       |<-- { turn.id } ----|<-- JSONL response ----|
      |<-- Ack (turnId, corrId)|<-- return turnId -----|<-- return turnId -----|                    |                       |
```

**Key Invariants:**
1. Frontend supplies `clueSessionId` and `input`; **CLUE backend** verifies workspace ACLs and injects `userId`, `cwd`, `approvalPolicy`, and `sandboxPolicy` from server-side security policy.
2. If no `codex app-server` process is running for that user, `ProcessPool` spawns one with an isolated `CODEX_HOME`, controlled env, and MCP registration, completing `initialize` -> `initialized` before `thread/start` or `thread/resume`.
3. If `codex app-server` is unavailable or fails handshake, `CodexOrchestrator` fails fast with `ClueError` (never falls back to another LLM).

---

## 6. Deliverable 5 — Codex Event to Frontend Sequence (Including Approvals)

### 6.1 Streaming Notifications Flow
```text
codex app-server       JsonRpcClient        EventMapper         Turn/ApprovalCoord      CLUE EventBus        Gateway -> Frontend
      |                      |                   |                      |                     |                       |
      |-- turn/started ----->|-- validate ------>|-- map to ---------->|-- update turn ----->|-- publish ----------->| SSE/WS push
      |-- item/started ----->|   wire schema     |   AgentStreamEvent   |   state            |   (codex.turn.*)      | (delta/item)
      |-- item/agentMessage/ |                   |                      |                     |                       |
      |   delta ------------>|------------------>|--------------------->|-------------------->|---------------------->| Live text chunk
      |-- item/completed --->|------------------>|--------------------->|-- persist item ---->|---------------------->| Authoritative item
      |-- turn/completed --->|------------------>|--------------------->|-- mark terminal --->|---------------------->| Turn completed
      |   (completed /       |                   |                      |   (idle/failed/     |                       |
      |    interrupted /     |                   |                      |    interrupted)     |                       |
      |    failed)           |                   |                      |                     |                       |
```

### 6.2 Bidirectional Approval Request & Response Flow
```text
codex app-server       JsonRpcClient        ApprovalCoordinator      CLUE EventBus / UI      User / Frontend
      |                      |                      |                        |                      |
      |-- JSON-RPC Request ->|-- detect id+method ->|                        |                      |
      |   (id: 42,           |   (server request)   |-- bind approvalId ---->|                      |
      |    item/commandExec/ |                      |   to (userId, sessId,  |-- push approval ---->| Display command/diff
      |    requestApproval)  |                      |   rpcId: 42)           |   request            | + risk metadata
      |   [TURN PAUSED]      |                      |                        |                      |
      |                      |                      |                        |<-- submitApproval ---| User clicks Approve/Decline
      |                      |                      |<-- validate owner & ---|   (approvalId,       |
      |                      |                      |    policy rules        |    decision)         |
      |                      |<-- send RPC resp ----|                        |                      |
      |<-- JSON-RPC Resp ----|   {id:42, result:{   |                        |                      |
      |   (id: 42, decision) |    decision:...}}    |                        |                      |
      |-- resumes turn ----->|                      |                        |                      |
```

---

## 7. Deliverable 6 — Protocol Compatibility & Versioning Strategy

1. **Pinned Binary Dependency:** Phase 5 pins the exact `@openai/codex` version (`0.173.0`) in `backend/package.json` and runs `codex app-server generate-json-schema` in CI to detect protocol drift. Immediately after generation CI runs `codex:check-conformance`, which compares the handwritten contracts with the generated schemas and fails on any undeclared difference (`docs/CODEX_PROTOCOL_CONFORMANCE.md`).
2. **Startup Compatibility Gate (`compatibility.ts`):**
   - Before marking the Codex module `active`, probe binary presence and version (`codex --version`) or verify during first lazy/eager process start.
   - During `initialize`, explicitly send:
     - `clientInfo: { name: 'clue_backend', title: 'CLUE Platform', version: config.version }`
     - `capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: [...] }` (unless explicitly enabled via validated config).
     - The capabilities object is closed by `codexHandshakeCapabilitiesSchema`: `requiredHumanApproval`, `explicitGatewayOauth`, `mcpServerOpenaiFormElicitation`, and `extensions` are never advertised, so the pinned server must never route `humanCommand` approvals to CLUE (`isCodexCommandApprovalKindSupported`, `validateCodexCommandApprovalDecision`).
   - Inspect server `initialize` response (`userAgent`, capabilities) and log sanitized compatibility metadata.
3. **Wire Normalization:** JSON-RPC parser tolerates missing `"jsonrpc": "2.0"` on incoming JSONL frames (standard in `codex app-server`) while emitting compliant JSON-RPC objects.
4. **Unknown Event / Field Tolerance:** Unknown notification methods or additive members on incoming messages are logged at `debug` level and ignored rather than crashing the active turn stream, unless required core fields fail Zod validation. This mirrors the pinned server, whose envelope structs do not deny unknown fields; CLUE's envelope contracts preserve unknown members instead of rejecting them. The untagged variant order (`Request`, `Notification`, `Response`, `Error`) is protocol-significant and is enforced by the conformance check.

---

## 8. Deliverable 7 — Identity Mapping & Thread/Turn/Session Lifecycle

### 8.1 Explicit Identity Model (Strict 4-ID Separation)

CLUE's orchestration and persistence data model strictly distinguishes four separate identifiers and never treats any pair as interchangeable:

| Identifier | Owner | Codex Wire Source | Scope & Mutability |
| :--- | :--- | :--- | :--- |
| **CLUE Session ID** (`clueSessionId`) | CLUE Backend | None (CLUE-generated UUID/EntityId) | Durable application-level conversation container exposed to `@clue/shared` and `@clue/frontend`. Bound to `(ownerUserId, workspaceRoot)`. |
| **Codex Thread ID** (`codexThreadId`) | Codex App Server | `thread.id` | Backend-internal conversation thread identifier. **Changes on `thread/fork`** (forked child receives a distinct `thread.id`). Persisted for `thread/resume` and `thread/archive`. |
| **Codex Session ID** (`codexSessionId`) | Codex App Server | `thread.sessionId` | Backend-internal Codex runtime session/lineage identifier. Root threads typically carry `thread.sessionId === thread.id`; forked threads (`thread/fork`) retain/reference root session lineage while carrying a new `thread.id`. Treated as opaque and **never assumed equal to `codexThreadId` or `clueSessionId`**. |
| **Codex Turn ID** (`codexTurnId`) | Codex App Server | `turn.id` | Per-turn execution identifier within a single `codexThreadId`. Bound to individual turns, approval requests, and cost/usage metering records. |

### 8.2 Lifecycle State Mapping

CLUE separates **Application Session** (user-facing durable workspace conversation) from **Codex Thread** (Codex process state) and **Codex Turn** (active agent execution).

| CLUE Session State | Codex Thread State | Codex Turn State | Allowed Transitions & Triggers |
| :--- | :--- | :--- | :--- |
| `created` | `unattached` | `none` | User creates a CLUE session; no Codex thread spawned yet (lazy spawn on first message or explicit attach). |
| `active_idle` | `thread_ready` (`thread/start`, `thread/resume`, or `thread/fork` complete) | `none` / terminal (`completed`, `interrupted`, `failed`) | Ready to accept `turn/start`, `thread/fork`, or `thread/archive`. |
| `running` | `thread_ready` | `in_progress` (`turn/started`) | Streaming `item/*` events. Only `turn/interrupt` or approval responses permitted. |
| `awaiting_approval` | `thread_ready` | `paused_for_approval` | Server-originated `requestApproval` pending; transitions back to `running` when client responds, or `cancelled`/`interrupted` on timeout/cancel. |
| `cancelling` | `thread_ready` | `interrupt_requested` (`turn/interrupt` sent) | Transitions to `active_idle` once `turn/completed` (`status: "interrupted"`) arrives. |
| `suspended` | `detached` (process exited or idle-reaped) | `none` | Both `codexThreadId` and `codexSessionId` remain persisted in CLUE store; next turn spawns user's process and triggers `thread/resume`. |
| `archived` | `archived` (`thread/archive`) | `none` | Read-only in CLUE UI unless unarchived/resumed. |
| `error` | `faulted` (process crash / unrecoverable RPC error) | `failed` | Surfaced as `ClueError`; recovery requires spawning a fresh process and calling `thread/resume` if thread was persisted. |

---

## 9. Deliverable 8 — Isolation, Credentials, MCP Tools & Security Architecture

### 9.1 Process & Tenant Isolation (One Process + Isolated `CODEX_HOME` per User)

1. **Per-User Process & State Binding:**
   - For the initial implementation, `ProcessPool` enforces **at most one active `codex app-server` child process and one isolated `CODEX_HOME` directory per CLUE user** (e.g., `<clueStateDir>/codex-homes/<userId>`).
   - **Never Share `CODEX_HOME` or `auth.json`:** Each user's `$CODEX_HOME` holds exclusively that user's `config.toml`, `session_index.jsonl`, rollout logs, and any runtime state; `auth.json` and `CODEX_HOME` paths are never shared across users.
2. **Workspace Authorization Separate from Process Ownership:**
   - A user owning a running `codex app-server` process does **not** automatically gain filesystem or tool access to any workspace.
   - Before every `thread/start`, `thread/resume`, `thread/fork`, `turn/start`, and MCP tool invocation, CLUE checks `ExecutionPrincipal { userId, roles }` against session ownership (`session.ownerUserId === principal.userId`), workspace ACL authorization, and canonicalized path containment within the session's authorized `workspaceRoot`.
3. **Isolation Scope & Production Hardening Requirements:**
   - **Application-State Isolation Only:** Separate `CODEX_HOME` directories and Node-spawned child processes provide **application-state isolation**, **NOT a complete operating-system security boundary**. On a shared host OS user account, a kernel escape, sandbox bypass, or rogue child process could potentially probe sibling host files or local sockets.
   - **Required Production Execution Isolation:** Multi-tenant production deployments of CLUE must layer strong OS/hypervisor isolation around each per-user `codex app-server` execution environment:
     - Dedicated unprivileged OS UID/GID per tenant or ephemeral worker container/microVM (e.g., Docker with rootless/userns, gVisor, Kata, or Firecracker).
     - Strict filesystem/mount namespaces exposing **only** the user's `$CODEX_HOME` and authorized workspace mount (read-only or workspace-write).
     - Network egress filtering (allowing only OpenAI API endpoints and authorized CLUE MCP loopback/internal socket; blocking cloud metadata endpoints `169.254.169.254` and arbitrary LAN traffic).
     - Linux `cgroups` / ulimits enforcing CPU quota, memory ceiling, open file descriptors, and PID caps, plus seccomp/AppArmor profiles.
4. **Process Limits, Idle Cleanup & Resource Accounting (Implementation Requirements):**
   - **Process & Concurrency Limits:** `ProcessPool` must enforce configurable `maxGlobalProcesses`, `maxProcessesPerUser = 1`, `maxConcurrentTurnsPerUser`, and `maxThreadsPerProcess` limits, rejecting excess requests deterministically with `ClueError(RESOURCE_EXHAUSTED / SERVICE_UNAVAILABLE)`.
   - **Idle Cleanup Reaper:** Inactive per-user `codex app-server` processes with zero running turns or pending approvals beyond `processIdleTtlMs` are gracefully shut down (`SIGTERM` -> `SIGKILL`). Active sessions transition cleanly to `suspended` while preserving `(clueSessionId, codexThreadId, codexSessionId)` in CLUE persistence for transparent `thread/resume`.
   - **Resource Accounting:** CLUE tracks per-user runtime metrics across each process and turn: RSS memory, CPU utilization, active/queued turn counts, wall-clock turn duration, and reported model token consumption.

### 9.2 Credential Model & Cost Attribution

1. **Platform-Managed OpenAI API Credentials (Initial Implementation):**
   - CLUE operates with **platform-managed OpenAI API credentials** stored exclusively in backend-controlled configuration/secret injection (`CodexConfig`).
   - Credentials are injected into each `codex app-server` child process solely through an explicit, minimal environment variable allowlist (`env` scrubbing unrelated host environment variables).
   - **Zero Client Exposure & Zero Logging:** Credentials never appear in `@clue/shared` contracts, `@clue/frontend` payloads, `config.toml` files, `ClueError` messages, or `ILogger` outputs (logger redaction must scrub API keys and bearer tokens).
   - Avoid calling `account/login/start` with `apiKey` unless verified against the pinned Phase 5 binary that no shared or cross-user `$CODEX_HOME/auth.json` side effect occurs; keep each user's isolated `$CODEX_HOME` free of pre-seeded credentials from other tenants.
2. **Per-User Usage & Cost Attribution:**
   - Because platform credentials are shared across users at the billing account level, CLUE **must** attribute every metered execution event to an authenticated user.
   - `TurnCoordinator` records usage events keyed by `(userId, clueSessionId, codexThreadId, codexSessionId, codexTurnId, model, inputTokens, outputTokens, cachedTokens, durationMs, status)` and enforces configurable per-user rate limits and budget/quota caps prior to `turn/start`.
3. **Future Option — Individual ChatGPT OAuth (Deferred):**
   - Supporting user-supplied ChatGPT OAuth (`chatgpt` / `chatgptAuthTokens`) is explicitly **deferred beyond initial Phase 5**. Enabling it later requires separate security, token-refresh, revocation, and compliance review to verify isolated `auth.json` protection, tenant-safe `account/login/start` flows, and clear billing boundaries.

### 9.3 Custom CLUE Tools via Standard MCP Registration (`experimentalApi: false`)

1. **Architecture Decision:**
   - CLUE exposes custom CLUE-native tools (e.g., workspace/platform integrations, CLUE datastore queries, controlled external actions) to Codex exclusively via **standard MCP server registration (`[mcp_servers.<name>]`)**, which Codex invokes through the stable `mcpToolCall` item lifecycle.
   - Experimental dynamic client tools (`item/tool/call`) and `capabilities.experimentalApi: true` remain **disabled (`false`)**.
2. **Scoped Configuration Generation (`config/mcp-registration.ts`):**
   - When preparing a user's isolated `$CODEX_HOME`, CLUE generates `$CODEX_HOME/config.toml` declaring `[mcp_servers.clue_tools]`:
     - **Primary Transport (Streamable HTTP):** Registers `url` pointing to CLUE's internal MCP endpoint and `bearer_token_env_var = "CLUE_MCP_TOKEN"` (or `env_http_headers`), injecting a **short-lived, per-user/per-process scoped bearer token** into the controlled child process environment. Literal secrets are **never** written into `config.toml`.
     - **Optional Local `stdio` Transport:** If an MCP adapter runs as a subprocess, declare `command`/`args` and pass only scoped env keys via `env_vars`, never leaking host credentials or cross-user state.
3. **MCP Authentication & Authorization Boundary:**
   - Every incoming MCP request must present a valid scoped credential (`CLUE_MCP_TOKEN`) bound by CLUE backend to `{ userId, processInstanceId, allowedWorkspaceRoots, allowedToolScopes, expiresAt }`. Unauthenticated, expired, or invalid tokens fail closed immediately.
   - Because `codex app-server` runs one process per user, a user may open multiple sessions across different authorized workspaces; therefore the MCP tool payload / context **and** server-side session lookup must verify that the target `clueSessionId` / `workspaceRoot` belongs to the authenticated `userId` and is permitted by CLUE ACLs.
4. **Preventing Policy Bypass via MCP Tools:**
   - CLUE treats every MCP tool call from Codex as **untrusted agent intent**, never as a privileged system call.
   - The CLUE MCP server independently enforces:
     - **Principal & Workspace ACLs:** Canonical path validation within the authorized workspace; rejection of symlink escapes or unauthorized cross-workspace paths.
     - **Tool-Level Security & Rate Limits:** Allowlisted tool capabilities per user role/tier; sensitive mutations require explicit CLUE approval or policy clearance regardless of Codex sandbox settings.
     - **Full Auditability:** Every MCP call is logged with `(userId, clueSessionId, codexThreadId, codexTurnId, toolName, decision)` via CLUE's structured `ILogger` and `EventBus` (with arguments/secrets redacted).

### 9.4 Approval Ownership & Workspace Sandbox Policies

1. **User-to-Session Ownership:**
   - All orchestration operations (`sendMessage`, `interruptTurn`, `resumeSession`, `forkSession`, `submitApproval`) require an authenticated `ExecutionPrincipal { userId, roles }` and verify `session.ownerUserId === principal.userId`.
   - `thread/list` from Codex is never exposed unfiltered; CLUE queries its own user-scoped session store.
2. **Approval Request Ownership & Anti-Spoofing:**
   - Each server-originated approval request creates an ephemeral record:
     `{ approvalId (UUID), userId, clueSessionId, codexThreadId, codexSessionId, codexTurnId, rpcProcessId, jsonRpcId, kind, expiresAt }`.
   - `submitApproval(principal, approvalId, decision)` verifies `record.userId === principal.userId` and that the approval has not expired or already been resolved.
   - **Policy Ceiling:** CLUE backend validates allowed decisions (e.g., stripping or denying `acceptForSession` if CLUE policy requires per-action approval).
3. **Workspace & Sandbox Boundaries:**
   - CLUE enforces canonical path validation on `cwd` (must reside inside the user's authorized workspace root; no path traversal).
   - `sandboxPolicy` (`read-only` or `workspace-write`) and `approvalPolicy` (`on-request` / `untrusted`) are computed exclusively by CLUE backend policy—never blindly accepted from frontend payloads.

---

## 10. Deliverable 9 — Failure & Recovery Strategy

| Failure Scenario | Detection Mechanism | Owner | Recovery & Cleanup Action |
| :--- | :--- | :--- | :--- |
| **Codex binary missing / startup failure** | `spawn` `error` event or non-zero immediate exit | `ProcessManager` + `ErrorTranslator` | Fail module start or fail request immediately with `ClueError(INITIALIZATION_FAILED / INTERNAL_ERROR)`. **No fallback engine.** |
| **Handshake (`initialize`) timeout or rejection** | Handshake timer / JSON-RPC error | `Handshake` + `ProcessManager` | Terminate child process cleanly (`SIGTERM` -> `SIGKILL`), translate to `ClueError`. |
| **Invalid JSONL / malformed wire message** | JSON parse catch or Zod validation failure | `StdioJsonlTransport` / `WireSchemas` | Log redacted diagnostic warning, fail correlated pending request (if `id` matches) or emit `codex.protocol.warning`. Do not crash unrelated sessions. |
| **JSON-RPC `-32001` (Server overloaded)** | Error code `-32001` in response | `JsonRpcClient` | Verified in the pinned source: the server emits `-32001` with `data: null` when it rejects a request before it reaches a handler (for example a full inbound request queue) and defines no retry, backoff, or idempotency metadata. Phase 5 records the code only (`CODEX_JSON_RPC_ERROR_CODES.overloaded`). Phase 7 may add bounded exponential backoff with jitter ONLY for safe/pre-execution requests (e.g., `model/list`, `thread/read`). **Do NOT blindly retry `turn/start`** if execution status is uncertain—surface `ClueError(TIMEOUT / SERVICE_UNAVAILABLE)` so user avoids duplicate turns. |
| **Request timeout** | Per-request timeout timer in `JsonRpcClient` | `JsonRpcClient` | Reject pending promise with `ClueError(TIMEOUT)` and remove correlation entry. For `turn/start`, issue `turn/interrupt` best-effort if `codexTurnId` was known, else mark session uncertain and force `thread/resume` check. |
| **Unexpected process exit / crash mid-turn** | `child.on('exit')` | `ProcessManager` + `TurnCoordinator` | Fail all pending RPC calls and active turns on that process with `ClueError`, reject pending approvals, emit `codex.session.disconnected`, mark session `suspended`/`error`. Next turn spawns fresh process and attempts `thread/resume`. |
| **Process idle TTL eviction or quota exceeded** | `ProcessPool` idle reaper / admission check | `ProcessPool` | Idle processes with no active turns transition sessions cleanly to `suspended` (`codexThreadId` + `codexSessionId` preserved); quota exceedance returns `ClueError(RESOURCE_EXHAUSTED)`. |
| **MCP auth failure or policy violation** | Invalid/expired `CLUE_MCP_TOKEN` or ACL check | CLUE MCP Server | Reject MCP tool call with authorization error, emit security audit log, never execute tool action; Codex receives structured tool error inside turn. |
| **Turn cancellation (`turn/interrupt`)** | User cancel action | `TurnCoordinator` | Send `turn/interrupt`, transition session to `cancelling`; settle cleanly when `turn/completed` (`status: "interrupted"`) arrives (or timeout force-reset). |
| **Duplicate or late events** | Sequence / terminal-turn tracking in `TurnCoordinator` | `TurnCoordinator` | Ignore/log at `debug` any `item/*` deltas arriving after `turn/completed` for a closed `codexTurnId`. |
| **Backend graceful shutdown** | `ModuleManager.stop()` -> `CodexModule.deactivate/dispose` | `CodexModule` + `ProcessPool` | Attempt `turn/interrupt` on active turns, close `stdin`, wait drain timeout, send `SIGTERM` then `SIGKILL` to all supervised processes before DI container disposes. |
| **Application restart** | Startup recovery | CLUE Session Persistence + `ThreadCoordinator` | Active in-memory turns from prior process are marked `interrupted`/`failed`; durable `(codexThreadId, codexSessionId)` remain stored so user can resume conversation via `thread/resume`. |

---

## 11. Deliverable 10 — Proposed Public Contracts & Schemas

### 11.1 Audit of Existing Phase 3 `backend/src/api/index.ts`
Inspection of `clue/backend/src/api/index.ts` shows an initial draft (`CodexAgentContract`) that predated Phase 4 protocol research. Phase 5 must reconcile four concrete incompatibilities identified during Phase 4:
1. `AgentExecutionRequest` lacks `userId` ownership context and `turnId` separation (conflates session creation with thread/turn execution).
2. `submitToolApproval(approvalId, approved: boolean)` uses a boolean instead of Codex's richer `ApprovalDecision` (`accept`, `acceptForSession`, `decline`, `cancel`) and omits `userId` verification.
3. `cancelSession` conflates interrupting an active turn (`turn/interrupt`) with archiving/closing a session (`thread/archive`).
4. `AgentExecutionEvent['type']` omits turn lifecycle boundaries (`turn_started`, `turn_completed`), reasoning deltas, command output deltas, file diff deltas, and structured approval request payloads.

*(Per Phase 4 restrictions, `backend/src/api/index.ts` is left untouched in Phase 4 and will be updated cleanly in Phase 5 Step 1.)*

### 11.2 Contracts Placed in `@clue/shared` (Cross-Platform: Frontend + Backend)
These contracts contain **zero** Codex process, `stdio`, or JSON-RPC implementation details and are safe for `@clue/frontend` and `@clue/backend`:

```typescript
// Proposed additions for @clue/shared (Phase 5)
// Path: clue/shared/src/contracts/agent.ts & clue/shared/src/schemas/agent.schema.ts

export type AgentSessionStatus =
  | 'created'
  | 'idle'
  | 'running'
  | 'awaiting_approval'
  | 'cancelling'
  | 'suspended'
  | 'archived'
  | 'failed';

export type ApprovalDecision = 'accept' | 'accept_for_session' | 'decline' | 'cancel';

export type AgentStreamEventType =
  | 'session.state_changed'
  | 'turn.started'
  | 'turn.completed'
  | 'item.started'
  | 'item.delta'
  | 'item.completed'
  | 'approval.requested'
  | 'approval.resolved'
  | 'error';

export type AgentItemKind =
  | 'user_message'
  | 'agent_message'
  | 'reasoning'
  | 'plan'
  | 'command_execution'
  | 'file_change'
  | 'mcp_tool_call'
  | 'web_search';

export interface AgentSessionSummary {
  readonly sessionId: EntityId;
  readonly title?: string | undefined;
  readonly status: AgentSessionStatus;
  readonly createdAt: Timestamp;
  readonly updatedAt: Timestamp;
}

export interface SubmitTurnRequest {
  readonly sessionId: EntityId;
  readonly prompt: string;
  readonly correlationId?: CorrelationId | undefined;
}

export interface InterruptTurnRequest {
  readonly sessionId: EntityId;
  readonly turnId: EntityId;
  readonly reason?: string | undefined;
}

export interface SubmitApprovalDecisionRequest {
  readonly sessionId: EntityId;
  readonly approvalId: UUID;
  readonly decision: ApprovalDecision;
}

export interface AgentApprovalPrompt {
  readonly approvalId: UUID;
  readonly sessionId: EntityId;
  readonly turnId: EntityId;
  readonly itemId: string;
  readonly kind: 'command_execution' | 'file_change' | 'user_input';
  readonly summary: string;
  readonly command?: string | undefined;
  readonly filePaths?: ReadonlyArray<string> | undefined;
  readonly allowedDecisions: ReadonlyArray<ApprovalDecision>;
  readonly expiresAt: Timestamp;
}

export interface AgentDomainEventPayload {
  readonly sessionId: EntityId;
  readonly turnId?: EntityId | undefined;
  readonly itemId?: string | undefined;
  readonly itemKind?: AgentItemKind | undefined;
  readonly eventType: AgentStreamEventType;
  readonly deltaText?: string | undefined;
  readonly data?: Record<string, unknown> | undefined;
}
```
Corresponding Zod schemas (`submitTurnRequestSchema`, `interruptTurnRequestSchema`, `submitApprovalDecisionRequestSchema`, `agentDomainEventPayloadSchema`) belong in `clue/shared/src/schemas/agent.schema.ts`.

### 11.3 Contracts Remaining Backend-Internal (`@clue/backend`)
These must **never** leak into `@clue/shared` or `@clue/frontend`:

```typescript
// Backend-internal session/identity record (`@clue/backend` persistence & ThreadCoordinator)
export interface CodexSessionRecord {
  readonly clueSessionId: EntityId;
  readonly ownerUserId: EntityId;
  readonly workspaceRoot: string;
  readonly codexThreadId?: string | undefined;   // Codex `thread.id` (changes on thread/fork)
  readonly codexSessionId?: string | undefined;  // Codex `thread.sessionId` (root lineage ID)
  readonly parentClueSessionId?: EntityId | undefined;
  readonly activeCodexTurnId?: string | undefined; // Codex `turn.id`
  readonly lastCodexTurnId?: string | undefined;
  readonly status: AgentSessionStatus;
  readonly createdAt: Timestamp;
  readonly updatedAt: Timestamp;
}

export interface CodexUsageAttributionRecord {
  readonly userId: EntityId;
  readonly clueSessionId: EntityId;
  readonly codexThreadId: string;
  readonly codexSessionId: string;
  readonly codexTurnId: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number | undefined;
  readonly durationMs: number;
  readonly recordedAt: Timestamp;
}
```

- `CodexOrchestratorPort` (accepts `ExecutionPrincipal` with `userId`, `workspaceRoot`, computed `SandboxPolicy` and `ApprovalPolicy`).
- `CodexSessionStorePort` (persists `CodexSessionRecord` with separated `clueSessionId`, `codexThreadId`, `codexSessionId`, and `activeCodexTurnId`—frontend never sees raw Codex thread/session IDs or `CODEX_HOME` paths).
- `CodexUsageMeteringPort` (records `CodexUsageAttributionRecord` and checks per-user quotas).
- `CodexTransport` / `JsonRpcClient` / `WireSchemas` (raw JSON-RPC `id`, `thread/start`, `turn/start`, `item/commandExecution/requestApproval`, `-32001` error codes).
- `ProcessManager` / `ProcessPool` (`ChildProcess` handles, PID, `SIGTERM`/`SIGKILL` timeouts, per-user `CODEX_HOME` paths, scoped MCP bearer tokens, idle reaper, resource accounting).

---

## 12. Deliverable 12 — Codex Subsystem Build Sequence (Mapped to Master Roadmap Phases 5–12)

> See `./MASTER_ROADMAP.md` for full cross-platform sequencing: Step 1 aligns with **Phase 5**, provider compatibility gates align with **Phase 6**, runtime steps (Steps 2–6) execute in **Phase 7**, and authenticated MCP tool exposure integrates in **Phase 12**.

Each step is independently buildable and unit-testable (mocking `CodexTransport` / fake child streams before integrating the real `codex` binary):

1. **Step 1 — Pinned Binary Verification, Shared Contracts & Backend Port Reconciliation**
   - Pin `@openai/codex` version, run `codex app-server generate-json-schema` and the `codex:check-conformance` gate, and verify exact `OPENAI_API_KEY` / `CODEX_API_KEY` / `$CODEX_HOME/auth.json` precedence and `thread/fork` (`thread.id` vs `thread.sessionId`) payload structure on the pinned binary.
   - Add `shared/src/contracts/agent.ts` and `shared/src/schemas/agent.schema.ts` (containing only `clueSessionId` / `turnId`, zero Codex internal IDs).
   - Reconcile `backend/src/api/index.ts` with `CodexOrchestratorPort`, `ExecutionPrincipal`, and `ApprovalDecision`.
   - *Test:* Zod schema validation tests in `clue/tests/`.
2. **Step 2 — Transport & JSON-RPC Client (`transport/` & `protocol/`)**
   - Implement `CodexTransport`, `StdioJsonlTransport`, `JsonRpcClient` (monotonic IDs, bidirectional request vs. notification routing, timeouts, `-32001` handling), and `HandshakeStateMachine` (`experimentalApi: false`).
   - *Test:* Unit tests using in-memory `PassThrough` streams simulating JSONL wire traffic (including missing `"jsonrpc": "2.0"`, malformed JSON lines, server-originated requests, and timeouts).
3. **Step 3 — Wire Schemas, Event Mapper & Error Translator (`mapping/`)**
   - Generate/pin Zod wire schemas for `initialize`, `thread/*`, `turn/*`, `item/*` (including `mcpToolCall`), and approval requests.
   - Implement pure `EventMapper` and `ErrorTranslator`.
   - *Test:* Pure unit tests mapping every Codex notification/error to `EventEnvelope` and `ClueError`.
4. **Step 4 — Process Supervision, Per-User Pool & MCP Config Registration (`process/` & `config/`)**
   - Implement `ProcessManager` (isolated per-user `CODEX_HOME`, controlled env allowlist with platform API key + scoped `CLUE_MCP_TOKEN`, `stderr` redaction, graceful `SIGTERM` -> `SIGKILL`), `McpRegistrationGenerator` (`config.toml` with `bearer_token_env_var` / `env_http_headers`, zero secrets on disk), and `ProcessPool` (1 process per user, global/per-user limits, idle TTL reaper, resource accounting).
   - *Test:* Unit tests with a lightweight Node mock child script verifying isolation, limits, idle eviction, crash cleanup, and graceful shutdown.
5. **Step 5 — Session, Thread, Turn, Approval & MCP Policy Enforcement (`session/` & MCP Adapter)**
   - Implement `ThreadCoordinator` (4-ID mapping & `thread/fork` lineage tracking), `TurnCoordinator` (deduplication, late-event suppression, `turn/interrupt`, usage attribution), `ApprovalCoordinator` (ownership + policy validation), and authenticated CLUE MCP server endpoint enforcing ACLs and workspace boundaries.
   - *Test:* Integration tests verifying cross-user isolation, workspace ACL separation, approval spoofing rejection, `thread/fork` ID separation, MCP auth/policy rejection, turn interruption, and process-exit recovery via `thread/resume`.
6. **Step 6 — `CodexModule` & DI Host Integration (`codex-module.ts` & `codex-orchestrator.ts`)**
   - Wire `CodexModule` (`IClueModule`) into `ModuleManager`, `IContainer`, `IEventBus`, and `ShutdownManager`.
   - *Test:* Full lifecycle boot/shutdown tests proving Codex processes stop cleanly before container disposal, and explicit failure when Codex is unavailable.
