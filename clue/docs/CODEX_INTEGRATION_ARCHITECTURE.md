# CLUE Phase 4 — Codex App Server Integration Architecture

> **Scope:** Phase 4 Architecture & Contract Design (`clue/docs/CODEX_INTEGRATION_ARCHITECTURE.md`)  
> **Invariant:** OpenAI Codex (`codex app-server`) is CLUE's **exclusive** AI agent orchestration engine.  
> **Status:** Design Specification (No Codex runtime, transport, or endpoints implemented in Phase 4).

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
| **Experimental Features** | **Experimental (`experimentalApi: true`)** | `item/tool/call` (dynamic client tools), `item/tool/requestUserInput`, `mcpServerOpenaiFormElicitation`, `requestAttestation`, WebSocket remote transport (`--listen ws://...`) | Rejected by server unless `capabilities.experimentalApi: true` is sent in `initialize`. Subject to schema changes between CLI releases. |

---

## 2. Deliverable 1 — Proposed Codex Subsystem Directory Tree

Location: `clue/backend/src/services/orchestration/codex/`

```text
clue/backend/src/services/orchestration/codex/
├── index.ts                          # Controlled public subsystem exports + CODEX_MODULE_METADATA
├── codex-module.ts                   # IClueModule adapter integrating with ModuleManager & DI Container
├── codex-orchestrator.ts             # Public orchestration facade implementing CodexOrchestratorPort
├── config/
│   ├── codex-config.ts               # Codex-specific runtime configuration schema (binary path, timeouts, CODEX_HOME root)
│   └── compatibility.ts              # CLI version check, capability negotiation, experimentalApi gate
├── process/
│   ├── process-manager.ts            # Child process spawn/supervision, isolated CODEX_HOME, graceful SIGTERM->SIGKILL
│   └── process-pool.ts               # Per-user / per-tenant process isolation & lifecycle registry
├── transport/
│   ├── transport-contract.ts         # Internal transport abstraction (stdio primary, future WS adapter)
│   └── stdio-jsonl-transport.ts      # Line-delimited JSON framing over stdin/stdout + stderr log capture
├── protocol/
│   ├── json-rpc-client.ts            # Bidirectional JSON-RPC correlation, pending requests, timeout, -32001 backoff
│   ├── handshake.ts                  # Strict initialize -> initialized handshake state machine
│   └── wire-schemas.ts               # Zod schemas & TypeScript types aligned with `codex app-server generate-ts`
├── session/
│   ├── thread-coordinator.ts         # Maps CLUE SessionId + UserId <-> Codex ThreadId (start/resume/fork/archive)
│   ├── turn-coordinator.ts           # Tracks active turns per thread, turn/start, turn/interrupt, terminal states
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
| `config/codex-config.ts` | Validates Codex binary path, default sandbox policy (`workspace-write` / `read-only`), default approval policy (`on-request`), `CODEX_HOME` base root, and request timeouts. Never holds raw user secrets in logs. |
| `config/compatibility.ts` | Validates installed `codex --version` against minimum supported version, builds `initialize.params.capabilities` (`experimentalApi: false` by default, `optOutNotificationMethods`), and verifies server handshake response. |
| `process/process-manager.ts` | Supervises a single `codex app-server` child process with isolated `CODEX_HOME`, `cwd`, and environment scrubbing. Handles graceful shutdown (`SIGTERM` + drain timeout -> `SIGKILL`) and emits exit diagnostics. |
| `process/process-pool.ts` | Enforces tenant/user isolation by binding each `UserId` (or `UserId + WorkspaceId`) to an isolated `ProcessManager` instance. Prevents cross-user process/credential sharing. |
| `transport/stdio-jsonl-transport.ts` | Reads/writes newline-delimited JSON objects on `stdin`/`stdout` with backpressure handling and structured capture of `stderr` via CLUE `ILogger`. |
| `protocol/json-rpc-client.ts` | Manages monotonic JSON-RPC request IDs, correlates responses, distinguishes server-originated requests (has `id` + `method`) from notifications (`method` only), enforces request timeouts, and handles `-32001` overload backoff for idempotent/safe operations. |
| `protocol/handshake.ts` | Enforces `uninitialized -> initializing -> ready -> closed` protocol state per process; guarantees no `thread/*` or `turn/*` message is sent before `initialize` + `initialized` complete. |
| `session/thread-coordinator.ts` | Owns the authoritative mapping `{ clueSessionId, userId, workspacePath, codexThreadId }`. Executes `thread/start`, `thread/resume`, `thread/fork`, `thread/archive` on behalf of verified owners. |
| `session/turn-coordinator.ts` | Tracks active `turnId` per `threadId`, enforces single active turn or explicit queueing rules per thread, invokes `turn/start` and `turn/interrupt`, and deduplicates late/duplicate notifications. |
| `session/approval-coordinator.ts` | Registers pending server-originated requests (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`), assigns a CLUE `approvalId` bound to `(userId, sessionId, jsonRpcId)`, enforces CLUE security policy (e.g., disallowing `acceptForSession` if disallowed by policy), and sends the JSON-RPC response back to Codex. |
| `mapping/event-mapper.ts` | Pure mapper converting validated Codex notifications (`thread/started`, `turn/started`, `item/started`, `item/*/delta`, `item/completed`, `turn/completed`) into `EventEnvelope<CodexDomainEvent>` for CLUE's `EventBus`. |
| `mapping/error-translator.ts` | Translates process failures, handshake rejections, invalid JSONL frames, and JSON-RPC error codes (`-32001`, `-32600`..`-32603`) into sanitized `ClueError` instances (`@clue/shared`). |

### 3.2 Platform Ownership Boundaries

| Domain | Owner | Explicit Rules |
| :--- | :--- | :--- |
| Reasoning, planning, prompt/context assembly, tool selection & execution loop | **Codex App Server** | CLUE never constructs a parallel reasoning loop or tool planner. |
| Turn execution & item lifecycle (`item/started`, deltas, `item/completed`) | **Codex App Server** | `item/completed` and `turn/completed` from Codex are authoritative for agent state. |
| User identity, authentication, session ACLs & thread ownership | **CLUE Backend** | Codex has no multi-user SaaS identity model; CLUE enforces `userId` ACLs before any RPC call. |
| Sandbox policy & approval policy selection | **CLUE Backend** | Frontend cannot specify arbitrary `danger-full-access` or `never` approval policies; CLUE backend computes allowed `sandboxPolicy` & `approvalPolicy`. |
| Approval presentation, timeout, & decision routing | **CLUE Backend** | Codex pauses on server-originated request; CLUE routes prompt to owning user and enforces policy limits before responding. |
| Durable session index, audit logs, & UI history projections | **CLUE Backend** | CLUE persists `(userId, clueSessionId, codexThreadId, status)` and mapped event summaries so recovery survives restarts. |
| Cross-platform contracts, schemas, & sanitized errors | **CLUE Shared (`@clue/shared`)** | Zero runtime/process/Codex-wire-format details; contains only platform-neutral contracts & Zod schemas. |

### 3.3 Responsibilities Requiring Further Research Before Phase 5 Implementation
1. **Dynamic Tool Injection (`item/tool/call`) Stability:** Custom CLUE-provided tools executed inside a Codex turn currently reside behind `experimentalApi: true`. Further verification against the pinned Phase 5 `@openai/codex` release is required before deciding whether CLUE tools expose via MCP servers (stable `mcpToolCall`) vs. `item/tool/call`. *Recommendation:* Prefer standard MCP server configuration in Codex config over unstable experimental dynamic tool RPCs where possible.
2. **Thread History Pagination & Large Diff Payloads:** Exact byte limits and pagination cursors of `thread/read` and `thread/list` must be validated via `codex app-server generate-json-schema` against the exact pinned binary in Phase 5.
3. **Interactive `item/tool/requestUserInput` Schema:** Payload fields and timeout (`autoResolutionMs`) behavior should be verified against the pinned binary schema before enabling UI elicitation forms.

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
|  |          StdioJsonlTransport & ProcessPool --------+              |  |
|  +--------------------+-------------------------------+--------------+  |
|                       |                               |                 |
|                       v                               v                 |
|               [ CLUE EventBus ]               [ CLUE Logger / Store ]   |
+-----------------------+-------------------------------------------------+
                        |
                        | Bidirectional JSONL over stdio (Isolated CODEX_HOME)
                        v
+-------------------------------------------------------------------------+
|                  Child Process: `codex app-server`                      |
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
      |                        |                       |                       |                    |<-- { thread.id } -----|
      |                        |                       |                       |<- bind threadId ---|                       |
      |                        |                       |-- startTurn() ------->|                    |                       |
      |                        |                       |   (apply CLUE         |-- turn/start ----->|-- JSONL request ----->|
      |                        |                       |    approvalPolicy &   |   {threadId,input, |   (enters agent loop) |
      |                        |                       |    sandboxPolicy)     |    approvalPolicy, |                       |
      |                        |                       |                       |    sandboxPolicy}  |                       |
      |                        |                       |                       |<-- { turn.id } ----|<-- JSONL response ----|
      |<-- Ack (turnId, corrId)|<-- return turnId -----|<-- return turnId -----|                    |                       |
```

