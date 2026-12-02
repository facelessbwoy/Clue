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
│   ├── modules/          # ModuleManager, topological DependencyResolver & rollback LifecycleManager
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

* **Registration & Validation**: Metadata is validated against `moduleMetadataSchema` (`@clue/shared`).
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

The application transitions through a deterministic state machine:

```
CREATED -> INITIALIZING -> READY -> STOPPING -> STOPPED
    \             \          \         /
     -----------------> FAILED <-------
```

* **Graceful Shutdown**: `ShutdownManager` executes registered shutdown hooks in reverse registration order (LIFO) within a configurable timeout (default 5000ms).
* **Idempotency**: Calling `host.stop()` or `shutdown()` multiple times is idempotent and returns the active shutdown promise.

---

## 7. Phase 4 Codex Integration Boundary

CLUE designates OpenAI Codex as its **exclusive AI agent orchestration engine**:

* **Codex Ownership**: Planning, agent reasoning loops, tool invocation decisions, step coordination, and response synthesis.
* **CLUE Core Ownership**: Application hosting, security validation, tool discovery via ModuleRegistry, event logging, and state storage.
* **Strict Architectural Boundary (`api/index.ts`)**:
  * Provides `CodexAgentContract`, `AgentExecutionRequest`, and `AgentExecutionEvent`.
  * Prohibits alternative LLM reasoning engines, fallback planners, or homemade agent loops.

---

## 8. Known Limitations & Next Steps

* **External Transport**: Currently in-memory event dispatch; network transport (WebSocket / HTTP SSE) will attach in Phase 4.
* **Persistence**: State is currently memory-backed; durable storage adapters will connect via `infrastructure/`.
