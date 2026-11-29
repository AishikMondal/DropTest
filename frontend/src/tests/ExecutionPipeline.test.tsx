import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Experiment } from "../api/types";
import { ExecutionPipeline } from "../components/ExecutionPipeline";

const EXPERIMENT = {
  id: "exp_pipeline",
  name: "reviewed-fixture@commit-a unavailable",
  target_service: "payment",
  fault_type: "UNAVAILABLE",
  fault_params: {},
  status: "running",
  phase: "BASELINE",
  created_at: "2026-11-29T10:00:00Z",
  started_at: "2026-11-29T10:00:01Z",
  ended_at: null,
  gateway_fault_id: null,
  import_id: "imp_demoa",
  project: "DropTest/reviewed-fixture",
  commit_sha: "a".repeat(40),
  source_type: "reviewed_demo",
  revision: "commit-a",
  revision_kind: "source_tree",
  events: [
    { id: 1, experiment_id: "exp_pipeline", event_type: "app_starting", message: "starting reviewed source in runner", occurred_at: "2026-11-29T10:00:02Z" },
    { id: 2, experiment_id: "exp_pipeline", event_type: "app_started", message: "imported app answered GET /health", occurred_at: "2026-11-29T10:00:04Z" },
    { id: 3, experiment_id: "exp_pipeline", event_type: "baseline_started", message: "collecting 35s baseline", occurred_at: "2026-11-29T10:00:05Z" },
  ],
} as Experiment;

describe("Execution pipeline", () => {
  it("shows observed stages and keeps unsupported/unexecuted stages skipped", () => {
    render(<ExecutionPipeline experiment={EXPERIMENT} />);

    expect(screen.getByText(/IMPORT/)).toBeInTheDocument();
    expect(screen.getAllByText("Passed").length).toBeGreaterThan(0);
    expect(screen.getByText(/DISCOVERY/)).toBeInTheDocument();
    expect(screen.getByText("Skipped: generic repository discovery is not implemented.")).toBeInTheDocument();
    expect(screen.getByText(/BUILD/)).toBeInTheDocument();
    expect(screen.getByText(/REGRESSION TEST/)).toBeInTheDocument();
    expect(screen.getByText(/HEALTH CHECK/)).toBeInTheDocument();
    expect(screen.getAllByText(/35s baseline/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Not recorded/).length).toBeGreaterThan(0);
  });
});