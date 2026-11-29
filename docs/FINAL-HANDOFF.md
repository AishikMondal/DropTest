# DropTest final integration candidate

## Provenance and branch reconciliation

Remote repository: AishikMondal/DropTest. The uploaded ChaosPilot.zip has local HEAD `94ce617` plus uncommitted work, and contains the Git objects for `99dfe6658de0c389e10435930ab3835cc870c2e2` (verified remote main). GitHub comparison shows `feat/landing-page` (9a1d851) is 0 ahead / 5 behind main; `feat/v2-github` (591b5d6) is 0 ahead / 3 behind. The branch list's second page was empty. Both histories are included in that main revision. The delivered source is a three-way reconciliation of the ZIP and main, preserving their distinct reviewed-demo, advisor, CLI and comparison features. Six overlapping source/test files needed manual reconciliation. It is not a new GitHub commit; no remote mutation occurred.

## What was added or corrected

- Interactive landing benchmark explorer using historical V1 results, clearly distinguished from live health.
- Mission Control cards for active phase's error rate, observed probe rate, P95, median, average, P99 availability and count; phase-colored actual latency chart, execution timeline with motion only for a running stage; responsive navigation and report tables.
- Runner-only cgroup v2 CPU counters, memory usage and limit via authenticated `/internal/telemetry`; backend records observations for imported runs. CPU is relative to one core, includes runner overhead. No host-wide metrics and no claim of a Prometheus integration.
- Reviewed demo passes an approved SLO plan into the real experiment lifecycle, so its completed report can display deterministic evidence and a follow-up verification recommendation. The optional Groq planner remains in the GitHub workspace.
- More repository-independent static discovery: framework/route hints, dependency names and runtime manifests. No invented dependency when none is detected. Execution remains fixed to the reviewed FastAPI transaction contract and the two configured HTTP dependency targets.
- Both existing comparison APIs retained, with configuration checks. Persisted demo comparison distinguishes source-tree digests from real Git commit SHAs. Missing measurement and incompatible fault configurations do not count as success.
- Outcome absence no longer becomes zero error rate; sample rate uses elapsed time between probes, not a count divided by an arbitrary duration; no P99 with fewer than 100 samples. Missing or very small passing samples cannot be a definitive SLO pass.

## Launch on Windows

Do not extract on top of a live checkout. Use the source ZIP in a separate folder, or apply the provided patch on a clean branch based exactly on the remote SHA above. Copy your existing `.env` locally; it is deliberately excluded from the ZIP. Keep operator, gateway and runner secrets distinct. Set any missing token locally to a cryptographically random value. Optional GitHub settings and Groq key are in `.env.example`. Do not print real keys or paste them into logs. Rotate any credentials included in an earlier shared archive.

Docker Desktop must be running. Stop active experiments before recreating services. The Compose project name is `chaospilot`, so a fresh folder will reuse the original project name/volumes unless explicitly changed. Do not run two copies of the same project simultaneously. Do not remove volumes.

```powershell
# Run from the extracted DropTest folder (or patched worktree)
docker compose -f docker-compose.yml config --quiet
docker compose -f docker-compose.yml up --build -d --wait
docker compose -f docker-compose.yml ps
Invoke-RestMethod http://127.0.0.1:8000/health
Start-Process http://127.0.0.1:3000
```

If `--wait` exits nonzero, inspect `ps` and service logs before starting an experiment. Do not bypass health checks. If GitHub is unconfigured, use Reviewed demo. For real GitHub sign-in, create/install the GitHub App on explicitly approved repositories; set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_APP_SLUG`, `PUBLIC_BASE_URL=http://127.0.0.1:3000`, `COOKIE_SECURE=false` for localhost; callback `http://127.0.0.1:3000/api/v1/auth/github/callback`; repository Metadata, Contents and Checks read permissions. The application requires push/admin access and explicit consent before import. Set `GROQ_API_KEY` only locally if desired; opt in to sending limited discovery metadata. No AI key is required for the reviewed demo.

