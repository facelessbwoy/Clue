# ADR-001: Exclusive Codex Orchestration via `codex app-server` (`stdio` JSON-RPC)

- **Status:** Accepted (Phase 4 Architecture Design)
- **Date:** 2026-12-02
- **Scope:** `@clue/backend` orchestration subsystem (`backend/src/services/orchestration/codex/`)
- **Supersedes:** None
- **Related:** `CODEX_INTEGRATION_ARCHITECTURE.md`, `ARCHITECTURE.md`, `BACKEND_CORE.md`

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
  - Explicit capability gating (`capabilities.experimentalApi`, `optOutNotificationMethods`).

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

---

## 4. Technical Justification

1. **First-Class Bidirectional Approvals:** CLUE owns security enforcement and user-facing approval presentation. Only `codex app-server` provides native server-originated JSON-RPC approval requests (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`) that suspend Codex execution while CLUE validates ownership and prompts the user.
2. **Thread & Turn Statefulness:** Rich multi-turn sessions require `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, and `turn/interrupt`, all of which are native to `app-server`.
3. **Granular Observability:** Typed `item/started`, `item/*/delta`, and `item/completed` notifications map cleanly onto CLUE's `EventBus` and future WebSocket/SSE frontend streams without scraping unstructured stdout.
4. **Protocol Safety & Pinning:** Using `codex app-server generate-json-schema` / `generate-ts` against a pinned `@openai/codex` version prevents silent schema drift and keeps `experimentalApi` features opt-in only.
5. **Process & Credential Isolation:** Spawning `codex app-server` as supervised child processes with isolated `CODEX_HOME` directories enables per-user or per-workspace OS/directory isolation and avoids machine-wide `auth.json` credential pollution (mitigating global credential overwrite issues).

---

## 5. Consequences

### Positive
- Single, canonical orchestration protocol matching OpenAI's official VS Code / IDE / desktop client architecture.
- Clean separation between transport (`stdio` JSONL), JSON-RPC framing, process supervision, and CLUE domain mapping.
- Zero secondary reasoning loops or duplicated prompt logic in CLUE.

### Negative / Mitigations
- **Process Management Complexity:** CLUE must supervise child processes, handle unexpected exits, manage bounded queues (`-32001` overload errors), and correlate JSON-RPC IDs across concurrent requests. *Mitigation:* Dedicated `ProcessManager`, `JsonRpcClient`, and `CorrelationTracker` components with explicit state machines.
- **Wire Protocol Evolution:** Codex CLI updates may evolve experimental fields. *Mitigation:* Pin `@openai/codex` version, keep `experimentalApi: false` on stable surface unless explicitly enabled, and generate schemas during CI/build checks.
- **Multi-User Isolation Overhead:** A single shared `codex app-server` process shares a single `CODEX_HOME` and `auth.json`. *Mitigation:* CLUE must isolate `CODEX_HOME` and process boundaries per user/workspace tenant (see `CODEX_INTEGRATION_ARCHITECTURE.md` Section 6).
