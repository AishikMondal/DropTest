import { formatDateTime } from "../api/format";
import type { ExperimentEvent } from "../api/types";

export function EventTimeline({ events }: { events: ExperimentEvent[] }) {
  if (!events.length) {
    return <p className="text-xs text-slate-500">No events recorded.</p>;
  }
  return (
    <ol className="space-y-3">
      {events.map((event) => (
        <li key={event.id} className="flex gap-3">
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-violet-400" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-medium text-slate-200">{event.event_type.replaceAll("_", " ")}</p>
              <p className="text-[11px] text-slate-600">{formatDateTime(event.occurred_at)}</p>
            </div>
            {event.message ? <p className="text-xs text-slate-500">{event.message}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
