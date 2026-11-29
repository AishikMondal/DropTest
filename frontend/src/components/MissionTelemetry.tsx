import { Activity, Clock3, Cpu, Gauge, HardDrive, Radio, ShieldAlert } from "lucide-react";
import type { Experiment, Observation } from "../api/types";
import { formatErrorRate, formatMs } from "../api/format";
import { MetricCard } from "./MetricCard";
import { LatencyChart } from "./LatencyChart";

/** Real persisted observations only. CPU/memory are for the shared runner cgroup, not the host. */
export function MissionTelemetry({ experiment, observations }: { experiment: Experiment; observations: Observation[] }) {
  const active = experiment.status === "pending" || experiment.status === "running";
  const phase = experiment.phase === "BASELINE" || experiment.phase === "STARTING" ? "before" : experiment.phase === "RECOVERING" ? "after" : "during";
  const stats = experiment.report?.[phase];
  const phaseLabel = phase === "before" ? "Baseline" : phase === "after" ? "Recovery" : "During fault";
  const latest = (metric: string) => observations.filter((item) => item.metric_name === metric).at(-1)?.value;
  const cpu = latest("runner_cpu_pct"), memory = latest("runner_memory_mib"), limit = latest("runner_memory_limit_mib");
  const sampleCount = experiment.report ? experiment.report.before.request_count + experiment.report.during.request_count + experiment.report.after.request_count : observations.filter((item) => item.metric_name === "checkout_latency_ms").length;
  const unit = (v: number | undefined | null, suffix: string) => v == null ? "Not collected" : `${v.toFixed(1)}${suffix}`;
  return (
    <section aria-labelledby="telemetry-title" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><p className="dt-eyebrow">OBSERVABILITY / RED</p><h2 id="telemetry-title" className="mt-1 text-lg font-semibold text-slate-100">Mission control</h2></div>
        <span className="dt-live-label"><Radio size={14} className={active ? "motion-safe:animate-pulse text-emerald-300" : "text-slate-500"} />{active ? "Polling recorded telemetry" : "Persisted run"} <span className="text-slate-500">· {sampleCount} samples</span></span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Probe rate" value={unit(stats?.throughput_rps, " req/s")} hint={`${phaseLabel} · observed interarrival rate`} icon={<Activity size={16} />} />
        <MetricCard label="Error rate" value={formatErrorRate(stats?.error_rate)} hint={`${stats?.error_count ?? "—"} failed · ${stats?.timeout_count ?? "—"} timed out`} tone={stats?.error_rate ? "failure" : "default"} icon={<ShieldAlert size={16} />} />
        <MetricCard label="P95 latency" value={formatMs(stats?.p95_latency_ms)} hint={`${phaseLabel} · ${stats?.request_count ?? 0} probes${stats?.insufficient_data ? " · limited sample" : ""}`} tone="violet" icon={<Gauge size={16} />} />
        <MetricCard label="Median latency" value={formatMs(stats?.median_latency_ms)} hint={`Mean ${formatMs(stats?.average_latency_ms)}`} icon={<Clock3 size={16} />} />
      </div>
      <div className="dt-telemetry-grid">
        <div className="dt-chart-panel min-w-0 rounded-xl border border-line bg-panel p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-medium text-slate-100">Application response time</h3><p className="mt-1 text-xs text-slate-400">Recorded HTTP workload · baseline / fault / recovery</p></div><span className="dt-mono-chip">ms</span></div>
          <LatencyChart observations={observations} metricName="checkout_latency_ms" height={270} />
        </div>
        <div className="dt-resource-panel rounded-xl border border-line bg-panel p-4">
          <p className="dt-eyebrow">RUNNER / USE</p><h3 className="mt-1 text-sm font-semibold">Resource telemetry</h3>
          <div className="mt-3 space-y-3">
            <MetricCard label="CPU utilization" value={unit(cpu, "%")} hint="Last runner cgroup sample · 100% = one core" icon={<Cpu size={15} />} />
            <MetricCard label="Memory utilization" value={unit(memory, " MiB")} hint={limit == null ? "Runner cgroup · limit unavailable" : `Runner cgroup · limit ${limit.toFixed(0)} MiB`} icon={<HardDrive size={15} />} />
            {memory != null && limit != null && limit > 0 ? <div className="h-1.5 overflow-hidden rounded bg-line" aria-label="Memory usage fraction"><div className="h-full bg-violet-400" style={{width: `${Math.min(100, memory / limit * 100)}%`}} /></div> : null}
            <div className="border-t border-line pt-3"><p className="text-xs font-medium text-slate-400">P99 latency</p><p className="mt-1 font-mono text-sm text-slate-100">{stats?.p99_insufficient_data || stats?.p99_latency_ms == null ? "Insufficient data" : formatMs(stats.p99_latency_ms)}</p><p className="mt-1 text-xs text-slate-500">{stats?.p99_sample_count ?? stats?.request_count ?? 0}/100 samples (minimum)</p></div>
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">Resource counters are collected only for imported runs on compatible cgroup v2 runtimes. No synthetic data.</p>
        </div>
      </div>
    </section>
  );
}
