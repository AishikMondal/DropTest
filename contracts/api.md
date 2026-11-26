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

## Planned (Phase 3+)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/experiments` | `X-Operator-Token` | Start one experiment |
| `GET` | `/api/v1/experiments` | `X-Operator-Token` | List experiments, newest first |
| `GET` | `/api/v1/experiments/{id}` | `X-Operator-Token` | Detail, events and fault state |
| `GET` | `/api/v1/experiments/{id}/observations` | `X-Operator-Token` | Before/during/after observations |
| `POST` | `/api/v1/experiments/{id}/stop` | `X-Operator-Token` | Stop an active experiment early |

Experiment request:

```json
{
  "name": "payment-latency-check",
  "target_service": "payment",
  "fault_type": "LATENCY",
  "params": { "latency_ms": 500 },
  "duration_seconds": 30
}
```

V1 `fault_type` values are exactly `LATENCY`, `TIMEOUT` and `UNAVAILABLE`:

- `LATENCY` — `params.latency_ms` (positive integer) adds delay.
- `TIMEOUT` — `params.timeout_ms` (positive integer) stalls longer than the client timeout.
- `UNAVAILABLE` — no params; gateway returns HTTP `503`.

`duration_seconds` must be a positive integer ≤ `MAX_FAULT_DURATION_SECONDS` (`120`). `target_service` must be an allowlisted name; a URL or unknown name is rejected with `400`.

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