## Acceptance gate BEFORE pushing

```powershell
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
# Run sequentially. Do not parallelize fault tests.
docker compose -f docker-compose.yml exec -T backend pytest /tests/test_phase1.py /tests/test_phase2.py /tests/test_phase3.py /tests/test_phase4_gate.py -q
docker compose -f docker-compose.yml exec -T backend pytest /tests/test_v2_github.py /tests/test_v2_runner.py /tests/test_v2_advisor.py /tests/test_v2_local.py -q
# Host tests need local Python pytest/httpx and Docker Desktop.
python -m pytest tests/integration/test_host_boundary.py tests/integration/test_phase2_host.py tests/integration/test_phase3_host.py tests/integration/test_v2_local_cli_host.py -q
# Focused pure regression tests use the backend requirements and host Python.
$env:PYTHONPATH = 'backend'
python -m pytest tests/unit/test_final_merge.py -q
Remove-Item Env:PYTHONPATH
npm --prefix frontend run test:e2e
npm --prefix frontend run test:reviewed-demo
docker compose -f docker-compose.yml ps
git diff --check
```

The reviewed-demo browser script launches both source revisions, performs an unavailable-dependency experiment, opens the comparison and screenshots the actual pages. Run it after the V1 E2E stops and the stack is idle. The result must come from measured runs, not a required fabricated 'Improved' label. Confirm that reports are readable at 1440px and mobile sizes, no browser errors, no active fault or busy runner. Inspect screenshot credentials and run dependency audits before public release. Existing security advisories remain unresolved; no major framework upgrade attempted.

## Actual verification in the preparation environment

- TypeScript 5.7.2 `tsc --noEmit` passed using the archived JS dependencies.
- 10 new focused Python regression tests passed (including RED/GREEN reproduction of missing outcome and insufficient SLO evidence problems).
- Existing isolated suites: 17 advisor tests (five live API tests deselected), 19 GitHub auth/API tests (one running-backend test deselected), 18 import/runner validation tests (13 runtime tests deselected). Total 64 Python tests passed, 19 runtime-dependent tests not executed. GitHub/model HTTP transports are fake for these tests. Host Python packages differ from the pinned Docker image; production Docker verification is still required.
- Real HTTP smoke: five reviewed service processes on loopback using temporary config/database, no imported runner. POST experiment returned 201; baseline -> running -> recovering -> completed; gateway active fault null. 500 ms latency, duration 10 s. Baseline 20 requests median 28.32 ms / P95 66.05 ms; during 10 requests median 521.71 ms / P95 537.39 ms; after 3 requests median 26.22 ms / P95 35.91 ms. Median degradation 493.39 ms; recovery 2.07 s. Errors zero in all phases. P99 unavailable for all phases (under 100 samples); after phase limited sample. These are measured on the preparation environment only, not a production benchmark.
- Docker is not installed in the preparation environment. The archive's frontend native binaries target Windows; npm registry access was unavailable, so the final Vite build and Vitest suite were not executed here. A temporary offline JS/Tailwind QA bundle was assembled, but Chromium blocked loopback navigation by policy. No final browser render/visual acceptance claim. Historical screenshots in the source are previous runs, not new screenshots of this candidate.

## Boundaries and known limitations

This is a local hackathon candidate, not a public service. The default runc runner shares the host kernel; even gVisor is not an automatic multi-tenant safety guarantee. Never execute arbitrary untrusted imports or pass credentials to them. Only root main.py with the supported dependencies, `/health` and `/api/v1/transactions` workload currently runs. Generic discovery is heuristic; discovered services are not verified runnable targets. The fixture's two revisions are source snapshots, not asserted GitHub commits. The CLI can test approved local source before committing. Repository build/test commands are not executed. GitHub checks are existing remote check metadata. CPU/memory telemetry implementation has focused counter tests but awaits Docker integration. GitHub real sign-in and real Groq requests were not performed here. No claims of all project compatibility, production observability or winning a hackathon are made.
