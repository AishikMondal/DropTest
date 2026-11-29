import { ArrowLeft, CheckCircle2, Sparkles, Download, ExternalLink, FlaskConical, Github, GitBranch, GitCommitHorizontal, Lock, LogOut, Radar, Search, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { formatDateTime } from "../api/format";
import type { AuthMe, FaultType, GithubImport, GithubRepository, PlanSuggestion, ResolvedCommit, TargetService } from "../api/types";

const AUTH_ERRORS: Record<string, string> = {
  state: "Sign-in expired or was started elsewhere. Try again.",
  denied: "GitHub sign-in was cancelled.",
  exchange: "GitHub did not accept the sign-in code. Try again.",
  github: "Could not reach GitHub. Try again in a moment.",
  not_configured: "GitHub sign-in is not configured on this server.",
};

const LOGIN_URL = "/api/v1/auth/github/login";

export function Workspace() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const authError = params.get("auth_error");
  const [me, setMe] = useState<AuthMe | null>(null);
  const [meError, setMeError] = useState<string | null>(null);

  useEffect(() => {
    api
      .authMe()
      .then(setMe)
      .catch(() => setMeError("Could not reach the backend."));
  }, []);

  const onSessionLost = useCallback(() => {
    setMe((current) => (current ? { ...current, authenticated: false, user: null } : current));
  }, []);

  const signOut = async () => {
    try {
      await api.logout();
    } finally {
      navigate("/");
    }
  };

  return (
    <div className="min-h-screen bg-ink text-slate-200">
      <header className="mx-auto flex max-w-[1240px] items-center justify-between gap-4 px-4 py-5 sm:px-6 lg:px-10">
        <Link to="/" className="group flex items-center gap-3 rounded-lg" aria-label="DropTest home">
          <span className="rounded-lg bg-violet-600 p-2 text-white transition group-hover:bg-violet-500">
            <Radar size={18} />
          </span>
          <span>
            <span className="block text-[15px] font-semibold tracking-[-0.01em] text-slate-50">DropTest</span>
            <span className="block text-xs text-slate-400">Workspace</span>
          </span>
        </Link>
        {me?.authenticated && me.user ? (
          <div className="flex items-center gap-3">
            {me.user.avatar_url ? (
              <img src={me.user.avatar_url} alt="" width={32} height={32} className="h-8 w-8 rounded-lg" />
            ) : null}
            <span className="hidden text-right sm:block">
              <span className="block text-sm font-medium text-slate-100">{me.user.name ?? me.user.login}</span>
              <span className="block text-xs text-slate-400">@{me.user.login}</span>
            </span>
            <button
              onClick={() => void signOut()}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-300 transition hover:bg-white/5 hover:text-white active:scale-[0.98]"
            >
              <LogOut size={15} /> Sign out
            </button>
          </div>
        ) : (
          <Link to="/sandbox" className="text-sm text-slate-300 transition hover:text-white">
            Local sandbox
          </Link>
        )}
      </header>

      <main className="mx-auto max-w-[1240px] px-4 pb-16 pt-4 sm:px-6 lg:px-10">
        {authError ? (
          <div role="alert" className="mb-5 rounded-xl bg-red-500/10 px-5 py-4 text-sm text-red-200">
            {AUTH_ERRORS[authError] ?? "Sign-in failed. Try again."}
          </div>
        ) : null}

        {meError ? (
          <div role="alert" className="rounded-xl bg-red-500/10 px-5 py-4 text-sm text-red-200">
            {meError}
          </div>
        ) : me === null ? (
          <div className="h-48 animate-pulse rounded-2xl bg-panel" aria-label="Loading" />
        ) : !me.configured ? (
          <NotConfigured />
        ) : !me.authenticated ? (
          <SignIn />
        ) : (
          <Picker installUrl={me.install_url} onSessionLost={onSessionLost} />
        )}
      </main>
    </div>
  );
}