**Key Invariants:**
1. Frontend supplies `sessionId` and `input`; **CLUE backend** injects `userId`, `cwd`, `approvalPolicy`, and `sandboxPolicy` from server-side security policy.
2. If no `codex app-server` process is running for that user/workspace, `ProcessPool` spawns and completes `initialize` -> `initialized` before `thread/start` or `thread/resume`.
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

1. **Pinned Binary Dependency:** Phase 5 will pin an explicit `@openai/codex` version range in `backend/package.json` (or validated system binary contract) and run `codex app-server generate-json-schema` in CI to detect protocol drift.
2. **Startup Compatibility Gate (`compatibility.ts`):**
   - Before marking the Codex module `active`, probe binary presence and version (`codex --version`) or verify during first lazy/eager process start.
   - During `initialize`, explicitly send:
     - `clientInfo: { name: 'clue_backend', title: 'CLUE Platform', version: config.version }`
     - `capabilities: { experimentalApi: false, optOutNotificationMethods: [...] }` (unless explicitly enabled via validated config).
   - Inspect server `initialize` response (`userAgent`, capabilities) and log sanitized compatibility metadata.
3. **Wire Normalization:** JSON-RPC parser tolerates missing `"jsonrpc": "2.0"` on incoming JSONL frames (standard in `codex app-server`) while emitting compliant JSON-RPC objects.
4. **Unknown Event / Field Tolerance:** Unknown notification methods or additive experimental fields on incoming messages are logged at `debug` level and ignored rather than crashing the active turn stream, unless required core fields fail Zod validation.

