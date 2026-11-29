# DropTest
> Final integration: read [FINAL-HANDOFF](docs/FINAL-HANDOFF.md) and [technical pitch guide](docs/PITCH.md) before startup or release.


DropTest (formerly ChaosPilot) is a local-only resilience testing sandbox. It injects controlled HTTP-level faults into explicitly configured synthetic microservices and records how the system behaves before, during and after each experiment.

**Status: V1 Phase 4 is stable; V2 development is in progress.** See [docs/development-plan.md](docs/development-plan.md) and [docs/demo-guide.md](docs/demo-guide.md).

> DropTest performs controlled HTTP-level fault injection in a local synthetic microservice sandbox. It is **not** production infrastructure chaos engineering.

## What it does

- Compose defines 7 local containers: frontend, backend, gateway, checkout, payment, inventory and the imported-app runner.
- The browser talks only to the frontend/backend on localhost. The frontend never calls the gateway.
- Checkout calls Payment and Inventory through the internal gateway. The gateway only proxies allowlisted service names from `config/services.json`.
- Supported fault types: `LATENCY`, `TIMEOUT`, `UNAVAILABLE` (HTTP 503). Targets: `payment` or `inventory`.
- One active experiment at a time. Gateway owns fault expiry. SQLite persists experiment history in a Docker volume.
- Optional V2 GitHub flow supports authorized repository selection, pinned commit imports, per-repository execution consent and a constrained runner for a narrow FastAPI workload contract. Generic project discovery and arbitrary service topologies are not implemented.

## Prerequisites

- Docker Engine + Docker Compose v2
- A local `.env` file (copy from `.env.example` and set tokens)
- For browser E2E/dev: Node.js 22+ and Chrome installed

## Quick start

```powershell
copy .env.example .env
# Set OPERATOR_TOKEN, GATEWAY_CONTROL_TOKEN and RUNNER_CONTROL_TOKEN to separate long random values

docker compose up --build -d --wait
```

Open the dashboard: <http://127.0.0.1:3000>

The backend API is also on <http://127.0.0.1:8000>. Internal services (gateway 8080, checkout/payment/inventory 8000 and runner 9000/8100) are not published to the host.

## Operator token

Protected experiment APIs require `X-Operator-Token`. In the dashboard, click **Set operator token** and paste the value from your local `.env`. The token is kept in browser memory only — not localStorage, not sessionStorage, not bundled.

## Shutdown / restart

```powershell
# Stop containers (preserves SQLite volume/history)
docker compose down

# Start again
docker compose up -d --wait

# Offline demo start (no build, no pull, preserves volume)
docker compose up -d --no-build --pull never --wait
```

Never run `docker compose down -v`, Docker system prune, or destructive database cleanup unless you intentionally want to erase local history.

## Safety rules (non-negotiable)

- Faults may only target services in `config/services.json` (`checkout`, `payment`, `inventory`); no arbitrary or external URLs.
- V1 fault types: `LATENCY`, `TIMEOUT`, `UNAVAILABLE`.
- Maximum fault duration: `120` seconds. Checkout dependency timeout: `4000` ms.
- Only one experiment may be active at a time.
- Every injected fault has automatic gateway-owned expiry.
- No privileged containers and no Docker socket mounts.
- No credentials in tracked files. `OPERATOR_TOKEN` and `GATEWAY_CONTROL_TOKEN` are separate secrets.
- Imported code requires explicit per-repository consent and runs only in the constrained runner; the default `runc` shares the host kernel, so this remains a reviewed local demo boundary, not a public multi-tenant sandbox.

## Repository layout

| Path | Purpose |
| --- | --- |
| `frontend/` | React/Vite/TypeScript/Tailwind dashboard on `127.0.0.1:3000` |
| `backend/` | FastAPI public API on `127.0.0.1:8000` |
| `fault-engine/` | Internal HTTPX pass-through gateway on `8080` |
| `sample-app/` | Checkout, Payment and Inventory services |
| `config/services.json` | Fixed service registry / allowlist |
| `contracts/` | Public API, gateway boundary and database schema |
| `tests/integration/` | Cross-container and host tests |
| `docs/` | Phase plan and demo guide |

## Tests

```powershell
# Integration (inside Compose network)
docker compose exec -T backend pytest /tests/test_phase1.py -v
docker compose exec -T backend pytest /tests/test_phase2.py -v
docker compose exec -T backend pytest /tests/test_phase3.py -v
docker compose exec -T backend pytest /tests/test_phase4_gate.py -v

# Host tests (from repo root)
python -m pytest tests/integration/test_host_boundary.py -v
python -m pytest tests/integration/test_phase2_host.py -v
python -m pytest tests/integration/test_phase3_host.py -v

# Frontend
cd frontend
npm test
npm run build
npm run test:e2e
```

## Test before you commit (CLI)

`cli/chaospilot.py` runs the same fault test on the code in your current folder, before you commit it. It uses only the Python standard library and talks to a running ChaosPilot.

```powershell
set CHAOSPILOT_TOKEN=<OPERATOR_TOKEN from .env>
cd C:\path\to\your\project
python C:\Users\hp\DropTest\cli\chaospilot.py test
```

It prints what it found, the plan, the result against the plan's pass/fail limits and an evidence card, and compares with your previous run of the same folder. Exit code `0` means the plan passed, `1` failed, `2` could not run. Options: `--fault`, `--target`, `--duration`, `--ai` (ask Groq; sends names only, never code). `pack --list` shows exactly which files would be sent; `.git`, `.env*`, keys, virtual environments and `node_modules` never are. `install-hook` adds a Git `pre-commit` (or `--hook pre-push`) hook that runs the test first; skip it once with `git commit --no-verify`.

## Known limits

- Local synthetic sandbox only; not a production chaos platform.
- Single active experiment; fixed allowlist targets.
- Frontend bundle is ~636 kB minified (build warning only); acceptable for local demo.
- Focused frontend pins were updated to patched React Router 6, PostCSS, Vite 6 and Vitest 2 releases. `npm audit` still reports 8 advisories (5 moderate, 1 high, 2 critical; 2 moderate affect production dependencies); npm identifies React Router 7 and Vitest 5 as the remaining major-upgrade paths, so they were not forced into this stable V1 stack.
- `docker compose up --build -d --wait` can occasionally report an exit code despite all containers becoming healthy; confirm with `docker compose ps`.