function NotConfigured() {
  return (
    <section className="max-w-2xl rounded-2xl bg-panel p-7">
      <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-slate-50">GitHub is not configured on this server.</h1>
      <p className="mt-3 text-[15px] text-slate-300">
        Create a GitHub App, then set <code className="rounded bg-white/5 px-1.5 py-0.5 text-sm">GITHUB_CLIENT_ID</code>,{" "}
        <code className="rounded bg-white/5 px-1.5 py-0.5 text-sm">GITHUB_CLIENT_SECRET</code> and{" "}
        <code className="rounded bg-white/5 px-1.5 py-0.5 text-sm">GITHUB_APP_SLUG</code> in <code className="rounded bg-white/5 px-1.5 py-0.5 text-sm">.env</code>{" "}
        and restart the backend.
      </p>
      <Link
        to="/sandbox"
        className="mt-6 inline-flex items-center gap-2 rounded-lg bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-100 transition hover:bg-white/10"
      >
        <ArrowLeft size={15} /> Use the local sandbox instead
      </Link>
    </section>
  );
}

function SignIn() {
  return (
    <section className="max-w-2xl rounded-2xl bg-panel p-7">
      <h1 className="text-[32px] font-semibold leading-tight tracking-[-0.03em] text-slate-50">Pick a repository to test</h1>
      <p className="mt-3 max-w-[52ch] text-[15px] text-slate-300">
        Sign in with GitHub to see the repositories you have shared with the DropTest app. Access is read-only, and
        your GitHub token never reaches this browser.
      </p>
      <a
        href={LOGIN_URL}
        className="mt-7 inline-flex items-center gap-2.5 rounded-lg bg-violet-600 px-5 py-3 text-[15px] font-semibold text-white transition hover:bg-violet-500 active:scale-[0.98]"
      >
        <Github size={18} /> Sign in with GitHub
      </a>
    </section>
  );
}

