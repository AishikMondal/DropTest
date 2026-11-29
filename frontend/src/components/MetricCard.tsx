import type { ReactNode } from "react";

export function MetricCard({
  label,
  value,
  hint,
  tone = "default",
  icon,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "default" | "healthy" | "degraded" | "failure" | "violet";
  icon?: ReactNode;
}) {
  const toneClass = {
    default: "text-slate-100",
    healthy: "text-emerald-300",
    degraded: "text-amber-300",
    failure: "text-red-300",
    violet: "text-violet-300",
  }[tone];

  return (
    <div className="dt-metric rounded-xl border border-line bg-panel p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-400">{label}</p>
        {icon ? <span className="text-slate-400">{icon}</span> : null}
      </div>
      <p className={`mt-2 break-words text-[22px] font-semibold leading-tight tracking-[-0.02em] tabular-nums ${toneClass}`}>{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-400">{hint}</p> : null}
    </div>
  );
}
