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

## V2 slice 1: GitHub sign-in and repository selection

GitHub App user authorization. The browser holds only an opaque session cookie; GitHub tokens stay in the backend and are never returned, logged or sent to another container. If `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` or `PUBLIC_BASE_URL` is unset, GitHub is reported as not configured and V1 is unaffected.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/github/login` | public | `302` to GitHub authorize with a one-time `state`; sets `cp_oauth_state` cookie. `503` if not configured |
| `GET` | `/api/v1/auth/github/callback?code&state` | `cp_oauth_state` cookie | Validates `state` (cookie and stored, unused, unexpired), exchanges the code, creates a session, sets `cp_session`, `302` to `/workspace`. On failure `302` to `/workspace?auth_error=<reason>` |
| `GET` | `/api/v1/auth/me` | optional session | `{ "configured": bool, "authenticated": bool, "install_url": str\|null, "user": {"login","name","avatar_url"}\|null }` |
| `POST` | `/api/v1/auth/logout` | session | Deletes the session and clears the cookie. `204` |
| `GET` | `/api/v1/github/repositories?q=` | session | Repositories the user can reach through the app installation (user and installation intersection), filtered by case-insensitive `q` on `full_name`. At most 100 results |
| `GET` | `/api/v1/github/repositories/{owner}/{repo}/branches` | session | Branch names, at most 100 |
| `GET` | `/api/v1/github/repositories/{owner}/{repo}/commits/{branch}` | session | Resolves a branch to `{ "owner","repo","branch","sha","message","committed_at" }` |

Commit resolution also returns `author: {name, login}`, `checks_available` and up to 100 `checks` (`name`, `status`, `conclusion`) for the resolved SHA. `checks_available: false` means GitHub did not permit reading check runs; an available empty list means no check runs were reported. The commit itself remains available if check-run access is unavailable. These fields are displayed as reported; they do not imply that a build or test succeeded unless a check conclusion says `success`.

Cookies: `cp_session` and `cp_oauth_state` are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `COOKIE_SECURE=true`. The session lasts at most 8 hours, matching GitHub App user-token expiry; there is no refresh, so the user signs in again.

Every repository request is made with the user's token, so GitHub enforces the user and installation intersection on each call; a repository the user can no longer reach returns `404`. `owner`, `repo` and `branch` are validated against GitHub name rules before any outgoing call. Outgoing GitHub calls use a 10 second timeout.

Errors: `401` no or expired session, `404` repository or branch not reachable, `422` invalid name, `502` GitHub error or unreachable, `503` GitHub not configured.

## V2 slice 2: import a pinned commit and run an experiment on it

There is no manual repository list. To import, the signed-in user must have push or admin access to the repository (GitHub confirms it on every import with the user's token) and must consent once per repository to ChaosPilot running its code. Consent is stored per GitHub user and repository, so it is asked only once.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/imports` | session | Body `{ "owner", "repo", "sha", "consent": bool }`, `sha` is 40 lowercase hex. Requires push or admin access. Without stored consent and `consent: false`, returns `428 { "detail": { "code": "consent_required", "message" } }`. Downloads that commit's tarball with the user's token, checks it and stores it. `201` with the import. Re-importing the same `owner/repo@sha` returns the existing import with `200` |
| `GET` | `/api/v1/imports/{import_id}` | session | The import |
| `POST` | `/api/v1/experiments` | `X-Operator-Token`, or session when `import_id` is set | Without `import_id`: V1 sample-checkout experiment, operator token required. With `import_id`: GitHub session required (the operator token alone is refused), the user must have consented to that repository; the experiment boots the import in the runner and probes it. The run records `github_login` |
| `GET` | `/api/v1/experiments`, `/api/v1/experiments/{id}`, `/{id}/observations`, `POST /{id}/stop` | `X-Operator-Token` or session | The operator sees and stops every experiment. A signed-in user sees and stops only experiments they started; anyone else's returns `404` |

Import:

```json
{
  "id": "imp_3f9c2a71d0b8",
  "project": "Soumyabrataop/chaospilot-fixture",
  "owner": "Soumyabrataop",
  "repo": "chaospilot-fixture",
  "sha": "3f9c2a71d0b84e6a9c15f2d7e8a4b0c6d1e2f3a4",
  "status": "ready",
  "reason": null,
  "file_count": 3,
  "size_bytes": 2817,
  "created_at": "2026-11-28T15:02:11Z"
}
```

`status` is `ready` or `unsupported`; `reason` explains `unsupported` in plain words. Experiments created with an import also return `import_id`, `project` and `commit_sha`.

Supported project (runner contract):

- A FastAPI app at `main.py` exposing `app`, with `GET /health` and `POST /api/v1/transactions` taking `{ "transaction_id" }` and answering `{ "status": "completed" | "failed", ... }`, the same contract as the sample checkout.
- Dependencies are read from `PAYMENT_URL` and `INVENTORY_URL`; the app calls `{URL}/api/v1/transactions`. Both point at the gateway, so V1 faults apply.
- `requirements.txt`, if present, may only name packages the runner already has: `fastapi`, `httpx`, `uvicorn`, `pydantic`, `starlette`, `anyio`. Nothing is installed at run time.
- Archive limits: at most 5 MB compressed, 5 MB extracted, 500 files, 1 MB per file. Only regular files and directories; no links, absolute paths or `..`.

Errors: `401` no session, `403` no push access or no consent, `404` commit not reachable, unknown import or someone else's experiment, `409` an experiment is already active (one at a time across all users), `413` archive too large, `422` invalid body or unsafe archive, `428` consent required, `502` GitHub or runner error.

## V2 local mode: test uncommitted code before committing

Used by `cli/chaospilot.py test`. Operator-only: on a developer machine that is the person running ChaosPilot.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/local-imports?name=<folder>` | `X-Operator-Token` | Body: a gzipped tar of the folder with files at the archive root (the CLI never includes `.git`, `.env*`, keys, virtual environments, `node_modules` or build output). Same checks and limits as GitHub imports. The import has `owner: "local"`, `project: "local/<folder>"` and `sha` = a content hash of the files, so identical code reuses the same import. `201`, or `200` when reused |
| `GET` | `/api/v1/imports/{id}/plan` | `X-Operator-Token`, or session with consent | The operator may ask for any import's plan, including local ones |
| `POST` | `/api/v1/experiments` | `X-Operator-Token` for local imports | Local imports run only with the operator token; a GitHub session gets `403` |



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
