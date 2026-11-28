import { CreditCard, Package, Route, ShoppingCart } from "lucide-react";
import type { ReactNode } from "react";
import type { ServiceHealth } from "../api/types";
import { StatusBadge } from "./StatusBadge";

function Node({
  name,
  icon,
  health,
  faulted,
  subtitle,
}: {
  name: string;
  icon: ReactNode;
  health?: ServiceHealth;
  faulted?: boolean;
  subtitle: string;
}) {
  const state = health?.status ?? "internal";
  return (
    <div
      className={`relative flex-1 rounded-xl p-4 transition-colors duration-300 ${
        faulted ? "bg-violet-500/15 ring-1 ring-inset ring-violet-400/60" : "bg-white/[0.04]"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className={faulted ? "text-violet-200" : "text-slate-300"}>{icon}</span>
        <StatusBadge value={state} label={state} />
      </div>
      <p className="mt-4 text-[15px] font-medium capitalize text-slate-100">{name}</p>
      <p className="text-xs text-slate-400">{subtitle}</p>
      {faulted ? <p className="mt-2 text-xs font-medium text-violet-200">Fault target</p> : null}
    </div>
  );
}

/** A connector with traffic moving along it. Static under reduced motion. */
function Connector({ active }: { active?: boolean }) {
  return (
    <div className="relative mx-auto h-6 w-px shrink-0 overflow-hidden bg-white/10 lg:mx-0 lg:h-px lg:w-12" aria-hidden="true">
      <span
        className={`absolute left-0 top-0 h-2 w-px rounded-full lg:h-px lg:w-3 motion-safe:animate-[flow-y_1.6s_linear_infinite] lg:motion-safe:animate-[flow-x_1.6s_linear_infinite] ${
          active ? "bg-violet-300" : "bg-slate-300"
        }`}
      />
    </div>
  );
}

export function Topology({
  health,
  faultTarget,
  faultType,
}: {
  health: Record<string, ServiceHealth | undefined>;
  faultTarget?: string;
  faultType?: string;
}) {
  return (
    <section className="rounded-2xl bg-panel p-6 lg:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-[-0.01em] text-slate-100">Request topology</h2>
          <p className="mt-1 text-sm text-slate-400">Every dependency call passes through the internal gateway.</p>
        </div>
        {faultTarget ? (
          <span className="rounded-md bg-violet-500/15 px-2.5 py-1 text-xs font-medium text-violet-200">
            {faultType} → {faultTarget}
          </span>
        ) : null}
      </div>
      <div className="mt-6 flex flex-col items-stretch gap-2 lg:flex-row lg:items-center lg:gap-0">
        <Node name="checkout" icon={<ShoppingCart size={18} />} health={health.checkout} subtitle="synthetic transactions" />
        <Connector />
        <Node name="gateway" icon={<Route size={18} />} health={health.gateway} subtitle="allowlist + fault engine" />
        <Connector active={Boolean(faultTarget)} />
        <div className="flex flex-[2] flex-col gap-2 sm:flex-row">
          <Node
            name="payment"
            icon={<CreditCard size={18} />}
            health={health.payment}
            faulted={faultTarget === "payment"}
            subtitle="charge processing"
          />
          <Node
            name="inventory"
            icon={<Package size={18} />}
            health={health.inventory}
            faulted={faultTarget === "inventory"}
            subtitle="stock reservation"
          />
        </div>
      </div>
    </section>
  );
}
