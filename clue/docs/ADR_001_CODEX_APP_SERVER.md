# ADR-001: Exclusive Codex Orchestration via `codex app-server` (`stdio` JSON-RPC)

- **Status:** Accepted (Phase 4 Architecture Design; Updated in Phase 4.1)
- **Date:** 2026-12-02
- **Scope:** `@clue/backend` orchestration subsystem (`backend/src/services/orchestration/codex/`)
- **Supersedes:** None
- **Related:** `CODEX_INTEGRATION_ARCHITECTURE.md`, `CODEX_PROTOCOL_VERIFICATION.md`, `CODEX_PROTOCOL_CONFORMANCE.md`, `ARCHITECTURE.md`, `BACKEND_CORE.md`

---

## 1. Context

CLUE is a modular AI agent platform with a strict architectural invariant: **OpenAI Codex is CLUE's exclusive agent orchestration engine.** Codex owns reasoning, planning, the agent execution loop, and tool orchestration, while CLUE owns application infrastructure, multi-user identity and isolation, persistence, security policy enforcement, approval presentation, module management, and frontend APIs.

We evaluated three integration mechanisms provided in the official OpenAI Codex ecosystem (`openai/codex`):

1. **Option A: `codex app-server` (Long-lived child process over `stdio` JSON-RPC / JSONL)**
2. **Option B: `@openai/codex-sdk` (Official TypeScript SDK wrapping `codex exec --experimental-json`)**
3. **Option C: Direct `codex exec --json` CLI spawning per turn**

---

## 2. Evaluation of Options

### Option A: `codex app-server` over `stdio` JSON-RPC (JSONL)
- **Protocol:** Stateful, bidirectional JSON-RPC protocol over `stdin`/`stdout` newline-delimited JSON (with optional WebSocket listener `--listen ws://...` for remote transports).
- **Capabilities:**
  - Strict lifecycle handshake (`initialize` -> `initialized`).
  - Persistent conversation containers (`thread/start`, `thread/resume`, `thread/fork`, `thread/read`, `thread/list`, `thread/archive`).
  - Granular turn control including cancellation (`turn/start`, `turn/interrupt`).
  - Fine-grained streaming (`item/started`, `item/completed`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `item/fileChange/outputDelta`, `item/reasoning/*`, `item/plan/delta`).
  - **Bidirectional server-originated requests** (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/tool/requestUserInput`) that pause execution mid-turn until CLUE returns a policy-checked user decision (`accept`, `acceptForSession`, `decline`, `cancel`).
  - Built-in schema generation (`codex app-server generate-ts` and `generate-json-schema`) for exact version-locked protocol validation.
  - Explicit capability gating (`capabilities.experimentalApi`, `capabilities.requestAttestation`, `optOutNotificationMethods`).

### Option B: `@openai/codex-sdk`
- **Mechanism:** Wraps the `@openai/codex` CLI binary and primarily executes turns via `codex exec --experimental-json`.
- **Limitations for CLUE:**
  - Designed primarily for programmatic/CI automation (`thread.run()`, `thread.runStreamed()`), spawning per-turn `exec` invocations rather than maintaining a full interactive bidirectional JSON-RPC control plane.
  - Does not expose the full `app-server` server-originated approval request/response loop (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`), thread listing/forking/archival, or `optOutNotificationMethods` capability negotiation.
  - Would force CLUE to work around missing interactive control primitives or maintain brittle CLI process wrappers.

### Option C: Direct `codex exec --json` per turn
- **Mechanism:** Spawning a fresh CLI process for every user turn.
- **Limitations for CLUE:**
  - High process startup latency on every turn.
  - No bidirectional mid-turn approval channel over a persistent RPC connection.
  - Poor cancellation/interruption semantics compared to `turn/interrupt`.

---

## 3. Decision

**CLUE will integrate OpenAI Codex exclusively through `codex app-server` using local `stdio` JSONL transport as the default runtime channel.**

- CLUE will supervise `codex app-server` child processes directly from a dedicated backend subsystem (`backend/src/services/orchestration/codex/`).
- WebSocket transport (`--listen ws://...`) will be treated as an optional future transport adapter behind the same internal `CodexTransport` interface, not required for Phase 5 local backend supervision.
- `@openai/codex-sdk` and `codex exec` will **not** be used as fallback orchestration engines. If `codex app-server` is unavailable, fails handshake, or crashes, CLUE returns an explicit structured `ClueError` rather than falling back to another engine or homemade LLM loop.

### 3.1 Phase 4.1 Closed Architecture Decisions

1. **Process & Tenant Isolation (One Process + Isolated `CODEX_HOME` per User):**
   - For the initial implementation, CLUE runs **one `codex app-server` child process and one dedicated `CODEX_HOME` directory per active CLUE user**.
   - `CODEX_HOME` and `auth.json` are never shared across users.
   - Workspace authorization remains strictly separated from process ownership (CLUE authorizes every workspace access per session and turn).
   - `CODEX_HOME` separation provides **application-state isolation only**, not a complete OS security boundary; production deployments must add OS/container/microVM isolation (see `CODEX_INTEGRATION_ARCHITECTURE.md` Section 9).
