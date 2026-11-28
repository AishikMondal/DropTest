# Internal gateway boundary

Owner: `fault-engine/`. Port `8080`, internal to Docker Compose only and **not published to the host**. Pass-through proxy is implemented in Phase 1; fault injection is implemented in Phase 2.

## Request flow

```
Browser ──HTTP──> backend :8000 ──HTTP──> gateway :8080 ──HTTP──> sample service
                      │                         ▲                       │
                      │                         └── Checkout calls ─────┘
                      │                             Payment / Inventory
                      └──────── stores results later in SQLite ──────────
```

Checkout calls Payment and Inventory through the same gateway so their real outcomes (and, later, injected faults) are visible. The browser never calls the gateway or sample services directly.

## Implemented in Phase 1

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/internal/health` | public inside network | Liveness and allowlist names |
| `ANY` | `/proxy/{service}/{path:path}` | internal network | Pass-through to a fixed allowlisted service |
| `GET` | `/internal/control/status` | `X-Gateway-Control-Token` | Proves separate control authorization boundary |

Allowed proxy methods: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`.

The gateway:

1. Validates `service` as a simple name and looks it up in `config/services.json`.
2. Rejects unknown names with `404`; a URL, IP or host is never accepted as a destination.
3. Forwards method, path, query, safe headers and body using HTTPX with a bounded timeout.
4. Adds `X-ChaosPilot-Gateway: fault-engine` and `X-ChaosPilot-Request-Id` to responses, and logs one line per proxied request. These are the audit trail that checkout traffic really crossed the gateway.
5. Converts upstream timeouts to `504` and connection failures to `502`.

## Implemented in Phase 2

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/internal/faults` | `X-Gateway-Control-Token` | Apply one expiring fault lease |
| `GET` | `/internal/faults` | `X-Gateway-Control-Token` | Inspect the active fault (or `null`) |
| `DELETE` | `/internal/faults/{experiment_id}` | `X-Gateway-Control-Token` | Clear the active fault by experiment ID |

Apply request (backend → gateway only):

```json
{
  "experiment_id": "exp-001",
  "target": "payment",
  "fault_type": "LATENCY",
  "params": { "latency_ms": 500 },
  "duration_seconds": 30
}
```

Rules:
- `target` must be `payment` or `inventory`; faults apply only to their transaction paths.
- `fault_type`: `LATENCY` (`latency_ms` 100–3000), `TIMEOUT` (`timeout_ms` 5000–8000, withhold then return 504 without forwarding), `UNAVAILABLE` (HTTP `503`, no forwarding).
- `duration_seconds` is 10–120. Only one active fault at a time.
- Expiry uses a monotonic clock; an in-process timer clears it even if the backend stops.
- Duplicate activation, reactivation of cleared/expired experiment IDs in the same process, and stale stop commands are rejected.
- Gateway restart starts with no active faults.

## Safety boundary

- No privileged containers and no Docker socket mount in Compose.
- Gateway port is reachable only from backend and sample services on the private Compose network.
- Destinations are fixed names from `config/services.json`; no outbound external URLs and no arbitrary hosts.
- Only the backend is published to the host, on `127.0.0.1:8000`.
- `X-Gateway-Control-Token` is distinct from the public API's `X-Operator-Token`; possession of one does not grant the other.
- Only one experiment (and therefore one fault set) is active at a time; backend enforces this and SQLite enforces it again in Phase 3.