function Picker({ installUrl, onSessionLost }: { installUrl: string | null; onSessionLost: () => void }) {
  const [query, setQuery] = useState("");
  const [repos, setRepos] = useState<GithubRepository[] | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GithubRepository | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [commit, setCommit] = useState<ResolvedCommit | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const handle = useCallback(
    (error: unknown, set: (message: string) => void) => {
      if (error instanceof ApiError && error.status === 401) {
        onSessionLost();
        return;
      }
      if (error instanceof ApiError && error.status === 404) {
        set("This repository or branch is no longer reachable through the app.");
        return;
      }
      set(error instanceof Error ? error.message : "Request failed.");
    },
    [onSessionLost],
  );

  // Debounced search.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .repositories(query.trim())
        .then((result) => {
          if (cancelled) return;
          setRepos(result.repositories);
          setRepoError(null);
        })
        .catch((error) => {
          if (!cancelled) handle(error, setRepoError);
        });
    }, query ? 250 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, handle]);

  const resolve = useCallback(
    async (repo: GithubRepository, name: string) => {
      setResolving(true);
      setCommit(null);
      setDetailError(null);
      try {
        setCommit(await api.commit(repo.owner, repo.name, name));
      } catch (error) {
        handle(error, setDetailError);
      } finally {
        setResolving(false);
      }
    },
    [handle],
  );

  const choose = async (repo: GithubRepository) => {
    setSelected(repo);
    setBranches([]);
    setBranch("");
    setCommit(null);
    setDetailError(null);
    try {
      const result = await api.branches(repo.owner, repo.name);
      setBranches(result.branches);
      const first = result.branches.includes(repo.default_branch) ? repo.default_branch : result.branches[0];
      if (first) {
        setBranch(first);
        await resolve(repo, first);
      }
    } catch (error) {
      handle(error, setDetailError);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      <section className="rounded-2xl bg-panel p-6 lg:col-span-5 lg:p-7" aria-labelledby="repos-title">
        <h1 id="repos-title" className="text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-50">
          Repositories
        </h1>
        <p className="mt-1 text-sm text-slate-400">Only repositories you shared with the app appear here.</p>

        <label htmlFor="repo-search" className="sr-only">
          Search repositories
        </label>
        <div className="relative mt-5">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            id="repo-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by owner or name"
            autoComplete="off"
            className="w-full rounded-lg bg-ink py-2.5 pl-9 pr-3 text-[15px] text-slate-100 outline-none ring-1 ring-inset ring-white/10 transition placeholder:text-slate-500 focus:ring-violet-500"
          />
        </div>

        {repoError ? (
          <p role="alert" className="mt-4 rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {repoError}
          </p>
        ) : repos === null ? (
          <ul className="mt-4 space-y-1.5" aria-label="Loading repositories">
            {[0, 1, 2].map((index) => (
              <li key={index} className="h-[52px] animate-pulse rounded-xl bg-white/[0.04]" />
            ))}
          </ul>
        ) : repos.length === 0 ? (
          <div className="mt-4 rounded-xl bg-white/[0.03] p-5">
            <p className="text-[15px] font-medium text-slate-100">
              {query ? `No repository matches “${query}”.` : "No repositories shared with the app yet."}
            </p>
            {installUrl ? (
              <a
                href={installUrl}
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-violet-300 transition hover:text-violet-200"
              >
                Choose repositories on GitHub <ExternalLink size={14} />
              </a>
            ) : null}
          </div>
        ) : (
          <ul className="mt-4 max-h-[60vh] space-y-1 overflow-y-auto">
            {repos.map((repo) => {
              const active = selected?.full_name === repo.full_name;
              return (
                <li key={repo.full_name}>
                  <button
                    onClick={() => void choose(repo)}
                    aria-pressed={active}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition ${
                      active ? "bg-violet-500/15 ring-1 ring-inset ring-violet-400/50" : "hover:bg-white/[0.04]"
                    }`}
                  >
                    <span className="min-w-0 truncate text-[15px] font-medium text-slate-100">{repo.full_name}</span>
                    {repo.private ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-slate-400">
                        <Lock size={12} /> private
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {installUrl && repos && repos.length > 0 ? (
          <a
            href={installUrl}
            className="mt-4 inline-flex items-center gap-1.5 text-sm text-slate-400 transition hover:text-slate-200"
          >
            Share more repositories <ExternalLink size={13} />
          </a>
        ) : null}
      </section>

      <section className="rounded-2xl bg-panel p-6 lg:col-span-7 lg:p-7" aria-live="polite">
        {!selected ? (
          <div className="flex h-full min-h-[280px] flex-col justify-center">
            <p className="text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-100">Choose a repository</p>
            <p className="mt-2 max-w-[48ch] text-sm text-slate-400">
              Pick a branch and DropTest pins it to an exact commit, so a later rerun tests exactly the same code.
            </p>
          </div>
        ) : (
          <>
            <p className="text-sm font-medium text-slate-400">Selected repository</p>
            <h2 className="mt-2 truncate text-[28px] font-semibold leading-tight tracking-[-0.02em] text-slate-50">
              {selected.full_name}
            </h2>

            <label htmlFor="branch" className="mt-6 flex items-center gap-2 text-sm font-medium text-slate-300">
              <GitBranch size={15} /> Branch
            </label>
            <select
              id="branch"
              value={branch}
              disabled={branches.length === 0}
              onChange={(event) => {
                setBranch(event.target.value);
                void resolve(selected, event.target.value);
              }}
              className="mt-2 w-full max-w-md rounded-lg bg-ink px-3 py-2.5 text-[15px] text-slate-100 outline-none ring-1 ring-inset ring-white/10 focus:ring-violet-500 disabled:opacity-60"
            >
              {branches.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            {detailError ? (
              <p role="alert" className="mt-5 rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-200">
                {detailError}
              </p>
            ) : null}

            <div className="mt-6 rounded-xl bg-white/[0.03] p-5">
              <p className="flex items-center gap-2 text-sm font-medium text-slate-300">
                <GitCommitHorizontal size={16} /> Pinned commit
              </p>
              {resolving || (!commit && !detailError) ? (
                <div className="mt-3 h-12 animate-pulse rounded-lg bg-white/[0.04]" />
              ) : commit ? (
                <div className="mt-3">
                  <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="rounded-md bg-emerald-400/10 px-2 py-0.5 font-mono text-[15px] font-semibold text-emerald-300">
                      {commit.sha.slice(0, 7)}
                    </span>
                    <span className="text-[15px] text-slate-100">{commit.message}</span>
                  </p>
                  <p className="mt-2 break-all font-mono text-xs text-slate-500">{commit.sha}</p>
                  <p className="mt-2 text-sm text-slate-300">
                    By {commit.author.name ?? "Unknown author"}
                    {commit.author.login ? <span className="ml-1 text-slate-500">@{commit.author.login}</span> : null}
                  </p>
                  {commit.committed_at ? (
                    <p className="mt-1 text-xs text-slate-400">Committed {formatDateTime(commit.committed_at)}</p>
                  ) : null}
                  <div className="mt-5 border-t border-white/[0.07] pt-4" aria-label="Commit checks">
                    <p className="text-xs font-semibold uppercase text-slate-400">GitHub checks</p>
                    {!commit.checks_available ? (
                      <p className="mt-2 text-sm text-slate-500">
                        Check results are unavailable with the current GitHub permissions.
                      </p>
                    ) : commit.checks.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">No check runs are reported for this commit.</p>
                    ) : (
                      <ul className="mt-2 space-y-2">
                        {commit.checks.map((check, index) => {
                          const result = check.conclusion ?? check.status;
                          const tone =
                            check.conclusion === "success"
                              ? "text-emerald-300"
                              : check.conclusion && !["neutral", "skipped"].includes(check.conclusion)
                                ? "text-red-300"
                                : check.status === "in_progress"
                                  ? "text-amber-300"
                                  : "text-slate-400";
                          return (
                            <li key={`${check.name}-${index}`} className="flex items-center justify-between gap-4 text-sm">
                              <span className="min-w-0 truncate text-slate-300">{check.name}</span>
                              <span className={`shrink-0 capitalize ${tone}`}>{result.replaceAll("_", " ")}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              ) : null}
            </div>

            {commit ? <ImportRun key={`${selected.full_name}@${commit.sha}`} repo={selected} commit={commit} onSessionLost={onSessionLost} /> : null}
          </>
        )}
      </section>
    </div>
  );
}

const FAULTS: { value: FaultType; label: string; params: Record<string, number>; hint: string }[] = [
  { value: "TIMEOUT", label: "Timeout", params: { timeout_ms: 6000 }, hint: "Holds the call for 6 s, then 504" },
  { value: "UNAVAILABLE", label: "Unavailable", params: {}, hint: "Returns HTTP 503" },
  { value: "LATENCY", label: "Latency", params: { latency_ms: 800 }, hint: "Adds 800 ms" },
];

/** Import the pinned commit, then run one experiment on it. */
function ImportRun({
  repo,
  commit,
  onSessionLost,
}: {
  repo: GithubRepository;
  commit: ResolvedCommit;
  onSessionLost: () => void;
}) {
  const navigate = useNavigate();
  const [imported, setImported] = useState<GithubImport | null>(null);
  const [consentAsked, setConsentAsked] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<TargetService>("payment");
  const [fault, setFault] = useState<FaultType>("TIMEOUT");
  const [duration, setDuration] = useState(15);
  const [starting, setStarting] = useState(false);
  const [suggestion, setSuggestion] = useState<PlanSuggestion | null>(null);
  const [useAi, setUseAi] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  // Once the commit is importable, read it (statically) and suggest a plan. Advisory only.
  useEffect(() => {
    if (!imported || imported.status !== "ready") return;
    let cancelled = false;
    setPlanning(true);
    setPlanError(null);
    api
      .importPlan(imported.id, useAi)
      .then((result) => {
        if (cancelled) return;
        setSuggestion(result);
        setTarget(result.plan.target_service);
        setFault(result.plan.fault_type);
        setDuration(result.plan.duration_seconds);
      })
      .catch((failure) => {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 401) onSessionLost();
        else setPlanError("No plan suggestion this time. Choose the settings yourself.");
      })
      .finally(() => {
        if (!cancelled) setPlanning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [imported, useAi, onSessionLost]);

  const importCommit = async () => {
    setImporting(true);
    setError(null);
    try {
      setImported(await api.createImport(repo.owner, repo.name, commit.sha, consent));
      setConsentAsked(null);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionLost();
      else if (failure instanceof ApiError && failure.code === "consent_required") setConsentAsked(failure.message);
      else setError(failure instanceof Error ? failure.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  };

  const run = async () => {
    if (!imported) return;
    setStarting(true);
    setError(null);
    const chosen = FAULTS.find((item) => item.value === fault)!;
    try {
      // Your GitHub session authorises runs of repositories you consented to; no operator token.
      const experiment = await api.createExperiment(
        null,
        {
          name: `${imported.repo}@${imported.sha.slice(0, 7)} ${chosen.label.toLowerCase()}`,
          target_service: target,
          fault_type: fault,
          params: chosen.params,
          duration_seconds: duration,
          import_id: imported.id,
          ...(suggestion
            ? {
                plan: {
                  ...suggestion.plan,
                  target_service: target,
                  fault_type: fault,
                  duration_seconds: duration,
                  planner_source:
                    target === suggestion.plan.target_service &&
                    fault === suggestion.plan.fault_type &&
                    duration === suggestion.plan.duration_seconds
                      ? suggestion.plan.planner_source
                      : `${suggestion.plan.planner_source}, edited`,
                },
              }
            : {}),
        },
        crypto.randomUUID(),
      );
      navigate(`/experiments/${experiment.id}`);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSessionLost();
      else if (failure instanceof ApiError && failure.status === 409) setError("Another experiment is running. Wait for it to finish.");
      else setError(failure instanceof Error ? failure.message : "Could not start the experiment.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="mt-6">
      {error ? (
        <p role="alert" className="mb-4 rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </p>
      ) : null}

      {!imported ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          {consentAsked ? (
            <label className="flex max-w-[52ch] items-start gap-3 rounded-xl bg-amber-400/10 p-4 text-sm text-amber-100">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-violet-500"
              />
              <span>
                I can push to {repo.full_name}, and DropTest may run the code in {repo.full_name} in its sandbox.
                <span className="mt-1 block text-xs text-amber-100/70">Asked once per repository.</span>
              </span>
            </label>
          ) : (
            <p className="max-w-[44ch] text-sm text-slate-400">
              Downloads this exact commit and checks it can run. Nothing runs until you start an experiment.
            </p>
          )}
          <button
            onClick={() => void importCommit()}
            disabled={importing || (Boolean(consentAsked) && !consent)}
            className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-violet-500 active:scale-[0.98] disabled:opacity-60"
          >
            <Download size={15} /> {importing ? "Importing…" : "Import this commit"}
          </button>
        </div>
      ) : imported.status !== "ready" ? (
        <div className="rounded-xl bg-amber-400/10 p-5">
          <p className="flex items-center gap-2 text-[15px] font-medium text-amber-200">
            <XCircle size={17} /> This commit can't run in the sandbox
          </p>
          <p className="mt-2 text-sm text-amber-100/90">{imported.reason}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-white/[0.03] p-5">
          <p className="flex items-center gap-2 text-[15px] font-medium text-emerald-300">
            <CheckCircle2 size={17} /> Ready to run
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {imported.file_count} files · {(imported.size_bytes / 1024).toFixed(1)} KB · import {imported.id}
          </p>

          {planning && !suggestion ? (
            <div className="mt-5 h-24 animate-pulse rounded-xl bg-white/[0.04]" aria-label="Reading the code" />
          ) : null}
          {planError ? <p className="mt-4 text-sm text-amber-200">{planError}</p> : null}
          {suggestion ? (
            <Advice suggestion={suggestion} useAi={useAi} onUseAi={setUseAi} planning={planning} />
          ) : null}

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <div className="text-sm text-slate-300">
              <label htmlFor="run-target">Break</label>
              <select
                id="run-target"
                value={target}
                onChange={(event) => setTarget(event.target.value as TargetService)}
                className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 outline-none ring-1 ring-inset ring-white/10 focus:ring-violet-500"
              >
                <option value="payment">Payment</option>
                <option value="inventory">Inventory</option>
              </select>
            </div>
            <div className="text-sm text-slate-300">
              <label htmlFor="run-fault">Fault</label>
              <select
                id="run-fault"
                value={fault}
                onChange={(event) => setFault(event.target.value as FaultType)}
                className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 outline-none ring-1 ring-inset ring-white/10 focus:ring-violet-500"
              >
                {FAULTS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-sm text-slate-300">
              <label htmlFor="run-duration">Fault duration</label>
              <select
                id="run-duration"
                value={duration}
                onChange={(event) => setDuration(Number(event.target.value))}
                className="mt-1.5 w-full rounded-lg bg-ink px-3 py-2 text-sm text-slate-100 outline-none ring-1 ring-inset ring-white/10 focus:ring-violet-500"
              >
                {Array.from(new Set([15, 30, 60, duration])).sort((a, b) => a - b).map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} s
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-400">{FAULTS.find((item) => item.value === fault)!.hint}. 20 s baseline first, then recovery.</p>

          <button
            onClick={() => void run()}
            disabled={starting}
            className="mt-5 flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-violet-500 active:scale-[0.98] disabled:opacity-60"
          >
            <FlaskConical size={15} /> {starting ? "Starting…" : "Run experiment"}
          </button>
        </div>
      )}
    </div>
  );
}

const TIMEOUT_TEXT = {
  none: "No timeout set on dependency calls",
  set: "Timeouts set on dependency calls",
  unknown: "Dependency timeouts not detected",
} as const;

/** What static discovery found, and the suggested plan with its pass/fail limits. */
function Advice({
  suggestion,
  useAi,
  onUseAi,
  planning,
}: {
  suggestion: PlanSuggestion;
  useAi: boolean;
  onUseAi: (value: boolean) => void;
  planning: boolean;
}) {
  const { discovery, plan } = suggestion;
  return (
    <div className="mt-5 grid gap-4 lg:grid-cols-2">
      <div className="rounded-xl bg-white/[0.03] p-4">
        <p className="text-sm font-medium text-slate-300">What we found in the code</p>
        <dl className="mt-3 space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-slate-400">Framework</dt>
            <dd className="text-slate-100">{discovery.framework ?? "Not found"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-slate-400">Eligible dependencies</dt>
            <dd className="text-slate-100">{discovery.dependencies.length ? discovery.dependencies.join(", ") : "Not found"}</dd>
          </div>
          <div className="flex justify-between gap-3"><dt className="text-slate-400">Dependency hints</dt><dd className="text-right text-slate-100">{discovery.observed_dependency_names?.join(", ") || "None detected"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-400">Runtime manifests</dt><dd className="text-right text-slate-100">{discovery.runtime_files?.join(", ") || "None detected"}</dd></div>
          <div className="flex justify-between gap-3">
            <dt className="text-slate-400">Routes</dt>
            <dd className="text-right text-slate-100">
              {discovery.endpoints.length
                ? discovery.endpoints.map((item) => `${item.method} ${item.path}`).join(", ")
                : "Not found"}
            </dd>
          </div>
        </dl>
        <p className={`mt-3 text-sm ${discovery.timeouts === "none" ? "text-amber-200" : "text-slate-300"}`}>
          {TIMEOUT_TEXT[discovery.timeouts]}
        </p>
        {discovery.contract_problems.map((problem) => (
          <p key={problem} className="mt-2 text-sm text-amber-200">
            {problem}
          </p>
        ))}
      </div>

      <div className="rounded-xl bg-violet-500/10 p-4">
        <p className="flex items-center gap-2 text-sm font-medium text-violet-200">
          <Sparkles size={15} /> Suggested plan
        </p>
        <p className="mt-2 text-[15px] text-slate-100">{plan.rationale || "Default limits for this fault."}</p>
        <p className="mt-2 text-sm text-slate-300">
          Passes if p95 at most {plan.max_p95_latency_ms} ms, error rate at most {plan.max_error_rate_pct}% and recovery
          within {plan.max_recovery_seconds} s during the fault.
        </p>
        <p className="mt-2 text-xs text-slate-400">
          From {plan.planner_source} · plan {plan.plan_hash}
        </p>
        <label className="mt-4 flex items-start gap-2.5 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={useAi}
            disabled={!suggestion.ai_available || planning}
            onChange={(event) => onUseAi(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-violet-500"
          />
          <span>
            Ask AI (Groq) for the plan
            <span className="block text-xs text-slate-400">
              {suggestion.ai_available
                ? "Sends the framework, route and dependency names above. Never your code."
                : "No AI key is configured on this server."}
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}
