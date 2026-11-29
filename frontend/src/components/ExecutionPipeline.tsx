import { AlertTriangle, CheckCircle2, CircleDashed, Clock3, XCircle } from "lucide-react";
import type { Experiment, ExperimentEvent } from "../api/types";
import { formatDateTime } from "../api/format";

type StageStatus = "passed" | "running" | "failed" | "skipped" | "pending";

interface Stage {
  name: string;
  status: StageStatus;
  message: string;
  occurredAt: string | null;
}

function sanitize(message: string | null): string {
  if (!message) return "No detail recorded.";
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/(token|secret|password|authorization)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .slice(0, 240);
}

function findEvent(events: ExperimentEvent[], ...types: string[]) {
  return events.find((event) => types.includes(event.event_type));
}

function statusIcon(status: StageStatus) {
  if (status === "passed") return <CheckCircle2 size={16} className="text-emerald-300" />;
  if (status === "failed") return <XCircle size={16} className="text-rose-300" />;
  if (status === "running") return <Clock3 size={16} className="animate-pulse text-amber-300" />;
  if (status === "skipped") return <AlertTriangle size={16} className="text-slate-500" />;
  return <CircleDashed size={16} className="text-slate-600" />;
}

function statusLabel(status: StageStatus) {
  return status[0].toUpperCase() + status.slice(1);
}

function makeStages(experiment: Experiment): Stage[] {
  const events = experiment.events ?? [];
  const imported = Boolean(experiment.import_id);
  const appStarting = findEvent(events, "app_starting");
  const appStarted = findEvent(events, "app_started");
  const baseline = findEvent(events, "baseline_started");
  const faultRequested = findEvent(events, "fault_activation_requested");
  const faultActive = findEvent(events, "fault_activated");
  const recovery = findEvent(events, "recovery_started");
  const finished = findEvent(events, "finished", "completed", "failed", "stopped");
  const failed = findEvent(events, "failed");
  const terminal = ["completed", "failed", "stopped"].includes(experiment.status);

  const stages: Stage[] = [];
  if (imported) {
    stages.push({
      name: "IMPORT",
      status: "passed",
      message: `${experiment.project ?? "Reviewed source"} ${experiment.revision ? `· ${experiment.revision}` : ""}`,
      occurredAt: experiment.imported_at ?? null,
    });
    stages.push({
      name: "DISCOVERY",
      status: "skipped",
      message: "Skipped: generic repository discovery is not implemented.",
      occurredAt: null,
    });
    stages.push({
      name: "SANDBOX PREPARATION",
      status: appStarted ? "passed" : failed ? "failed" : appStarting ? "running" : "pending",
      message: appStarted ? sanitize(appStarted.message) : failed ? sanitize(failed.message) : appStarting ? "Starting pinned source in the constrained runner." : "Waiting for runner startup.",
      occurredAt: appStarted?.occurred_at ?? appStarting?.occurred_at ?? failed?.occurred_at ?? null,
    });
    stages.push({
      name: "HEALTH CHECK",
      status: appStarted ? "passed" : failed ? "failed" : appStarting ? "running" : "pending",
      message: appStarted ? "Imported app answered GET /health." : failed ? "Runner did not confirm imported app health." : "Waiting for GET /health.",
      occurredAt: appStarted?.occurred_at ?? failed?.occurred_at ?? null,
    });
    stages.push({
      name: "BUILD",
      status: "skipped",
      message: "Skipped: the runner does not execute repository build scripts.",
      occurredAt: null,
    });
    stages.push({
      name: "REGRESSION TEST",
      status: "skipped",
      message: "Skipped: repository test commands are not executed by this runner.",
      occurredAt: null,
    });
  }

  stages.push({
    name: "BASELINE",
    status: faultRequested || faultActive || recovery || experiment.status === "completed"
      ? "passed"
      : failed && baseline ? "failed" : baseline ? "running" : "pending",
    message: failed && baseline && !faultRequested ? sanitize(failed.message) : baseline?.message ?? "Waiting for baseline measurements.",
    occurredAt: faultRequested?.occurred_at ?? baseline?.occurred_at ?? failed?.occurred_at ?? null,
  });
  stages.push({
    name: "FAULT INJECTION",
    status: faultActive ? experiment.phase === "RUNNING" ? "running" : "passed" : faultRequested && experiment.phase === "RUNNING" ? "running" : failed && faultRequested ? "failed" : terminal ? "skipped" : "pending",
    message: faultActive ? sanitize(faultActive.message) : faultRequested ? sanitize(faultRequested.message) : terminal ? "Skipped: fault activation was not reached." : "Waiting for a healthy baseline.",
    occurredAt: faultActive?.occurred_at ?? faultRequested?.occurred_at ?? null,
  });
  stages.push({
    name: "RECOVERY",
    status: !recovery ? terminal ? "skipped" : "pending" : experiment.status === "stopped" ? "skipped" : terminal ? experiment.report?.recovery_observed ? "passed" : "failed" : "running",
    message: !recovery ? terminal ? "Skipped: recovery phase was not reached." : "Waiting for fault expiry." : experiment.status === "stopped" ? "Skipped: experiment was manually stopped." : sanitize(finished?.message ?? recovery.message),
    occurredAt: finished?.occurred_at ?? recovery?.occurred_at ?? null,
  });
  stages.push({
    name: "REPORT",
    status: experiment.report ? "passed" : failed ? "failed" : experiment.status === "stopped" ? "skipped" : "pending",
    message: experiment.report ? "Generated from persisted experiment observations." : failed ? sanitize(failed.message) : experiment.status === "stopped" ? "Skipped: no report was produced before manual stop." : "Report becomes available from recorded observations.",
    occurredAt: experiment.ended_at ?? null,
  });
  return stages;
}

