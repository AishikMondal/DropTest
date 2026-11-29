import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TokenDialog } from "../components/TokenDialog";
import { OperatorTokenProvider, useOperatorToken } from "../hooks/useOperatorToken";
import { ComparisonPage } from "../pages/ComparisonPage";

const RUNS = {
  experiments: [
    { id: "exp_a", name: "reviewed-fixture@commit-a unavailable", status: "completed", source_type: "reviewed_demo", revision: "commit-a", revision_kind: "source_tree", commit_sha: "a".repeat(40), project: "DropTest/reviewed-fixture", target_service: "payment", fault_type: "UNAVAILABLE", fault_params: {}, duration_seconds: 10 },
    { id: "exp_b", name: "reviewed-fixture@commit-b unavailable", status: "completed", source_type: "reviewed_demo", revision: "commit-b", revision_kind: "source_tree", commit_sha: "b".repeat(40), project: "DropTest/reviewed-fixture", target_service: "payment", fault_type: "UNAVAILABLE", fault_params: {}, duration_seconds: 10 },
  ],
  limit: 100,
  offset: 0,
  count: 2,
};

const COMPARISON = {
  id: "cmp_123",
  project: "DropTest/reviewed-fixture",
  fingerprint: "f".repeat(64),
  configuration: { target_service: "payment", fault_type: "UNAVAILABLE", duration_seconds: 10 },
  classification: "Improved",
  baseline: { experiment_id: "exp_a", revision: "commit-a", revision_kind: "source_tree", commit_sha: "a".repeat(40), report: { before: { request_count: 20, median_latency_ms: 100, p95_latency_ms: 120, error_rate: 0, timeout_count: 0, insufficient_data: false }, during: { request_count: 10, median_latency_ms: 80, p95_latency_ms: 90, error_rate: 1, timeout_count: 0, insufficient_data: false }, after: { request_count: 3, median_latency_ms: 90, p95_latency_ms: 100, error_rate: 0, timeout_count: 0, insufficient_data: true }, recovery_observed: true, recovery_time_seconds: 2 } },
  candidate: { experiment_id: "exp_b", revision: "commit-b", revision_kind: "source_tree", commit_sha: "b".repeat(40), report: { before: { request_count: 20, median_latency_ms: 100, p95_latency_ms: 120, error_rate: 0, timeout_count: 0, insufficient_data: false }, during: { request_count: 10, median_latency_ms: 80, p95_latency_ms: 90, error_rate: 0, timeout_count: 0, insufficient_data: false }, after: { request_count: 3, median_latency_ms: 90, p95_latency_ms: 100, error_rate: 0, timeout_count: 0, insufficient_data: true }, recovery_observed: true, recovery_time_seconds: 2 } },
  analysis: { label: "Rule-based analysis", facts: [{ kind: "observed", metric: "application_failure_rate", baseline: 1, candidate: 0 }], suspected_causes: [], recommendations: [{ kind: "suggested_remedy", text: "Retain bounded failure handling.", evidence_metric: "application_failure_rate" }] },
  created_at: "2026-11-29T10:00:00Z",
};

function response(body: unknown, status = 200) {
  return { ok: status < 400, status, statusText: status < 400 ? "OK" : "Unauthorized", json: async () => body } as Response;
}

function renderComparison() {
  function PageWithDialog() {
    const { tokenDialogOpen, closeTokenDialog } = useOperatorToken();
    return <><ComparisonPage /><TokenDialog open={tokenDialogOpen} onClose={closeTokenDialog} /></>;
  }
  return render(
    <OperatorTokenProvider>
      <MemoryRouter initialEntries={["/compare"]}>
        <Routes><Route path="/compare" element={<PageWithDialog />} /></Routes>
      </MemoryRouter>
    </OperatorTokenProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Reviewed revision comparison", () => {
  it("compares actual persisted runs and labels deterministic evidence", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url.startsWith("/api/v1/experiments?")) return response(RUNS);
      if (url === "/api/v1/comparisons") return response(COMPARISON, 201);
      if (url === "/api/v1/comparisons/cmp_123") return response(COMPARISON);
      return response({ detail: "not found" }, 404);
    }));
    renderComparison();

    fireEvent.click(await screen.findByRole("button", { name: /set operator token/i }));
    fireEvent.change(await screen.findByPlaceholderText("X-Operator-Token value"), { target: { value: "demo-operator" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    fireEvent.click(await screen.findByRole("button", { name: /compare revisions/i }));

    expect(await screen.findByText("Improved")).toBeInTheDocument();
    expect(screen.getByText(/rule-based analysis/i)).toBeInTheDocument();
    expect(screen.getByText(/Retain bounded failure handling/i)).toBeInTheDocument();
    expect(calls.find((call) => call.url === "/api/v1/comparisons")?.body).toEqual({
      baseline_experiment_id: "exp_a",
      candidate_experiment_id: "exp_b",
    });
  });
});