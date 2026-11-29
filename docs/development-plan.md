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

## Phase 3 — Experiments and persistence (complete)

- [x] SQLite persistence in `backend/db.py` using stdlib `sqlite3`; three agreed tables + additive `idempotency_keys`; WAL, foreign keys, indexes, parameterized queries
- [x] Database-level one-active-experiment enforcement via partial unique index on `status IN ('pending','running')`
- [x] Named Docker volume `chaospilot-data` mounted at `/data`; `DATABASE_PATH=/data/chaospilot.db`
- [x] Experiment lifecycle manager (`backend/experiment_manager.py`): STARTING→BASELINE→RUNNING→RECOVERING→COMPLETED, plus STOPPED/FAILED
- [x] 20s baseline, requires >=15 successful checkout observations with no observed errors before fault injection
- [x] Async collector ~1 req/sec with bounded timeout; records actual timestamps, checkout/dependency durations, HTTP status, app outcome, timeout/error, experiment ID, phase
- [x] HTTP 200 with `transaction.status=failed` counted as application failure
- [x] Metrics: median, p95 (nearest-rank ceil(p/100*n)), error rate, timeout count, request count, latency degradation, recovery time; null/insufficient data reported explicitly
- [x] Recovery: 3 consecutive successful post-fault checkout probes with latency <= max(2*baseline_p95, baseline_p95+100ms); recovery-not-observed reported explicitly
- [x] Safety: gateway-owned expiry preserved, manual stop during baseline/fault/recovery, no delayed activation after cancellation, no fault extension by retries, uncertain gateway ack resolved by inspecting authoritative gateway state, active slot not released while cleanup uncertain, backend restart marks interrupted experiments failed and reconciles gateway before accepting new experiments, gateway restart during experiment detected/handled
- [x] Public REST APIs under `/api/v1` with `X-Operator-Token`: create/list/get/observations/stop/live metrics; idempotent creation via `Idempotency-Key`; repeated stop safe
- [x] Verification (sequential final run): Phase 1 integration 17 passed, Phase 2 integration 10 passed, Phase 3 integration 14 passed (41 total); host boundary 5 passed; Phase 2 host 2 passed; Phase 3 host 4 passed. Total 52 passed, 0 failed.
- [x] Persistence after backend restart verified (host test). Backend restart during active experiment marks failed and reconciles gateway (host test). Gateway restart during experiment handled (host test). Insufficient/unhealthy baseline fails experiment (host test).
- [x] Localhost backend access, 5 containers healthy, internal network `internal:true`, no active fault confirmed.

## Phase 4 — Integrity gate, dashboard and Docker integration (complete)

- [x] Gate: replaced defective `idx_experiments_one_active ON experiments(status) WHERE status IN ('pending','running')` with `ON experiments((1)) WHERE status IN ('pending','running')`; migration drops old index, retains newest active row, marks older duplicates `failed` with an event, never deletes history
- [x] Gate: `idempotency_keys.request_hash` added (ALTER TABLE for existing DBs); same key + different config returns 409, same config replays original experiment
- [x] Gate: active experiment detail exposes `duration_seconds`; stop-during-activation race covered by real test
- [x] Gate tests: `tests/integration/test_phase4_gate.py` — 5 passed (legacy defect/migration, new DB enforcement, history survives migration, idempotency mismatch, stop-during-in-flight-activation leaves no fault)
- [x] Frontend: React 18/Vite 6/TypeScript 5/Tailwind 3/Recharts 2/Lucide, pinned deps + `package-lock.json`; structure includes `src/pages`, `src/components`, `src/api`, `src/hooks`, tests, Dockerfile, nginx.conf
- [x] UI: dark theme, Local Sandbox label, Overview/Create/Live/History views, topology, charts, countdown from authoritative `fault_activated`, polling, refresh recovery (token memory-only), report comparison, honest insufficient-data/null handling, error-rate fraction converted once to percent
- [x] Frontend tests: 17 passed (`vitest`); TypeScript + Vite production build passed
- [x] Docker: frontend on `127.0.0.1:3000:80`, Nginx serves build and reverse-proxies `/api` + `/health` same-origin; frontend on `access` only; gateway/sample internal only; SQLite volume preserved; 6 containers healthy
- [x] Real browser E2E (Playwright Core + installed Chrome, no browser download): token entry, create real experiment, live charts/countdown, stop, refresh recovery, history/report readable, screenshots captured; token not in localStorage/sessionStorage/DOM, gateway control token never in browser
- [x] Backend regression (sequential): Phase 1 17 passed, Phase 2 10 passed, Phase 3 15 passed, Phase 4 gate 5 passed
- [x] Verification: 6 healthy containers, no active fault, localhost backend/dashboard access, frontend network `chaospilot_access` only, gateway `chaospilot_internal` only, backend both

## Notes / residual risk

## V2 status (in progress)

The repository already includes GitHub user authorization, authorized repository search, branch/commit resolution, consented exact-commit imports, and a constrained runner for the fixed FastAPI transaction fixture contract. The Workspace also displays the resolved author and available GitHub check-run names/statuses; unavailable check permissions are shown as unavailable rather than as an empty successful result. GitHub credentials are optional, and the current local environment reports GitHub as not configured.

Still open from the V2 objective: generic repository discovery and runtime manifests, build/test pipeline stages, generic allowlisted service targets, trusted-runner CPU/memory telemetry, evidence-backed AI recommendations, and equivalent-run commit comparison. The imported-code runner defaults to `runc`, which shares the host kernel; it remains a local reviewed-demo boundary and is not suitable for public multi-tenant execution.

Frontend dependency review applied focused non-major updates for React Router 6, PostCSS, Vite 6 and Vitest 2. Eight npm advisories remain; npm's suggested complete fixes require React Router 7 and Vitest 5 major upgrades, which were deferred to avoid destabilizing the V1 dashboard.

- Phase 3 idempotency test updated to use a fixed name so it exercises same-config replay under the stricter Phase 4 idempotency contract (same key + different config now correctly 409).
- Probe cadence fixed to 1s from probe start, preventing cold-start latency from consuming the 20s baseline sample budget.
- Frontend bundle is a single 636 kB minified chunk (build warning only); acceptable for local sandbox, could be code-split later.
- `docker compose up --build -d --wait` can emit an intermittent compose exit-code-1 despite all containers healthy; verified with `docker compose ps` and a follow-up wait.
