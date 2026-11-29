import { AlertTriangle, ArrowLeft, Clock3, OctagonX, Square, TimerReset } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { formatErrorRate, formatMs, remainingSeconds } from "../api/format";
import type { Experiment, Observation } from "../api/types";
import { DependencyChart, LatencyChart } from "../components/LatencyChart";
import { MetricCard } from "../components/MetricCard";
import { ReportComparison } from "../components/ReportComparison";
import { StatusBadge } from "../components/StatusBadge";
import { EventTimeline } from "../components/EventTimeline";
import { EvidencePanel } from "../components/EvidencePanel";
import { useOperatorToken } from "../hooks/useOperatorToken";
import { usePolling } from "../hooks/usePolling";

const PHASES = ["STARTING", "BASELINE", "RUNNING", "RECOVERING", "COMPLETED"] as const;

function phaseIndex(experiment: Experiment): number {
  if (experiment.status === "completed") return 4;
  if (experiment.phase) {
    return Math.max(0, PHASES.findIndex((phase) => phase === experiment.phase));
  }
  const events = new Set((experiment.events ?? []).map((event) => event.event_type));
  if (events.has("recovery_started")) return 3;
  if (events.has("fault_activated")) return 2;
  if (events.has("baseline_started")) return 1;
  return 0;
}

