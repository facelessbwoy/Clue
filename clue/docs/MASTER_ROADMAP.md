# CLUE Platform — Master Implementation Roadmap

> **Scope:** Complete Architecture & Implementation Roadmap (`clue/docs/MASTER_ROADMAP.md`)  
> **Invariant:** OpenAI Codex (`codex app-server`) is CLUE's **exclusive** AI agent orchestration engine across all phases.  
> **Status:** Authoritative Roadmap (Phases 0–4.1 complete; Phases 5–14 planned).

---

## 1. Executive Summary & Architectural Invariants

CLUE is a modular, multi-tenant AI agent platform structured as an ESM TypeScript monorepo (`@clue/shared`, `@clue/backend`, `@clue/frontend`). Every remaining implementation phase builds strictly upon four non-negotiable architectural invariants:

1. **Exclusive Codex Orchestration:** OpenAI Codex App Server (`codex app-server` over `stdio` JSONL) is CLUE's sole agent orchestration engine. Codex owns reasoning, planning, execution loops, and tool orchestration. CLUE must **never** implement a secondary reasoning engine, homemade prompt loop, alternative planner, or automatic orchestration fallback.
2. **Plug-and-Play Provider Platform:** Model providers live behind manifest-driven modules under `backend/src/services/providers/`. Registering a new provider must never require modifying central `switch` statements, Codex runtime internals, or frontend model selectors. Invalid provider manifests fail in isolation.
3. **Explicit Provider-to-Codex Compatibility:** Provider connectivity inside CLUE does not automatically imply Codex runtime compatibility. Google Gemini, Vertex AI, NVIDIA NIM, OpenAI Chat Completions, and OpenAI Responses have distinct wire protocols and capabilities and must never be treated as interchangeable without pinned-schema verification.
4. **Strict Package & Frontend Boundaries:** `@clue/frontend` and `@clue/backend` depend strictly downward on `@clue/shared` and never import each other. All client-server communication flows exclusively through validated HTTP/streaming contracts.

---

## 2. Completed Foundation (Phases 0 – 4.1)

| Phase | Milestone | Verified Deliverables | Status |
| :--- | :--- | :--- | :--- |
| **Phase 0** | Workspace Reset | Cleared legacy scaffolding while preserving host runtime integrity. | Complete |
| **Phase 1** | Root Monorepo Initialization | Established `clue/` root, npm workspaces, strict ESM TypeScript (`NodeNext`). | Complete |
| **Phase 2** | Workspace Boundaries & Shared Contracts | Created `@clue/shared`, `@clue/backend`, `@clue/frontend` with `tsc -b` project references, `ClueError`, Zod schemas, and boundary tests. | Complete |
| **Phase 3** | Backend Application Core (+ Hardening) | Implemented DI container (`IContainer`), `ModuleManager`, `DependencyResolver`, `ModuleLifecycleManager` with rollback & cleanup tracking, `EventBus`, `ConfigLoader`, structured `ILogger`, `ApplicationLifecycle`, and `ShutdownManager` (63 passing tests across 12 suites). | Complete |
| **Phase 4 / 4.1** | Codex Integration Architecture | Defined `codex app-server` design (`ADR_001_CODEX_APP_SERVER.md`, `CODEX_INTEGRATION_ARCHITECTURE.md`): per-user process & isolated `CODEX_HOME`, platform API credentials, standard `[mcp_servers.*]` tools (`experimentalApi: false`), and strict 4-ID separation (`clueSessionId`, `codexThreadId`, `codexSessionId`, `codexTurnId`). | Complete |

---

## 3. Plug-and-Play Provider Architecture

Target backend subsystem structure (`clue/backend/src/services/providers/`):

