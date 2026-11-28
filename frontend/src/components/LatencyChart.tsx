import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Observation } from "../api/types";

interface PhasePoint {
  ts: number;
  before: number | null;
  during: number | null;
  after: number | null;
}

const tooltipStyle = {
  background: "#17171f",
  border: "1px solid #262631",
  borderRadius: 8,
  fontSize: 12,
  color: "#e2e8f0",
};

export function LatencyChart({
  observations,
  metricName,
  service,
  height = 260,
}: {
  observations: Observation[];
  metricName: string;
  service?: string;
  height?: number;
}) {
  const rows = observations.filter(
    (item) => item.metric_name === metricName && (!service || item.service === service),
  );
  const points: PhasePoint[] = rows.map((item) => ({
    ts: new Date(item.recorded_at).getTime(),
    before: item.phase === "before" ? item.value : null,
    during: item.phase === "during" ? item.value : null,
    after: item.phase === "after" ? item.value : null,
  }));

  if (!points.length) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-line text-xs text-slate-500">
        No observations recorded for this metric yet.
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={points} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
        <CartesianGrid stroke="#262631" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="ts"
          type="number"
          domain={["dataMin", "dataMax"]}
          tickFormatter={(value: number) => new Date(value).toLocaleTimeString()}
          stroke="#64748b"
          fontSize={11}
          tickLine={false}
        />
        <YAxis stroke="#64748b" fontSize={11} unit="ms" width={58} tickLine={false} />
        <Tooltip
          contentStyle={tooltipStyle}
          labelFormatter={(value) => new Date(Number(value)).toLocaleTimeString()}
          formatter={(value) => [`${Number(value).toFixed(1)} ms`]}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line dataKey="before" name="Baseline" stroke="#64748b" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
        <Line dataKey="during" name="During fault" stroke="#8b5cf6" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
        <Line dataKey="after" name="Recovery" stroke="#34d399" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function DependencyChart({ observations, height = 220 }: { observations: Observation[]; height?: number }) {
  const rows = observations.filter((item) => item.metric_name === "dependency_latency_ms");
  const byTime = new Map<number, { ts: number; payment: number | null; inventory: number | null }>();
  for (const item of rows) {
    const ts = new Date(item.recorded_at).getTime();
    const point = byTime.get(ts) ?? { ts, payment: null, inventory: null };
    if (item.service === "payment" || item.service === "inventory") {
      point[item.service] = item.value;
    }
    byTime.set(ts, point);
  }
  const points = [...byTime.values()].sort((a, b) => a.ts - b.ts);

  if (!points.length) {
    return (
      <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-line px-4 text-center text-xs text-slate-500">
        No per-dependency timing observed. Checkout reports these only when it receives a response.
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={points} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
        <CartesianGrid stroke="#262631" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="ts"
          type="number"
          domain={["dataMin", "dataMax"]}
          tickFormatter={(value: number) => new Date(value).toLocaleTimeString()}
          stroke="#64748b"
          fontSize={11}
          tickLine={false}
        />
        <YAxis stroke="#64748b" fontSize={11} unit="ms" width={58} tickLine={false} />
        <Tooltip
          contentStyle={tooltipStyle}
          labelFormatter={(value) => new Date(Number(value)).toLocaleTimeString()}
          formatter={(value) => [`${Number(value).toFixed(1)} ms`]}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line dataKey="payment" name="Payment" stroke="#8b5cf6" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
        <Line dataKey="inventory" name="Inventory" stroke="#34d399" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