---

## 8. Deliverable 7 — Thread, Turn & Session Lifecycle Mapping

CLUE separates **Application Session** (user-facing durable workspace conversation) from **Codex Thread** (Codex process state) and **Codex Turn** (active agent execution).

| CLUE Session State | Codex Thread State | Codex Turn State | Allowed Transitions & Triggers |
| :--- | :--- | :--- | :--- |
| `created` | `unattached` | `none` | User creates a CLUE session; no Codex thread spawned yet (lazy spawn on first message or explicit attach). |
| `active_idle` | `thread_ready` (`thread/start` or `thread/resume` complete) | `none` / terminal (`completed`, `interrupted`, `failed`) | Ready to accept `turn/start`, `thread/fork`, or `thread/archive`. |
| `running` | `thread_ready` | `in_progress` (`turn/started`) | Streaming `item/*` events. Only `turn/interrupt` or approval responses permitted. |
| `awaiting_approval` | `thread_ready` | `paused_for_approval` | Server-originated `requestApproval` pending; transitions back to `running` when client responds, or `cancelled`/`interrupted` on timeout/cancel. |
| `cancelling` | `thread_ready` | `interrupt_requested` (`turn/interrupt` sent) | Transitions to `active_idle` once `turn/completed` (`status: "interrupted"`) arrives. |
| `suspended` | `detached` (process exited or idle-reaped) | `none` | Codex `threadId` persisted in CLUE store; next turn triggers `thread/resume`. |
| `archived` | `archived` (`thread/archive`) | `none` | Read-only in CLUE UI unless unarchived/resumed. |
| `error` | `faulted` (process crash / unrecoverable RPC error) | `failed` | Surfaced as `ClueError`; recovery requires spawning a fresh process and calling `thread/resume` if thread was persisted. |

---

## 9. Deliverable 8 — Approval & Security Integration Design

1. **User-to-Session Ownership:**
   - Every CLUE session record stores `(sessionId, ownerUserId, workspaceRoot, codexThreadId)`.
   - All orchestration operations (`sendMessage`, `interruptTurn`, `resumeSession`, `submitApproval`) require an authenticated `ExecutionPrincipal { userId, roles }` and verify `session.ownerUserId === principal.userId`.
