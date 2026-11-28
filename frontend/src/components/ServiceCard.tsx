import type { Service, ServiceHealth } from "../api/types";
import { StatusBadge } from "./StatusBadge";

/** One service as a compact health row. */
export function ServiceCard({
  service,
  health,
  loading,
  error,
}: {
  service: Service;
  health: ServiceHealth | null;
  loading: boolean;
  error: string | null;
}) {
  const state = error ? "unhealthy" : health?.status ?? (loading ? "unknown" : "unknown");
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl bg-white/[0.03] px-4 py-3 transition hover:bg-white/[0.05]">
      <div className="min-w-0">
        <p className="text-[15px] font-medium capitalize text-slate-100">{service.name}</p>
        <p className="truncate text-xs text-slate-400" title={service.description}>
          {service.description}
          {health?.via_gateway ? " · via gateway" : ""}
        </p>
      </div>
      <StatusBadge value={state} label={error ? "unreachable" : state} />
    </div>
  );
}
