# SQLite schema (planned)

Owner: `backend/`. Implementation is **planned for Phase 3/4; no database code exists in Phase 1**. File location will come from `DATABASE_PATH` in `.env`. Timestamps are UTC ISO-8601 strings. The three agreed tables are unchanged.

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
