import { ArrowUpRight, FlaskConical, KeyRound, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { formatDateTime, formatRelative } from "../api/format";
import type { Experiment, Service, ServiceHealth } from "../api/types";
import { ServiceCard } from "../components/ServiceCard";
import { StatusBadge } from "../components/StatusBadge";
import { Topology } from "../components/Topology";
import { useOperatorToken } from "../hooks/useOperatorToken";
import { usePolling } from "../hooks/usePolling";

function faultSummary(experiment: Experiment): string {
  if (experiment.fault_type === "LATENCY") return `${experiment.fault_params.latency_ms ?? "?"} ms added`;
  if (experiment.fault_type === "TIMEOUT") return `${experiment.fault_params.timeout_ms ?? "?"} ms withheld`;
  return "HTTP 503 without forwarding";
}

const PHASES = [
  { key: "BASELINE", label: "Baseline", grow: "flex-[20]", height: "h-3/5", on: "bg-slate-400" },
  { key: "RUNNING", label: "Fault", grow: "flex-[34]", height: "h-full", on: "bg-violet-500" },
  { key: "RECOVERING", label: "Recovery", grow: "flex-[20]", height: "h-3/5", on: "bg-emerald-400" },
] as const;

/** The experiment's phase plateau, shared with the landing page. Lit up to the current phase. */
function PhaseBand({ phase }: { phase?: string | null }) {
  const order = PHASES.map((item) => item.key as string);
  const current = phase ? order.indexOf(phase) : -1;
  return (
    <div>
      <div className="flex h-12 items-end gap-1.5" aria-hidden="true">
        {PHASES.map((item, index) => (
          <span
            key={item.key}
            className={`${item.grow} ${item.height} rounded-[3px] transition-colors duration-500 ${
              current >= index ? item.on : "bg-white/[0.07]"
            } ${current === index ? "motion-safe:animate-pulse" : ""}`}
          />
        ))}
      </div>
      <div className="mt-2 flex gap-1.5 text-xs text-slate-400">
        {PHASES.map((item, index) => (
          <span key={item.key} className={`${item.grow} ${current === index ? "font-medium text-slate-100" : ""}`}>
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function Overview() {
  const { token, openTokenDialog } = useOperatorToken();
  const [services, setServices] = useState<Service[]>([]);
  const [health, setHealth] = useState<Record<string, ServiceHealth>>({});
  const [healthErrors, setHealthErrors] = useState<Record<string, string>>({});
  const [servicesLoading, setServicesLoading] = useState(true);
  const [servicesError, setServicesError] = useState<string | null>(null);
  const [active, setActive] = useState<Experiment | null>(null);
  const [recent, setRecent] = useState<Experiment[]>([]);

  const loadServices = useCallback(async () => {
    try {
      const result = await api.services();
      setServices(result.services);
      setServicesError(null);
      const entries = await Promise.all(
        result.services.map(async (service) => {
          try {
            return [service.name, await api.serviceHealth(service.name), null] as const;
          } catch (error) {
            return [service.name, null, error instanceof Error ? error.message : "unreachable"] as const;
          }
        }),
      );
      const nextHealth: Record<string, ServiceHealth> = {};
      const nextErrors: Record<string, string> = {};
      for (const [name, value, error] of entries) {
        if (value) nextHealth[name] = value;
        if (error) nextErrors[name] = error;
      }
      setHealth(nextHealth);
      setHealthErrors(nextErrors);
    } catch (error) {
      setServicesError(error instanceof Error ? error.message : "Could not load services");
    } finally {
      setServicesLoading(false);
    }
  }, []);

  usePolling(loadServices, 10000, true);

  const loadActive = useCallback(async () => {
    if (!token) {
      setActive(null);
      return;
    }
    try {
      const live = await api.liveMetrics(token);
      if (live.active_experiment_id) {
        setActive(await api.getExperiment(token, live.active_experiment_id));
      } else {
        setActive(null);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) openTokenDialog();
    }
  }, [token, openTokenDialog]);

  usePolling(loadActive, 3000, Boolean(token), [token]);

  const loadRecent = useCallback(async () => {
    if (!token) {
      setRecent([]);
      return;
    }
    try {
      const list = await api.listExperiments(token, 5, 0);
      const details = await Promise.allSettled(
        list.experiments.map((experiment) => api.getExperiment(token, experiment.id)),
      );
      setRecent(
        details.map((result, index) =>
          result.status === "fulfilled" ? result.value : list.experiments[index],
        ),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) openTokenDialog();
    }
  }, [token, openTokenDialog]);

  usePolling(loadRecent, 15000, Boolean(token), [token]);

  const healthyCount = services.filter(
    (service) => health[service.name]?.status === "ok" && !healthErrors[service.name],
  ).length;
  const allHealthy = healthyCount === services.length && services.length > 0;

  return (
    <div className="mx-auto max-w-[1240px] space-y-5 pb-10">
      <header className="flex flex-wrap items-end justify-between gap-4 pb-3 pt-2">
        <div>
          <h1 className="text-[32px] font-semibold leading-none tracking-[-0.03em] text-slate-50">Sandbox</h1>
          <p className="mt-3 max-w-[60ch] text-balance text-[15px] text-slate-400">
            Three sample services behind one fault gateway. Health refreshes every 10 seconds.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void loadServices()}
            className="group flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-300 transition hover:bg-white/5 hover:text-white active:scale-[0.98]"
          >
            <RefreshCw size={15} className="transition-transform duration-500 group-hover:rotate-180" /> Refresh
          </button>
          <Link
            to="/create"
            className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-violet-500 active:scale-[0.98]"
          >
            <FlaskConical size={15} /> Create experiment
          </Link>
        </div>
      </header>

      {servicesError ? (
        <div role="alert" className="rounded-xl bg-red-500/10 px-5 py-4 text-sm text-red-200">
          Could not load services: {servicesError}
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Gateway state: the one thing that matters most on this page. */}
        <section className="flex min-w-0 flex-col justify-between gap-8 rounded-2xl bg-panel p-6 lg:col-span-7 lg:p-7">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-slate-400">Current experiment</h2>
              {!token ? (
                <p className="mt-3 text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-100">
                  Locked
                </p>
              ) : active ? (
                <>
                  <p className="mt-3 truncate text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-50">
                    {active.name}
                  </p>
                  <p className="mt-1 text-sm text-slate-400">
                    {active.fault_type} on {active.target_service} · {faultSummary(active)}
                  </p>
                </>
              ) : (
                <p className="mt-3 text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-100">
                  No fault active
                </p>
              )}
            </div>
            {active ? <StatusBadge value={active.phase ?? active.status} /> : null}
          </div>

          <PhaseBand phase={active?.phase ?? null} />

          {!token ? (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-white/[0.03] p-4">
              <p className="text-sm text-slate-300">Operator token required to read experiment state.</p>
              <button
                onClick={openTokenDialog}
                className="flex items-center gap-2 rounded-lg bg-violet-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-violet-500 active:scale-[0.98]"
              >
                <KeyRound size={14} /> Enter operator token
              </button>
            </div>
          ) : active ? (
            <div className="flex flex-wrap items-end justify-between gap-4">
              <dl className="grid grid-cols-2 gap-x-10 gap-y-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-slate-400">Started</dt>
                  <dd className="mt-0.5 tabular-nums text-slate-100">{formatDateTime(active.started_at)}</dd>
                </div>
                <div>
                  <dt className="text-slate-400">Duration</dt>
                  <dd className="mt-0.5 tabular-nums text-slate-100">
                    {active.duration_seconds ? `${active.duration_seconds}s` : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Experiment</dt>
                  <dd className="mt-0.5 truncate text-slate-100">{active.id}</dd>
                </div>
              </dl>
              <Link
                to={`/experiments/${active.id}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3.5 py-2 text-sm font-medium text-slate-100 transition hover:bg-white/10"
              >
                Open live experiment <ArrowUpRight size={15} />
              </Link>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-white/[0.03] p-4">
              <p className="text-sm text-slate-300">The gateway is passing traffic through untouched.</p>
              <Link
                to="/create"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-violet-300 transition hover:text-violet-200"
              >
                Start one <ArrowUpRight size={15} />
              </Link>
            </div>
          )}
        </section>

        {/* Service health, as a list rather than three equal cards. */}
        <section className="min-w-0 rounded-2xl bg-panel p-6 lg:col-span-5 lg:p-7" aria-labelledby="health-title">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="health-title" className="text-sm font-medium text-slate-400">
              Service health
            </h2>
            <span className="text-xs text-slate-400">read through the gateway</span>
          </div>
          <p
            className={`mt-3 text-[44px] font-semibold leading-none tracking-[-0.03em] tabular-nums ${
              servicesLoading && services.length === 0
                ? "text-slate-500"
                : allHealthy
                  ? "text-emerald-300"
                  : "text-amber-300"
            }`}
          >
            {`${healthyCount}/${services.length}`}
          </p>
          <p className="mt-1 text-sm text-slate-400">configured services reporting healthy</p>

          <ul className="mt-6 space-y-1.5">
            {servicesLoading && services.length === 0
              ? [0, 1, 2].map((index) => (
                  <li key={index} className="h-[60px] animate-pulse rounded-xl bg-white/[0.04]" />
                ))
              : services.map((service) => (
                  <li key={service.name}>
                    <ServiceCard
                      service={service}
                      health={health[service.name] ?? null}
                      loading={servicesLoading}
                      error={healthErrors[service.name] ?? null}
                    />
                  </li>
                ))}
          </ul>
        </section>
      </div>

      <Topology health={health} faultTarget={active?.target_service} faultType={active?.fault_type} />

      <section className="rounded-2xl bg-panel p-6 lg:p-7">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex items-baseline gap-3">
            <h2 className="text-lg font-semibold tracking-[-0.01em] text-slate-100">Recent results</h2>
            {token && recent.length > 0 ? (
              <span className="text-sm tabular-nums text-slate-400">
                {recent.length >= 5 ? "latest 5" : `${recent.length} recorded`}
              </span>
            ) : null}
          </div>
          <Link to="/history" className="text-sm font-medium text-violet-300 transition hover:text-violet-200">
            View history
          </Link>
        </div>
        {!token ? (
          <p className="mt-4 text-sm text-slate-400">Enter the operator token to load experiment history.</p>
        ) : recent.length === 0 ? (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-white/[0.03] p-5">
            <div>
              <p className="text-[15px] font-medium text-slate-100">No experiments recorded yet.</p>
              <p className="mt-1 text-sm text-slate-400">
                A first run takes about a minute: 20 s baseline, the fault, then recovery.
              </p>
            </div>
            <Link
              to="/create"
              className="flex items-center gap-2 rounded-lg bg-violet-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-violet-500 active:scale-[0.98]"
            >
              <FlaskConical size={14} /> Create experiment
            </Link>
          </div>
        ) : (
          <ul className="mt-4 space-y-1">
            {recent.map((experiment) => (
              <li key={experiment.id}>
                <Link
                  to={`/experiments/${experiment.id}`}
                  className="group grid grid-cols-[1fr_auto] items-center gap-4 rounded-xl px-4 py-3 transition hover:bg-white/[0.04] sm:grid-cols-[1.4fr_1fr_auto_auto]"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-medium text-slate-100">{experiment.name}</span>
                    <span className="block text-xs text-slate-400 sm:hidden">
                      {experiment.fault_type} on {experiment.target_service}
                    </span>
                  </span>
                  <span className="hidden text-sm text-slate-300 sm:block">
                    {experiment.fault_type} on {experiment.target_service}
                  </span>
                  <span className="hidden text-sm tabular-nums text-slate-400 sm:block">
                    {formatRelative(experiment.created_at)}
                  </span>
                  <span className="flex items-center gap-3">
                    <StatusBadge value={experiment.status} />
                    <ArrowUpRight
                      size={15}
                      className="text-slate-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-slate-200"
                    />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
