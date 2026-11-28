import type {
  CreateExperimentPayload,
  Experiment,
  ExperimentList,
  LiveMetrics,
  ObservationList,
  Service,
  ServiceHealth,
} from "./types";

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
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
    try {
      const body = (await response.json()) as { detail?: string };
      if (body.detail) detail = body.detail;
    } catch {
      // keep status text
    }
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as T;
}

export const api = {
  services: () => request<{ services: Service[] }>("/api/v1/services", null),
  serviceHealth: (name: string) =>
    request<ServiceHealth>(`/api/v1/services/${encodeURIComponent(name)}/health`, null),
  operatorStatus: (token: string) =>
    request<{ authorized: boolean; role: string }>("/api/v1/operator/status", token),
  createExperiment: (token: string, payload: CreateExperimentPayload, idempotencyKey: string) =>
    request<Experiment>("/api/v1/experiments", token, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  listExperiments: (token: string, limit: number, offset: number) =>
    request<ExperimentList>(`/api/v1/experiments?limit=${limit}&offset=${offset}`, token),
  getExperiment: (token: string, id: string) =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(id)}`, token),
  observations: (token: string, id: string, phase?: string) =>
    request<ObservationList>(
      `/api/v1/experiments/${encodeURIComponent(id)}/observations${phase ? `?phase=${phase}` : ""}`,
      token,
    ),
  stopExperiment: (token: string, id: string) =>
    request<Experiment>(`/api/v1/experiments/${encodeURIComponent(id)}/stop`, token, {
      method: "POST",
    }),
  liveMetrics: (token: string) => request<LiveMetrics>("/api/v1/metrics/live", token),
};
