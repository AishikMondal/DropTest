import { AlertTriangle, FlaskConical, Info, LockKeyhole, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../api/client";
import {
  DURATION_MAX,
  DURATION_MIN,
  LATENCY_MAX,
  LATENCY_MIN,
  TIMEOUT_MAX,
  TIMEOUT_MIN,
  toPayload,
  validateExperiment,
  type ExperimentForm,
} from "../api/validation";
import type { FaultType, TargetService } from "../api/types";
import { useOperatorToken } from "../hooks/useOperatorToken";

const FAULTS: Array<{ value: FaultType; title: string; detail: string }> = [
  { value: "LATENCY", title: "LATENCY", detail: "Delay the dependency before forwarding." },
  { value: "TIMEOUT", title: "TIMEOUT", detail: "Withhold past the 4s checkout deadline, then 504." },
  { value: "UNAVAILABLE", title: "UNAVAILABLE", detail: "Return HTTP 503 without forwarding." },
];

const TARGETS: TargetService[] = ["payment", "inventory"];

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-slate-300">{label}</label>
        <div className="flex items-center gap-2">
          <input
            type="number"
            value={value}
            min={min}
            max={max}
            step={step}
            onChange={(event) => onChange(Number(event.target.value))}
            className="w-24 rounded-md border border-line bg-ink px-2 py-1 text-right text-xs text-slate-200 outline-none focus:border-violet-500"
          />
          <span className="text-xs text-slate-500">{unit}</span>
        </div>
      </div>
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-2 w-full accent-violet-500"
      />
      <p className="mt-1 text-[11px] text-slate-600">
        {min}–{max} {unit}
      </p>
    </div>
  );
}

