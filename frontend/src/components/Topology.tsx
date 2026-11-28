import { ArrowRight, CreditCard, Package, Route, ShoppingCart } from "lucide-react";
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
      className={`min-w-40 rounded-xl border bg-panel p-4 ${
        faulted ? "border-violet-500/60 shadow-[0_0_0_1px_rgba(139,92,246,0.2)]" : "border-line"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-slate-400">{icon}</span>
        <StatusBadge value={state} label={state} />
      </div>
      <p className="mt-3 text-sm font-medium capitalize text-slate-200">{name}</p>
      <p className="text-[11px] text-slate-500">{subtitle}</p>
      {faulted ? <p className="mt-2 text-[11px] font-medium text-violet-300">fault target</p> : null}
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
    <div className="rounded-xl border border-line bg-panel p-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-200">Request topology</h3>
          <p className="text-xs text-slate-500">Every dependency call passes through the internal gateway.</p>
        </div>
        {faultTarget ? (
          <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-xs text-violet-300">
            {faultType} → {faultTarget}
          </span>
        ) : null}
      </div>
      <div className="mt-5 flex flex-col items-stretch gap-3 lg:flex-row lg:items-center">
        <Node name="checkout" icon={<ShoppingCart size={17} />} health={health.checkout} subtitle="synthetic transactions" />
        <ArrowRight className="mx-auto shrink-0 text-slate-600 lg:mx-1" size={18} />
        <Node name="gateway" icon={<Route size={17} />} health={health.gateway} subtitle="allowlist + fault engine" />
        <ArrowRight className="mx-auto shrink-0 text-slate-600 lg:mx-1" size={18} />
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <Node
            name="payment"
            icon={<CreditCard size={17} />}
            health={health.payment}
            faulted={faultTarget === "payment"}
            subtitle="charge processing"
          />
          <Node
            name="inventory"
            icon={<Package size={17} />}
            health={health.inventory}
            faulted={faultTarget === "inventory"}
            subtitle="stock reservation"
          />
        </div>
      </div>
    </div>
  );
}
