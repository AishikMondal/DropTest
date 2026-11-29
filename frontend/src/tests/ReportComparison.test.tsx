import { render, screen } from "@testing-library/react";
import { ReportComparison } from "../components/ReportComparison";
import type { ExperimentReport, PhaseStats } from "../api/types";

function stats(overrides: Partial<PhaseStats> = {}): PhaseStats {
  return {
    request_count: 18,
    median_latency_ms: 45,
    p95_latency_ms: 70,
    error_count: 0,
    error_rate: 0,
    timeout_count: 0,
    insufficient_data: false,
    ...overrides,
  };
}

function report(overrides: Partial<ExperimentReport> = {}): ExperimentReport {
  return {
    before: stats(),
    during: stats({ median_latency_ms: 540, p95_latency_ms: 600, request_count: 8 }),
    after: stats({ request_count: 3, insufficient_data: true }),
    latency_degradation_ms: 495,
    recovery_time_seconds: 2.25,
    recovery_observed: true,
    recovery_threshold_ms: 170,
    ...overrides,
  };
}

describe("ReportComparison", () => {
  it("shows insufficient-data markers instead of inventing values", () => {
    render(<ReportComparison report={report()} />);
    expect(screen.getAllByText("insufficient data")).toHaveLength(1);
    expect(screen.getByText("2.25 s")).toBeInTheDocument();
  });

  it("reports recovery not observed explicitly", () => {
    render(<ReportComparison report={report({ recovery_observed: false, recovery_time_seconds: null })} />);
    expect(screen.getByText("Not observed")).toBeInTheDocument();
    expect(screen.getByText("Recovery time").parentElement).toHaveTextContent("—");
  });

  it("warns that lower latency during failures is not a resilience win", () => {
    render(
      <ReportComparison
        report={report({
          during: stats({ median_latency_ms: 10, error_rate: 1, error_count: 8, request_count: 8 }),
        })}
      />,
    );
    expect(screen.getByText(/not a successful resilience outcome/i)).toBeInTheDocument();
  });

  it("does not warn when the during-fault latency is higher", () => {
    render(<ReportComparison report={report()} />);
    expect(screen.queryByText(/not a successful resilience outcome/i)).not.toBeInTheDocument();
  });
});
