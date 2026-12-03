# CLUE Platform — Architecture & Monorepo Design

## 1. Overview

CLUE is a modular AI agent platform designed around clean boundaries, explicit shared contracts, and independent workspace packages using Node.js, TypeScript, and the ECMAScript Module (ESM) standard.

```
clue/
├── package.json              # Root workspace coordinator
├── tsconfig.json             # Root TypeScript project reference coordinator
├── index.ts                  # Top-level composition root
├── .env.example              # Environment variable definitions
├── .gitignore                # Workspace gitignore
├── README.md                 # Project summary and rules
│
├── shared/                   # @clue/shared
│   ├── package.json          # Package manifest with export map
│   ├── tsconfig.json         # Composite project configuration
│   └── src/
│       ├── index.ts          # Public barrel export
│       ├── types/            # Identifiers, primitives, result types
│       ├── contracts/        # Module, lifecycle, event, health interfaces
│       ├── schemas/          # Zod validation schemas
│       └── errors/           # Standardized error model & serialization
│
├── backend/                  # @clue/backend
│   ├── package.json          # Package manifest with export map
│   ├── tsconfig.json         # References @clue/shared
│   └── src/
│       ├── index.ts          # Backend runtime entry point & subsystem exports
│       ├── app/              # Application host, lifecycle machine, shutdown manager
│       ├── core/             # DI container, module manager, event bus, config, logger
│       ├── api/              # Phase 4 Codex agent contracts & session boundaries
│       └── tests/            # Subsystem unit and integration test suites
│
├── frontend/                 # @clue/frontend
│   ├── package.json          # Package manifest with export map
│   ├── tsconfig.json         # References @clue/shared
│   └── src/
│       └── index.ts          # Frontend UI runtime entry point
│
├── infrastructure/           # External storage and provider adapters
├── scripts/                  # Operations and build automation tooling
├── tests/                    # Integration and boundary test suites
└── docs/                     # Architectural documentation
```

---

## 2. Package Responsibilities

| Package | Role | Allowed Dependencies |
| :--- | :--- | :--- |
| `@clue/shared` | Canonical home for cross-cutting types, interfaces, contracts, Zod schemas, and error definitions. | Zero internal workspace dependencies; utility libraries only (`zod`). |
| `@clue/backend` | Core backend runtime, DI container, module manager, event infrastructure, configuration, logging, and application host. | `@clue/shared`. Must **never** import `@clue/frontend`. |
| `@clue/frontend` | Presentation layer, client UI state, and user interaction handling. | `@clue/shared`. Must **never** import `@clue/backend`. |
| `infrastructure/`| Concrete external adapters (databases, cloud services, telemetry). | Implements contracts from `@clue/shared`; no core business logic. |
| `clue/index.ts` | Composition entry point. Mounts modules and coordinates lifecycle transitions. | `@clue/shared`, `@clue/backend`, `@clue/frontend`. No subsystem internals. |

---

## 3. Dependency Direction & Graph

All dependencies strictly point downward towards `@clue/shared`. Cross-subsystem interactions occur through explicit contracts and event envelopes, never through direct internal source imports.

```
       [ clue/index.ts (Composition Root) ]
                 /              \
                v                v
       [@clue/backend]    [@clue/frontend]
                \                /
                 v              v
           [   @clue/shared   ]
                 |
                 v
            [  Zod  ]
```

### Isolation Rules
1. **No Circular Dependencies**: Circular references between packages are disallowed.
2. **Horizontal Isolation**: `@clue/frontend` and `@clue/backend` have no build-time or runtime dependencies on each other.
3. **Purity of Shared**: `@clue/shared` must remain free of application business logic and platform-specific runtime assumptions.

---

## 4. Phase 4 / 4.1 Codex Orchestration Invariant