```text
backend/src/services/providers/
├── base/
│   ├── provider.ts             # Base provider lifecycle & execution adapter contract
│   ├── provider.types.ts       # Provider capabilities, model metadata & compatibility enums
│   ├── provider.schema.ts      # Zod validation for provider YAML manifests & normalized configs
│   ├── provider-registry.ts    # Runtime registry indexing active/failed providers by ID & capability
│   └── provider-loader.ts      # Manifest-driven discovery, isolated validation & fault-tolerant loading
├── google/
│   ├── base.ts                 # Google provider implementation of shared provider contract
│   ├── models.ts               # Dynamic Google model discovery & normalized metadata mapping
│   ├── config.ts               # Google config schema, validation & env credential references
│   └── google.yml              # Provider manifest (metadata, entry points, capabilities, config schema)
├── nvidia/
│   ├── base.ts                 # NVIDIA NIM implementation of shared provider contract
│   ├── models.ts               # Dynamic NIM catalog/endpoint discovery & normalized metadata
│   ├── config.ts               # NIM config validation, base URL & env credential references
│   └── nim.yml                 # Provider manifest (metadata, entry points, capabilities, config schema)
└── index.ts                    # Controlled public provider subsystem barrel & DI token exports
```

### 3.1 Component Responsibilities & Isolation Rules

- **`base/`:** Owns shared provider interfaces, normalized model/capability metadata schemas, normalized error mapping (`ClueError`), `ProviderRegistry`, and `ProviderLoader`.
- **`<provider>/base.ts`:** Implements the shared `ProviderContract` for a single vendor without coupling to Codex process internals or frontend components.
- **`<provider>/models.ts`:** Performs dynamic model discovery against verified provider endpoints/catalogs and normalizes model IDs, context limits, capabilities, and compatibility tags.
- **`<provider>/config.ts`:** Validates provider-specific endpoints, defaults, timeouts, and environment-variable credential references (never accepting raw secrets in manifests or logs).
- **`<provider>/*.yml`:** Declarative manifest defining `id`, `displayName`, entry-point bindings, supported capabilities, required env keys, and declared Codex compatibility metadata. **Credentials must never appear in YAML manifests.**
- **Zero Central Switching & Fault Isolation:** `ProviderLoader` discovers manifests dynamically; adding a provider requires adding only its directory. If one provider manifest, config, or model-discovery probe fails, `ProviderLoader` records an isolated provider failure and continues loading all valid providers.

### 3.2 Explicit Provider-to-Codex Compatibility Classification

Every registered provider and model **must** carry an explicit compatibility classification verified against the pinned Codex binary configuration schema (`config.toml` `[model_providers.*]` and `wire_api` requirements):

| Compatibility Tier | Definition | Codex Orchestration Behavior |
| :--- | :--- | :--- |
| **1. Directly Codex-Compatible** | Verified to satisfy Codex's pinned upstream wire contract (e.g., OpenAI Responses API / native Codex provider endpoints) directly via `config.toml`. | Selectable as a live orchestration backend in Codex turns. |
| **2. Usable via Verified Compatibility Gateway** | Upstream API differs from Codex's required wire protocol (e.g., Chat Completions-only or vendor-specific payloads) and is explicitly bridged by a separately tested CLUE compatibility gateway subsystem. | Routed to Codex **only** through the verified gateway endpoint declared in isolated `$CODEX_HOME/config.toml`; gateway failures surface explicitly as `ClueError`. |
| **3. CLUE-Connectable (Non-Codex Scope)** | Validated CLUE provider capable of catalog discovery, embeddings, media, or auxiliary CLUE platform tasks, but not configured/verified for Codex turn orchestration. | Visible in provider management/auxiliary catalogs; **blocked** from direct selection as a Codex orchestration model. |
| **4. Not Currently Usable by Codex** | Provider API/capabilities cannot satisfy Codex's tool-calling, streaming, or state contract even with translation, or lacks pinned verification. | Explicitly marked incompatible in registry and API responses; never bypassed with a non-Codex agent loop. |

> **Non-Interchangeability Rule:** Google Gemini API, Google Vertex AI, NVIDIA NIM, OpenAI Chat Completions, and OpenAI Responses API use incompatible authentication schemes, endpoint paths, streaming event formats, and tool-call semantics. Compatibility for Google (`google/`) and NVIDIA NIM (`nvidia/`) is **Unverified** until Phase 5/6 schema and endpoint validation completes.

---

## 4. Independently Modular Frontend Architecture

Target frontend structure (`clue/frontend/src/`):

