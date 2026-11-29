# DropTest: engineering pitch and technical questions

## One-sentence pitch

DropTest helps small development teams discover whether code that passes ordinary tests still satisfies application-level requirements when a dependency fails, and compare reproducible evidence across source revisions.

## Architecture (read left to right)

```
GitHub App / local CLI / reviewed source fixture
              |
       authorized import + exact source identity
              v
React UI -> Nginx -> FastAPI control plane -> SQLite
                    |            ^             |
                    |            |             + runs, observations, events,
                    |            |               plan, comparison reports
                    v            |
             Constrained runner  | sampled cgroup CPU/memory
             FastAPI application |
                    |            |
                    v            |
             HTTP fault gateway -+ latency / status / request evidence
                    |
              approved HTTP dependencies

Static discovery -> optional Groq proposal -> validated approved plan
Persisted samples -> deterministic SLO evaluator -> recommendation
Comparable runs -> fingerprint + comparison -> observed improvement/regression
```

The V1 synthetic checkout is separate from the V2 imported fixture runner. The browser reaches Nginx/backend only; it does not access runner or gateway control. The backend is the orchestrator. SQLite holds durable source/run metadata and observations. The gateway owns expiration independently of the backend. The private Compose networks and separate credentials restrict the fault control surface. Only one experiment runs at a time.

## Demonstration (four minutes, plus preparation)

Before presenting, use the reviewed-demo E2E or manually execute each of the two source revisions with the same UNAVAILABLE fault on payment, duration and approved SLO. Keep the completed reports. Show a live run during the pitch if time allows; a baseline takes 35 s for imported fixtures and the fault window is at least 10 s. Do not present pre-run history as live.

1. Landing: open the historical benchmark explorer. Select Unavailable: faster median while 100% of the captured checkouts failed. This explains why latency alone is not reliability.
2. GitHub workspace: show the connection flow only if actually configured. Show a pinned commit, observed check states, discovery hints and the eligible fault plan. Explain the reviewed demo is available without credentials.
3. Reviewed demo: show `commit-a` and `commit-b` source snapshots, the approved workload, the actual fault and SLO. Import and run. The pipeline is an execution record, not GitHub Actions or a general build system.
4. Mission Control: explain Rate, Errors, Duration (RED); runner CPU and memory are measured cgroup counters when available. Show baseline/fault/recovery and the evidence card. A successful experiment is not the same as a resilient application.
5. Compare the two completed reports. Identical runtime/workload/assertion/fault parameters are required. Explain the SHA-256 configuration fingerprint. Show the real classification, including inconclusive if samples are insufficient.
6. Show the recommended follow-up test and explain the safety boundary. Do not claim automated code repair.

## Core engineering

- **Reverse proxy:** forwards approved methods, paths and bodies to an allowlisted internal service. LATENCY delays forwarding; UNAVAILABLE returns 503 without forwarding; TIMEOUT withholds and returns 504. Gateway lease uses monotonic expiry so timeouts and cancellation are not merely UI animations.
- **Orchestration:** reserve run with SQLite uniqueness and idempotency, collect healthy baseline, apply lease, collect during fault, clear/verify, observe recovery and finalize. Recovery requires consecutive successful probes under a baseline-derived threshold; separately evaluate approved SLO.
- **RED signals:** probe arrival rate, application-level error fraction and request duration. An HTTP 200 response can still fail the workload assertion. P95 nearest rank is sorted index ceil(0.95*n); P99 needs at least 100 samples here. Sample rate is not saturation throughput. Means and percentiles are phase-local. Missing outcomes remain unknown.
- **Resource telemetry:** read cgroup v2 cpu.stat usage_usec and memory.current/max from the runner container. CPU% = delta CPU time / delta monotonic elapsed time * 100. Includes runner supervisor overhead. No privileged host access. A chart cannot establish causal CPU saturation without load tests.
- **Source identity:** GitHub import pins SHA. Local CLI/reviewed demo uses a source-tree digest. They are not interchangeable. Compare configuration independent of source identity, and require different revisions of the same project.
- **AI:** discovery uses bounded static hints, not a trained predictive model. Rules are the offline planner. Optional Groq receives limited discovery metadata only after consent; Pydantic validates eligible fault/target/duration/limits, and rejects invalid choices or falls back to rules. The evidence analyzer is deterministic. It distinguishes observations, hypotheses, confidence and suggested verification. No autonomous shell/Docker tools or fabricated metrics.
- **Concurrency:** one active run is a deliberate safety limit. A future multi-run design would assign per-run namespaces/networks, bounded worker queues, isolated storage and separate fault control leases. Do not claim that already exists.

## Likely judges' questions

**Why not Prometheus/Grafana?** They collect and visualize telemetry; DropTest uses observability signals to guide a specific fault experiment and a repeatable source-revision comparison. It complements those platforms, not a full replacement.

**Why not existing chaos tooling?** Chaos engineering, automated fault exploration and AI planning already exist (Filibuster, Steadybit, AWS multi-agent work). Our product focus is the compact repository-to-approved-experiment-to-evidence loop for smaller teams. No claim of first invention. Demonstrate repeatable result instead.

**How do you know the failure happened?** The fault gateway receives real dependency traffic and issues response IDs. The manager records measured request outcomes and timestamps, not synthetic chart points. The UI polls API state. Verification checks gateway lease is cleared.

**Can it run any repository?** No. Discovery identifies arbitrary names and runtime hints, but this build only runs a narrow reviewed FastAPI HTTP contract with fixed eligible dependencies. Extensibility requires trusted manifest adapters, configurable registries, safe network routing, explicit workload/assertion definitions and disposable VM-grade isolation for untrusted code. It fails closed rather than pretending support.

**Why not run any Dockerfile?** A Dockerfile is executable code and can install dependencies, access secrets or escape weak isolation. The current runner intentionally uses reviewed source and preinstalled dependencies. Public arbitrary build jobs need separate hardened workers and policy enforcement.

**Are recommendations ML?** Optional hosted model proposes plans. The measured evidence and SLO recommendations are rules-based. No training, inference accuracy or dataset claim. Run the same plan to verify a fix.

**How can two revisions be compared fairly?** Same project, workload, assertion, fault parameters, duration and runtime settings; different source digests; complete comparable data. This reduces confounders but does not eliminate noisy environment variation. Repeat for stronger evidence.

**How is security handled?** GitHub App user/session authorization, selected installation repositories, explicit consent, pinned code, separate control credentials, bounded archive extraction, read-only runner, limited CPU/memory/PIDs, isolated networks, no host Docker socket, and expiring leases. Shared kernel means local reviewed scope only. Do not publicly deploy this candidate.

## Design reference notes

Original visual design; no copied source or branding. Use GitHub Actions' stage status and inspectable events as the pipeline pattern (https://docs.github.com/en/actions/how-tos/monitor-workflows/use-the-visualization-graph). Use Grafana RED/USE methods to prioritize signal hierarchy rather than showing random metrics (https://grafana.com/docs/grafana/latest/dashboards/). Awarded hackathon reference: Norn (Amazon Nova AI Hackathon bonus blog post prize, https://devpost.com/software/phantomguard) uses FastAPI/React and low-friction real-time evaluation; the useful lesson is an integrated developer workflow, not copying its architecture. Ledger (LA Hacks MLH Solana/Intuit prizes, https://devpost.com/software/ledger-v6bi4f) emphasizes evidence and inconclusive outcomes; DropTest similarly retains uncertainty. These public descriptions do not certify our code, UI or chances of winning.
