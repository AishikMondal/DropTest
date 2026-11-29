import { AlertTriangle, ArrowRight, CheckCircle2, GitCommitHorizontal, Play, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, api } from "../api/client";
import type { FaultType, GithubImport, TargetService } from "../api/types";
import { useOperatorToken } from "../hooks/useOperatorToken";

const REVISIONS = [
  {
    id: "commit-a" as const,
    title: "Dependency failure propagates",
    detail: "The request has no dependency timeout or fallback.",
    accent: "text-rose-300",
  },
  {
    id: "commit-b" as const,
    title: "Timeout fallback is applied",
    detail: "Payment uses a bounded timeout and queues a retry when unavailable.",
    accent: "text-emerald-300",
  },
];

const FAULTS: { value: FaultType; label: string; params: Record<string, number>; hint: string }[] = [
  { value: "UNAVAILABLE", label: "Unavailable", params: {}, hint: "Gateway returns HTTP 503 without forwarding." },
  { value: "LATENCY", label: "Latency", params: { latency_ms: 800 }, hint: "Adds 800 ms to the selected dependency." },
  { value: "TIMEOUT", label: "Timeout", params: { timeout_ms: 6000 }, hint: "Withholds the response, then returns 504." },
];

export function DemoProject() {
  const navigate = useNavigate();
  const { token, openTokenDialog } = useOperatorToken();
  const [revision, setRevision] = useState<"commit-a" | "commit-b">("commit-a");
  const [target, setTarget] = useState<TargetService>("payment");
  const [fault, setFault] = useState<FaultType>("UNAVAILABLE");
  const [duration, setDuration] = useState(10);
  const [imported, setImported] = useState<GithubImport | null>(null);
  const [busy, setBusy] = useState<"import" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selectedFault = FAULTS.find((item) => item.value === fault)!;

  const selectRevision = (next: "commit-a" | "commit-b") => {
    setRevision(next);
    setImported(null);
    setError(null);
  };

  const importRevision = async () => {
    if (!token) {
      openTokenDialog();
      return;
    }
    setBusy("import");
    setError(null);
    try {
      setImported(await api.createDemoImport(token, revision));
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) openTokenDialog();
      setError(caught instanceof Error ? caught.message : "Could not import the reviewed revision.");
    } finally {
      setBusy(null);
    }
  };

  const runRevision = async () => {
    if (!token) {
      openTokenDialog();
      return;
    }
    if (!imported) return;
    setBusy("run");
    setError(null);
    try {
      const experiment = await api.createExperiment(
        token,
        {
          name: `${imported.project}@${revision} ${fault.toLowerCase()}`,
          target_service: target,
          fault_type: fault,
          params: selectedFault.params,
          duration_seconds: duration,
          import_id: imported.id,
          plan: {
            target_service: target, fault_type: fault, duration_seconds: duration,
            max_p95_latency_ms: 1500, max_error_rate_pct: 5, max_recovery_seconds: 10,
            rationale: "Compare two reviewed source revisions under the same approved fault and SLO limits.",
            planner_source: "user-approved demo", plan_hash: "",
          },
        },
        crypto.randomUUID(),
      );
      navigate(`/experiments/${experiment.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start the imported revision.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase text-violet-300">No GitHub required</p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-50">Reviewed resilience fixture</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-400">
            Import and run the actual FastAPI source in the constrained runner. Both revisions use the same transaction workload and allowlisted dependency gateway.
          </p>
        </div>
        <Link to="/compare" className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm text-slate-300 hover:bg-white/[0.04]">
          Compare completed runs <ArrowRight size={15} />
        </Link>
      </header>

      <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="revision-title">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
          <GitCommitHorizontal size={16} className="text-violet-300" />
          <h2 id="revision-title">Select a reviewed source revision</h2>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {REVISIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={revision === item.id}
              disabled={Boolean(busy)}
              onClick={() => selectRevision(item.id)}
              className={`rounded-lg border p-4 text-left transition ${revision === item.id ? "border-violet-400/60 bg-violet-400/[0.07]" : "border-line bg-ink/60 hover:border-white/20"}`}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="font-mono text-sm text-slate-100">{item.id}</span>
                <span className={item.accent}>{revision === item.id ? <CheckCircle2 size={17} /> : null}</span>
              </span>
              <span className="mt-3 block text-sm font-medium text-slate-200">{item.title}</span>
              <span className="mt-1 block text-xs text-slate-400">{item.detail}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="flow-title">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="flow-title" className="text-sm font-semibold text-slate-200">Reviewed fixture request path</h2>
            <p className="mt-1 text-xs text-slate-500">Fixed by the fixture contract, not inferred by repository discovery.</p>
          </div>
          <span className="text-xs text-emerald-300">Imported app only reaches the gateway</span>
        </div>
        <div className="mt-4 grid items-center gap-2 text-center sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
          <div className="rounded-lg border border-violet-400/20 bg-violet-400/[0.05] p-3">
            <p className="text-sm font-medium text-slate-100">Runner app</p>
            <p className="mt-1 text-xs text-slate-500">Pinned FastAPI transaction</p>
          </div>
          <ArrowRight className="mx-auto hidden text-slate-600 sm:block" size={17} />
          <div className="rounded-lg border border-amber-400/20 bg-amber-400/[0.04] p-3">
            <p className="text-sm font-medium text-slate-100">Fault gateway</p>
            <p className="mt-1 text-xs text-slate-500">Allowlist + controlled fault</p>
          </div>
          <ArrowRight className="mx-auto hidden text-slate-600 sm:block" size={17} />
          <div className="rounded-lg border border-white/[0.07] bg-ink/50 p-3">
            <p className="text-sm font-medium text-slate-100">Payment / Inventory</p>
            <p className="mt-1 text-xs text-slate-500">Only approved dependency targets</p>
          </div>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[1.05fr_0.95fr]">
        <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="pipeline-title">
          <h2 id="pipeline-title" className="text-sm font-semibold text-slate-200">Verification stages</h2>
          <ol className="mt-4 space-y-2">
            {[
              ["Import", "Runs after you import the selected fixed fixture revision."],
              ["Discovery", "Skipped: repository discovery is not implemented for this demo."],
              ["Build and regression tests", "Skipped: this runner uses preinstalled packages and does not execute build/test scripts."],
              ["Sandbox preparation and health", "Starts the imported app and verifies its real GET /health endpoint."],
              ["Baseline, fault, recovery and report", "Executed by the existing experiment lifecycle with recorded observations."],
            ].map(([label, detail], index) => (
              <li key={label} className="flex gap-3 rounded-lg bg-ink/55 p-3">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-white/[0.06] text-xs text-slate-300">{index + 1}</span>
                <span>
                  <span className="block text-sm text-slate-200">{label}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-500">{detail}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-4 flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-3 text-xs leading-5 text-amber-100/80">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            The default runner shares the host kernel. Use only these reviewed fixtures; this is not a public multi-tenant sandbox.
          </p>
        </section>

        <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="run-config-title">
          <h2 id="run-config-title" className="text-sm font-semibold text-slate-200">Workload and fault</h2>
          <p className="mt-2 rounded-lg border border-violet-400/20 bg-violet-400/5 p-3 text-xs leading-5 text-slate-300">Approved demo limits: P95 ≤ 1,500 ms · errors ≤ 5% · recovery ≤ 10 s. Use identical fault settings for both revisions. Evidence is evaluated from recorded data.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-slate-300">
              Dependency target
              <select value={target} onChange={(event) => setTarget(event.target.value as TargetService)} className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 ring-1 ring-inset ring-white/10">
                <option value="payment">Payment</option>
                <option value="inventory">Inventory</option>
              </select>
            </label>
            <label className="text-sm text-slate-300">
              Fault type
              <select value={fault} onChange={(event) => setFault(event.target.value as FaultType)} className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 ring-1 ring-inset ring-white/10">
                {FAULTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label className="text-sm text-slate-300">
              Fault duration
              <select value={duration} onChange={(event) => setDuration(Number(event.target.value))} className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 ring-1 ring-inset ring-white/10">
                {[10, 15, 30].map((seconds) => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
              </select>
            </label>
            <div className="flex items-end text-xs text-slate-500">{selectedFault.hint}</div>
          </div>
          {error ? <p role="alert" className="mt-4 rounded-lg border border-red-500/30 bg-red-500/[0.05] p-3 text-sm text-red-200">{error}</p> : null}

          {!token ? (
            <button onClick={openTokenDialog} className="mt-5 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500">
              <ShieldCheck size={16} /> Set operator token to continue
            </button>
          ) : !imported ? (
            <button onClick={() => void importRevision()} disabled={busy !== null} className="mt-5 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50">
              {busy === "import" ? "Importing reviewed source…" : "Import reviewed revision"}
            </button>
          ) : (
            <div className="mt-5 space-y-4">
              <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/[0.05] p-3">
                <p className="flex items-center gap-2 text-sm text-emerald-200"><CheckCircle2 size={15} /> Actual source imported</p>
                <p className="mt-1 font-mono text-xs text-slate-300">{imported.project} · {imported.revision}</p>
                <p className="mt-1 break-all font-mono text-[11px] text-slate-500">Source tree SHA-1 (not a Git commit): {imported.sha}</p>
              </div>
              <p className="text-xs text-slate-500">Assertion: endpoint returns HTTP 200 and <code>status=completed</code>. Runner starts the imported app; it does not redirect to V1 checkout.</p>
              <button onClick={() => void runRevision()} disabled={busy !== null} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50">
                <Play size={15} /> {busy === "run" ? "Preparing imported app…" : "Run imported revision"}
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}