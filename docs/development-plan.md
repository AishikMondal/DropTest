# Development plan

Original Phase 0–5 roadmap is retained. Additional work is tracked as subphases rather than new top-level phases. New behaviour gets a test first, then implementation. Checkboxes are ticked only after the check was actually executed.

## Phase 0 — Foundation (complete)

- [x] Inspect repository and Git status
- [x] Verify Docker Engine, Docker Compose, Git, Node.js and Python
- [x] Preserve existing files and report blockers
- [x] Create logical directory structure
- [x] Create `README.md`, `AGENTS.md`, `.gitignore`, `.env.example`
- [x] Document public API and internal gateway boundary in `contracts/`
- [x] Document planned SQLite tables
- [x] Create phase-wise progress checklist

## Phase 1 — Core application (complete)

### 1.1 Reconcile Phase 0 contracts

- [x] Apply `/api/v1` base path, ports `8000`/`3000`/`8080`, V1 fault types and auth split to contracts

### 1.2 Tests first

- [x] Write integration tests for backend health, service listing and service health
- [x] Write tests for Payment/Inventory responses and Checkout dependency outcomes
- [x] Write tests for gateway allowlist rejection and proxy audit headers
- [x] Write tests for operator and gateway-control authorization
- [x] Write host-side test for unpublished ports and Compose security settings

### 1.3 Implementation

- [x] Add `config/services.json` fixed registry
- [x] Add FastAPI backend with health, services, service health, checkout and protected operator status
- [x] Add Payment and Inventory sample services with synthetic transactions
- [x] Add Checkout service that calls both dependencies through the gateway
- [x] Add HTTPX pass-through gateway with allowlist, bounded timeout and audit logging
- [x] Add five Dockerfiles, pinned requirements and root `docker-compose.yml`

### 1.4 Verification

- [x] Run `docker compose config --quiet`
- [x] Run `docker compose up --build -d` and `docker compose ps`
- [x] Run integration tests inside the Compose network (17 passed)
- [x] Run repeated healthy checkout requests inside the Compose network
- [x] Inspect gateway logs for proxy evidence
- [x] Verify only backend is published; no privileged mode or Docker socket mount

## Phase 2 — Fault engine (complete)

- [x] Wrote Phase 2 integration tests (`tests/integration/test_phase2.py`, `tests/integration/test_phase2_host.py`) before implementation; added TIMEOUT no-forward semantics test during verification
- [x] Implemented gateway fault lease: LATENCY/TIMEOUT/UNAVAILABLE, single active fault, monotonic expiry, retired experiment IDs, stale-stop protection, concurrency lock
- [x] Implemented control API: `POST/GET/DELETE /internal/faults` behind `X-Gateway-Control-Token`
- [x] Added small backend gateway client (`backend/gateway_client.py`); no public fault-control API exposed
- [x] Restricted targets to `payment`/`inventory` transaction paths; health/control/unaffected services unchanged
- [x] Hardened proxy: `follow_redirects=False`, strips operator/gateway control tokens from upstream headers
- [x] TIMEOUT semantics fixed and verified: gateway withholds then returns 504 without forwarding (prevents timed-out upstream execution)
- [x] Host reachability blocker root cause: with backend only on an `internal: true` network, Docker Desktop Windows did not forward `127.0.0.1:8000` (container healthy, binding present, no host LISTEN). Confirmed by temporarily attaching backend to a non-internal network, which restored host access.
- [x] Minimal fix: two networks — `internal` (`internal: true`) for gateway/checkout/payment/inventory (+ backend for gateway access) and `access` (normal bridge) for backend host publishing only. Backend remains published on `127.0.0.1:8000`; no internal service ports exposed.
- [x] `docker compose -f docker-compose.yml config --quiet` passed
- [x] `docker compose -f docker-compose.yml up --build -d --wait` succeeded; all five containers healthy
- [x] Phase 1 integration regression: 17 passed (`tests/integration/test_phase1.py`)
- [x] Phase 1 host boundary: 5 passed (`tests/integration/test_host_boundary.py`)
- [x] Phase 2 integration: 10 passed (`tests/integration/test_phase2.py`)
- [x] Phase 2 host-side: 2 passed (`tests/integration/test_phase2_host.py`) — gateway restart clears faults; expiry works while backend stopped

## Phase 3 — Experiments and persistence (not started)

- [ ] Tests for experiment lifecycle, conflict handling and one-active rule
- [ ] Implement `experiments` and `experiment_events` tables from `contracts/database.md`
- [ ] Enforce one active experiment at the database boundary
- [ ] Protect experiment APIs with `X-Operator-Token`

## Phase 4 — Metrics collection (not started)

- [ ] Tests for before/during/after observations
- [ ] Implement custom Python metrics collector
- [ ] Store and expose `observations`

## Phase 5 — Frontend and final verification (not started)

- [ ] Tests for dashboard rendering and experiment controls
- [ ] React/Vite/Tailwind dashboard on port `3000` with Recharts
- [ ] Poll `/api/v1` only; never call the gateway directly
- [ ] Final integration verification and documented known limits before any commit
