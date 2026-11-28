import { ArrowUpRight, FlaskConical, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { formatDateTime, formatRelative } from "../api/format";
import type { Experiment, Service, ServiceHealth } from "../api/types";
import { MetricCard } from "../components/MetricCard";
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100">Overview</h1>
          <p className="mt-1 text-sm text-slate-500">
            Configured fault state, service health and observed application behaviour — kept separate.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void loadServices()}
            className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-400 hover:bg-raised hover:text-slate-200"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <Link
            to="/create"
            className="flex items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white hover:bg-violet-500"
          >
            <FlaskConical size={14} /> Create experiment
          </Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <MetricCard
          label="Active experiment"
          value={active ? active.phase ?? active.status : "None"}
          hint={active ? `${active.fault_type} → ${active.target_service}` : "No fault configured"}
          tone={active ? "violet" : "default"}
        />
        <MetricCard
          label="Service health"
          value={`${healthyCount}/${services.length}`}
          hint="Configured services reporting healthy"
          tone={healthyCount === services.length && services.length > 0 ? "healthy" : "degraded"}
        />
        <MetricCard
          label="Experiments recorded"
          value={token ? (recent.length >= 5 ? "5+" : String(recent.length)) : "—"}
          hint={token ? "Most recent history window" : "Enter the operator token"}
        />
      </div>

      {servicesError ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-300">
          Could not load services: {servicesError}
        </div>
      ) : null}

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Service health</h2>
          <span className="text-[11px] text-slate-500">read through the gateway</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {servicesLoading && services.length === 0
            ? [0, 1, 2].map((index) => (
                <div key={index} className="h-28 animate-pulse rounded-xl border border-line bg-panel" />
              ))
            : services.map((service) => (
                <ServiceCard
                  key={service.name}
                  service={service}
                  health={health[service.name] ?? null}
                  loading={servicesLoading}
                  error={healthErrors[service.name] ?? null}
                />
              ))}
        </div>
      </section>

      <Topology health={health} faultTarget={active?.target_service} faultType={active?.fault_type} />

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-line bg-panel p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Current experiment</h2>
            {active ? <StatusBadge value={active.phase ?? active.status} /> : null}
          </div>
          {!token ? (
            <div className="mt-4 rounded-lg border border-dashed border-line p-4">
              <p className="text-sm text-slate-400">Operator token required to read experiment state.</p>
              <button
                onClick={openTokenDialog}
                className="mt-2 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
              >
                Enter operator token
              </button>
            </div>
          ) : active ? (
            <div className="mt-4 space-y-3">
              <div>
                <p className="text-base font-medium text-slate-100">{active.name}</p>
                <p className="text-xs text-slate-500">{active.id}</p>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-slate-500">Fault</dt>
                  <dd className="mt-0.5 text-slate-200">
                    {active.fault_type} → {active.target_service}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Intensity</dt>
                  <dd className="mt-0.5 text-slate-200">{faultSummary(active)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Started</dt>
                  <dd className="mt-0.5 text-slate-200">{formatDateTime(active.started_at)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Duration</dt>
                  <dd className="mt-0.5 text-slate-200">{active.duration_seconds ? `${active.duration_seconds}s` : "—"}</dd>
                </div>
              </dl>
              <Link
                to={`/experiments/${active.id}`}
                className="inline-flex items-center gap-1 text-xs font-medium text-violet-300 hover:text-violet-200"
              >
                Open live experiment <ArrowUpRight size={13} />
              </Link>
            </div>
          ) : (
            <p className="mt-4 text-sm text-slate-500">
              No experiment is running. The gateway has no configured fault.
            </p>
          )}
        </section>

        <section className="rounded-xl border border-line bg-panel p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Recent results</h2>
            <Link to="/history" className="text-xs text-violet-300 hover:text-violet-200">
              View history
            </Link>
          </div>
          {!token ? (
            <p className="mt-4 text-sm text-slate-500">Enter the operator token to load experiment history.</p>
          ) : recent.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No experiments recorded yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {recent.map((experiment) => (
                <li key={experiment.id}>
                  <Link
                    to={`/experiments/${experiment.id}`}
                    className="flex items-center justify-between gap-3 py-2.5 hover:bg-raised/40"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-slate-200">{experiment.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {experiment.fault_type} → {experiment.target_service} · {formatRelative(experiment.created_at)}
                      </p>
                    </div>
                    <StatusBadge value={experiment.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