```text
frontend/src/
├── app/
│   ├── bootstrap/              # App initialization, config loading & error boundary setup
│   ├── providers/              # Client-side context/store/query providers
│   ├── router/                 # Route definitions & auth/session guards
│   └── app.tsx                 # Top-level root shell composition
├── core/
│   ├── api/                    # Typed HTTP client consuming validated @clue/shared contracts
│   ├── state/                  # Global client state stores & normalized entity caches
│   ├── events/                 # Reconnecting SSE streaming client & event dispatcher
│   ├── configuration/          # Runtime client configuration & feature flag readers
│   └── errors/                 # Sanitized SerializedClueError normalization & UI boundary mapping
├── modules/
│   ├── chat/                   # Active turn composer, message stream, reasoning/tool cards, interrupt controls
│   ├── conversations/          # Session list, history navigation, fork/archive actions
│   ├── providers/              # Dynamic provider & compatible model selector fed exclusively by backend API
│   ├── approvals/              # Live Codex command/diff approval prompt cards & decision submission
│   ├── settings/               # User preferences, credential/quota status views & theme controls
│   └── workspace/              # Authorized workspace picker, file tree & artifact inspection views
├── components/
│   ├── ui/                     # Reusable accessible design-system primitives
│   ├── layout/                 # Responsive shell, navigation rail, split panes & mobile drawers
│   └── shared/                 # Domain-neutral composite components (empty states, loaders, badges)
└── styles/                     # Design tokens, typography & theme stylesheets
```

### 4.1 Frontend Boundary Rules

- **Strict Package Isolation:** `frontend/` imports exclusively from `@clue/shared` and its own modules. It never imports `@clue/backend`, server schemas, Codex wire schemas, PID/process metadata, or raw `codexThreadId`/`codexSessionId` identifiers.
- **Backend-Driven Model Discovery:** `modules/providers/` renders available providers, models, and Codex compatibility badges dynamically from backend API responses—zero hardcoded vendor switches.
- **Unverified / Deferred Tooling:** The specific UI framework/library stack (e.g., React/Vite details, state library, CSS/component primitives) is **Unverified** and intentionally deferred to **Phase 10**.

---

## 5. Implementation Phase Dependency Diagram

```text
  [Phases 0-4.1: Root, Shared, Backend Core, Codex Architecture] (COMPLETE)
                                |
                                v
  [Phase 5: Codex Protocol Verification & Contract Reconciliation]
             |                                      |
             v                                      v
  [Phase 6: Plug-and-Play Provider Platform]   [Phase 7: Codex App Server Runtime]
             |                                      |
             +------------------+-------------------+
                                |
                                v
  [Phase 8: Persistence & Identity Infrastructure]
                                |
                                v
  [Phase 9: Backend API & Streaming Gateway]
             |                                      |
             v                                      v
  [Phase 10: Frontend Architecture & Design]   [Phase 12: Extensible Tool Platform]
             |                                      |
             v                                      |
  [Phase 11: Chat Product Experience] <-------------+
             |
             v
  [Phase 13: Agent Workspace & Extended Capabilities]
             |
             v
  [Phase 14: Production Readiness & Product Operations]
```

---

## 6. Remaining Phases Specification (Phases 5 – 14)

### Phase 5 — Codex Protocol Verification & Contract Reconciliation
- **Goal:** Lock exact pinned `@openai/codex` wire schemas, verify runtime authentication and provider config behavior, and reconcile preliminary backend/shared contracts before writing orchestration or provider runtime code.
- **Responsibilities:**
  - Pin an explicit `@openai/codex` version and generate authoritative JSON/TypeScript wire schemas (`codex app-server generate-json-schema` / `generate-ts`).
  - Verify `OPENAI_API_KEY`, `CODEX_API_KEY`, `$CODEX_HOME/auth.json`, and `account/login/start` behavior directly against the pinned binary.
  - Verify `[model_providers.*]` (`wire_api`, `base_url`, `env_key`, headers) in isolated `$CODEX_HOME/config.toml`.
  - Verify `thread/start`, `thread/resume`, `thread/fork` (`thread.id` vs `thread.sessionId` lineage fields), `turn/start`, `turn/interrupt`, and approval payloads.
  - Define provider-to-Codex compatibility contracts and reconcile `clue/backend/src/api/index.ts` plus `@clue/shared` agent contracts (`clueSessionId`, `ApprovalDecision`, sanitized events).
  - **Phase 5.5 (complete):** Compare the handwritten Codex wire contracts with the generated JSON Schema of the pinned CLI in CI (`codex:check-conformance`, `docs/CODEX_PROTOCOL_CONFORMANCE.md`), and correct the Phase 5 report and architecture documents against the pinned source.
