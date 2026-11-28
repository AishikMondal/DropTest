import type { CreateExperimentPayload, FaultType, TargetService } from "./types";

export const DURATION_MIN = 10;
export const DURATION_MAX = 120;
export const LATENCY_MIN = 100;
export const LATENCY_MAX = 3000;
export const TIMEOUT_MIN = 5000;
export const TIMEOUT_MAX = 8000;

export interface ExperimentForm {
  name: string;
  target: TargetService;
  faultType: FaultType;
  latencyMs: number;
  timeoutMs: number;
  durationSeconds: number;
}

export function validateExperiment(form: ExperimentForm): string[] {
  const errors: string[] = [];
  if (!form.name.trim()) errors.push("Experiment name is required.");
  if (!Number.isInteger(form.durationSeconds) || form.durationSeconds < DURATION_MIN || form.durationSeconds > DURATION_MAX) {
    errors.push(`Duration must be an integer between ${DURATION_MIN} and ${DURATION_MAX} seconds.`);
  }
  if (form.faultType === "LATENCY" && (!Number.isInteger(form.latencyMs) || form.latencyMs < LATENCY_MIN || form.latencyMs > LATENCY_MAX)) {
    errors.push(`Latency must be an integer between ${LATENCY_MIN} and ${LATENCY_MAX} ms.`);
  }
  if (form.faultType === "TIMEOUT" && (!Number.isInteger(form.timeoutMs) || form.timeoutMs < TIMEOUT_MIN || form.timeoutMs > TIMEOUT_MAX)) {
    errors.push(`Timeout must be an integer between ${TIMEOUT_MIN} and ${TIMEOUT_MAX} ms.`);
  }
  return errors;
}

export function toPayload(form: ExperimentForm): CreateExperimentPayload {
  const params: Record<string, number> =
    form.faultType === "LATENCY"
      ? { latency_ms: form.latencyMs }
      : form.faultType === "TIMEOUT"
        ? { timeout_ms: form.timeoutMs }
        : {};
  return {
    name: form.name.trim(),
    target_service: form.target,
    fault_type: form.faultType,
    params,
    duration_seconds: form.durationSeconds,
  };
}
