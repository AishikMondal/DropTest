import { Activity, ShieldCheck } from "lucide-react";
import type { Service, ServiceHealth } from "../api/types";
import { StatusBadge } from "./StatusBadge";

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
    <div className="rounded-xl border border-line bg-panel p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-raised p-1.5 text-slate-400">
            {service.name === "gateway" ? <ShieldCheck size={15} /> : <Activity size={15} />}
          </span>
          <p className="text-sm font-medium capitalize text-slate-200">{service.name}</p>
        </div>
        <StatusBadge value={state} label={error ? "unreachable" : state} />
      </div>
      <p className="mt-3 line-clamp-2 text-xs text-slate-500">{service.description}</p>
      <p className="mt-2 text-[11px] text-slate-600">
        {health?.via_gateway ? "health read through gateway" : "health endpoint"}
      </p>
    </div>
  );
}
