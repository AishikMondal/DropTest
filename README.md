# ChaosPilot

Local-only resilience testing for small HTTP services. ChaosPilot will inject controlled failures into explicitly configured sample services and record how the system behaves before, during and after each experiment.

**Status: Phase 1 — core application (complete and verified).** Phase 0 foundation is complete. See [docs/development-plan.md](docs/development-plan.md).

## Layout

| Path | Purpose |
| --- | --- |
| `frontend/` | Future dashboard (React, TypeScript, Vite, Tailwind, Recharts) on port `3000` |
| `backend/` | FastAPI public API on `127.0.0.1:8000`; only host-published container |
| `fault-engine/` | Internal pass-through gateway on `8080`; becomes fault injector in Phase 2 |
| `sample-app/` | Checkout, Payment and Inventory services |
| `config/services.json` | Fixed service registry / allowlist |
| `contracts/` | Public API, gateway boundary and database schema |
| `tests/integration/` | Cross-container integration tests |
| `docs/` | Phase plan |

## Current Phase 1 behaviour

- Backend exposes `/health`, `/api/v1/services`, per-service health and a synthetic checkout endpoint.
- Checkout calls Payment and Inventory **through the gateway** and returns their real outcomes.
- Gateway proxies only allowlisted service names from `config/services.json`; it never accepts a destination URL.
- Operator-protected public APIs use `X-Operator-Token`; gateway control uses the separate `X-Gateway-Control-Token`.

Fault injection, experiments, metrics persistence and the frontend are intentionally **not** implemented yet.

## Safety rules (non-negotiable)

- Faults may only target services in `config/services.json` (`checkout`, `payment`, `inventory`); no arbitrary or external URLs.
- V1 fault types: `LATENCY`, `TIMEOUT`, `UNAVAILABLE` (HTTP 503).
- Maximum fault duration: `120` seconds. Checkout dependency timeout: `4000` ms.
- Only one experiment may be active at a time (enforced in Phase 3).
- Every injected fault must have its own automatic expiry (Phase 2).
- No privileged containers and no Docker socket mounts.
- No credentials in tracked files; copy `.env.example` to ignored `.env` and set local tokens.

## Decisions

Beginner-friendly summary: the browser only talks to the backend. The backend is the single public door; it asks the private gateway to reach sample services. The gateway looks up a fixed name in a local config file instead of trusting a URL from a request, so a request cannot redirect faults to an external host. The two tokens are different on purpose: an API operator is not automatically allowed to control the fault engine.

API and data contracts live in [contracts/](contracts/).