export function ExecutionPipeline({ experiment }: { experiment: Experiment }) {
  const stages = makeStages(experiment);
  const events = experiment.events ?? [];
  return (
    <section className="rounded-xl border border-line bg-panel p-5" aria-labelledby="pipeline-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="pipeline-title" className="text-sm font-semibold text-slate-200">Execution pipeline</h2>
          <p className="mt-1 text-xs text-slate-500">Stage state and timestamps from the persisted experiment lifecycle.</p>
        </div>
        {experiment.source_type === "reviewed_demo" ? <span className="font-mono text-xs text-violet-300">{experiment.revision} · source tree</span> : null}
      </div>
      <ol className="mt-5 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {stages.map((stage, index) => (
          <li key={stage.name} className={`relative min-w-0 rounded-lg border bg-ink/55 p-3 ${stage.status === "running" ? "dt-stage-active border-violet-400/50" : "border-white/[0.05]"}`}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] font-semibold uppercase text-slate-400">{String(index + 1).padStart(2, "0")} · {stage.name}</span>
              {statusIcon(stage.status)}
            </div>
            <p className={`mt-2 text-xs ${stage.status === "failed" ? "text-rose-200" : stage.status === "skipped" ? "text-slate-500" : "text-slate-300"}`}>{stage.message}</p>
            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-600">
              <span>{statusLabel(stage.status)}</span>
              <span>{stage.occurredAt ? formatDateTime(stage.occurredAt) : "Not recorded"}</span>
            </div>
          </li>
        ))}
      </ol>
      <details className="mt-4 rounded-lg border border-line bg-ink/50 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-slate-400">Execution events · {events.length}</summary>
        {events.length ? (
          <ol className="mt-3 space-y-2">
            {events.map((event) => (
              <li key={event.id} className="grid gap-1 text-xs sm:grid-cols-[145px_1fr]">
                <time className="text-slate-600">{formatDateTime(event.occurred_at)}</time>
                <span><strong className="font-medium text-slate-300">{event.event_type.replaceAll("_", " ")}</strong><span className="ml-2 text-slate-500">{sanitize(event.message)}</span></span>
              </li>
            ))}
          </ol>
        ) : <p className="mt-2 text-xs text-slate-600">No lifecycle events recorded yet.</p>}
      </details>
    </section>
  );
}