2. **Thread Isolation Across Users:**
   - **Process-per-Tenant (`ProcessPool`):** Different users never share a `codex app-server` process or `CODEX_HOME` directory. Each user/tenant process is spawned with a dedicated `CODEX_HOME` path (e.g., `<clueStateDir>/codex-homes/<userId>`) so `$CODEX_HOME/session_index.jsonl`, thread JSONL logs, and `auth.json` cannot leak across users.
   - `thread/list` from Codex is never exposed unfiltered to users; CLUE queries its own user-scoped session store.
3. **Approval Request Ownership & Anti-Spoofing:**
   - Each server-originated approval request creates an ephemeral record:
     `{ approvalId (UUID), userId, sessionId, threadId, turnId, rpcProcessId, jsonRpcId, kind, expiresAt }`.
   - `submitApproval(principal, approvalId, decision)` verifies `record.userId === principal.userId` and that the approval has not expired or already been resolved.
   - **Policy Ceiling:** CLUE backend validates allowed decisions (e.g., stripping or denying `acceptForSession` if CLUE policy requires per-action approval).
4. **Workspace & Sandbox Boundaries:**
   - CLUE enforces canonical path validation on `cwd` (must reside inside the user's authorized workspace root; no path traversal).
   - `sandboxPolicy` (`read-only` or `workspace-write`) and `approvalPolicy` (`on-request` / `untrusted`) are computed exclusively by CLUE backend policy—never blindly accepted from frontend payloads.
5. **Credential & Secret Handling:**
   - Frontend clients never receive `OPENAI_API_KEY`, ChatGPT tokens, or raw Codex child-process handles.
   - Child process environment is explicitly constructed using an allowlist (scrubbing unrelated host secrets); `Logger` redacts any accidental secret keys.
   - Avoid calling `account/login/start` with `apiKey` against a shared `CODEX_HOME` (mitigating global `auth.json` overwrite behavior); inject credentials strictly into the isolated per-tenant `CODEX_HOME` / scoped env.

---

## 10. Deliverable 9 — Failure & Recovery Strategy

| Failure Scenario | Detection Mechanism | Owner | Recovery & Cleanup Action |
| :--- | :--- | :--- | :--- |
| **Codex binary missing / startup failure** | `spawn` `error` event or non-zero immediate exit | `ProcessManager` + `ErrorTranslator` | Fail module start or fail request immediately with `ClueError(INITIALIZATION_FAILED / INTERNAL_ERROR)`. **No fallback engine.** |
| **Handshake (`initialize`) timeout or rejection** | Handshake timer / JSON-RPC error | `Handshake` + `ProcessManager` | Terminate child process cleanly (`SIGTERM` -> `SIGKILL`), translate to `ClueError`. |
| **Invalid JSONL / malformed wire message** | JSON parse catch or Zod validation failure | `StdioJsonlTransport` / `WireSchemas` | Log redacted diagnostic warning, fail correlated pending request (if `id` matches) or emit `codex.protocol.warning`. Do not crash unrelated sessions. |
| **JSON-RPC `-32001` (Server overloaded)** | Error code `-32001` in response | `JsonRpcClient` | Bounded exponential backoff with jitter ONLY for safe/pre-execution requests (e.g., `model/list`, `thread/read`). **Do NOT blindly retry `turn/start`** if execution status is uncertain—surface `ClueError(TIMEOUT / SERVICE_UNAVAILABLE)` so user avoids duplicate turns. |
| **Request timeout** | Per-request timeout timer in `JsonRpcClient` | `JsonRpcClient` | Reject pending promise with `ClueError(TIMEOUT)` and remove correlation entry. For `turn/start`, issue `turn/interrupt` best-effort if turn ID was known, else mark session uncertain and force `thread/resume` check. |
| **Unexpected process exit / crash mid-turn** | `child.on('exit')` | `ProcessManager` + `TurnCoordinator` | Fail all pending RPC calls and active turns on that process with `ClueError`, reject pending approvals, emit `codex.session.disconnected`, mark session `suspended`/`error`. Next turn spawns fresh process and attempts `thread/resume`. |
| **Turn cancellation (`turn/interrupt`)** | User cancel action | `TurnCoordinator` | Send `turn/interrupt`, transition session to `cancelling`; settle cleanly when `turn/completed` (`status: "interrupted"`) arrives (or timeout force-reset). |
| **Duplicate or late events** | Sequence / terminal-turn tracking in `TurnCoordinator` | `TurnCoordinator` | Ignore/log at `debug` any `item/*` deltas arriving after `turn/completed` for a closed `turnId`. |
| **Backend graceful shutdown** | `ModuleManager.stop()` -> `CodexModule.deactivate/dispose` | `CodexModule` + `ProcessPool` | Attempt `turn/interrupt` on active turns, close `stdin`, wait drain timeout, send `SIGTERM` then `SIGKILL` to all supervised processes before DI container disposes. |
| **Application restart** | Startup recovery | CLUE Session Persistence + `ThreadCoordinator` | Active in-memory turns from prior process are marked `interrupted`/`failed`; durable `codexThreadId` remains stored so user can resume conversation via `thread/resume`. |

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
- `CodexOrchestratorPort` (accepts `ExecutionPrincipal` with `userId`, `workspaceRoot`, computed `SandboxPolicy` and `ApprovalPolicy`).
- `CodexSessionStorePort` (persists `codexThreadId` mapping—frontend never sees raw Codex thread IDs or `CODEX_HOME` paths).
- `CodexTransport` / `JsonRpcClient` / `WireSchemas` (raw JSON-RPC `id`, `thread/start`, `turn/start`, `item/commandExecution/requestApproval`, `-32001` error codes).
- `ProcessManager` / `ProcessPool` (`ChildProcess` handles, PID, `SIGTERM`/`SIGKILL` timeouts, `CODEX_HOME` isolation paths).

---

## 12. Deliverable 12 — Phase 5 Implementation Plan

Each step is independently buildable and unit-testable (mocking `CodexTransport` / fake child streams before integrating the real `codex` binary):

1. **Step 1 — Shared Agent Contracts & Backend Port Reconciliation**
   - Add `shared/src/contracts/agent.ts` and `shared/src/schemas/agent.schema.ts`.
   - Reconcile `backend/src/api/index.ts` with `CodexOrchestratorPort`, `ExecutionPrincipal`, and `ApprovalDecision`.
   - *Test:* Zod schema validation tests in `clue/tests/`.
2. **Step 2 — Transport & JSON-RPC Client (`transport/` & `protocol/`)**
   - Implement `CodexTransport`, `StdioJsonlTransport`, `JsonRpcClient` (monotonic IDs, bidirectional request vs. notification routing, timeouts, `-32001` handling), and `HandshakeStateMachine`.
   - *Test:* Unit tests using in-memory `PassThrough` streams simulating JSONL wire traffic (including missing `"jsonrpc": "2.0"`, malformed JSON lines, server-originated requests, and timeouts).
3. **Step 3 — Wire Schemas, Event Mapper & Error Translator (`mapping/`)**
   - Generate/pin Zod wire schemas for `initialize`, `thread/*`, `turn/*`, `item/*`, and approval requests.
   - Implement pure `EventMapper` and `ErrorTranslator`.
   - *Test:* Pure unit tests mapping every Codex notification/error to `EventEnvelope` and `ClueError`.
4. **Step 4 — Process Supervision & Multi-Tenant Pool (`process/`)**
   - Implement `ProcessManager` (isolated `CODEX_HOME`, env allowlist, `stderr` logging, graceful `SIGTERM` -> `SIGKILL` shutdown) and `ProcessPool` (per-user isolation).
   - *Test:* Unit tests with a lightweight Node mock child script verifying isolation, crash cleanup, and graceful shutdown.
5. **Step 5 — Session, Thread, Turn & Approval Coordinators (`session/`)**
   - Implement `ThreadCoordinator`, `TurnCoordinator` (deduplication, late-event suppression, `turn/interrupt`), and `ApprovalCoordinator` (ownership + policy validation).
   - *Test:* Integration tests verifying cross-user isolation rejection, approval spoofing rejection, turn interruption, and process-exit recovery via `thread/resume`.
6. **Step 6 — `CodexModule` & DI Host Integration (`codex-module.ts` & `codex-orchestrator.ts`)**
   - Wire `CodexModule` (`IClueModule`) into `ModuleManager`, `IContainer`, `IEventBus`, and `ShutdownManager`.
   - *Test:* Full lifecycle boot/shutdown tests proving Codex processes stop cleanly before container disposal, and explicit failure when Codex is unavailable.