- **Exit Criteria:**
  - Pinned binary compatibility report checked in; generated wire schemas integrated into CI check.
  - Reconciled `@clue/shared` schemas and `CodexOrchestratorPort` / provider compatibility contracts compile cleanly with passing boundary and schema unit tests.

### Phase 6 — Plug-and-Play Provider Platform
- **Goal:** Build the manifest-driven, fault-isolated provider subsystem (`backend/src/services/providers/`) with Google and NVIDIA NIM as initial providers and verified Codex compatibility reporting.
- **Responsibilities:**
  - Implement `base/` (`provider.ts`, `provider.types.ts`, `provider.schema.ts`, `provider-registry.ts`, `provider-loader.ts`).
  - Implement YAML manifest scanning, Zod validation, and independent per-provider fault isolation.
  - Implement dynamic model discovery (`models.ts`), normalized metadata, and credential-reference config (`config.ts`, env var names only).
  - Implement `google/` (`google.yml`) and `nvidia/` (`nim.yml`) adapters, explicitly verifying each against Codex's compatibility tiers (including whether any compatibility gateway is required and separately scoped).
- **Exit Criteria:**
  - Adding/removing a valid or malformed test manifest affects only that provider; valid providers continue loading cleanly.
  - Dynamic model lists and explicit Codex compatibility classifications pass unit and mocked discovery tests; `npm test`, `build`, and `type-check` pass.

### Phase 7 — Codex App Server Runtime
- **Goal:** Implement the complete `codex app-server` supervision and orchestration module (`backend/src/services/orchestration/codex/`) wired into Phase 3's DI/module lifecycle.
- **Responsibilities:**
  - Implement `StdioJsonlTransport`, bidirectional `JsonRpcClient` (`-32001` overload handling—bounded backoff only for safe/pre-execution requests, timeouts, request/notification routing), and `HandshakeStateMachine` (`experimentalApi: false`, `requestAttestation: false`).
  - Implement `ProcessManager` (isolated per-user `CODEX_HOME`, env allowlist with platform API key & generated `config.toml`, `SIGTERM` -> `SIGKILL`) and `ProcessPool` (1 process per user, global/per-user quotas, idle TTL reaper, resource accounting).
  - Implement `ThreadCoordinator` (4-ID mapping, workspace ACL separation, `thread/fork`), `TurnCoordinator` (interrupt, late-delta deduplication, usage metering), `ApprovalCoordinator` (ownership + policy ceiling), `EventMapper`, and `ErrorTranslator`.
  - Register `CodexModule` via `IClueModule` cleanly into `ModuleManager` and `ShutdownManager`.
- **Exit Criteria:**
  - Mocked-child and pinned-binary integration tests verify handshake enforcement, cross-user isolation, approval anti-spoofing, idle eviction, crash recovery via `thread/resume`, and clean shutdown prior to DI disposal.

### Phase 8 — Persistence & Identity Infrastructure
- **Goal:** Provide durable storage, migrations, and ownership enforcement for multi-user CLUE state and Codex lineage.
- **Responsibilities:**
  - Design and implement persistence repositories (under `infrastructure/` and backend ports) for users, CLUE sessions (`clueSessionId`), Codex mappings (`codexThreadId`, `codexSessionId`), turns (`codexTurnId`), messages/items, approvals, provider metadata (zero raw secrets), usage/cost records, and SSE event cursors.
  - Implement schema migrations, transactional updates, and server-side ownership query guards (`ownerUserId === principal.userId`).
  - Support startup recovery transitioning stale in-flight turns to terminal/interrupted states while keeping `(codexThreadId, codexSessionId)` resumable.
