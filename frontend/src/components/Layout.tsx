import { Activity, FlaskConical, History, KeyRound, LayoutDashboard, Radar } from "lucide-react";
import { NavLink, Outlet } from "react-router-dom";
import { useOperatorToken } from "../hooks/useOperatorToken";
import { TokenDialog } from "./TokenDialog";

const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/create", label: "Create experiment", icon: FlaskConical, end: false },
  { to: "/history", label: "History", icon: History, end: false },
];

export function Layout() {
  const { token, tokenDialogOpen, openTokenDialog, closeTokenDialog } = useOperatorToken();

  return (
    <div className="min-h-screen bg-ink text-slate-200">
      <div className="mx-auto flex min-h-screen max-w-[1500px] flex-col lg:flex-row">
        <aside className="border-b border-line bg-panel/60 px-4 py-4 lg:w-60 lg:shrink-0 lg:border-b-0 lg:border-r lg:px-5 lg:py-6">
          <div className="flex items-center justify-between lg:block">
            <div className="flex items-center gap-2.5">
              <span className="rounded-lg bg-violet-600 p-1.5 text-white">
                <Radar size={18} />
              </span>
              <div>
                <p className="text-sm font-semibold tracking-tight text-slate-100">ChaosPilot</p>
                <p className="text-[10px] uppercase tracking-[0.18em] text-slate-500">chaos engineering</p>
              </div>
            </div>
            <button
              onClick={openTokenDialog}
              className="rounded-lg border border-line p-2 text-slate-400 hover:text-slate-200 lg:hidden"
              aria-label="Operator token"
            >
              <KeyRound size={16} />
            </button>
          </div>

          <div className="mt-4 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2.5">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              <p className="text-xs font-semibold text-emerald-300">Local Sandbox</p>
            </div>
            <p className="mt-1 text-[11px] text-emerald-200/50">127.0.0.1 · isolated Docker network</p>
          </div>

          <nav className="mt-5 flex gap-1 overflow-x-auto lg:flex-col">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm transition-colors ${
                      isActive
                        ? "bg-violet-500/10 text-violet-300"
                        : "text-slate-400 hover:bg-raised hover:text-slate-200"
                    }`
                  }
                >
                  <Icon size={16} />
                  {item.label}
                </NavLink>
              );
            })}
          </nav>

          <div className="mt-4 hidden border-t border-line pt-4 lg:block">
            <button
              onClick={openTokenDialog}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs text-slate-400 hover:bg-raised hover:text-slate-200"
            >
              <KeyRound size={14} />
              <span className="flex-1 text-left">{token ? "Operator token set" : "Set operator token"}</span>
              <span className={`h-1.5 w-1.5 rounded-full ${token ? "bg-emerald-400" : "bg-amber-400"}`} />
            </button>
            <p className="mt-3 flex items-center gap-1.5 px-3 text-[11px] text-slate-600">
              <Activity size={12} /> Six containers · local only
            </p>
          </div>
        </aside>

        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
      <TokenDialog open={tokenDialogOpen} onClose={closeTokenDialog} />
    </div>
  );
}
