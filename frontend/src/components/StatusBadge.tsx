const TONES: Record<string, string> = {
  healthy: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  ok: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  running: "border-violet-500/30 bg-violet-500/10 text-violet-300",
  RUNNING: "border-violet-500/30 bg-violet-500/10 text-violet-300",
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  STARTING: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  BASELINE: "border-sky-500/30 bg-sky-500/10 text-sky-300",
  RECOVERING: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  degraded: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  stopped: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  failed: "border-red-500/30 bg-red-500/10 text-red-300",
  CLEANUP_PENDING: "border-red-500/30 bg-red-500/10 text-red-300",
  unhealthy: "border-red-500/30 bg-red-500/10 text-red-300",
  unknown: "border-slate-500/30 bg-slate-500/10 text-slate-300",
  internal: "border-slate-600/40 bg-slate-700/20 text-slate-400",
};

export function StatusBadge({ value, label }: { value: string; label?: string }) {
  const tone = TONES[value] ?? TONES.unknown;
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium ${tone}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label ?? value}
    </span>
  );
}
