import { toPayload, validateExperiment, type ExperimentForm } from "../api/validation";

const base: ExperimentForm = {
  name: "payment-latency-check",
  target: "payment",
  faultType: "LATENCY",
  latencyMs: 500,
  timeoutMs: 5000,
  durationSeconds: 30,
};

describe("experiment validation", () => {
  it("accepts a valid configuration", () => {
    expect(validateExperiment(base)).toEqual([]);
  });

  it("requires a name", () => {
    expect(validateExperiment({ ...base, name: "  " })).toContain("Experiment name is required.");
  });

  it("enforces backend duration limits", () => {
    expect(validateExperiment({ ...base, durationSeconds: 9 })).toHaveLength(1);
    expect(validateExperiment({ ...base, durationSeconds: 121 })).toHaveLength(1);
  });

  it("enforces backend latency and timeout limits", () => {
    expect(validateExperiment({ ...base, latencyMs: 99 })).toHaveLength(1);
    expect(validateExperiment({ ...base, latencyMs: 3001 })).toHaveLength(1);
    expect(validateExperiment({ ...base, faultType: "TIMEOUT", timeoutMs: 4999 })).toHaveLength(1);
    expect(validateExperiment({ ...base, faultType: "TIMEOUT", timeoutMs: 8001 })).toHaveLength(1);
  });

  it("maps only the relevant fault parameter", () => {
    expect(toPayload(base).params).toEqual({ latency_ms: 500 });
    expect(toPayload({ ...base, faultType: "TIMEOUT" }).params).toEqual({ timeout_ms: 5000 });
    expect(toPayload({ ...base, faultType: "UNAVAILABLE" }).params).toEqual({});
  });
});
