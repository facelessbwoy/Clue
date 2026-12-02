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
6. **Explicit Contracts**: All cross-module communication must utilize explicit types, schemas, and interface definitions.

---

## Development Tooling

- **Type Check**: `npm run type-check` (runs `tsc --noEmit` under strict TypeScript rules)
- **Build**: `npm run build` (outputs compiled declarations and JS to `dist/`)
- **Dev**: `npm run dev` (executes root composition entry point via `tsx`)
- **Test**: `npm run test` (executes tests using Node.js native test runner)