- **Exit Criteria:**
  - Database engine decision documented; migrations run idempotently; integration tests verify cross-user query isolation, restart recovery, and event cursor replay.

### Phase 9 — Backend API & Streaming Gateway
- **Goal:** Expose validated HTTP endpoints and SSE event streams connecting authenticated clients to Codex orchestration, approvals, and provider catalogs.
- **Responsibilities:**
  - Implement backend HTTP/SSE transport server integrated with `ApplicationLifecycle` and `ShutdownManager`.
  - Enforce authentication, `ExecutionPrincipal` extraction, workspace authorization, and Zod request/response validation via `@clue/shared`.
  - Expose session lifecycle, turn submission/interruption, approval decision, provider/model discovery (filtered/annotated with Codex compatibility), and cursor-based SSE event streaming endpoints.
- **Exit Criteria:**
  - API integration tests verify auth rejection, cross-user isolation (`403/404`), Zod input rejection, approval decision routing, SSE heartbeats/reconnect replay, and zero leakage of Codex internal IDs or credentials.

### Phase 10 — Frontend Architecture & Design System
- **Goal:** Select and document the frontend tooling stack and implement the modular application shell, API/SSE core, and reusable design system in `frontend/src/`.
- **Responsibilities:**
  - Formalize UI framework, bundler, state manager, and styling ADR (deferred intentionally until this phase).
  - Implement `app/` (`bootstrap`, `providers`, `router`, `app.tsx`), `core/` (`api`, `state`, `events` SSE client, `configuration`, `errors`), `components/` (`ui`, `layout`, `shared`), and `styles/`.
  - Establish responsive desktop/mobile layout, keyboard navigation, and WCAG-aligned accessibility primitives.
- **Exit Criteria:**
  - Frontend builds independently within `npm run build`; boundary tests confirm zero `@clue/backend` imports; core API/SSE/error modules pass unit tests; responsive shell passes browser UI verification.

### Phase 11 — Chat Product Experience
- **Goal:** Deliver the complete interactive chat, streaming, approval, and provider/workspace UI modules built exclusively on Codex execution flows.
- **Responsibilities:**
  - Implement `modules/conversations/` (create, switch, fork, archive), `modules/chat/` (composer, live token/reasoning/command/diff streaming, turn interruption), `modules/approvals/` (interactive command/diff approval cards), `modules/providers/` (compatible model selector), and `modules/settings/`.
  - Implement resilient SSE reconnect handling, optimistic UI reconciliation against authoritative `item/completed` / `turn/completed` events, and sanitized error states.
- **Exit Criteria:**
  - End-to-end browser verification covers session creation, streaming message turns, mid-turn approval accept/decline, turn interruption, network reconnect replay, and switching compatible models without backend internal coupling.

### Phase 12 — Extensible Tool Platform
- **Goal:** Deliver a manifest-driven, policy-enforced custom CLUE tool subsystem exposed to Codex via standard MCP (`experimentalApi: false`).
- **Responsibilities:**
  - Define tool manifests, `ToolRegistry`, `ToolLoader`, permission scopes, and argument validation.
  - Implement CLUE's authenticated MCP server endpoint (`mcpToolCall`), wiring scoped per-process `CLUE_MCP_TOKEN` (`bearer_token_env_var`) into isolated `$CODEX_HOME/config.toml`.
  - Enforce workspace canonical path checks, user ACLs, approval gates, rate limits, and audit logging on every MCP invocation.
  - Surface MCP tool activity cleanly inside frontend chat streams (`modules/chat/`).
- **Exit Criteria:**
  - Security tests confirm invalid/expired MCP tokens and cross-user/out-of-workspace MCP calls fail closed; MCP tool calls stream cleanly through Codex turns end-to-end.

### Phase 13 — Agent Workspace & Extended Capabilities
- **Goal:** Expand CLUE's workspace ergonomics, sandboxed inspection, artifact management, and durable recovery for long-running turns.
- **Responsibilities:**
  - Implement `modules/workspace/` (authorized directory browsing, file diffs, generated artifact inspection).
  - Integrate sandboxed execution views, optional controlled browser/preview tooling exposed through MCP policy boundaries, persistent session/workspace memory summaries, and recovery for disconnected/long-running agent turns.
