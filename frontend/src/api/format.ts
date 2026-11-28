export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${value.toFixed(1)} ms`;
}

export function formatSeconds(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${value.toFixed(2)} s`;
}

/** Backend error_rate is a fraction (0–1). Convert once for display. */
export function formatErrorRate(fraction: number | null | undefined): string {
  if (fraction === null || fraction === undefined || Number.isNaN(fraction)) return "—";
  return `${(fraction * 100).toFixed(1)}%`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function formatRelative(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function remainingSeconds(
  events: { event_type: string; occurred_at: string }[] | undefined,
  durationSeconds: number | undefined,
): number | null {
  if (!events || !durationSeconds) return null;
  const activated = events.find((event) => event.event_type === "fault_activated");
  if (!activated) return null;
  const start = new Date(activated.occurred_at).getTime();
  if (Number.isNaN(start)) return null;
  return Math.max(0, Math.round((start + durationSeconds * 1000 - Date.now()) / 1000));
}
