import { AlertTriangle, ArrowRight, GitCompare, LoaderCircle, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api/client";
import type { ComparisonReport, Experiment } from "../api/types";
import { formatMs } from "../api/format";
import { useOperatorToken } from "../hooks/useOperatorToken";

const CLASS_TONE: Record<ComparisonReport["classification"], string> = {
  Improved: "border-emerald-400/30 bg-emerald-400/[0.07] text-emerald-200",
  Regressed: "border-rose-400/30 bg-rose-400/[0.07] text-rose-200",
  Unchanged: "border-slate-400/20 bg-white/[0.03] text-slate-300",
  "Insufficient data": "border-amber-400/30 bg-amber-400/[0.07] text-amber-100",
};

function runLabel(experiment: Experiment) {
  const rev = experiment.revision ? `${experiment.revision} · ` : "";
  return `${rev}${experiment.name} · ${experiment.id}`;
}

function RevisionMetrics({ label, run }: { label: string; run: ComparisonReport["baseline"] }) {
  const during = run.report.during;
  const successRate = during.error_rate === null ? null : `${((1 - during.error_rate) * 100).toFixed(1)}%`;
  return (
    <section className="min-w-0 rounded-lg border border-line bg-ink/60 p-4">
      <p className="text-xs font-semibold uppercase text-slate-500">{label}</p>
      <h3 className="mt-2 text-base font-semibold text-slate-100">{run.revision}</h3>
      <p className="mt-1 break-all font-mono text-[11px] text-slate-500">Source tree SHA-1 · {run.commit_sha}</p>
      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <Metric label="Fault success rate" value={successRate ?? "Unavailable"} />
        <Metric label="Median latency" value={formatMs(during.median_latency_ms)} />
        <Metric label="P95 latency" value={formatMs(during.p95_latency_ms)} />
        <Metric label="Average latency" value={formatMs(during.average_latency_ms ?? null)} />
        <Metric label="Timeouts" value={String(during.timeout_count)} />
        <Metric label="Requests" value={String(during.request_count)} />
        <Metric
          label="P99"
          value={during.p99_insufficient_data ? `Insufficient · ${during.p99_sample_count ?? during.request_count} samples` : formatMs(during.p99_latency_ms ?? null)}
        />
        <Metric label="Observed probe rate" value={during.throughput_rps == null ? "Unavailable" : `${during.throughput_rps} req/s`} />
      </div>
      <p className="mt-4 text-xs text-slate-500">
        Recovery {run.report.recovery_observed ? `observed · ${run.report.recovery_time_seconds ?? "time unavailable"} s` : "not observed"}
      </p>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div><p className="text-[11px] text-slate-500">{label}</p><p className="mt-1 text-slate-200">{value}</p></div>;
}

export function ComparisonPage() {
  const { token, openTokenDialog } = useOperatorToken();
  const [searchParams, setSearchParams] = useSearchParams();
  const comparisonId = searchParams.get("id");
  const [runs, setRuns] = useState<Experiment[]>([]);
  const [baselineId, setBaselineId] = useState("");
  const [candidateId, setCandidateId] = useState("");
  const [report, setReport] = useState<ComparisonReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setReport(null);
    setError(null);
    if (!token) {
      setRuns([]);
      setBaselineId("");
      setCandidateId("");
      setLoading(false);
      return () => { current = false; };
    }
    setLoading(true);
    Promise.all([
      api.listExperiments(token, 100, 0),
      comparisonId ? api.getComparison(token, comparisonId) : Promise.resolve(null),
    ]).then(([result, savedComparison]) => {
      if (!current) return;
      const completed = result.experiments.filter((item) => item.source_type === "reviewed_demo" && item.status === "completed");
      setRuns(completed);
      const first = completed.find((item) => item.revision === "commit-a")?.id ?? "";
      const second = completed.find((item) => item.revision === "commit-b")?.id ?? "";
      setBaselineId(first);
      setCandidateId(second);
      setReport(savedComparison);
    }).catch((caught: unknown) => {
      if (current) setError(caught instanceof Error ? caught.message : "Could not load persisted runs.");
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [token, comparisonId]);

  const compare = async () => {
    if (!token || !baselineId || !candidateId) return;
    setComparing(true);
    setError(null);
    setReport(null);
    try {
      const saved = await api.createComparison(token, baselineId, candidateId);
      setReport(saved);
      setSearchParams({ id: saved.id });
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 409
        ? caught.message
        : caught instanceof Error ? caught.message : "Could not compare these runs.");
    } finally {
      setComparing(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase text-violet-300">Same workload · actual observations</p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-50">Revision comparison</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-400">Compare completed runs of the reviewed fixture. The backend rejects different project identities or execution configurations.</p>
        </div>
        <Link to="/demo" className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm text-slate-300 hover:bg-white/[0.04]">Run a fixture revision <ArrowRight size={15} /></Link>
      </header>

      {!token ? (
        <section className="rounded-xl border border-line bg-panel p-5">
          <p className="text-sm text-slate-300">Set the local operator token to load and compare stored demo runs.</p>
          <button onClick={openTokenDialog} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500"><ShieldCheck size={16} /> Set operator token</button>
        </section>
      ) : loading ? (
        <div className="h-36 animate-pulse rounded-xl border border-line bg-panel" aria-label="Loading completed runs" />
      ) : runs.length < 2 ? (
        <section className="rounded-xl border border-line bg-panel p-6">
          <h2 className="text-base font-semibold text-slate-100">Two completed fixture runs are needed</h2>
          <p className="mt-2 text-sm text-slate-400">Run both commit-a and commit-b with the same target, fault and duration. Results are saved in experiment history.</p>
          <Link to="/demo" className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500">Open reviewed fixture <ArrowRight size={15} /></Link>
        </section>
      ) : (
        <section className="rounded-xl border border-line bg-panel p-5">
          <div className="grid gap-4 md:grid-cols-[1fr_auto_1fr] md:items-end">
            <label className="text-sm text-slate-300">Baseline run
              <select value={baselineId} onChange={(event) => { setBaselineId(event.target.value); setReport(null); }} className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2.5 text-sm text-slate-100 ring-1 ring-inset ring-white/10">
                <option value="">Select baseline</option>{runs.map((run) => <option key={run.id} value={run.id}>{runLabel(run)}</option>)}
              </select>
            </label>
            <GitCompare size={20} className="mx-auto mb-2 hidden text-violet-300 md:block" />
            <label className="text-sm text-slate-300">Candidate run
              <select value={candidateId} onChange={(event) => { setCandidateId(event.target.value); setReport(null); }} className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2.5 text-sm text-slate-100 ring-1 ring-inset ring-white/10">
                <option value="">Select candidate</option>{runs.map((run) => <option key={run.id} value={run.id}>{runLabel(run)}</option>)}
              </select>
            </label>
          </div>
          <button onClick={() => void compare()} disabled={!baselineId || !candidateId || baselineId === candidateId || comparing} className="mt-4 inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50">
            {comparing ? <LoaderCircle size={15} className="animate-spin" /> : <GitCompare size={15} />}{comparing ? "Checking equivalence…" : "Compare revisions"}
          </button>
          {error ? <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-3 text-sm text-amber-100"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{error}</p> : null}
        </section>
      )}

      {report ? (
        <div className="space-y-5">
          <section className={`rounded-xl border p-5 ${CLASS_TONE[report.classification]}`}>
            <p className="text-xs font-semibold uppercase">Observed classification</p>
            <h2 className="mt-1 text-2xl font-semibold">{report.classification}</h2>
            <p className="mt-2 text-sm opacity-80">{report.project} · fingerprint {report.fingerprint.slice(0, 16)}…</p>
            <p className="mt-1 text-xs opacity-70">Rule-based analysis · no LLM generated or executed this result.</p>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <RevisionMetrics label="Baseline" run={report.baseline} />
            <RevisionMetrics label="Candidate" run={report.candidate} />
          </section>

          <section className="rounded-xl border border-line bg-panel p-5">
            <h2 className="text-sm font-semibold text-slate-200">Observed evidence</h2>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {report.analysis.facts.map((fact) => (
                <div key={fact.metric} className="rounded-lg bg-ink/60 p-3 text-sm">
                  <p className="text-xs text-slate-500">Observed · {fact.metric.replaceAll("_", " ")}</p>
                  <p className="mt-1 text-slate-200">Baseline: {String(fact.baseline)} · Candidate: {String(fact.candidate)}</p>
                </div>
              ))}
            </div>
            {report.analysis.suspected_causes.length ? (
              <div className="mt-4 border-t border-line pt-4">
                <h3 className="text-xs font-semibold uppercase text-amber-300">Suspected causes</h3>
                <ul className="mt-2 space-y-2">
                  {report.analysis.suspected_causes.map((item, index) => <li key={`${item.metric}-${index}`} className="text-sm text-slate-300">{item.text}<span className="ml-2 text-xs text-slate-500">signal: {item.metric.replaceAll("_", " ")}</span></li>)}
                </ul>
              </div>
            ) : null}
            {report.analysis.recommendations.length ? (
              <div className="mt-4 border-t border-line pt-4">
                <h3 className="text-xs font-semibold uppercase text-violet-300">Suggested remedies</h3>
                <ul className="mt-2 space-y-2">
                  {report.analysis.recommendations.map((item, index) => <li key={`${item.evidence_metric}-${index}`} className="text-sm text-slate-300">{item.text}<span className="ml-2 text-xs text-slate-500">evidence: {item.evidence_metric.replaceAll("_", " ")}</span></li>)}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}