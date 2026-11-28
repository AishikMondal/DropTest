# SQLite schema (implemented Phase 3)

Owner: `backend/`. Implemented in Phase 3 using Python `sqlite3`. File location comes from `DATABASE_PATH` (default `/data/chaospilot.db`), stored on Docker volume `chaospilot-data`. Timestamps are UTC ISO-8601 strings. The three agreed tables are implemented; `idempotency_keys` is an additive table for idempotent experiment creation.

## `experiments`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | Generated id, e.g. `exp_01J8...` |
| `name` | TEXT NOT NULL | Human label |
| `target_service` | TEXT NOT NULL | Allowlisted service name |
| `fault_type` | TEXT NOT NULL | `LATENCY`, `TIMEOUT` or `UNAVAILABLE` |
| `fault_params` | TEXT NOT NULL | JSON object as text (`{}` for `UNAVAILABLE`) |
| `status` | TEXT NOT NULL | `pending`, `running`, `completed`, `stopped`, `failed` |
| `created_at` | TEXT NOT NULL | Creation time |
| `started_at` | TEXT | When gateway injection succeeded |
| `ended_at` | TEXT | When fault expired or experiment was stopped |
| `gateway_fault_id` | TEXT | Id returned by the gateway |

A partial unique index on `status` where status is `pending` or `running` enforces one active experiment even if two requests arrive at once.

## `observations`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `experiment_id` | TEXT NOT NULL | Foreign key to `experiments.id`, `ON DELETE CASCADE` |
| `phase` | TEXT NOT NULL | `before`, `during` or `after` |
| `service` | TEXT NOT NULL | Service measured |
| `metric_name` | TEXT NOT NULL | e.g. `latency_ms`, `error_rate`, `requests` |
| `value` | REAL NOT NULL | Numeric measurement |
| `recorded_at` | TEXT NOT NULL | UTC ISO-8601 timestamp |

Indexed by `(experiment_id, phase, recorded_at)` for fast chart queries.

## `experiment_events`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `experiment_id` | TEXT NOT NULL | Foreign key to `experiments.id`, `ON DELETE CASCADE` |
| `event_type` | TEXT NOT NULL | e.g. `created`, `started`, `fault_expired`, `stopped`, `failed` |
| `message` | TEXT | Optional detail, including gateway response codes |
| `occurred_at` | TEXT NOT NULL | UTC ISO-8601 timestamp |

Indexed by `(experiment_id, occurred_at)` to show a timeline.

## `idempotency_keys` (additive)

| Column | Type | Notes |
| --- | --- | --- |
| `key` | TEXT PRIMARY KEY | `Idempotency-Key` header value |
| `experiment_id` | TEXT NOT NULL | Created experiment id |
| `created_at` | TEXT NOT NULL | UTC ISO-8601 timestamp |

## `oauth_states` (V2, additive)

| Column | Type | Notes |
| --- | --- | --- |
| `state_hash` | TEXT PRIMARY KEY | SHA-256 of the one-time `state`; the raw value is never stored |
| `created_at` | TEXT | UTC ISO time |
| `expires_at` | TEXT | 10 minutes after creation |

Rows are deleted when used, and expired rows are purged on each login.

## `user_sessions` (V2, additive)

| Column | Type | Notes |
| --- | --- | --- |
| `session_hash` | TEXT PRIMARY KEY | SHA-256 of the `cp_session` cookie value; the raw value is never stored |
| `github_user_id` | INTEGER | GitHub numeric user id |
| `github_login` | TEXT | |
| `github_name` | TEXT NULL | |
| `avatar_url` | TEXT NULL | |
| `access_token` | TEXT | GitHub App user token. Stored in plain text in the local SQLite volume; never returned by any API |
| `created_at` | TEXT | |
| `expires_at` | TEXT | At most 8 hours after creation, or the token expiry if earlier |

Expired sessions are rejected and purged.

## `imports` (V2, additive)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | `imp_` + 12 hex |
| `project` | TEXT | `owner/repo` as GitHub spells it |
| `owner`, `repo` | TEXT | |
| `sha` | TEXT | 40 hex. Unique together with `owner` and `repo` (case-insensitive) |
| `status` | TEXT | `ready` or `unsupported` |
| `reason` | TEXT NULL | Why it is unsupported |
| `file_count`, `size_bytes` | INTEGER | Extracted totals |
| `github_login` | TEXT | Who imported it |
| `created_at` | TEXT | |

Extracted source lives in the separate `chaospilot-imports` volume at `/imports/<id>/src`, never in the database volume. The runner mounts it read-only.

## `experiments` additions (V2, additive, nullable)

`import_id`, `project`, `commit_sha`, `github_login` (who started it). Null for V1 sample-checkout experiments.

## `repo_consents` (V2, additive)

| Column | Type | Notes |
| --- | --- | --- |
| `github_user_id` | INTEGER | |
| `owner`, `repo` | TEXT | Lowercase |
| `created_at` | TEXT | |

Primary key `(github_user_id, owner, repo)`. One row means that user agreed once that ChaosPilot may run that repository's code.

