# CLUE Backend Core Architecture

## 1. Overview & Subsystem Responsibilities

The `@clue/backend` package hosts the server runtime, dependency injection, module orchestration, event infrastructure, and application lifecycle for CLUE.

```
backend/src/
├── app/
│   ├── bootstrap/        # ApplicationHost factory and container assembly
│   ├── lifecycle/        # ApplicationLifecycle finite state machine
│   └── shutdown/         # Graceful shutdown coordination with timeout & hooks
├── core/
│   ├── container/        # Lightweight DI container with cycle detection & LIFO disposal
│   ├── registry/         # ModuleRegistry validating metadata and duplicate protection
│   ├── modules/          # ModuleManager, module-contract, topological DependencyResolver & rollback LifecycleManager
│   ├── events/           # Typed EventBus with error isolation and envelope validation
│   ├── configuration/    # Zod-backed ConfigLoader and safe environment variable parser
│   └── logging/          # Structured Logger with sensitive credential redaction & child contexts
└── api/                  # Phase 4 Codex agent contracts and session interfaces
```

---

## 2. Dependency Injection Container

The CLUE container (`core/container/`) provides explicit, type-safe dependency injection without runtime reflection or global locators:

* **Lifetimes**:
  * **Singleton**: Instantiated lazily once on first resolution and cached.
  * **Transient**: Instantiated anew on every `resolve()` call.
  * **Instance**: Pre-constructed value registered directly.
* **Safety & Protections**:
  * **Duplicate Protection**: Registering an existing token throws `DuplicateRegistrationError`.
  * **Missing Dependency**: Resolving an unknown token throws `MissingDependencyError`.
  * **Circular Dependency Detection**: The container maintains an active resolution stack. Cycles (e.g. `A -> B -> A`) are detected immediately and reported with the full resolution path.
  * **LIFO Disposal**: Upon `container.dispose()`, all singletons implementing `Disposable` are cleaned up in reverse creation order.

---

## 3. Module Management & Lifecycle Rollback

Modules (`core/modules/`) are self-contained subsystems implementing `IClueModule`:

* **Registration & Validation**: Metadata is validated against `moduleMetadataSchema` (`@clue/shared`). A module whose metadata violates the schema is rejected with `ClueError` (`CLUE_VALIDATION_ERROR`) and never enters the registry.
* **Topological Sort**: `DependencyResolver` validates declared dependencies and executes Kahn's algorithm to ensure dependencies start before dependents.
* **Failure Isolation & Automatic Rollback**:
  * If a module fails during `init()`, all previously initialized modules are disposed in reverse order.
  * If a module fails during `activate()`, active modules are deactivated and initialized modules are disposed in reverse order.
  * No partially initialized or failed module remains active in the platform.

---

## 4. Internal Event Bus

The `EventBus` (`core/events/`) implements asynchronous, typed messaging:

* **Envelope Validation**: Every event must satisfy `eventEnvelopeSchema` (UUID, timestamp, source, topic, priority, correlationId, payload).
* **Delivery Semantics**:
  * **Asynchronous**: Events are dispatched concurrently via `Promise.allSettled()`.
  * **Isolated**: Exceptions thrown by one subscriber do not cancel or block other subscribers.
  * **Wildcards**: Supports exact topic subscriptions and wildcard (`*`) global listeners.

---

## 5. Configuration & Structured Logging

* **Configuration (`core/configuration/`)**: Centralized via Zod schema (`appName`, `version`, `host`, `port`, `environment`, `logLevel`, `runtime`). Throws structured `ClueError` on validation failure.
* **Logging (`core/logging/`)**: Structured JSON output across `debug`, `info`, `warn`, and `error`. Automatically redacts sensitive keys (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `credential`) up to 5 nested levels.

---

## 6. Application Host Lifecycle

The application uses the lifecycle vocabulary and transition table owned by
`@clue/shared` (`shared/src/contracts/lifecycle.ts`). The table is the single
authority: `ApplicationLifecycle`, `ModuleManager`, and the frontend runtime all
transition through `isValidLifecycleTransition()`, and an invalid transition
throws `ClueError` with `CLUE_LIFECYCLE_TRANSITION_INVALID`.

States: `uninitialized`, `initializing`, `initialized`, `starting`, `running`,
`stopping`, `stopped`, `failed`.

```
uninitialized ─▶ initializing ─▶ initialized ─▶ starting ─▶ running ─▶ stopping ─▶ stopped
```

Every state except `stopped` may also go to `failed`; `uninitialized` may go
directly to `stopping`. The table below is authoritative:

| From | Allowed targets |
| :--- | :--- |
| `uninitialized` | `initializing`, `stopping`, `failed` |
| `initializing` | `initialized`, `failed` |
| `initialized` | `starting`, `stopping`, `failed` |
| `starting` | `running`, `failed` |
| `running` | `stopping`, `failed` |
| `stopping` | `stopped`, `failed` |
| `stopped` | — (terminal) |
| `failed` | `stopping`, `stopped` |

* **Startup**: `host.start()` performs `initializing -> initialized -> starting -> running`.
  If a module fails to initialize or activate, the host rolls back, records `failed`,
  and runs the graceful shutdown sequence so the host ends in `stopped`.
* **Shutdown**: `stop()` is accepted from `uninitialized`, `initialized`, `running`,
  and `failed`; a host that was never started is still shut down and disposed
  deterministically, and `stopped` is terminal. `initializing` and `starting` are
  transient states inside a `start()` call and cannot be interrupted by a stop; a
  component that aborts during them records `failed` first.
* **Module states**: modules refine the shared vocabulary with the backend-only phases
  `activating`, `active`, `deactivating`, `deactivated`, and `disposed`
  (`ModuleLifecycleState` in `core/modules/module-contract.ts`).
* **Graceful Shutdown**: `ShutdownManager` executes registered shutdown hooks in reverse registration order (LIFO) within a configurable timeout (default 5000ms).
* **Idempotency**: Calling `host.stop()` or `shutdown()` multiple times is idempotent and returns the active shutdown promise.

---

## 7. Phase 4 Codex Integration Boundary

CLUE designates OpenAI Codex as its **exclusive AI agent orchestration engine**:

* **Codex Ownership**: Planning, agent reasoning loops, tool invocation decisions, step coordination, and response synthesis.
* **CLUE Core Ownership**: Application hosting, security validation, tool discovery via ModuleRegistry, event logging, and state storage.
* **Strict Architectural Boundary (`api/index.ts`)**:
  * Exposes `CodexOrchestratorPort` and the shared agent contracts. The backend-internal Codex wire contracts (`src/api/codex-protocol.contracts.ts`, `src/api/provider-compatibility.contracts.ts`) and the protocol conformance tooling (`src/protocol/`) are never re-exported from `@clue/backend`.
  * Prohibits alternative LLM reasoning engines, fallback planners, or homemade agent loops.

---

## 8. Known Limitations & Next Steps

* **External Transport**: Currently in-memory event dispatch; network transport (WebSocket / HTTP SSE) will attach in Phase 4.
* **Persistence**: State is currently memory-backed; durable storage adapters will connect via `infrastructure/`.