2. **Credential Model (Platform-Managed OpenAI API Credentials):**
   - Initial implementation uses **platform-managed OpenAI API credentials** stored exclusively in backend configuration and supplied to child processes through a controlled environment allowlist.
   - Credentials are never exposed to `@clue/frontend` or `@clue/shared`, and never written to logs.
   - Individual ChatGPT OAuth login is explicitly deferred as a future option pending separate security, compliance, and credential-lifecycle validation.
   - Exact credential precedence (`OPENAI_API_KEY`, `CODEX_API_KEY`, `$CODEX_HOME/auth.json`) must be verified against the pinned Phase 5 `codex app-server` binary before runtime auth implementation.
3. **Custom CLUE Tools (Standard MCP Registration, No Experimental Dynamic Tools):**
   - Custom CLUE tools are exposed via **standard MCP server registration (`mcp_servers` in isolated `$CODEX_HOME/config.toml`)**, surfaced through Codex's stable `mcpToolCall` lifecycle.
   - `capabilities.experimentalApi` and `capabilities.requestAttestation` remain `false`, `requiredHumanApproval` is never advertised, and dynamic tool injection (`item/tool/call`) stays disabled.
   - Every MCP invocation must authenticate via scoped per-user/per-process credentials (`bearer_token_env_var` / `env_http_headers` or scoped `stdio` environment) and pass CLUE-side authorization and policy checks.
4. **Codex Identity Mapping (Strict 4-ID Separation):**
   - CLUE's persistence and session model explicitly separates **CLUE session ID** (`clueSessionId`), **Codex thread ID** (`codexThreadId` / `thread.id`), **Codex session ID** (`codexSessionId` / `thread.sessionId`), and **Codex turn ID** (`codexTurnId` / `turn.id`).
   - `thread.id` and `thread.sessionId` are never assumed interchangeable (especially across `thread/fork` lineage). Both remain backend-internal and are never exposed in `@clue/shared` or `@clue/frontend`.

---

## 4. Technical Justification

1. **First-Class Bidirectional Approvals:** CLUE owns security enforcement and user-facing approval presentation. Only `codex app-server` provides native server-originated JSON-RPC approval requests (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`) that suspend Codex execution while CLUE validates ownership and prompts the user.
2. **Thread & Turn Statefulness:** Rich multi-turn sessions require `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, and `turn/interrupt`, all of which are native to `app-server`.
3. **Granular Observability:** Typed `item/started`, `item/*/delta`, and `item/completed` notifications map cleanly onto CLUE's `EventBus` and future WebSocket/SSE frontend streams without scraping unstructured stdout.
4. **Protocol Safety & Pinning:** Using `codex app-server generate-json-schema` / `generate-ts` against a pinned `@openai/codex` version prevents silent schema drift and keeps `experimentalApi` features disabled (`false`) by default. The `codex:check-conformance` gate compares the handwritten contracts with the generated schemas in CI.
5. **Process, Credential & Tool Boundary Control:** Spawning `codex app-server` per user with isolated `CODEX_HOME`, backend-injected platform API credentials, and standard `mcp_servers` wiring keeps state isolated, eliminates client credential leakage, and relies exclusively on stable MCP contracts (`mcpToolCall`) rather than experimental RPCs.

---

## 5. Consequences

### Positive
- Single, canonical orchestration protocol matching OpenAI's official VS Code / IDE / desktop client architecture.
- Clean separation between transport (`stdio` JSONL), JSON-RPC framing, process supervision, MCP tool enforcement, and CLUE domain mapping.
- Zero secondary reasoning loops or duplicated prompt logic in CLUE.
- Clear multi-user application-state isolation, deterministic cost attribution, and stable MCP tool extensibility without experimental protocol lock-in.

### Negative / Mitigations
- **Process Management & Resource Overhead:** One process per active user increases memory/FD usage and requires lifecycle coordination, bounded queues (`-32001` overload errors, verified in the pinned source as a pre-handler rejection with `data: null` and no protocol-level retry semantics), and JSON-RPC correlation. *Mitigation:* `ProcessPool` enforces global and per-user process/turn limits, idle TTL eviction (`suspended` state with persisted thread IDs), and per-user resource accounting.
- **OS-Level Security Gap in Single-Host Mode:** `CODEX_HOME` isolation alone does not protect against kernel, filesystem, or local process escapes if untrusted commands execute outside strict sandboxing. *Mitigation:* Enforce CLUE workspace path/sandbox policies for initial single-host deployments and require OS UID / container / microVM + network egress isolation for multi-tenant production environments.
- **Wire Protocol & Auth Precedence Evolution:** Codex CLI updates may alter `app-server` env precedence or experimental fields. *Mitigation:* Pin `@openai/codex` version, keep `experimentalApi: false`, run `codex app-server generate-json-schema` plus the `codex:check-conformance` gate in CI, and verify exact `OPENAI_API_KEY` / `CODEX_API_KEY` / `auth.json` precedence on the pinned Phase 5 binary.
- **Forked Thread Lineage Complexity:** `thread.id` changes on `thread/fork` while `thread.sessionId` tracks root session lineage. *Mitigation:* Persist `clueSessionId`, `codexThreadId`, `codexSessionId`, and `codexTurnId` as distinct opaque fields in CLUE's session store.
