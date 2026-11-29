import { ArrowRight, Github, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import type { AuthMe } from "../api/types";
import { GithubNotice } from "../components/GithubNotice";
import { usePolling } from "../hooks/usePolling";
import "./landing.css";

const REPO_URL = "https://github.com/AishikMondal/DropTest";

/* ---------- Real recorded V1 results (Phase 3 runs, local sandbox) ---------- */

type FaultKey = "latency" | "unavailable" | "timeout";

const FAULTS: Record<
  FaultKey,
  {
    name: string;
    setup: string;
    before: number;
    during: number;
    after: number;
    errors: string;
    errorRate: number;
    recovery: string;
    samples: string;
    fact: string;
    tone: string;
  }
> = {
  latency: {
    name: "Latency",
    setup: "500 ms added to payment",
    before: 45.6,
    during: 549.16,
    after: 83.37,
    errors: "0 of 7",
    errorRate: 0,
    recovery: "2.25 s",
    samples: "19 / 7 / 3",
    fact: "Slower, but every checkout still went through.",
    tone: "var(--degraded)",
  },
  unavailable: {
    name: "Unavailable",
    setup: "payment returns HTTP 503",
    before: 53.78,
    during: 36.15,
    after: 51.08,
    errors: "10 of 10",
    errorRate: 100,
    recovery: "2.16 s",
    samples: "19 / 10 / 3",
    fact: "Checkout got faster while every order failed.",
    tone: "var(--failure)",
  },
  timeout: {
    name: "Timeout",
    setup: "payment holds past the 4 s deadline",
    before: 142.4,
    during: 4047.07,
    after: 174.89,
    errors: "2 of 2",
    errorRate: 100,
    recovery: "2.42 s",
    samples: "17 / 2 / 3",
    fact: "Checkout waited out its full 4,000 ms deadline, then failed.",
    tone: "var(--accent-soft)",
  },
};

const FAULT_ORDER: FaultKey[] = ["latency", "unavailable", "timeout"];

/** The plateau: flat baseline, the fault step, flat recovery. Height of the step is the measured ratio. */
function plateau(before: number, during: number): string {
  const ratio = during / before;
  // Baseline sits halfway down; the step rises (or dips) with the real ratio, clamped to the frame.
  const base = 50;
  const step = ratio >= 1 ? Math.max(4, base - Math.log2(ratio) * 10) : Math.min(78, base + (1 - ratio) * 60);
  return `polygon(0% ${base}%, 34% ${base}%, 34% ${step}%, 70% ${step}%, 70% ${base}%, 100% ${base}%, 100% 100%, 0% 100%)`;
}

/* ---------- Small helpers ---------- */

function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduce =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || typeof IntersectionObserver === "undefined") {
      node.classList.add("is-in");
      return;
    }
    node.classList.add("will-reveal");
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            node.classList.add("is-in");
            observer.disconnect();
          }
        }
      },
      { threshold: 0.15 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** Counts a leading number up once when scrolled into view. The final text is always the real value. */
function Count({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const match = /^([\d,]*\.?\d+)(.*)$/.exec(text);
  const [shown, setShown] = useState(text);

  useEffect(() => {
    const node = ref.current;
    if (!node || !match) return;
    const target = Number(match[1].replace(/,/g, ""));
    const decimals = match[1].includes(".") ? match[1].split(".")[1].length : 0;
    const reduce =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || target === 0 || typeof IntersectionObserver === "undefined") return;

    setShown(`${(0).toFixed(decimals)}${match[2]}`);
    let frame = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        observer.disconnect();
        const start = performance.now();
        const run = (now: number) => {
          const t = Math.min(1, (now - start) / 1400);
          const eased = 1 - Math.pow(1 - t, 4);
          const value = (target * eased).toLocaleString("en-US", {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
          });
          setShown(t < 1 ? `${value}${match[2]}` : text);
          if (t < 1) frame = requestAnimationFrame(run);
        };
        frame = requestAnimationFrame(run);
      },
      { threshold: 0.6 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  return (
    <p ref={ref} className="lp-tile-big" aria-label={text}>
      <span aria-hidden="true">{shown}</span>
    </p>
  );
}

const d = (index: number) => ({ "--d": index } as CSSProperties);

type SandboxState = { kind: "checking" } | { kind: "live"; healthy: number; total: number } | { kind: "offline" };

function useSandboxStatus(): SandboxState {
  const [state, setState] = useState<SandboxState>({ kind: "checking" });
  const check = useCallback(async () => {
    try {
      const { services } = await api.services();
      const results = await Promise.all(
        services.map((service) =>
          api
            .serviceHealth(service.name)
            .then((health) => health.status === "ok")
            .catch(() => false),
        ),
      );
      setState({ kind: "live", healthy: results.filter(Boolean).length, total: services.length });
    } catch {
      setState({ kind: "offline" });
    }
  }, []);
  usePolling(check, 15000, true);
  return state;
}

/* ---------- Page ---------- */

const LOGIN_URL = "/api/v1/auth/github/login";

/** Whether GitHub sign-in works on this server, and whether the visitor is already signed in. */
function useAuth(): AuthMe | null {
  const [me, setMe] = useState<AuthMe | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .authMe()
      .then((result) => {
        if (!cancelled && result && typeof result.configured === "boolean") setMe(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return me;
}

/** The hero's primary action: real sign-in when configured, the honest notice when not. */
function SignInAction({ me, onUnavailable }: { me: AuthMe | null; onUnavailable: () => void }) {
  if (me?.authenticated) {
    return (
      <Link to="/workspace" className="lp-button lp-button-large">
        <Github size={20} aria-hidden="true" />
        Open your workspace
      </Link>
    );
  }
  if (me?.configured) {
    return (
      <a href={LOGIN_URL} className="lp-button lp-button-large">
        <Github size={20} aria-hidden="true" />
        Sign in with GitHub
      </a>
    );
  }
  return (
    <button className="lp-button lp-button-large" onClick={onUnavailable}>
      <Github size={20} aria-hidden="true" />
      Sign in with GitHub
    </button>
  );
}

export function Landing() {
  const me = useAuth();
  const [notice, setNotice] = useState(false);
  const openNotice = () => setNotice(true);
  const closeNotice = useCallback(() => setNotice(false), []);

  return (
    <div className="lp">
      <Hero action={<SignInAction me={me} onUnavailable={() => openNotice()} />} />
      <Proof />
      <FaultPicker />
      <Phases />
      <Safety />
      <Questions />
      <Closing action={<SignInAction me={me} onUnavailable={() => openNotice()} />} />
      <Footer />
      <GithubNotice open={notice} onClose={closeNotice} />
    </div>
  );
}

function Hero({ action }: { action: ReactNode }) {
  const status = useSandboxStatus();
  const [fault, setFault] = useState<FaultKey>("latency");
  const captured = FAULTS[fault];
  const peak = Math.max(captured.before, captured.during, captured.after);


  return (
    <header className="lp-hero">
      <div className="lp-hero-card">
        <div className="lp-phase-band" aria-hidden="true">
          <span className="seg seg-base" />
          <span className="seg seg-fault" />
          <span className="seg seg-recover" />
        </div>

        <div className="lp-hero-body">
          <p className="lp-wordmark">DropTest</p>
          <h1 className="lp-hero-title">
            Your code works.
            <br />
            Will it survive failure?
          </h1>
          <p className="lp-hero-text">
            Green tests prove the happy path. Test real dependency failures, measure their impact, and compare the resilience of two revisions.
          </p>
          <div className="lp-hero-actions">
            {action}
            <Link to="/sandbox" className="lp-button lp-button-quiet lp-button-large">
              Open the local sandbox
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link to="/demo" className="lp-button lp-button-quiet lp-button-large">
              Try reviewed demo
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
          <SandboxLine status={status} />
        </div>

        <nav className="lp-hero-links" aria-label="Page">
          <a href="#proof">What it found</a>
          <a href="#phases">How a run works</a>
          <a href="#questions">Questions</a>
        </nav>
      </div>

      <div className="lp-hero-media dt-hero-visual">
        <div className="dt-hero-grid" aria-hidden="true" />
        <div className="dt-hero-console">
          <div className="dt-console-top"><span><i /> DROPTEST / EVIDENCE LAB</span><span>RECORDED RUN</span></div>
          <div className="dt-console-body">
            <p className="dt-console-overline">CONTROLLED FAILURE / V1 BENCHMARK</p>
            <h2>See the failure.<br/>Measure the recovery.</h2>
            <div className="dt-fault-tabs" aria-label="Recorded benchmark scenario">
              {FAULT_ORDER.map(key => <button key={key} aria-pressed={fault===key} onClick={()=>setFault(key)}>{FAULTS[key].name}</button>)}
            </div>
            <div className="dt-hero-path" aria-label="Recorded experiment architecture"><span>Workload<small>HTTP request</small></span><ArrowRight size={14}/><span className="dt-gateway-node">Gateway<small>{captured.name}</small></span><ArrowRight size={14}/><span>Dependency<small>Payment</small></span></div>
            <div className="dt-console-section"><span>Median latency</span><span>{captured.setup}</span></div>
            <div className="dt-benchmark-chart" aria-label="Measured median latency by phase">
              {([{label:"Baseline",value:captured.before,color:"#64748b"},{label:"Fault",value:captured.during,color:captured.tone},{label:"Recovery",value:captured.after,color:"#34d399"}]).map(item=><div key={item.label} className="dt-benchmark-row"><span>{item.label}</span><div className="dt-benchmark-track"><div style={{width:`${item.value/peak*100}%`,background:item.color}}/></div><b>{item.value.toFixed(1)} ms</b></div>)}
            </div>
            <div className="dt-hero-kpis"><div><small>During-fault errors</small><strong style={{color:captured.errorRate?"var(--failure)":"var(--healthy)"}}>{captured.errorRate}%</strong><span>{captured.errors} probes failed</span></div><div><small>Recovery observed</small><strong>{captured.recovery}</strong><span>Recorded in V1</span></div></div>
            <p className="dt-hero-insight"><b>Observed:</b> {captured.fact}</p>
            <p className="dt-console-foot">Historical benchmark, not a live feed. Samples: {captured.samples} (baseline / fault / recovery).</p>
          </div>
        </div>
      </div>
    </header>
  );
}

function SandboxLine({ status }: { status: SandboxState }) {
  if (status.kind === "checking") {
    return <p className="lp-status">Checking the local sandbox…</p>;
  }
  if (status.kind === "offline") {
    return (
      <p className="lp-status lp-status-off">
        <span className="lp-dot" aria-hidden="true" />
        Sandbox offline. Start it with docker compose up.
      </p>
    );
  }
  const allGood = status.healthy === status.total && status.total > 0;
  return (
    <p className={`lp-status ${allGood ? "lp-status-on" : "lp-status-warn"}`}>
      <span className="lp-dot" aria-hidden="true" />
      Sandbox live on this machine, {status.healthy}/{status.total} services healthy
    </p>
  );
}

function Proof() {
  const ref = useReveal<HTMLElement>();
  const tiles = [
    { big: "36 ms", text: "Checkout median while payment returned 503. Faster than healthy." },
    { big: "100%", text: "Of those checkouts failed: 10 of 10." },
    { big: "4,047 ms", text: "Median when payment timed out and checkout's 4 s deadline fired." },
    { big: "549 ms", text: "Median with 500 ms of latency added to payment." },
    { big: "0 of 7", text: "Errors under added latency. Slow, but correct." },
    { big: "2.2 s", text: "To recover once the fault cleared, in all three runs." },
  ];
  return (
    <section id="proof" ref={ref} className="lp-section lp-proof">
      <div className="lp-proof-board">
        <div className="lp-tile lp-tile-lead" style={d(0)} data-reveal>
          <h2 className="lp-h2">A fast failure still fails</h2>
          <p className="lp-tile-text">
            Watching latency alone would have called the 503 run the healthiest of the three.
          </p>
        </div>
        {tiles.map((tile, index) => (
          <div key={tile.big} className="lp-tile" style={d(index + 1)} data-reveal>
            <Count text={tile.big} />
            <p className="lp-tile-text">{tile.text}</p>
          </div>
        ))}
      </div>
      <p className="lp-source" data-reveal style={d(7)}>
        Recorded in V1 Phase 3 runs on a local sandbox. Small samples, not a benchmark.
      </p>
    </section>
  );
}

function FaultPicker() {
  const ref = useReveal<HTMLElement>();
  const [selected, setSelected] = useState<FaultKey>("unavailable");
  const fault = FAULTS[selected];
  const max = Math.max(fault.before, fault.during, fault.after);

  return (
    <section ref={ref} className="lp-section lp-picker" aria-labelledby="picker-title">
      <div
        className="lp-picker-stage"
        style={{ clipPath: plateau(fault.before, fault.during), background: fault.tone }}
        aria-hidden="true"
      />

      <div className="lp-picker-fragment" data-ui key={selected}>
        <div className="row head">
          <span className="title">{fault.name}</span>
          <span className="target">{fault.setup}</span>
        </div>
        <div className="bars" role="img" aria-label={`Checkout median before ${fault.before} ms, during ${fault.during} ms, after ${fault.after} ms`}>
          {(
            [
              ["Before", fault.before, "base"],
              ["During", fault.during, "fault"],
              ["After", fault.after, "recover"],
            ] as const
          ).map(([label, value, kind]) => (
            <div key={label} className="bar-col">
              <span className="bar-value">{value.toLocaleString("en-US", { maximumFractionDigits: 1 })} ms</span>
              <span className={`bar bar-${kind}`} style={{ height: `${Math.max(4, (value / max) * 100)}%` }} />
              <span className="bar-label">{label}</span>
            </div>
          ))}
        </div>
        <div className="row stats">
          <div>
            <span className="k">Errors during fault</span>
            <span className={`v ${fault.errorRate > 0 ? "bad" : "good"}`}>{fault.errors}</span>
          </div>
          <div>
            <span className="k">Recovery</span>
            <span className="v good">{fault.recovery}</span>
          </div>
          <div>
            <span className="k">Samples</span>
            <span className="v">{fault.samples}</span>
          </div>
        </div>
      </div>

      <div className="lp-picker-list">
        <h2 id="picker-title" className="lp-picker-heading" data-reveal style={d(0)}>
          Pick a failure
        </h2>
        <div role="radiogroup" aria-labelledby="picker-title" className="lp-picker-options">
          {FAULT_ORDER.map((key, index) => (
            <button
              key={key}
              role="radio"
              aria-checked={key === selected}
              className={`lp-picker-option ${key === selected ? "is-on" : ""}`}
              onClick={() => setSelected(key)}
              data-reveal
              style={d(index + 1)}
            >
              {FAULTS[key].name}
            </button>
          ))}
        </div>
        <p className="lp-picker-fact" aria-live="polite">
          {fault.fact}
        </p>
      </div>
    </section>
  );
}

function Phases() {
  const ref = useReveal<HTMLElement>();
  const stages = [
    {
      key: "base",
      grow: 20,
      length: "20 seconds",
      clause: "First, checkout is probed every second until it is measured healthy.",
    },
    {
      key: "fault",
      grow: 34,
      length: "10 to 120 seconds",
      clause: "Then the gateway applies one fault and owns its expiry.",
    },
    {
      key: "recover",
      grow: 20,
      length: "Up to 20 seconds",
      clause: "Finally the fault clears and recovery is timed to three healthy probes.",
    },
  ];
  return (
    <section id="phases" ref={ref} className="lp-section lp-phases">
      <h2 className="lp-display" data-reveal style={d(0)}>
        One run, three phases
      </h2>
      <div className="lp-phase-bar" data-ui>
        {stages.map((stage, index) => (
          <div key={stage.key} className={`stage stage-${stage.key}`} style={{ flexGrow: stage.grow, ...d(index + 1) }} data-reveal>
            <div className="block">
              <span className="length">{stage.length}</span>
            </div>
            <p className="clause">{stage.clause}</p>
          </div>
        ))}
      </div>
      <p className="lp-phases-next" data-reveal style={d(4)}>
        A pinned-commit runner is available for consented FastAPI apps that match the current transaction contract.
        Generic project discovery and commit-to-commit comparison are not implemented yet.
      </p>
    </section>
  );
}

function Safety() {
  const ref = useReveal<HTMLElement>();
  return (
    <section ref={ref} className="lp-section lp-safety">
      <div className="lp-board">
        <div className="lp-cell cell-h" data-reveal style={d(0)}>
          <h2 className="lp-h2">Built to stop safely</h2>
        </div>

        <figure className="lp-cell cell-a crop" data-reveal style={d(1)}>
          <img
            src="/shots/completed-report.png"
            alt="Checkout response time chart split into baseline, during fault and recovery"
            width={1440}
            height={1928}
            loading="lazy"
            style={{ objectPosition: "-262px -372px" }}
          />
          <figcaption>
            <strong>Every probe, plotted</strong>
            <span>One checkout probe a second, split by phase.</span>
          </figcaption>
        </figure>

        <figure className="lp-cell cell-b crop" data-reveal style={d(2)}>
          <img
            src="/shots/stopped.png"
            alt="Event timeline from created to stopped, each with a timestamp"
            width={1440}
            height={2002}
            loading="lazy"
            style={{ objectPosition: "-290px -1600px" }}
          />
          <figcaption>
            <strong>A timeline to audit</strong>
            <span>Each lifecycle event, timestamped.</span>
          </figcaption>
        </figure>

        <div className="lp-cell cell-c" data-reveal style={d(3)}>
          <div className="macro" data-ui>
            <span className="stop">
              <Square size={14} aria-hidden="true" /> Confirm stop
            </span>
          </div>
          <p className="cap">
            <strong>Stop at any phase</strong>
            <span>Safe during baseline, fault and recovery.</span>
          </p>
        </div>

        <div className="lp-cell cell-d" data-reveal style={d(4)}>
          <div className="macro" data-ui>
            <span className="chip">insufficient data</span>
          </div>
          <p className="cap">
            <strong>Honest about samples</strong>
            <span>Too few probes are labelled, not guessed.</span>
          </p>
        </div>

        <figure className="lp-cell cell-e crop" data-reveal style={d(5)}>
          <img
            src="/shots/create.png"
            alt="Target dependency selector with only Payment and Inventory"
            width={1440}
            height={1000}
            loading="lazy"
            style={{ objectPosition: "-282px -200px" }}
          />
          <figcaption>
            <strong>Two targets, nothing else</strong>
            <span>No URL field to aim it elsewhere.</span>
          </figcaption>
        </figure>

        <div className="lp-cell cell-f" data-reveal style={d(6)}>
          <div className="macro" data-ui>
            <span className="count">Fault ends in 15s</span>
          </div>
          <p className="cap">
            <strong>Expiry owned by the gateway</strong>
            <span>Faults clear even if the backend stops.</span>
          </p>
        </div>
      </div>
    </section>
  );
}

const QUESTIONS = [
  {
    tab: "Sign-in",
    q: "Does GitHub sign-in work today?",
    a: "Once a GitHub App is configured, you can search repositories shared with the app, pin a branch to an exact commit and import it after confirming repository-level execution consent. Imported runs currently support a narrow FastAPI transaction contract.",
  },
  {
    tab: "Scope",
    q: "Can it break production?",
    a: "The V1 sandbox targets only its fixed sample services. Imported apps run in a local constrained runner and can route only through the allowlisted gateway; the default runc runtime still shares the host kernel, so only run reviewed code.",
  },
  {
    tab: "Faults",
    q: "Which failures can it inject?",
    a: "Added latency of 100 to 3,000 ms, a timeout that holds the request past checkout's 4 s deadline, and HTTP 503. Each lasts 10 to 120 seconds, one at a time.",
  },
  {
    tab: "Data",
    q: "Where do the results go?",
    a: "Into SQLite on a local Docker volume. Nothing leaves your machine. Stopping the containers keeps the history; removing the volume erases it.",
  },
  {
    tab: "Access",
    q: "Who can start an experiment?",
    a: "V1 sandbox experiments require the operator token. Imported-commit runs require your GitHub session and consent for that repository; GitHub credentials never enter the runner.",
  },
  {
    tab: "Limits",
    q: "What is not supported yet?",
    a: "Generic repository discovery, arbitrary service topologies, pipeline stages and equivalent-run commit comparison are still in development.",
  },
];

function Questions() {
  const ref = useReveal<HTMLElement>();
  const [open, setOpen] = useState(0);
  return (
    <section id="questions" ref={ref} className="lp-section lp-faq">
      <h2 className="lp-h2 lp-faq-heading" data-reveal style={d(0)}>
        Fair questions
      </h2>
      <div className="lp-cards">
        {QUESTIONS.map((item, index) => {
          const isOpen = index === open;
          return (
            <div
              key={item.tab}
              className={`lp-card ${isOpen ? "is-open" : ""}`}
              style={{ "--i": index, zIndex: index + 1 } as CSSProperties}
            >
              <span className="lp-card-tab" aria-hidden="true">
                {item.tab}
              </span>
              <h3 className="lp-card-q">
                <button
                  aria-expanded={isOpen}
                  aria-controls={`answer-${index}`}
                  id={`question-${index}`}
                  onClick={() => setOpen(index)}
                >
                  {item.q}
                </button>
              </h3>
              <div
                id={`answer-${index}`}
                role="region"
                aria-labelledby={`question-${index}`}
                className="lp-card-a"
                hidden={!isOpen}
              >
                <p>{item.a}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Closing({ action }: { action: ReactNode }) {
  const ref = useReveal<HTMLElement>();
  return (
    <section ref={ref} className="lp-section lp-closing">
      <div className="lp-closing-words">
        <h2 className="lp-display" data-reveal style={d(0)}>
          Break it
          <br />
          here first
        </h2>
        <p className="lp-closing-text" data-reveal style={d(1)}>
          Sign in with GitHub to pick a repository and pin a commit. The local sandbox runs the same experiments on
          three sample services today.
        </p>
      </div>

      <div
        className="lp-import"
        data-ui
        data-reveal
        style={d(2)}
      >
        <p className="title">Choose a repository</p>
        <p className="sub">Sign in to browse authorized repositories and pin a real commit.</p>
        {action}
        <Link to="/demo" className="lp-button lp-button-quiet lp-button-large">
          Run the reviewed local demo <ArrowRight size={17} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}

const LETTERS = "DropTest".split("");

/** Sizes the wordmark so it spans the footer exactly, whatever face the visitor's system resolves. */
function useFitWordmark() {
  const wrap = useRef<HTMLDivElement>(null);
  const word = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const outer = wrap.current;
    const inner = word.current;
    if (!outer || !inner) return;
    const fit = () => {
      inner.style.fontSize = "100px";
      const natural = inner.scrollWidth;
      if (natural > 0 && outer.clientWidth > 0) {
        inner.style.fontSize = `${(100 * outer.clientWidth) / natural}px`;
      }
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    return () => observer.disconnect();
  }, []);
  return { wrap, word };
}

function Footer() {
  const reveal = useReveal<HTMLElement>();
  const { wrap, word } = useFitWordmark();

  return (
    <footer ref={reveal} className="lp-footer">
      <div className="lp-phase-band lp-footer-band" aria-hidden="true">
        <span className="seg seg-base" />
        <span className="seg seg-fault" />
        <span className="seg seg-recover" />
      </div>

      <div className="lp-footer-body">
        <div className="lp-footer-close" data-reveal style={d(0)}>
          <p className="lp-footer-line">Break it here before it breaks in production.</p>
          <Link to="/sandbox" className="lp-button lp-button-large">
            Open the sandbox
            <ArrowRight size={18} aria-hidden="true" />
          </Link>
        </div>

        <nav className="lp-footer-grid" aria-label="Footer">
          <div data-reveal style={d(1)}>
            <p className="lp-footer-head">Sandbox</p>
            <Link to="/sandbox">Overview</Link>
            <Link to="/create">Create experiment</Link>
            <Link to="/history">History</Link>
          </div>
          <div data-reveal style={d(2)}>
            <p className="lp-footer-head">Project</p>
            <a href={REPO_URL}>Source on GitHub</a>
            <a href={`${REPO_URL}/blob/main/docs/demo-guide.md`}>Demo guide</a>
            <a href={`${REPO_URL}/blob/main/docs/development-plan.md`}>Development plan</a>
          </div>
          <div data-reveal style={d(3)}>
            <p className="lp-footer-head">Contracts</p>
            <a href={`${REPO_URL}/blob/main/contracts/api.md`}>Public API</a>
            <a href={`${REPO_URL}/blob/main/contracts/gateway.md`}>Gateway boundary</a>
            <a href={`${REPO_URL}/blob/main/contracts/database.md`}>Database schema</a>
          </div>
        </nav>
      </div>

      <div ref={wrap} className="lp-bigmark-crop" role="img" aria-label="DropTest">
        <p ref={word} className="lp-bigmark" aria-hidden="true">
          {LETTERS.map((letter, index) => (
            <span key={index} className="ch" style={d(index)}>
              {letter}
            </span>
          ))}
        </p>
      </div>

      <p className="lp-footer-legal">© 2026 DropTest. Local sandbox, not production chaos.</p>
    </footer>
  );
}
