import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, Link } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorTokenProvider } from "../hooks/useOperatorToken";
import { LiveExperiment } from "../pages/LiveExperiment";

function response(body: unknown, status = 200) {
  return { ok: status < 400, status, statusText: status < 400 ? "OK" : "Unauthorized", json: async () => body } as Response;
}

const EXPERIMENT = {
  id: "exp_mine",
  name: "checkout-api@aaaaaaa timeout",
  target_service: "payment",
  fault_type: "TIMEOUT",
  fault_params: { timeout_ms: 6000 },
  status: "completed",
  created_at: "2026-11-28T15:00:00Z",
  started_at: "2026-11-28T15:00:01Z",
  ended_at: "2026-11-28T15:01:00Z",
  gateway_fault_id: null,
  events: [],
  report: null,
  project: "team/checkout-api",
  commit_sha: "a".repeat(40),
  import_id: "imp_abc123def456",
  github_login: "octo",
};

function renderLive() {
  return render(
    <OperatorTokenProvider>
      <MemoryRouter initialEntries={["/experiments/exp_mine"]}>
        <Routes>
          <Route path="/experiments/:id" element={<LiveExperiment />} />
        </Routes>
      </MemoryRouter>
    </OperatorTokenProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("LiveExperiment", () => {
  it("loads your own run with the GitHub session, without the operator token", async () => {
    const headers: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        headers.push(new Headers(init?.headers).get("X-Operator-Token"));
        const url = String(input);
        if (url.endsWith("/observations")) return response({ experiment_id: "exp_mine", observations: [], count: 0 });
        return response(EXPERIMENT);
      }),
    );
    renderLive();

    expect(await screen.findByRole("heading", { name: EXPERIMENT.name })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Execution pipeline" })).toBeInTheDocument();
    expect(screen.getByText(/generic repository discovery is not implemented/i)).toBeInTheDocument();
    expect(screen.getByText("aaaaaaa")).toBeInTheDocument();
    expect(headers.every((value) => value === null)).toBe(true);
  });

  it("asks for the operator token only when the session cannot see the run", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ detail: "operator token or GitHub sign-in required" }, 401)));
    renderLive();

    expect(await screen.findByRole("button", { name: /enter operator token/i })).toBeInTheDocument();
  });

  it("ignores a stale detail response after navigating to another experiment", async () => {
    let releaseSlow!: () => void;
    const slowResponse = new Promise<Response>((resolve) => {
      releaseSlow = () => resolve(response({ ...EXPERIMENT, id: "exp_slow", name: "stale old run" }));
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("exp_slow")) return slowResponse;
      if (url.includes("exp_fast") && url.endsWith("/observations")) return response({ experiment_id: "exp_fast", observations: [], count: 0 });
      if (url.includes("exp_fast")) return response({ ...EXPERIMENT, id: "exp_fast", name: "current fast run", project: null, commit_sha: null, import_id: null });
      return response({ detail: "not found" }, 404);
    }));
    render(
      <OperatorTokenProvider>
        <MemoryRouter initialEntries={["/experiments/exp_slow"]}>
          <Link to="/experiments/exp_fast">Open newer run</Link>
          <Routes><Route path="/experiments/:id" element={<LiveExperiment />} /></Routes>
        </MemoryRouter>
      </OperatorTokenProvider>,
    );

    fireEvent.click(await screen.findByRole("link", { name: "Open newer run" }));
    expect(await screen.findByRole("heading", { name: "current fast run" })).toBeInTheDocument();
    await waitFor(() => expect(typeof releaseSlow).toBe("function"));
    releaseSlow();

    await waitFor(() => expect(screen.queryByRole("heading", { name: "stale old run" })).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "current fast run" })).toBeInTheDocument();
  });
});

const EVIDENCE = {
  observation: "During the unavailable fault on payment, the error rate rose from 0% to 100%.",
  hypothesis: "Checkout has no fallback when payment fails, or waits on it too long.",
  recommendation: "Add a timeout to the payment client.",
  confidence: "Moderate (10 fault-phase samples; run longer for tail latency)",
  verification: "Rerun plan 4f1c0a9b2d3e on the fix commit and compare. No code is changed automatically.",
  slo: { status: "FAIL", latency_ok: true, error_rate_ok: false, recovery_ok: true, fault_p95_ms: 31, fault_error_rate_pct: 100, recovery_time_seconds: 2.1 },
};

const PLAN = {
  target_service: "payment",
  fault_type: "UNAVAILABLE",
  duration_seconds: 10,
  max_p95_latency_ms: 1500,
  max_error_rate_pct: 5,
  max_recovery_seconds: 10,
  rationale: "",
  planner_source: "rules",
  plan_hash: "4f1c0a9b2d3e",
};

describe("LiveExperiment evidence", () => {
  function stub(routes: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const key = Object.keys(routes).find((route) => url === route || url.startsWith(`${route}?`));
        if (!key) return response({ detail: "not found" }, 404);
        return response(routes[key]);
      }),
    );
  }

  it("shows the evidence card for a finished run with a plan", async () => {
    stub({
      "/api/v1/experiments/exp_mine": { ...EXPERIMENT, plan: PLAN, evidence: EVIDENCE },
      "/api/v1/experiments/exp_mine/observations": { experiment_id: "exp_mine", observations: [], count: 0 },
      "/api/v1/experiments": { experiments: [], count: 0 },
    });
    renderLive();

    expect(await screen.findByText(EVIDENCE.observation)).toBeInTheDocument();
    expect(screen.getByText(EVIDENCE.hypothesis)).toBeInTheDocument();
    expect(screen.getByText(/Error rate at most 5%/)).toBeInTheDocument();
    expect(screen.getAllByText("FAIL").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/4f1c0a9b2d3e/).length).toBeGreaterThan(0);
  });

  it("compares with another commit of the same repository", async () => {
    stub({
      "/api/v1/experiments/exp_mine": { ...EXPERIMENT, plan: PLAN, evidence: EVIDENCE },
      "/api/v1/experiments/exp_mine/observations": { experiment_id: "exp_mine", observations: [], count: 0 },
      "/api/v1/experiments": {
        count: 2,
        experiments: [
          { ...EXPERIMENT, plan: PLAN },
          { ...EXPERIMENT, id: "exp_fix", name: "fix run", commit_sha: "b".repeat(40), plan: PLAN },
        ],
      },
      "/api/v1/experiments/exp_mine/compare/exp_fix": {
        before: { experiment_id: "exp_mine", commit_sha: "a".repeat(40), plan_hash: "4f1c0a9b2d3e", error_rate_pct: 100, p95_ms: 31, recovery_time_seconds: 2.1, slo_status: "FAIL" },
        after: { experiment_id: "exp_fix", commit_sha: "b".repeat(40), plan_hash: "4f1c0a9b2d3e", error_rate_pct: 0, p95_ms: 30, recovery_time_seconds: 2.0, slo_status: "PASS" },
        same_plan: true,
        improvement: { error_rate_change_pct: -100, p95_change_ms: -1 },
        resilience_improved: true,
      },
    });
    renderLive();

    fireEvent.change(await screen.findByLabelText(/compare with/i), { target: { value: "exp_fix" } });
    expect(await screen.findByText(/resilience improved/i)).toBeInTheDocument();
    expect(screen.getByText("bbbbbbb")).toBeInTheDocument();
    expect(screen.getByText("-100%")).toBeInTheDocument();
  });
});
