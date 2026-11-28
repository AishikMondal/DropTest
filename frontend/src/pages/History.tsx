import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { ApiError, api } from "../api/client";
import { formatDateTime, formatRelative } from "../api/format";
import type { Experiment, Observation } from "../api/types";
import { EventTimeline } from "../components/EventTimeline";
import { LatencyChart } from "../components/LatencyChart";
import { ReportComparison } from "../components/ReportComparison";
import { StatusBadge } from "../components/StatusBadge";
import { useOperatorToken } from "../hooks/useOperatorToken";
import { usePolling } from "../hooks/usePolling";

const PAGE_SIZE = 10;

function faultIntensity(experiment: Experiment): string {
  if (experiment.fault_type === "LATENCY") return `${experiment.fault_params.latency_ms ?? "—"} ms added`;
  if (experiment.fault_type === "TIMEOUT") return `${experiment.fault_params.timeout_ms ?? "—"} ms withheld`;
  return "HTTP 503";
}

export function History() {
  const { token, openTokenDialog } = useOperatorToken();
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [offset, setOffset] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Experiment | null>(null);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!token) {
      setExperiments([]);
      setListLoading(false);
      return;
    }
    try {
      const result = await api.listExperiments(token, PAGE_SIZE, offset);
      setExperiments(result.experiments);
      setListError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) openTokenDialog();
      else setListError(caught instanceof Error ? caught.message : "Could not load history");
    } finally {
      setListLoading(false);
    }
  }, [token, offset, openTokenDialog]);

  usePolling(loadList, 5000, Boolean(token), [token, offset]);

  const loadDetail = useCallback(async () => {
    if (!token || !selectedId) return;
    try {
      const [detail, obs] = await Promise.all([
        api.getExperiment(token, selectedId),
        api.observations(token, selectedId),
      ]);
      setSelected(detail);
      setObservations(obs.observations);
      setDetailError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) openTokenDialog();
      else setDetailError(caught instanceof Error ? caught.message : "Could not load experiment");
    }
  }, [token, selectedId, openTokenDialog]);

  usePolling(loadDetail, 2000, Boolean(token && selectedId), [token, selectedId]);

  if (!token) {
    return (
      <div className="rounded-xl border border-line bg-panel p-6">
        <h1 className="text-lg font-semibold text-slate-100">Experiment history</h1>
        <p className="mt-2 text-sm text-slate-500">Enter the operator token to read persisted experiment history.</p>
        <button
          onClick={openTokenDialog}
          className="mt-4 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
        >
          Enter operator token
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100">Experiment history</h1>
          <p className="mt-1 text-sm text-slate-500">
            Persisted results from SQLite. Select an experiment to inspect its report and events.
          </p>
        </div>
        <button
          onClick={() => void loadList()}
          className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-slate-400 hover:bg-raised hover:text-slate-200"
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {listError ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-300">{listError}</div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-line">
        <table className="w-full text-left text-sm">
          <thead className="bg-raised text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Experiment</th>
              <th className="px-4 py-3 font-medium">Fault</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Created</th>
              <th className="px-4 py-3 font-medium">Ended</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line bg-panel">
            {listLoading && experiments.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                  Loading history…
                </td>
              </tr>
            ) : experiments.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                  No experiments recorded yet.
                </td>
              </tr>
            ) : (
              experiments.map((experiment) => (
                <tr
                  key={experiment.id}
                  onClick={() => setSelectedId(experiment.id)}
                  className={`cursor-pointer hover:bg-raised/50 ${
                    selectedId === experiment.id ? "bg-violet-500/5" : ""
                  }`}
                >
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-200">{experiment.name}</p>
                    <p className="font-mono text-[11px] text-slate-600">{experiment.id}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-400">
                    {experiment.fault_type} → <span className="capitalize">{experiment.target_service}</span>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge value={experiment.status} />
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{formatRelative(experiment.created_at)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {experiment.ended_at ? formatDateTime(experiment.ended_at) : "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Showing {experiments.length ? offset + 1 : 0}–{offset + experiments.length}
        </span>
        <div className="flex gap-2">
          <button
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            disabled={offset === 0}
            className="flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-slate-400 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft size={14} /> Previous
          </button>
          <button
            onClick={() => setOffset(offset + PAGE_SIZE)}
            disabled={experiments.length < PAGE_SIZE}
            className="flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-slate-400 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {selectedId ? (
        <section className="space-y-4 rounded-xl border border-line bg-panel p-5">
          {detailError ? (
            <p className="text-sm text-red-300">{detailError}</p>
          ) : !selected ? (
            <p className="text-xs text-slate-500">Loading experiment…</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">{selected.name}</h2>
                  <p className="font-mono text-xs text-slate-500">{selected.id}</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge value={selected.status} />
                  <span className="rounded-full border border-line px-2.5 py-0.5 text-xs text-slate-400">
                    {selected.fault_type} → {selected.target_service}
                  </span>
                </div>
              </div>

              <dl className="grid gap-3 text-xs sm:grid-cols-4">
                <div>
                  <dt className="text-slate-500">Created</dt>
                  <dd className="mt-0.5 text-slate-200">{formatDateTime(selected.created_at)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Started</dt>
                  <dd className="mt-0.5 text-slate-200">{formatDateTime(selected.started_at)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Ended</dt>
                  <dd className="mt-0.5 text-slate-200">{formatDateTime(selected.ended_at)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Fault params</dt>
                  <dd className="mt-0.5 text-slate-200">{faultIntensity(selected)}</dd>
                </div>
              </dl>

              {selected.report ? (
                <ReportComparison report={selected.report} />
              ) : (
                <p className="rounded-lg border border-dashed border-line p-4 text-xs text-slate-500">
                  No report available for this experiment. It may have stopped during baseline or failed before
                  observations were collected.
                </p>
              )}

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-200">Observations</h3>
                <LatencyChart observations={observations} metricName="checkout_latency_ms" height={220} />
              </div>

              <div>
                <h3 className="mb-2 text-sm font-semibold text-slate-200">Events</h3>
                <EventTimeline events={selected.events ?? []} />
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
