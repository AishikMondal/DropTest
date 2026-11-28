# Public API contract

Base URL: `http://localhost:8000` (backend bound to `127.0.0.1`, published to host only on loopback). All application routes use the base path `/api/v1`. Owned by `backend/`. This is the only API the browser may call.

Legend: **implemented in Phase 1** vs **planned for later phases**.

## Implemented in Phase 1

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | public | Backend liveness |
| `GET` | `/api/v1/services` | public | Configured allowlisted services (names, descriptions) |
| `GET` | `/api/v1/services/{service}/health` | public | Health of one configured service, read through the gateway |
| `POST` | `/api/v1/checkout/transactions` | public | Synthetic checkout; calls Payment and Inventory via gateway |
| `GET` | `/api/v1/operator/status` | `X-Operator-Token` | Proves operator authorization boundary for protected APIs |

`POST /api/v1/checkout/transactions` request:

```json
{ "transaction_id": "txn-demo-001" }
```

Response `200`:

```json
{
  "transaction_id": "txn-demo-001",
  "status": "completed",
  "synthetic": true,
  "dependencies": {
    "payment": {
      "status": "processed",
      "http_status": 200,
      "via_gateway": true,
      "gateway_header": "fault-engine",
      "gateway_request_id": "..."
    },
    "inventory": {
      "status": "reserved",
      "http_status": 200,
      "via_gateway": true,
      "gateway_header": "fault-engine",
      "gateway_request_id": "..."
    }
  }
}
```

`GET /api/v1/services` response shape:

```json
{
  "services": [
    { "name": "checkout", "description": "..." },
    { "name": "payment", "description": "..." },
    { "name": "inventory", "description": "..." }
  ]
}
```

Internal URLs are never returned to the browser.

## Implemented (Phase 3)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/experiments` | `X-Operator-Token` | Start one experiment (supports `Idempotency-Key`) |
| `GET` | `/api/v1/experiments` | `X-Operator-Token` | List experiments, newest first (`limit`, `offset`) |
| `GET` | `/api/v1/experiments/{id}` | `X-Operator-Token` | Detail, events, report |
| `GET` | `/api/v1/experiments/{id}/observations` | `X-Operator-Token` | Observations (`phase` filter optional) |
| `POST` | `/api/v1/experiments/{id}/stop` | `X-Operator-Token` | Stop experiment early (idempotent) |
| `GET` | `/api/v1/metrics/live` | `X-Operator-Token` | Recent live metrics for active experiment |

Create request:

```json
{
  "name": "payment-latency-check",
  "target_service": "payment",
  "fault_type": "LATENCY",
  "params": { "latency_ms": 500 },
  "duration_seconds": 30
}
```

Create response (`201`):

```json
{
  "id": "exp_...",
  "name": "payment-latency-check",
  "target_service": "payment",
  "fault_type": "LATENCY",
  "fault_params": { "latency_ms": 500 },
  "status": "pending",
  "created_at": "2026-...",
  "started_at": null,
  "ended_at": null,
  "gateway_fault_id": null,
  "events": [{"event_type": "created", "message": "experiment reserved", "occurred_at": "..."}],
  "report": null
}
```

List response (`GET /api/v1/experiments?limit=20&offset=0`):

```json
{
  "experiments": [
    {
      "id": "exp_abc123",
      "name": "payment-latency-check",
      "target_service": "payment",
      "fault_type": "LATENCY",
      "fault_params": {"latency_ms": 500},
      "status": "completed",
      "created_at": "2026-11-28T06:00:00Z",
      "started_at": "2026-11-28T06:00:00Z",
      "ended_at": "2026-11-28T06:00:55Z",
      "gateway_fault_id": "exp_abc123"
    }
  ],
  "limit": 20,
  "offset": 0,
  "count": 1
}
```

Get detail response (`GET /api/v1/experiments/{id}`):

```json
{
  "id": "exp_abc123",
  "status": "completed",
  "phase": "RECOVERING",
  "events": [{"id": 1, "event_type": "created", "message": "experiment reserved", "occurred_at": "..."}],
  "report": {
    "before": {"request_count": 19, "median_latency_ms": 45.6, "p95_latency_ms": 75.78, "error_rate": 0.0, "timeout_count": 0, "insufficient_data": false},
    "during": {"request_count": 7, "median_latency_ms": 549.16, "p95_latency_ms": 612.31, "error_rate": 0.0, "timeout_count": 0, "insufficient_data": false},
    "after": {"request_count": 3, "median_latency_ms": 83.37, "p95_latency_ms": 120.01, "error_rate": 0.0, "timeout_count": 0, "insufficient_data": true},
    "latency_degradation_ms": 503.56,
    "recovery_time_seconds": 2.25,
    "recovery_observed": true,
    "recovery_threshold_ms": 175.78
  }
}
```

Stop response (`POST /api/v1/experiments/{id}/stop`): returns the same experiment shape; repeated stop is safe and returns current state.

Observations response:

```json
{
  "experiment_id": "exp_...",
  "phase": null,
  "observations": [
    {"id": 1, "experiment_id": "exp_...", "phase": "before", "service": "checkout", "metric_name": "checkout_latency_ms", "value": 42.1, "recorded_at": "..."}
  ],
  "count": 1
}
```

Live metrics response (`GET /api/v1/metrics/live`):

```json
{
  "active_experiment_id": "exp_abc123",
  "phase": "RUNNING",
  "recent": [
    {"phase": "during", "service": "checkout", "metric_name": "checkout_latency_ms", "value": 540.2, "recorded_at": "..."}
  ]
}
```

V1 `fault_type` values are exactly `LATENCY`, `TIMEOUT` and `UNAVAILABLE`:

- `LATENCY` — `params.latency_ms` 100–3000.
- `TIMEOUT` — `params.timeout_ms` 5000–8000.
- `UNAVAILABLE` — no params; gateway returns HTTP `503`.

`duration_seconds` must be 10–120. `target_service` must be `payment` or `inventory`. Unknown/invalid config returns `400`.

## Errors

| Status | Meaning |
| --- | --- |
| `400` | Invalid target, fault type, parameters or duration |
| `401` | Missing or invalid operator token on a protected route |
| `404` | Unknown service or experiment id |
| `409` | Another experiment is already active |
| `502` / `504` | Gateway could not reach upstream or timed out |
| `500` | Internal failure; recorded as an experiment event in later phases |

## Invariants

- At most one experiment has status `pending` or `running` across the whole system.
- Stopping an experiment also removes its active fault from the gateway.
- A fault expires on the gateway even if the browser or backend disconnects.
- The frontend polls these endpoints; it never receives gateway addresses or the gateway control token.
- Operator and gateway control tokens are never the same credential.
