# CLUE — Modular AI Agent Platform

CLUE is a modular, extensible AI agent platform built with Node.js, TypeScript, and an ESM monorepo architecture.

---

## Workspace Structure & Directory Responsibilities

| Directory | Responsibility | Architectural Rules |
| :--- | :--- | :--- |
| `frontend/` | User interface and presentation layer. | Must **not** import backend internals; interacts only via contracts/APIs. |
| `backend/` | Application business logic, agent orchestration, and API services. | Must **not** import frontend internals; exposes contract-driven interfaces. |
| `shared/` | Cross-cutting types, domain models, schemas, and contract interfaces. | Must **not** depend on `frontend` or `backend`; pure and dependency-minimal. |
| `infrastructure/`| External integrations, storage drivers, hosting, and platform adapters. | Must **not** contain business logic; implements interfaces defined by core layers. |
| `scripts/` | Operational scripts, build automations, and migration tooling. | Standalone tooling for maintenance and CI workflows. |
| `tests/` | End-to-end integration and system-level test suites. | Tests module integration against contracts. |
| `docs/` | Architectural design records, contract specs, and developer documentation. | Living documentation and architecture decisions. |

---

## Architectural Boundaries & Isolation Rules

1. **Frontend Isolation**: The `frontend` package must never import internal implementation details or files from `backend`. Communication is strictly asynchronous over defined client-server contracts.
2. **Backend Isolation**: The `backend` package must never import `frontend` components, hooks, or assets.
3. **Shared Purity**: The `shared` workspace must remain completely decoupled from runtime layers (`frontend`, `backend`, `infrastructure`). It houses common interfaces, data contracts, and validation schemas.
4. **Infrastructure Boundary**: The `infrastructure` package must never become a dumping ground for business logic. It provides concrete adapters for external services and persistence.
5. **Composition Root**: The root `index.ts` remains strictly an application composition entry point responsible for assembling subsystems via explicit contracts and lifecycle management, never a monolithic script.
6. **Single Lifecycle Authority**: The lifecycle vocabulary and transition table are owned by `shared/src/contracts/lifecycle.ts`. Backend, frontend, and the composition root transition only through `isValidLifecycleTransition()`; no layer defines its own state names.
7. **Explicit Contracts**: All cross-module communication must utilize explicit types, schemas, and interface definitions.

---

## Development Tooling

- **Requirements**: Node.js `>=22.18.0 <23` (`engines`). `.nvmrc` pins the minimum supported release, `22.18.0`, which is also what CI installs. Node's native TypeScript type stripping is used to run the test suites, so an older 22.x release will not work.
- **Install**: `npm install`
- **Type Check**: `npm run type-check` (runs `tsc --noEmit` per project under strict TypeScript rules)
- **Build**: `npm run build` (outputs compiled declarations and JS to `dist/`)
- **Dev**: `npm run dev` (executes root composition entry point via `tsx`)
- **Test**: `npm run test` (executes tests using Node.js native test runner)
- **Codex protocol schemas**: `npm --workspace=@clue/backend run codex:generate-schemas` (regenerates the gitignored artifacts from the pinned `@openai/codex` CLI), then `npm --workspace=@clue/backend run codex:check-conformance` (fails when the handwritten Codex wire contracts drift from those schemas; see `docs/CODEX_PROTOCOL_CONFORMANCE.md`)

### Dev runner

`npm run dev` starts the managed development runtime: it registers the backend and
frontend modules through the backend module registry, starts them through the
application host, and keeps the process alive until it receives `SIGINT` or `SIGTERM`.
On either signal it runs the graceful shutdown sequence (module deactivation before
container disposal) and exits `0`. If startup fails, it stops whatever was started
and exits `1`. No port is bound by the runner itself.

Startup and shutdown are serialized: a signal that arrives while `init()` or
`start()` is still running is recorded, startup is allowed to settle, and the
shutdown then runs exactly once. Signals that arrive after a shutdown has been
requested are ignored, so cleanup never runs twice.

### TypeScript projects

| Project | Contents | Output |
| :--- | :--- | :--- |
| `tsconfig.base.json` | Shared strict compiler options | — |
| `shared/tsconfig.json` | Shared package sources | `shared/dist` |
| `backend/tsconfig.json` | Backend production sources | `backend/dist` |
| `backend/tsconfig.test.json` | Backend tests only | `backend/dist/tests` |
| `frontend/tsconfig.json` | Frontend package sources | `frontend/dist` |
| `tsconfig.json` | Composition root | `dist` |
| `tsconfig.test.json` | Root integration tests | — (`noEmit`) |

Backend tests are compiled by a project that is separate from production sources, so a
production build never emits test code. A compile-time table in
`shared/src/schemas/conformance.ts` proves that every schema still matches its
contract; `tests/schema-conformance.test.ts` covers the runtime behaviour.

The backend test suite includes `backend/src/tests/codex-conformance.test.ts`, which
compares the Codex wire contracts with the schemas generated by the pinned CLI. When
`backend/protocol/codex/` has not been generated yet, that suite generates the schemas
into a temporary directory from the pinned binary.