export function LiveExperiment() {
  const { id } = useParams<{ id: string }>();
  const { token, openTokenDialog } = useOperatorToken();
  const [experiment, setExperiment] = useState<Experiment | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [, setTick] = useState(0);
  // Without the operator token, the GitHub session can still read the user's own runs.
  const [needsToken, setNeedsToken] = useState(false);

  useEffect(() => {
    if (token) setNeedsToken(false);
  }, [token]);

  const active = experiment?.status === "pending" || experiment?.status === "running";

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [detail, obs] = await Promise.all([
        api.getExperiment(token, id),
        api.observations(token, id),
      ]);
      setExperiment(detail);
      setObservations(obs.observations);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        if (token) openTokenDialog();
        else setNeedsToken(true);
      } else {
        setError(caught instanceof Error ? caught.message : "Could not load experiment");
      }
    } finally {
      setLoading(false);
    }
  }, [token, id, openTokenDialog]);

  usePolling(
    load,
    1000,
    Boolean(id) && !needsToken && (active || loading || !experiment),
    [token, id, active, loading, needsToken],
  );

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const stop = async () => {
    if (!id) return;
    setStopping(true);
    try {
      await api.stopExperiment(token, id);
      setConfirmStop(false);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not stop experiment");
    } finally {
      setStopping(false);
    }
  };

  if (!token && needsToken) {
    return (
      <div className="rounded-xl border border-line bg-panel p-6">
        <h1 className="text-lg font-semibold text-slate-100">Live experiment</h1>
        <p className="mt-2 text-sm text-slate-500">
          Enter the operator token to load authoritative experiment state. The token is kept in memory only.
        </p>
        <button
          onClick={openTokenDialog}
          className="mt-4 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
        >
          Enter operator token
        </button>
      </div>
    );
  }

  if (loading && !experiment) {
    return <div className="h-64 animate-pulse rounded-xl border border-line bg-panel" />;
  }

  if (error && !experiment) {
    return (
      <div className="space-y-3">
        <Link to="/history" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200">
          <ArrowLeft size={13} /> Back to history
        </Link>
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-5 text-sm text-red-300">{error}</div>
      </div>
    );
  }

  if (!experiment) return null;

  const report = experiment.report;
  const remaining = remainingSeconds(experiment.events, experiment.duration_seconds);
  const currentPhase = phaseIndex(experiment);
  const totalSamples = report
    ? report.before.request_count + report.during.request_count + report.after.request_count
    : observations.filter((item) => item.metric_name === "checkout_outcome").length;
  const duringErrors = report?.during.error_count ?? null;
  const duringTimeouts = report?.during.timeout_count ?? null;

  const countdown =
    experiment.phase === "BASELINE"
      ? "Baseline window · 20s"
      : experiment.phase === "RUNNING"
        ? remaining !== null
          ? `Fault ends in ${remaining}s`
          : "Fault active"
        : experiment.phase === "RECOVERING"
          ? "Observing recovery · up to 20s"
          : experiment.status;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/history" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-300">
            <ArrowLeft size={13} /> History
          </Link>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-100">{experiment.name}</h1>
          <p className="font-mono text-xs text-slate-500">{experiment.id}</p>
          {experiment.project && experiment.commit_sha ? (
            <p className="mt-1 text-sm text-slate-300">
              {experiment.project} @{" "}
              <span className="font-mono text-emerald-300" title={experiment.commit_sha}>
                {experiment.commit_sha.slice(0, 7)}
              </span>
              {experiment.project.startsWith("local/") ? (
                <span className="ml-2 rounded-md bg-amber-400/15 px-2 py-0.5 text-xs text-amber-200">
                  uncommitted local code
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge value={experiment.phase ?? experiment.status} />
          {experiment.phase && experiment.phase !== experiment.status.toUpperCase() ? (
            <StatusBadge value={experiment.status} />
          ) : null}
          {active ? (
            confirmStop ? (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => void stop()}
                  disabled={stopping}
                  className="rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {stopping ? "Stopping…" : "Confirm stop"}
                </button>
                <button
                  onClick={() => setConfirmStop(false)}
                  className="rounded-lg border border-line px-3 py-2 text-xs text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmStop(true)}
                className="flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-2 text-xs font-medium text-red-300 hover:bg-red-500/10"
              >
                <Square size={13} /> Stop experiment
              </button>
            )
          ) : null}
        </div>
      </div>

      {experiment.phase === "CLEANUP_PENDING" ? (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-200">
          <OctagonX size={18} className="mt-0.5 shrink-0" />
          <p>
            Cleanup pending: the gateway fault state could not be confirmed. The active experiment slot stays held
            until backend reconciliation. Do not start another experiment.
          </p>
        </div>
      ) : null}

      {experiment.status === "failed" ? (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>Experiment failed. Review the events below — execution success and application recovery are separate.</p>
        </div>
      ) : null}

      {experiment.status === "stopped" ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>Experiment stopped manually. The gateway fault was cleared; recovery was not necessarily observed.</p>
        </div>
      ) : null}

      <div className="rounded-xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-slate-300">
            <Clock3 size={15} className="text-violet-300" />
            {countdown}
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-slate-500">
            <span>
              {experiment.fault_type} → <span className="capitalize text-slate-300">{experiment.target_service}</span>
            </span>
            <span>
              {experiment.fault_type === "LATENCY"
                ? `${experiment.fault_params.latency_ms} ms`
                : experiment.fault_type === "TIMEOUT"
                  ? `${experiment.fault_params.timeout_ms} ms`
                  : "HTTP 503"}
            </span>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-1">
          {PHASES.map((phase, index) => (
            <div key={phase} className="flex flex-1 items-center gap-1">
              <div
                className={`h-1.5 flex-1 rounded-full ${
                  index <= currentPhase ? "bg-violet-500" : "bg-line"
                }`}
                title={phase}
              />
              <span
                className={`hidden text-[10px] sm:inline ${
                  index === currentPhase ? "text-violet-300" : "text-slate-600"
                }`}
              >
                {phase}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Samples" value={String(totalSamples)} hint="Checkout probes recorded" />
        <MetricCard
          label="During-fault errors"
          value={duringErrors !== null ? String(duringErrors) : "—"}
          hint={report ? formatErrorRate(report.during.error_rate) : "Report not ready"}
          tone={duringErrors ? "failure" : "default"}
        />
        <MetricCard
          label="Timeouts"
          value={duringTimeouts !== null ? String(duringTimeouts) : "—"}
          hint="During-fault requests that timed out"
          tone={duringTimeouts ? "degraded" : "default"}
          icon={<TimerReset size={14} />}
        />
        <MetricCard
          label="During median"
          value={formatMs(report?.during.median_latency_ms)}
          hint={report?.during.insufficient_data ? "Insufficient samples" : `P95 ${formatMs(report?.during.p95_latency_ms)}`}
          tone="violet"
        />
      </div>

      <section className="rounded-xl border border-line bg-panel p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Checkout response time</h2>
          <span className="text-[11px] text-slate-500">actual observations · 1s probes</span>
        </div>
        <LatencyChart observations={observations} metricName="checkout_latency_ms" />
      </section>

      <section className="rounded-xl border border-line bg-panel p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Dependency measurements</h2>
          <span className="text-[11px] text-slate-500">only where checkout observed a response</span>
        </div>
        <DependencyChart observations={observations} />
      </section>

      {report ? (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Report</h2>
          <ReportComparison report={report} />
        </section>
      ) : null}

      {experiment.plan && experiment.evidence ? (
        <EvidencePanel experiment={{ ...experiment, plan: experiment.plan, evidence: experiment.evidence }} token={token} />
      ) : null}

      <section className="rounded-xl border border-line bg-panel p-5">
        <h2 className="mb-3 text-sm font-semibold text-slate-200">Events</h2>
        <EventTimeline events={experiment.events ?? []} />
      </section>
    </div>
  );
}
