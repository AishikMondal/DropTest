import { FlaskConical, GitCompare, Github, History, KeyRound, LayoutDashboard, Radar, ShieldCheck } from "lucide-react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { useOperatorToken } from "../hooks/useOperatorToken";
import { TokenDialog } from "./TokenDialog";

const NAV = [
  { to: "/workspace", label: "GitHub workspace", icon: Github, end: false },
  { to: "/sandbox", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/demo", label: "Reviewed demo", icon: ShieldCheck, end: false },
  { to: "/create", label: "Create experiment", icon: FlaskConical, end: false },
  { to: "/compare", label: "Compare runs", icon: GitCompare, end: false },
  { to: "/history", label: "History", icon: History, end: false },
];

export function Layout() {
  const { token, tokenDialogOpen, openTokenDialog, closeTokenDialog } = useOperatorToken();

  return (
    <div className="min-h-screen bg-ink text-slate-200">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-violet-600 focus:px-4 focus:py-2 focus:text-sm focus:text-white"
      >
        Skip to content
      </a>
      <div className="mx-auto flex min-h-screen max-w-[1500px] flex-col lg:flex-row">
        <aside className="border-b border-line bg-panel/50 px-4 lg:border-b-0 lg:border-r py-4 lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-64 lg:shrink-0 lg:flex-col lg:px-5 lg:py-7">
          <div className="flex items-center justify-between lg:block">
            <Link to="/" className="group flex items-center gap-3 rounded-lg" aria-label="DropTest home">
              <span className="dt-brand-mark">
                <Radar size={21} strokeWidth={2.2} />
              </span>
              <span>
                <span className="block text-[15px] font-semibold tracking-[-0.01em] text-slate-50">DropTest</span>
                <span className="block text-xs text-slate-400">Local sandbox</span>
              </span>
            </Link>
            <button
              onClick={openTokenDialog}
              className="rounded-lg p-2.5 text-slate-300 transition hover:bg-white/5 hover:text-white lg:hidden"
              aria-label="Operator token"
            >
              <KeyRound size={17} />
            </button>
          </div>

          <p className="dt-eyebrow mt-9 hidden px-3 lg:block">WORKSPACE / LOCAL</p>
          <nav className="mt-5 flex gap-1 overflow-x-auto lg:mt-3 lg:flex-col" aria-label="Sandbox">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `relative flex items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2.5 text-sm transition-colors ${
                      isActive
                        ? "bg-white/[0.06] font-medium text-white before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-violet-400"
                        : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-100"
                    }`
                  }
                >
                  <Icon size={17} />
                  {item.label}
                </NavLink>
              );
            })}
          </nav>

          <div className="mt-auto hidden lg:block">
            <button
              onClick={openTokenDialog}
              className="flex w-full items-center gap-3 rounded-lg bg-white/[0.03] px-3 py-3 text-sm text-slate-300 transition hover:bg-white/[0.06] hover:text-white active:scale-[0.99]"
            >
              <KeyRound size={16} />
              <span className="flex-1 text-left">{token ? "Operator token set" : "Set operator token"}</span>
              <span className={`h-2 w-2 rounded-full ${token ? "bg-emerald-400" : "bg-amber-400"}`} aria-hidden="true" />
            </button>
            <p className="mt-3 px-3 text-xs text-slate-400">
              {token ? "Kept in memory. Cleared on refresh." : "Needed to start or read experiments."}
            </p>
          </div>
        </aside>

        <main id="main" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4"><span className="dt-eyebrow">DROPTEST / RESILIENCE LAB</span><span className="dt-live-label"><ShieldCheck size={14} className="text-emerald-300" /> Reviewed local execution</span></div>
          <Outlet />
        </main>
      </div>
      <TokenDialog open={tokenDialogOpen} onClose={closeTokenDialog} />
    </div>
  );
}
