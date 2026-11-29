import { CheckCircle2, CircleHelp, GitCompareArrows, Lightbulb, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ApprovedPlan, Comparison, EvidenceCard, Experiment } from "../api/types";

function Check({ ok, label }: { ok: boolean | null; label: string }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      {ok === null ? <CircleHelp size={15} className="text-slate-400" /> : ok ? <CheckCircle2 size={15} className="text-emerald-300" /> : <XCircle size={15} className="text-red-300" />}
      <span className={ok === null ? "text-slate-400" : ok ? "text-slate-200" : "text-red-200"}>{label}</span>
    </li>
  );
}

function Status({ value }: { value: string }) {
  const tone = value === "PASS" ? "bg-emerald-400/15 text-emerald-300" : value === "FAIL" ? "bg-red-400/15 text-red-300" : "bg-white/5 text-slate-300";
  return <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${tone}`}>{value}</span>;
}

const num = (value: number | null | undefined, unit: string) => (value === null || value === undefined ? "—" : `${value}${unit}`);
const signed = (value: number | null, unit: string) =>
  value === null ? "—" : `${value > 0 ? "+" : ""}${value}${unit}`;

/** Evidence card for a finished run with an approved plan, plus comparison with another commit. */
export function EvidencePanel({
  experiment,
  token,
}: {
  experiment: Experiment & { plan: ApprovedPlan; evidence: EvidenceCard };
  token: string | null;
}) {
  const { plan, evidence } = experiment;
  const [others, setOthers] = useState<Experiment[]>([]);
  const [otherId, setOtherId] = useState("");
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listExperiments(token, 50, 0)
      .then((result) => {
        if (cancelled) return;
        setOthers(
          result.experiments.filter(
            (item) =>
              item.id !== experiment.id &&
              item.plan &&
              item.status === "completed" &&
              (item.project ?? "").toLowerCase() === (experiment.project ?? "").toLowerCase(),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [token, experiment.id, experiment.project]);

  useEffect(() => {
    if (!otherId) {
      setComparison(null);
      return;
    }
    const other = others.find((item) => item.id === otherId);
    // Older run first, so "after" is the newer commit.
    const currentFirst = !other || experiment.created_at <= other.created_at;
    const [before, after] = currentFirst ? [experiment.id, otherId] : [otherId, experiment.id];
    let cancelled = false;
    setCompareError(null);
    api
      .compareExperiments(token, before, after)
      .then((result) => !cancelled && setComparison(result))
      .catch((error) => !cancelled && setCompareError(error instanceof Error ? error.message : "Could not compare."));
    return () => {
      cancelled = true;
    };
  }, [otherId, others, experiment.id, experiment.created_at, token]);

  return (
    <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="evidence-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="evidence-title" className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Lightbulb size={16} className="text-violet-300" /> Evidence card
        </h2>
        <Status value={evidence.slo.status} />
      </div>

      <p className="mt-2 text-xs text-slate-400">Deterministic evidence analysis · evaluated against the approved plan</p>
      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <div>
            <p className="text-xs font-medium text-slate-400">Observation</p>
            <p className="mt-0.5 text-slate-100">{evidence.observation}</p>
          </div>
          {evidence.hypothesis ? (
            <div>
              <p className="text-xs font-medium text-slate-400">Likely cause (a hypothesis, not proof)</p>
              <p className="mt-0.5 text-slate-100">{evidence.hypothesis}</p>
            </div>
          ) : null}
          <div>
            <p className="text-xs font-medium text-slate-400">Recommendation</p>
            <p className="mt-0.5 text-slate-100">{evidence.recommendation}</p>
          </div>
          <p className="text-xs text-slate-400">Confidence: {evidence.confidence}</p>
        </div>

        <div>
          <p className="text-xs font-medium text-slate-400">Plan limits during the fault</p>
          {evidence.slo.status === "NO DATA" ? (
            <p className="mt-2 text-sm text-slate-300">Fault-phase data is missing or insufficient to check every limit.</p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              <Check ok={evidence.slo.latency_ok} label={`P95 at most ${plan.max_p95_latency_ms} ms (was ${num(evidence.slo.fault_p95_ms, " ms")})`} />
              <Check ok={evidence.slo.error_rate_ok} label={`Error rate at most ${plan.max_error_rate_pct}% (was ${num(evidence.slo.fault_error_rate_pct, "%")})`} />
              <Check ok={evidence.slo.recovery_ok} label={`Recovery within ${plan.max_recovery_seconds} s (was ${num(evidence.slo.recovery_time_seconds, " s")})`} />
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">
            Plan {plan.plan_hash} · from {plan.planner_source}
          </p>
          <p className="mt-1 text-xs text-slate-400">{evidence.verification}</p>
        </div>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <label htmlFor="compare-with" className="flex items-center gap-2 text-sm font-medium text-slate-300">
          <GitCompareArrows size={15} /> Compare with another commit
        </label>
        {others.length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">
            No other finished run of {experiment.project} with a plan yet. Run the same plan on your fix commit to compare.
          </p>
        ) : (
          <select
            id="compare-with"
            value={otherId}
            onChange={(event) => setOtherId(event.target.value)}
            className="mt-2 w-full max-w-md rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 outline-none ring-1 ring-inset ring-white/10 focus:ring-violet-500"
          >
            <option value="">Choose a run</option>
            {others.map((item) => (
              <option key={item.id} value={item.id}>
                {(item.commit_sha ?? "").slice(0, 7)} · {item.name}
              </option>
            ))}
          </select>
        )}
        {compareError ? <p className="mt-2 text-sm text-red-300">{compareError}</p> : null}
        {comparison ? (
          <div className="mt-4">
            {!comparison.same_plan ? (
              <p className="mb-3 text-sm text-amber-200">These runs used different plans, so the comparison is only indicative.</p>
            ) : null}
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400">
                  <th className="py-1.5 font-medium">Commit</th>
                  <th className="py-1.5 font-medium">Error rate</th>
                  <th className="py-1.5 font-medium">P95</th>
                  <th className="py-1.5 font-medium">Recovery</th>
                  <th className="py-1.5 font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {[comparison.before, comparison.after].map((side) => (
                  <tr key={side.experiment_id} className="border-t border-line">
                    <td className="py-2 font-mono text-emerald-300">{(side.commit_sha ?? "").slice(0, 7)}</td>
                    <td className="py-2 tabular-nums">{num(side.error_rate_pct, "%")}</td>
                    <td className="py-2 tabular-nums">{num(side.p95_ms, " ms")}</td>
                    <td className="py-2 tabular-nums">{num(side.recovery_time_seconds, " s")}</td>
                    <td className="py-2">
                      <Status value={side.slo_status} />
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-line text-slate-300">
                  <td className="py-2 text-xs text-slate-400">Change</td>
                  <td className="py-2 tabular-nums">{signed(comparison.improvement.error_rate_change_pct, "%")}</td>
                  <td className="py-2 tabular-nums">{signed(comparison.improvement.p95_change_ms, " ms")}</td>
                  <td />
                  <td />
                </tr>
              </tbody>
            </table>
            <p className={`mt-3 text-sm font-medium ${comparison.resilience_improved ? "text-emerald-300" : "text-slate-300"}`}>
              {comparison.resilience_improved
                ? "Resilience improved: the newer commit passes the plan the older one failed."
                : "No change in the pass/fail result between these runs."}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