CLUE establishes OpenAI Codex (`codex app-server`) as its **exclusive AI agent orchestration engine**:
- **Codex Role**: Owns the agent reasoning loop, planning, tool selection, execution coordination, and task synthesis.
- **CLUE Core Role**: Owns hosting, module registry, dependency injection, event distribution, security sandboxing, per-user isolation (one `codex app-server` process + isolated `CODEX_HOME` per user), platform-managed API credential injection, standard MCP tool enforcement (`experimentalApi: false`), and 4-ID session/thread/turn persistence.
- **Strict Prohibition**: Alternative reasoning engines, provider fallbacks, homemade prompt loops, or secondary planners are prohibited.
- **Design Specifications**:
  - [Master Implementation Roadmap (Phases 5–14)](./MASTER_ROADMAP.md)
  - [ADR-001: Codex App Server Selection](./ADR_001_CODEX_APP_SERVER.md)
  - [Codex Integration Architecture](./CODEX_INTEGRATION_ARCHITECTURE.md)
  - [Codex Protocol Verification Report (Phase 5)](./CODEX_PROTOCOL_VERIFICATION.md)
  - [Codex Protocol Conformance](./CODEX_PROTOCOL_CONFORMANCE.md)

---

## 5. Plug-and-Play Provider Architecture & Codex Compatibility Boundary

Model providers will reside under `backend/src/services/providers/` with a manifest-driven plugin structure (`base/`, `google/`, `nvidia/`, and future vendor directories):
- **Manifest Discovery & Fault Isolation**: Each provider declares metadata, capabilities, and required env credential references in YAML (never raw secrets). `ProviderLoader` validates each manifest independently so an invalid provider fails without blocking valid providers.
- **Zero Central Coupling**: Registering a new provider requires no edits to central switch statements, Codex runtime internals, or frontend model selectors.
- **Explicit Compatibility Classification**: Provider connectivity to CLUE does **not** guarantee Codex runtime usability. Every provider/model is classified against pinned Codex configuration/wire rules as **(1) Directly Codex-compatible**, **(2) Usable via a separately tested compatibility gateway**, **(3) CLUE-connectable (non-Codex scope)**, or **(4) Not currently usable by Codex**. Google Gemini, Vertex AI, NVIDIA NIM, OpenAI Chat Completions, and OpenAI Responses are not interchangeable and remain **Unverified** until Phase 5/6 schema verification.

---

## 6. Modular Frontend Architecture & Boundaries

Target frontend module structure (`frontend/src/`):
- `app/` (`bootstrap/`, `providers/`, `router/`, `app.tsx`) — application shell and route guards.
- `core/` (`api/`, `state/`, `events/`, `configuration/`, `errors/`) — typed HTTP/SSE communication and normalized client error/state layers.
- `modules/` (`chat/`, `conversations/`, `providers/`, `approvals/`, `settings/`, `workspace/`) — independent feature modules driven by backend APIs and dynamic provider/model discovery.
- `components/` (`ui/`, `layout/`, `shared/`) and `styles/` — accessible design-system primitives and layout tokens.

UI framework and build tooling choices remain **Unverified / Deferred to Phase 10**. `@clue/frontend` may import only `@clue/shared` and never imports `@clue/backend` internals or raw Codex identifiers.

---

## 7. Build Strategy

The monorepo uses **TypeScript Project References** (`composite: true`) with `NodeNext` module resolution:

1. **Independent Build**: Each workspace package owns a `tsconfig.json` defining `rootDir: "./src"` and `outDir: "./dist"`.
2. **Build Sequencing**: Dependent packages reference `@clue/shared` via the `"references"` array. TypeScript automatically compiles `@clue/shared` before compiling `@clue/backend` or `@clue/frontend`.
3. **Coordination**: The root `tsconfig.json` solution references all three packages. Running `tsc -b` compiles the entire graph incrementally and places outputs inside each package's `dist/` directory.

---

## 8. Shared Contract Ownership

`@clue/shared` acts as the single source of truth for platform invariants:

- **Types (`src/types/`)**: Nominal brands (`UUID`, `CorrelationId`, `ModuleId`, `SemVer`), primitives, and functional `Result<T, E>` types.
- **Contracts (`src/contracts/`)**: Structural TypeScript interfaces for `ModuleMetadata`, `LifecycleContract`, `EventEnvelope`, and `HealthReporterContract`.
- **Schemas (`src/schemas/`)**: Runtime Zod schemas matching structural contracts, providing runtime boundary validation.
- **Errors (`src/errors/`)**: `ClueError` class and `SerializedClueError` contract. Internal stack traces and un-sanitized causes are strictly omitted from serializations.