export function CreateExperiment() {
  const navigate = useNavigate();
  const { token, openTokenDialog } = useOperatorToken();
  const [form, setForm] = useState<ExperimentForm>({
    name: "",
    target: "payment",
    faultType: "LATENCY",
    latencyMs: 500,
    timeoutMs: 5000,
    durationSeconds: 30,
  });
  const [errors, setErrors] = useState<string[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const update = <K extends keyof ExperimentForm>(key: K, value: ExperimentForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setServerError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const validation = validateExperiment(form);
    setErrors(validation);
    if (validation.length) return;
    if (!token) {
      openTokenDialog();
      return;
    }
    setSubmitting(true);
    setServerError(null);
    try {
      const experiment = await api.createExperiment(token, toPayload(form), idempotencyKey);
      navigate(`/experiments/${experiment.id}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        openTokenDialog();
      }
      setServerError(error instanceof Error ? error.message : "Could not start the experiment");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-100">Create experiment</h1>
        <p className="mt-1 text-sm text-slate-500">
          One active experiment at a time. Configuration is validated by the backend before any fault is applied.
        </p>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <form onSubmit={submit} className="space-y-5 rounded-xl border border-line bg-panel p-5">
          <div>
            <label className="text-xs font-medium text-slate-300" htmlFor="experiment-name">
              Experiment name
            </label>
            <input
              id="experiment-name"
              value={form.name}
              onChange={(event) => update("name", event.target.value)}
              placeholder="payment-latency-check"
              className="mt-1.5 w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-slate-100 outline-none focus:border-violet-500"
            />
          </div>

          <div>
            <p className="text-xs font-medium text-slate-300">Target dependency</p>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              {TARGETS.map((target) => (
                <button
                  key={target}
                  type="button"
                  onClick={() => update("target", target)}
                  className={`rounded-lg border px-3 py-2 text-sm capitalize ${
                    form.target === target
                      ? "border-violet-500/60 bg-violet-500/10 text-violet-200"
                      : "border-line bg-ink text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {target}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-600">Only transaction paths on these services are affected.</p>
          </div>

          <div>
            <p className="text-xs font-medium text-slate-300">Fault type</p>
            <div className="mt-1.5 space-y-2">
              {FAULTS.map((fault) => (
                <button
                  key={fault.value}
                  type="button"
                  onClick={() => update("faultType", fault.value)}
                  className={`flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left ${
                    form.faultType === fault.value
                      ? "border-violet-500/60 bg-violet-500/10"
                      : "border-line bg-ink hover:border-slate-600"
                  }`}
                >
                  <span
                    className={`mt-1 h-2 w-2 rounded-full ${
                      form.faultType === fault.value ? "bg-violet-400" : "bg-slate-600"
                    }`}
                  />
                  <span>
                    <span className="block text-sm font-medium text-slate-200">{fault.title}</span>
                    <span className="block text-xs text-slate-500">{fault.detail}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {form.faultType === "LATENCY" ? (
            <Slider
              label="Added latency"
              value={form.latencyMs}
              min={LATENCY_MIN}
              max={LATENCY_MAX}
              step={50}
              unit="ms"
              onChange={(value) => update("latencyMs", value)}
            />
          ) : null}

          {form.faultType === "TIMEOUT" ? (
            <Slider
              label="Withhold duration"
              value={form.timeoutMs}
              min={TIMEOUT_MIN}
              max={TIMEOUT_MAX}
              step={100}
              unit="ms"
              onChange={(value) => update("timeoutMs", value)}
            />
          ) : null}

          <Slider
            label="Fault duration"
            value={form.durationSeconds}
            min={DURATION_MIN}
            max={DURATION_MAX}
            step={5}
            unit="s"
            onChange={(value) => update("durationSeconds", value)}
          />

          {errors.length ? (
            <div className="space-y-1 rounded-lg border border-red-500/30 bg-red-500/5 p-3">
              {errors.map((error) => (
                <p key={error} className="flex items-start gap-2 text-xs text-red-300">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {error}
                </p>
              ))}
            </div>
          ) : null}

          {serverError ? (
            <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs text-red-300">{serverError}</div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <LockKeyhole size={12} /> Idempotency key <span className="font-mono text-slate-600">{idempotencyKey.slice(0, 8)}…</span>
            </p>
            {!token ? (
              <button
                type="button"
                onClick={openTokenDialog}
                className="rounded-lg border border-violet-500/40 px-4 py-2 text-sm font-medium text-violet-200 hover:bg-violet-500/10"
              >
                Enter operator token
              </button>
            ) : (
              <button
                type="submit"
                disabled={submitting}
                className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FlaskConical size={15} />
                {submitting ? "Starting…" : "Start experiment"}
              </button>
            )}
          </div>
        </form>

        <aside className="space-y-4">
          <div className="rounded-xl border border-line bg-panel p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <ShieldCheck size={16} className="text-emerald-300" /> Safety summary
            </h2>
            <ul className="mt-3 space-y-2 text-xs text-slate-400">
              <li>• 20s baseline required, with at least 15 successful checkout probes and no errors.</li>
              <li>• The gateway owns fault expiry; it clears even if the backend stops.</li>
              <li>• Manual stop is safe during baseline, activation and execution.</li>
              <li>• Fault activation is never retried in a way that extends the lease.</li>
              <li>• Recovery is observed for up to 20s after the fault clears.</li>
              <li>• A failed transaction is counted as failure even when HTTP status is 200.</li>
            </ul>
          </div>

          <div className="rounded-xl border border-line bg-panel p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Info size={16} className="text-slate-400" /> Configuration preview
            </h2>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Target</dt>
                <dd className="capitalize text-slate-200">{form.target}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Fault</dt>
                <dd className="text-slate-200">{form.faultType}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Intensity</dt>
                <dd className="text-slate-200">
                  {form.faultType === "LATENCY"
                    ? `${form.latencyMs} ms`
                    : form.faultType === "TIMEOUT"
                      ? `${form.timeoutMs} ms`
                      : "HTTP 503"}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Duration</dt>
                <dd className="text-slate-200">{form.durationSeconds}s</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
    </div>
  );
}
