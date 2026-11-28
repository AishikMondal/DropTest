export type FaultType = "LATENCY" | "TIMEOUT" | "UNAVAILABLE";
export type TargetService = "payment" | "inventory";
export type ExperimentStatus = "pending" | "running" | "completed" | "stopped" | "failed";
export type Phase = "STARTING" | "BASELINE" | "RUNNING" | "RECOVERING" | "CLEANUP_PENDING";

export interface Service {
  name: string;
  description: string;
}

export interface ServiceHealth {
  service: string;
  status: string;
  via_gateway: boolean;
  gateway_header: string | null;
  gateway_request_id: string | null;
}

export interface PhaseStats {
  request_count: number;
  median_latency_ms: number | null;
  p95_latency_ms: number | null;
  error_count?: number;
  error_rate: number | null;
  timeout_count: number;
  insufficient_data: boolean;
}

export interface ExperimentReport {
  before: PhaseStats;
  during: PhaseStats;
  after: PhaseStats;
  latency_degradation_ms: number | null;
  recovery_time_seconds: number | null;
  recovery_observed: boolean;
  recovery_threshold_ms: number | null;
}

export interface ExperimentEvent {
  id: number;
  experiment_id: string;
  event_type: string;
  message: string | null;
  occurred_at: string;
}

export interface Experiment {
  id: string;
  name: string;
  target_service: string;
  fault_type: FaultType;
  fault_params: Record<string, number>;
  status: ExperimentStatus;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  gateway_fault_id: string | null;
  events?: ExperimentEvent[];
  report?: ExperimentReport | null;
  phase?: Phase;
  duration_seconds?: number;
}

export interface ExperimentList {
  experiments: Experiment[];
  limit: number;
  offset: number;
  count: number;
}

export interface Observation {
  id: number;
  experiment_id: string;
  phase: "before" | "during" | "after";
  service: string;
  metric_name: string;
  value: number;
  recorded_at: string;
}

export interface ObservationList {
  experiment_id: string;
  phase: string | null;
  observations: Observation[];
  count: number;
}

export interface LiveMetrics {
  active_experiment_id: string | null;
  phase: Phase | null;
  recent: Observation[];
}

export interface CreateExperimentPayload {
  name: string;
  target_service: TargetService;
  fault_type: FaultType;
  params: Record<string, number>;
  duration_seconds: number;
}