- **Exit Criteria:**
  - Workspace path-traversal/symlink escape checks pass security tests; artifacts and long-running turns survive client disconnects and backend restarts cleanly.

### Phase 14 — Production Readiness & Product Operations
- **Goal:** Harden CLUE for multi-tenant production deployment, OS-level tenant isolation, observability, and repeatable operations.
- **Responsibilities:**
  - Replace single-host `CODEX_HOME` process spawning with hardened per-tenant OS/container/microVM isolation (dedicated OS UIDs, mount namespaces, cgroups CPU/memory/FD limits, restricted egress).
  - Finalize production authentication, per-user spend/token quotas, billing attribution exports, security audit, secret rotation, structured metrics/tracing/alerting, database backup/restore runbooks, and release pipeline.
- **Exit Criteria:**
  - Security review signed off; load/isolation/backup-restore drills pass; monitoring dashboards, SLO alerts, and deployment/operations runbooks verified in staging.

---

## 7. Master Phase Completion Checklist

- [x] **Phase 0:** Complete Workspace Reset
- [x] **Phase 1:** Root Project Initialization (`clue/` ESM monorepo)
- [x] **Phase 2:** Workspace Boundaries & Shared Contract Foundation
- [x] **Phase 3:** Backend Application Core (+ Lifecycle & Rollback Hardening)
- [x] **Phase 4 / 4.1:** Codex Integration Architecture & Resolved Decisions
- [ ] **Phase 5:** Codex Protocol Verification & Contract Reconciliation (Phase 5.5 conformance gate and documentation corrections complete; live auth-precedence and provider wire checks remain)
- [ ] **Phase 6:** Plug-and-Play Provider Platform
- [ ] **Phase 7:** Codex App Server Runtime
- [ ] **Phase 8:** Persistence & Identity Infrastructure
- [ ] **Phase 9:** Backend API & Streaming Gateway
- [ ] **Phase 10:** Frontend Architecture & Design System
- [ ] **Phase 11:** Chat Product Experience
- [ ] **Phase 12:** Extensible Tool Platform
- [ ] **Phase 13:** Agent Workspace & Extended Capabilities
- [ ] **Phase 14:** Production Readiness & Product Operations

---

## 8. Unverified Decisions Ledger (Do Not Assume Before Verification)

| Decision Area | Target Phase | Current Status & Verification Requirement |
| :--- | :--- | :--- |
| Pinned `@openai/codex` wire schemas & `OPENAI_API_KEY` vs. `auth.json` precedence | Phase 5 / Phase 7 | **Wire schemas verified** against the pinned `0.173.0` artifacts and enforced by the `codex:check-conformance` gate. **Auth precedence unverified:** must be tested live on the pinned CLI release before production credential wiring. |
| Exact `thread/fork` `thread.id` vs. `thread.sessionId` wire payload | Phase 5 / Phase 7 | **Schema verified** (generated `Thread`: required `id`, `sessionId`; nullable, optional `forkedFromId`, `parentThreadId`). **Live persistence across process restarts unverified** until Phase 7 integration tests. |
| Google Gemini, Vertex AI & NVIDIA NIM compatibility with Codex `wire_api = "responses"` | Phases 5 & 6 | **Unverified.** Must test whether direct Responses API support exists or whether a separately tested compatibility gateway is required; providers failing verification stay blocked from Codex orchestration. |
| Persistent database technology & migration runner | Phase 8 | **Unverified.** Selection deferred to Phase 8 architecture decision (behind backend persistence ports and `infrastructure/`). |
| Frontend UI framework, state store & component library stack | Phase 10 | **Unverified.** Intentionally deferred to Phase 10 so architecture docs remain framework-agnostic. |
| Production container/microVM tenant isolation runtime | Phase 14 | **Unverified.** Initial single-host `CODEX_HOME` isolation is documented as application-state isolation only; concrete production isolation stack deferred to Phase 14. |
