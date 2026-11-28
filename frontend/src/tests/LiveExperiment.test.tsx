import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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
    expect(screen.getByText("aaaaaaa")).toBeInTheDocument();
    expect(headers.every((value) => value === null)).toBe(true);
  });

  it("asks for the operator token only when the session cannot see the run", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ detail: "operator token or GitHub sign-in required" }, 401)));
    renderLive();

    expect(await screen.findByRole("button", { name: /enter operator token/i })).toBeInTheDocument();
  });
});
