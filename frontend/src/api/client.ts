import type {
  AuthMe,
  Comparison,
  PlanSuggestion,
  CreateExperimentPayload,
  ComparisonReport,
  Experiment,
  ExperimentList,
  GithubImport,
  GithubRepository,
  LiveMetrics,
  ObservationList,
  ResolvedCommit,
  Service,
  ServiceHealth,
} from "./types";

export class ApiError extends Error {
  status: number;
  code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("X-Operator-Token", token);
  }
  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    let detail = response.statusText;
    let code: string | null = null;
    try {
      const body = (await response.json()) as { detail?: string | { code?: string; message?: string } };
      if (typeof body.detail === "string") detail = body.detail;
      else if (body.detail && typeof body.detail === "object") {
        detail = body.detail.message ?? detail;
        code = body.detail.code ?? null;
      }
    } catch {
      // keep status text
    }
    throw new ApiError(response.status, detail, code);
  }
  return (await response.json()) as T;
}

export const api = {
  services: () => request<{ services: Service[] }>("/api/v1/services", null),
  serviceHealth: (name: string) =>
    request<ServiceHealth>(`/api/v1/services/${encodeURIComponent(name)}/health`, null),
  operatorStatus: (token: string) =>
    request<{ authorized: boolean; role: string }>("/api/v1/operator/status", token),
  createExperiment: (token: string | null, payload: CreateExperimentPayload, idempotencyKey: string) =>
    request<Experiment>("/api/v1/experiments", token, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  listExperiments: (token: string | null, limit: number, offset: number) =>
    request<ExperimentList>(`/api/v1/experiments?limit=${limit}&offset=${offset}`, token),
  getExperiment: (token: string | null, id: string) =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(id)}`, token),
  observations: (token: string | null, id: string, phase?: string) =>
    request<ObservationList>(
      `/api/v1/experiments/${encodeURIComponent(id)}/observations${phase ? `?phase=${phase}` : ""}`,
      token,
    ),
  stopExperiment: (token: string | null, id: string) =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(id)}/stop`, token, {
      method: "POST",
    }),
  liveMetrics: (token: string) => request<LiveMetrics>("/api/v1/metrics/live", token),

  // V2: GitHub sign-in. The session is an HttpOnly cookie sent automatically on same-origin requests.
  authMe: () => request<AuthMe>("/api/v1/auth/me", null),
  logout: async () => {
    const response = await fetch("/api/v1/auth/logout", { method: "POST" });
    if (!response.ok && response.status !== 204) throw new ApiError(response.status, response.statusText);
  },
  repositories: (query: string) =>
    request<{ repositories: GithubRepository[]; count: number }>(
      `/api/v1/github/repositories${query ? `?q=${encodeURIComponent(query)}` : ""}`,
      null,
    ),
  branches: (owner: string, repo: string) =>
    request<{ owner: string; repo: string; branches: string[] }>(
      `/api/v1/github/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`,
      null,
    ),
  createImport: (owner: string, repo: string, sha: string, consent: boolean) =>
    request<GithubImport>("/api/v1/imports", null, {
      method: "POST",
      body: JSON.stringify({ owner, repo, sha, consent }),
    }),
  importPlan: (importId: string, useAi: boolean) =>
    request<PlanSuggestion>(
      `/api/v1/imports/${encodeURIComponent(importId)}/plan${useAi ? "?use_ai=true" : ""}`,
      null,
    ),
  compareExperiments: (token: string | null, beforeId: string, afterId: string) =>
    request<Comparison>(
      `/api/v1/experiments/${encodeURIComponent(beforeId)}/compare/${encodeURIComponent(afterId)}`,
      token,
    ),
  commit: (owner: string, repo: string, branch: string) =>
    request<ResolvedCommit>(
      `/api/v1/github/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${branch
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`,
      null,
    ),
  createDemoImport: (token: string, revision: "commit-a" | "commit-b") =>
    request<GithubImport>("/api/v1/demo/imports", token, {
      method: "POST",
      body: JSON.stringify({ revision }),
    }),
  createComparison: (token: string, baselineExperimentId: string, candidateExperimentId: string) =>
    request<ComparisonReport>("/api/v1/comparisons", token, {
      method: "POST",
      body: JSON.stringify({ baseline_experiment_id: baselineExperimentId, candidate_experiment_id: candidateExperimentId }),
    }),
  getComparison: (token: string, comparisonId: string) =>
    request<ComparisonReport>(`/api/v1/comparisons/${encodeURIComponent(comparisonId)}`, token),
};
