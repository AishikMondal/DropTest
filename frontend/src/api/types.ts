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
  average_latency_ms?: number | null;
  p99_latency_ms?: number | null;
  p99_sample_count?: number;
  p99_insufficient_data?: boolean;
  throughput_rps?: number | null;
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
  // V2: set when the experiment ran an imported commit instead of the sample checkout.
  import_id?: string | null;
  project?: string | null;
  commit_sha?: string | null;
  source_type?: "github" | "reviewed_demo" | "local" | null;
  revision?: string | null;
  revision_kind?: "commit" | "source_tree" | null;
  imported_at?: string | null;
  workload_id?: string | null;
  assertion_id?: string | null;
  runtime_config?: Record<string, string | number | boolean> | null;
  github_login?: string | null;
  plan?: ApprovedPlan | null;
  evidence?: EvidenceCard | null;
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
  import_id?: string;
  plan?: ApprovedPlan;
}

// V2: GitHub sign-in and repository selection (contracts/api.md, "V2 slice 1").
export interface AuthMe {
  configured: boolean;
  authenticated: boolean;
  install_url: string | null;
  user: { login: string; name: string | null; avatar_url: string | null } | null;
}

export interface GithubRepository {
  owner: string;
  name: string;
  full_name: string;
  private: boolean;
  default_branch: string;
}

export interface ResolvedCommit {
  owner: string;
  repo: string;
  branch: string;
  sha: string;
  message: string;
  committed_at: string | null;
  author: { name: string | null; login: string | null };
  checks_available: boolean;
  checks: CommitCheck[];
}

export interface CommitCheck {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface GithubImport {
  id: string;
  project: string;
  owner: string;
  repo: string;
  sha: string;
  status: "ready" | "unsupported";
  reason: string | null;
  file_count: number;
  size_bytes: number;
  created_at: string;
  source_type?: "github" | "reviewed_demo" | "local";
  revision?: string | null;
  revision_kind?: "commit" | "source_tree";
}

export interface ComparisonRun {
  experiment_id: string;
  revision: string | null;
  revision_kind: string;
  commit_sha: string;
  report: ExperimentReport;
}

export interface ComparisonReport {
  id: string;
  project: string;
  fingerprint: string;
  configuration: Record<string, unknown>;
  classification: "Improved" | "Regressed" | "Unchanged" | "Insufficient data";
  baseline: ComparisonRun;
  candidate: ComparisonRun;
  analysis: {
    label: "Rule-based analysis";
    facts: { kind: string; metric: string; baseline: unknown; candidate: unknown; [key: string]: unknown }[];
    suspected_causes: { kind: string; metric: string; text: string }[];
    recommendations: { kind: string; text: string; evidence_metric: string }[];
  };
  created_at: string;
}

// V2 advisor (contracts/api.md): discovery, plan suggestions, evidence and comparison.
export interface Discovery {
  framework: string | null;
  endpoints: { method: string; path: string }[];
  dependencies: string[];
  observed_dependency_names?: string[];
  runtime_files?: string[];
  timeouts: "none" | "set" | "unknown";
  contract_ok: boolean;
  contract_problems: string[];
}

export interface ApprovedPlan {
  target_service: TargetService;
  fault_type: FaultType;
  duration_seconds: number;
  max_p95_latency_ms: number;
  max_error_rate_pct: number;
  max_recovery_seconds: number;
  rationale: string;
  planner_source: string;
  plan_hash: string;
}

export interface PlanSuggestion {
  import_id: string;
  discovery: Discovery;
  plan: ApprovedPlan;
  ai_available: boolean;
}

export interface EvidenceCard {
  observation: string;
  hypothesis: string | null;
  recommendation: string;
  confidence: string;
  verification: string;
  slo: {
    status: "PASS" | "FAIL" | "NO DATA";
    latency_ok: boolean | null;
    error_rate_ok: boolean | null;
    recovery_ok: boolean | null;
    fault_p95_ms?: number | null;
    fault_error_rate_pct?: number | null;
    recovery_time_seconds?: number | null;
  };
}

export interface RunSide {
  experiment_id: string;
  commit_sha: string | null;
  plan_hash: string | null;
  error_rate_pct: number | null;
  p95_ms: number | null;
  recovery_time_seconds: number | null;
  slo_status: "PASS" | "FAIL" | "NO DATA";
}

export interface Comparison {
  before: RunSide;
  after: RunSide;
  same_plan: boolean;
  improvement: { error_rate_change_pct: number | null; p95_change_ms: number | null };
  resilience_improved: boolean;
}
