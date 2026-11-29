# ChaosPilot demo guide

ChaosPilot performs controlled HTTP-level fault injection in a local synthetic microservice sandbox. It is **not** production infrastructure chaos engineering.

## Prerequisites

- Docker Engine + Docker Compose v2
- Repo at `C:\Users\monda\Desktop\ChaosPilot` (or your local clone)
- `.env` created from `.env.example` with long random values for `OPERATOR_TOKEN` and `GATEWAY_CONTROL_TOKEN`
- Chrome installed (only needed for automated browser E2E; normal demo uses any browser)

## Start / stop

```powershell
# First start (or rebuild after code changes)
docker compose up --build -d --wait

# Normal start (existing images)
docker compose up -d --wait

# Offline demo start (no build, no pull, preserves SQLite volume)
docker compose up -d --no-build --pull never --wait

# Stop (preserves SQLite volume/history)
docker compose down
```

Never run `docker compose down -v`, `docker system prune`, or delete the SQLite volume during demo prep.

## Local addresses

| What | Address | Notes |
| --- | --- | --- |
| Dashboard | http://127.0.0.1:3000 | Main demo UI |
| Backend API | http://127.0.0.1:8000 | Public API, also used by Nginx proxy |
| Gateway / sample apps | not published | Internal Docker network only |

## Operator token setup

1. Open http://127.0.0.1:3000.
2. Click **Set operator token** (sidebar).
3. Paste the `OPERATOR_TOKEN` value from your local `.env`.
4. Click **Save token**.

The token is kept in browser memory only. Refreshing the page clears it; re-enter it and the dashboard recovers active experiment state from the backend.

## 3-minute demonstration sequence

1. **Overview (20s)** — Show “Local Sandbox”, 3/3 services healthy, topology (checkout → gateway → payment/inventory). Point out only localhost 3000/8000 are exposed.
2. **Create experiment (30s)** — Go to Create experiment. Name: `demo-latency`. Target: `payment`. Fault: `LATENCY`. Added latency: `1500 ms`. Duration: `20 s`. Show safety summary (baseline required, gateway owns expiry, manual stop safe).
3. **Baseline (20s)** — Start experiment. Show BASELINE phase and healthy checkout latency samples.
4. **Injected fault (20s)** — Show RUNNING phase, countdown, latency chart rising to ~1.6s while inventory stays normal. Explain error rate stays low because latency is within checkout timeout.
5. **Recovery and report (40s)** — Wait for automatic expiry. Show RECOVERING/COMPLETED, recovery observed, final report comparison. Open History and the persisted report.
6. **Close (10s)** — Show no active fault, history preserved. Mention UNAVAILABLE returns 503 without forwarding; TIMEOUT withholds past checkout deadline and returns 504.

## The three fault types

| Fault | What it does | Typical signal |
| --- | --- | --- |
| `LATENCY` | Adds delay before gateway forwards to selected dependency | Higher checkout latency, usually still successful if under timeout |
| `TIMEOUT` | Withholds response past checkout deadline, then gateway returns 504 | Timeouts/errors; timed-out upstream request is not forwarded after withhold |
| `UNAVAILABLE` | Gateway returns HTTP 503 without forwarding | Fast failure, high error rate, no dependency latency sample |

All faults target only `payment` or `inventory` transaction paths through the allowlisted gateway. Health/control paths remain unaffected.

## Actual measured experiment example

From a real browser-run demo (Payment, LATENCY, 1500 ms, 20 s, automatic expiry):

| Phase | Requests | Median latency | P95 latency | Error rate | Timeouts | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Baseline | 20 | 150.97 ms | 424.22 ms | 0.0% | 0 | sufficient |
| During fault | 12 | 1661.02 ms | 1786.60 ms | 0.0% | 0 | sufficient |
| After/recovery | 3 | 70.87 ms | 73.97 ms | 0.0% | 0 | insufficient data |

- Latency degradation: **1510.05 ms** (during median minus baseline median)
- Recovery observed: **true**
- Recovery time: **2.23 s**
- Recovery threshold: **848.44 ms**

Screenshots from real runs are in `docs/screenshots/` (`overview.png`, `configuration.png`, `live-experiment.png`, `completed-report.png`, `history.png`). Browser E2E captures use the `drop-test-e2e-` prefix so they do not overwrite these demo references.

## Known limitations

- Local synthetic sandbox only; no production systems.
- One active experiment at a time; targets limited to `payment`/`inventory`.
- Metrics are from synthetic checkout probes (~1/s), not real user traffic.
- Recovery window is short (up to 20s); after-phase may be marked insufficient when few samples are collected.
- Frontend bundle is ~636 kB minified (build warning only).
- npm audit reports dev/build dependency vulnerabilities; no broad automatic upgrades were applied before demo.

## Troubleshooting / recovery

```powershell
# Check container status
docker compose ps

# Check backend/gateway health
curl http://127.0.0.1:8000/health
docker compose exec -T backend python -c "import os,urllib.request; t=os.environ['GATEWAY_CONTROL_TOKEN']; r=urllib.request.Request('http://gateway:8080/internal/faults',headers={'X-Gateway-Control-Token':t}); print(urllib.request.urlopen(r,timeout=10).read().decode())"

# If UI says token required/invalid
# Re-enter OPERATOR_TOKEN from .env in the dashboard (memory-only by design).

# If stack is unhealthy, restart without deleting volume
docker compose down
docker compose up -d --wait

# Offline-safe restart
docker compose up -d --no-build --pull never --wait

# View logs
docker compose logs --tail=100 backend gateway frontend
```

If a fault appears stuck, check gateway `/internal/faults` from inside the Compose network (command above). The gateway owns fault expiry; backend restart reconciles interrupted experiments as failed and clears active gateway fault. Never use `docker compose down -v`.