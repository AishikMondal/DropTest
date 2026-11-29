import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { formatErrorRate, formatMs, formatSeconds } from "../api/format";
import type { ExperimentReport, PhaseStats } from "../api/types";

function Value({ value }: { value: string }) {
  return <span className="tabular-nums text-slate-200">{value}</span>;
}

function PhaseCell({ stats, metric }: { stats: PhaseStats; metric: "requests" | "median" | "p95" | "mean" | "p99" | "rate" | "errors" | "timeouts" }) {
  if (metric === "requests") return <Value value={String(stats.request_count)} />;
  if (metric === "median") return <Value value={formatMs(stats.median_latency_ms)} />;
  if (metric === "p95") return <Value value={formatMs(stats.p95_latency_ms)} />;
  if (metric === "mean") return <Value value={formatMs(stats.average_latency_ms)} />;
  if (metric === "p99") return <Value value={stats.p99_insufficient_data || stats.p99_latency_ms == null ? "Insufficient data" : formatMs(stats.p99_latency_ms)} />;
  if (metric === "rate") return <Value value={stats.throughput_rps == null ? "—" : `${stats.throughput_rps} req/s`} />;
  if (metric === "errors") return <Value value={formatErrorRate(stats.error_rate)} />;
  return <Value value={String(stats.timeout_count)} />;
}

function insufficient(stats: PhaseStats): boolean {
  return stats.insufficient_data || stats.request_count === 0;
}

export function ReportComparison({ report }: { report: ExperimentReport }) {
  const phases: Array<{ key: "before" | "during" | "after"; label: string; stats: PhaseStats }> = [
    { key: "before", label: "Baseline", stats: report.before },
    { key: "during", label: "During fault", stats: report.during },
    { key: "after", label: "Recovery", stats: report.after },
  ];
  const failedDuring = (report.during.error_rate ?? 0) >= 0.5;
  const lowerDuring =
    report.before.median_latency_ms !== null &&
    report.during.median_latency_ms !== null &&
    report.during.median_latency_ms < report.before.median_latency_ms;

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[520px] text-left text-sm">
          <thead className="bg-raised text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Metric</th>
              {phases.map((phase) => (
                <th key={phase.key} className="px-4 py-3 font-medium">
                  <div className="flex flex-col gap-1">
                    <span>{phase.label}</span>
                    {insufficient(phase.stats) ? (
                      <span className="inline-flex w-fit rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] normal-case text-amber-300">
                        insufficient data
                      </span>
                    ) : null}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line bg-panel">
            {(
              [
                ["requests", "Requests"],
                ["median", "Median latency"],
                ["p95", "P95 latency"],
                ["mean", "Average latency"],
                ["p99", "P99 latency"],
                ["rate", "Observed probe rate"],
                ["errors", "Error rate"],
                ["timeouts", "Timeouts"],
              ] as const
            ).map(([metric, label]) => (
              <tr key={metric}>
                <td className="px-4 py-3 text-slate-400">{label}</td>
                {phases.map((phase) => (
                  <td key={phase.key} className="px-4 py-3">
                    <PhaseCell stats={phase.stats} metric={metric} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Recovery</p>
          <p className={`mt-2 flex items-center gap-2 text-sm font-medium ${report.recovery_observed ? "text-emerald-300" : "text-red-300"}`}>
            {report.recovery_observed ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
            {report.recovery_observed ? "Observed" : "Not observed"}
          </p>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Recovery time</p>
          <p className="mt-2 text-sm font-medium text-slate-200">{formatSeconds(report.recovery_time_seconds)}</p>
          <p className="mt-1 text-[11px] text-slate-500">Threshold {formatMs(report.recovery_threshold_ms)}</p>
        </div>
        <div className="rounded-xl border border-line bg-panel p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Latency degradation</p>
          <p className="mt-2 text-sm font-medium text-slate-200">{formatMs(report.latency_degradation_ms)}</p>
          <p className="mt-1 text-[11px] text-slate-500">During-fault median minus baseline median</p>
        </div>
      </div>

      {failedDuring && lowerDuring ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>
            Lower during-fault latency is not a successful resilience outcome: most transactions failed.
            Compare error rate and timeout count, not latency alone.
          </p>
        </div>
      ) : null}
    </div>
  );
}
