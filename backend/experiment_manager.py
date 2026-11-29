"""Single-worker experiment lifecycle manager."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

import httpx

import advisor
import db
import gateway_client
import imports
import runner_client
from metrics import compute_report

CHECKOUT_PROBE_URL = "http://checkout:8000/api/v1/transactions"
IMPORTED_BASELINE_DURATION_S = 35

FAULT_TYPES = {"LATENCY", "TIMEOUT", "UNAVAILABLE"}
TARGETS = {"payment", "inventory"}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class ActiveRun:
    experiment_id: str
    stop_requested: bool = False
    task: asyncio.Task | None = None
    phase: str = "STARTING"
    gateway_lost: bool = False
    duration_seconds: int = 0
    probe_url: str = CHECKOUT_PROBE_URL
    gateway_fault_expires_at: float | None = None
    import_id: str | None = None
    previous_telemetry: dict | None = None


class ExperimentManager:
    def __init__(self, registry: dict):
        self.registry = registry
        self._lock = asyncio.Lock()
        self._active: ActiveRun | None = None
        self._worker_task: asyncio.Task | None = None

    async def startup(self) -> None:
        db.init_db()
        await self._recover_interrupted()

    async def shutdown(self) -> None:
        if self._active and self._active.task:
            self._active.stop_requested = True
            self._active.task.cancel()
            try:
                await self._active.task
            except Exception:
                pass

    async def _recover_interrupted(self) -> None:
        with db.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM experiments WHERE status IN ('pending','running') ORDER BY created_at DESC"
            ).fetchall()
            for row in rows:
                exp = db.row_to_dict(row)
                db.insert_event(conn, exp["id"], "failed", "backend restarted during experiment")
                conn.execute(
                    "UPDATE experiments SET status='failed', ended_at=? WHERE id=?",
                    (utc_now(), exp["id"]),
                )
        try:
            await runner_client.stop()
        except httpx.HTTPError:
            pass
        # Reconcile gateway: clear any active fault before accepting new experiments
        for _ in range(3):
            try:
                resp = await gateway_client.inspect_fault()
                if resp.status_code == 200:
                    fault = resp.json().get("active_fault")
                    if not fault:
                        break
                    await gateway_client.clear_fault(fault["experiment_id"])
                    continue
            except Exception:
                pass
            await asyncio.sleep(1)

    def _validate(self, payload: dict) -> dict:
        name = str(payload.get("name", "")).strip()
        target = payload.get("target_service")
        fault_type = payload.get("fault_type")
        params = payload.get("params") or {}
        duration = payload.get("duration_seconds")
        if not name:
            raise ValueError("name is required")
        if target not in TARGETS or target not in self.registry:
            raise ValueError("target_service must be an allowlisted payment or inventory service")
        if fault_type not in FAULT_TYPES:
            raise ValueError("fault_type must be LATENCY, TIMEOUT, or UNAVAILABLE")
        if not isinstance(duration, int) or isinstance(duration, bool) or not 10 <= duration <= 120:
            raise ValueError("duration_seconds must be an integer between 10 and 120")
        if fault_type == "LATENCY":
            ms = params.get("latency_ms")
            if not isinstance(ms, int) or isinstance(ms, bool) or not 100 <= ms <= 3000:
                raise ValueError("latency_ms must be an integer between 100 and 3000")
            params = {"latency_ms": ms}
        elif fault_type == "TIMEOUT":
            ms = params.get("timeout_ms")
            if not isinstance(ms, int) or isinstance(ms, bool) or not 5000 <= ms <= 8000:
                raise ValueError("timeout_ms must be an integer between 5000 and 8000")
            params = {"timeout_ms": ms}
        else:
            params = {}
        clean = {
            "name": name, "target_service": target, "fault_type": fault_type,
            "fault_params": params, "duration_seconds": duration,
            "workload_id": "fastapi-transaction-v1" if payload.get("import_id") else "sample-checkout-transaction-v1",
            "assertion_id": "http-200-and-status-completed-v1",
            "runtime_config": {
                "runner_runtime": os.getenv("RUNNER_RUNTIME", "runc"),
                "runner_memory_mb": 768,
                "runner_cpu_cores": 1.0,
                "runner_network": "sandbox",
            } if payload.get("import_id") else {"runtime": "compose-v1"},
        }
        import_id = payload.get("import_id")
        if import_id is not None:
            found = imports.get_import(str(import_id))
            if not found:
                raise ValueError("unknown import_id")
            if found["status"] != "ready":
                raise ValueError(f"import is not runnable: {found['reason']}")
            # Only these keys are added, so V1 idempotency hashes are unchanged.
            clean.update({
                "import_id": found["id"], "project": found["project"], "commit_sha": found["sha"],
                "github_login": str(payload.get("github_login") or ""),
                "source_type": found["source_type"], "revision": found["revision"],
                "revision_kind": found["revision_kind"],
                "workload_id": "fastapi-transaction-v1",
                "assertion_id": "http-200-and-status-completed-v1",
                "runtime_config": {
                    "runner_runtime": os.getenv("RUNNER_RUNTIME", "runc"),
                    "runner_memory_mb": 768,
                    "runner_cpu_cores": 1.0,
                    "runner_network": "sandbox",
                },
            })
            if payload.get("plan"):
                clean["plan"] = payload["plan"]
        return clean

    async def create_experiment(self, payload: dict, idempotency_key: str | None = None) -> dict:
        clean = self._validate(payload)
        request_hash = hashlib.sha256(
            json.dumps(clean, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        async with self._lock:
            if self._active is not None:
                # check idempotency even if active
                if idempotency_key:
                    existing = self._lookup_idempotency(idempotency_key, request_hash)
                    if existing:
                        return existing
                raise ConflictError("another experiment is already active")

            if idempotency_key:
                existing = self._lookup_idempotency(idempotency_key, request_hash)
                if existing:
                    return existing

            exp_id = f"exp_{uuid.uuid4().hex[:12]}"
            now = utc_now()
            try:
                with db.transaction() as conn:
                    conn.execute(
                        """INSERT INTO experiments
                           (id,name,target_service,fault_type,fault_params,status,created_at,started_at,ended_at,
                            gateway_fault_id,import_id,project,commit_sha,github_login,duration_seconds,workload_id,
                            assertion_id,runtime_config,plan)
                           VALUES (?,?,?,?,?,?,?,NULL,NULL,NULL,?,?,?,?,?,?,?,?,?)""",
                        (exp_id, clean["name"], clean["target_service"], clean["fault_type"],
                         json.dumps(clean["fault_params"]), "pending", now,
                         clean.get("import_id"), clean.get("project"), clean.get("commit_sha"),
                         clean.get("github_login"), clean["duration_seconds"], clean["workload_id"],
                         clean["assertion_id"], json.dumps(clean["runtime_config"], sort_keys=True),
                         json.dumps(clean["plan"]) if clean.get("plan") else None),
                    )
                    db.insert_event(conn, exp_id, "created", "experiment reserved")
                    if idempotency_key:
                        conn.execute(
                            "INSERT OR IGNORE INTO idempotency_keys "
                            "(key, experiment_id, created_at, request_hash) VALUES (?, ?, ?, ?)",
                            (idempotency_key, exp_id, now, request_hash),
                        )
            except Exception as e:
                if "idx_experiments_one_active" in str(e).lower() or "unique" in str(e).lower():
                    raise ConflictError("another experiment is already active") from None
                raise

            run = ActiveRun(experiment_id=exp_id, phase="STARTING", duration_seconds=clean["duration_seconds"], import_id=clean.get("import_id"))
            self._active = run
            run.task = asyncio.create_task(self._run_experiment(exp_id, clean))
            return self.get_experiment(exp_id)

    def _lookup_idempotency(self, key: str, request_hash: str) -> dict | None:
        with db.connect() as conn:
            row = conn.execute(
                "SELECT experiment_id, request_hash FROM idempotency_keys WHERE key=?", (key,)
            ).fetchone()
            if not row:
                return None
            if row["request_hash"] and row["request_hash"] != request_hash:
                raise ConflictError("idempotency key reused with a different experiment configuration")
            return self.get_experiment(row["experiment_id"])

    async def stop_experiment(self, experiment_id: str) -> dict:
        async with self._lock:
            exp = self.get_experiment(experiment_id)
            if not exp:
                raise NotFoundError("experiment not found")
            if exp["status"] not in ("pending", "running"):
                return exp
            if self._active and self._active.experiment_id == experiment_id:
                self._active.stop_requested = True
                with db.connect() as conn:
                    db.insert_event(conn, experiment_id, "stop_requested", "manual stop requested")
        # best effort clear gateway fault
        try:
            resp = await gateway_client.inspect_fault()
            if resp.status_code == 200:
                fault = resp.json().get("active_fault")
                if fault and fault.get("experiment_id") == experiment_id:
                    await gateway_client.clear_fault(experiment_id)
        except Exception:
            pass
        return self.get_experiment(experiment_id)

    def get_experiment(self, experiment_id: str) -> dict | None:
        exp = db.get_experiment(experiment_id)
        if not exp:
            return None
        exp["events"] = db.get_events(experiment_id)
        if exp.get("import_id"):
            imported = imports.get_import(exp["import_id"])
            if imported:
                exp["source_type"] = imported["source_type"]
                exp["revision"] = imported["revision"]
                exp["revision_kind"] = imported["revision_kind"]
                exp["imported_at"] = imported["created_at"]
        report = self._compute_report_safe(experiment_id)
        exp["report"] = report
        # V2: an evidence card once a run with an approved plan has finished.
        if exp.get("plan") and exp["status"] in ("completed", "stopped", "failed"):
            exp["evidence"] = advisor.evidence_card(report, exp["plan"])
        if self._active and self._active.experiment_id == experiment_id:
            exp["phase"] = self._active.phase
            exp["duration_seconds"] = self._active.duration_seconds
        return exp

    def _compute_report_safe(self, experiment_id: str) -> dict | None:
        try:
            obs = db.get_observations(experiment_id)
            if not obs:
                return None
            return compute_report(obs)
        except Exception:
            return None

    def list_experiments(self, limit: int = 50, offset: int = 0, github_login: str | None = None) -> list[dict]:
        experiments = db.list_experiments(limit=limit, offset=offset, github_login=github_login)
        for experiment in experiments:
            if not experiment.get("import_id"):
                continue
            imported = imports.get_import(experiment["import_id"])
            if imported:
                experiment.update({
                    "source_type": imported["source_type"],
                    "revision": imported["revision"],
                    "revision_kind": imported["revision_kind"],
                    "imported_at": imported["created_at"],
                })
        return experiments

    def get_observations(self, experiment_id: str, phase: str | None = None) -> list[dict]:
        return db.get_observations(experiment_id, phase=phase)

    def get_live_metrics(self) -> dict:
        # recent observations from active experiment, or empty
        if not self._active:
            return {"active_experiment_id": None, "phase": None, "recent": []}
        obs = db.get_observations(self._active.experiment_id)
        recent = obs[-50:]
        return {"active_experiment_id": self._active.experiment_id, "phase": self._active.phase, "recent": recent}

    async def _run_experiment(self, experiment_id: str, clean: dict) -> None:
        run = self._active
        cleanup_ok = True
        try:
            cleanup_ok = await self._run_experiment_inner(experiment_id, clean, run)
        except asyncio.CancelledError:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "failed", "experiment task cancelled", cleanup_ok=cleanup_ok)
        except Exception as e:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "failed", f"internal error: {type(e).__name__}", cleanup_ok=cleanup_ok)
        finally:
            if clean.get("import_id"):
                try:
                    await runner_client.stop()
                except httpx.HTTPError:
                    pass
            if cleanup_ok:
                async with self._lock:
                    if self._active and self._active.experiment_id == experiment_id:
                        self._active = None
            else:
                # Keep slot held in-process; startup recovery handles after restart.
                if run:
                    run.phase = "CLEANUP_PENDING"

    async def _run_experiment_inner(self, experiment_id: str, clean: dict, run: ActiveRun) -> bool:
        # IMPORTED APP (V2): boot the pinned commit in the runner and probe it instead of the sample checkout.
        if clean.get("import_id"):
            self._event(experiment_id, "app_starting", f"starting {clean['project']} @ {clean['commit_sha'][:7]} in the runner")
            try:
                started = await runner_client.start(clean["import_id"])
            except httpx.HTTPError:
                await self._finalize(experiment_id, "failed", "runner is unreachable", cleanup_ok=True)
                return True
            if started.status_code != 200:
                detail = started.json().get("detail") if started.headers.get("content-type", "").startswith("application/json") else None
                reason = detail.get("reason") if isinstance(detail, dict) else detail
                await self._finalize(experiment_id, "failed", f"imported app did not start: {reason or started.status_code}", cleanup_ok=True)
                return True
            self._event(experiment_id, "app_started", "imported app answered GET /health")
            run.probe_url = f"{runner_client.APP_URL}/api/v1/transactions"
            if run.stop_requested:
                await self._finalize(experiment_id, "stopped", "stopped while starting the app", cleanup_ok=True)
                return True

        # BASELINE
        run.phase = "BASELINE"
        self._set_status(experiment_id, "running", started=True)
        baseline_duration = IMPORTED_BASELINE_DURATION_S if clean.get("import_id") else 20
        self._event(experiment_id, "baseline_started", f"collecting {baseline_duration}s baseline")
        baseline_ok = await self._collect_phase(experiment_id, "before", baseline_duration, run)
        if run.stop_requested:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "stopped", "stopped during baseline", cleanup_ok=cleanup_ok)
            return cleanup_ok
        if not baseline_ok:
            await self._finalize(experiment_id, "failed", "insufficient or unhealthy baseline", cleanup_ok=True)
            return True

        # ACTIVATE FAULT
        if run.stop_requested:
            await self._finalize(experiment_id, "stopped", "stopped before fault activation", cleanup_ok=True)
            return True
        run.phase = "RUNNING"
        self._event(experiment_id, "fault_activation_requested", "applying gateway fault")
        apply_payload = {
            "experiment_id": experiment_id,
            "target": clean["target_service"],
            "fault_type": clean["fault_type"],
            "params": clean["fault_params"],
            "duration_seconds": clean["duration_seconds"],
        }
        if run.stop_requested:
            await self._finalize(experiment_id, "stopped", "stopped before fault activation", cleanup_ok=True)
            return True
        applied = await self._apply_fault_safe(experiment_id, apply_payload, run)
        if run.stop_requested:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "stopped", "stopped during fault activation", cleanup_ok=cleanup_ok)
            return cleanup_ok
        if not applied:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "failed", "fault activation failed", cleanup_ok=cleanup_ok)
            return cleanup_ok

        run.gateway_fault_expires_at = time.monotonic() + clean["duration_seconds"]

        self._event(experiment_id, "fault_activated", "fault active")
        await self._collect_phase(experiment_id, "during", clean["duration_seconds"], run)
        if run.gateway_lost:
            cleanup_ok = await self._cleanup_gateway(experiment_id)
            await self._finalize(experiment_id, "failed", "gateway restart/fault loss during experiment", cleanup_ok=cleanup_ok)
            return cleanup_ok

        # CLEAR / CONFIRM EXPIRY
        run.phase = "RECOVERING"
        self._event(experiment_id, "recovery_started", "clearing/confirming fault expiry")
        cleanup_ok = await self._cleanup_gateway(experiment_id)
        if not cleanup_ok:
            await self._finalize(experiment_id, "failed", "gateway cleanup uncertain", cleanup_ok=False)
            return False

        if run.stop_requested:
            await self._finalize(experiment_id, "stopped", "stopped during recovery", cleanup_ok=True)
            return True

        recovered = await self._observe_recovery(experiment_id, 20, run)
        outcome = "stopped" if run.stop_requested else "completed"
        msg = "recovery observed" if recovered else "recovery not observed"
        if run.stop_requested:
            msg = "stopped during recovery"
        self._event(experiment_id, "finished", msg)
        await self._finalize(experiment_id, outcome, msg, cleanup_ok=True)
        return True

    async def _collect_phase(self, experiment_id: str, phase: str, duration_s: int, run: ActiveRun) -> bool:
        deadline = time.monotonic() + duration_s
        ok_count = 0
        err_count = 0
        total = 0
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
            while time.monotonic() < deadline:
                if run.stop_requested or run.gateway_lost:
                    break
                probe_started = time.monotonic()
                rec = await self._probe_checkout(client, experiment_id, phase)
                total += 1
                if rec["outcome"] == 1.0:
                    ok_count += 1
                else:
                    err_count += 1
                if phase == "during" and total % 5 == 0:
                    try:
                        insp = await gateway_client.inspect_fault()
                        if insp.status_code == 200:
                            fault = insp.json().get("active_fault")
                            if not fault or fault.get("experiment_id") != experiment_id:
                                expiry = run.gateway_fault_expires_at
                                expected_expiry = expiry is not None and time.monotonic() >= expiry - 1.0
                                if fault or not expected_expiry:
                                    run.gateway_lost = True
                                    self._event(experiment_id, "gateway_fault_missing", "active fault missing before its expected lease expiry")
                                    break
                                self._event(experiment_id, "fault_expiry_observed", "gateway-owned fault lease expired near the end of the run window")
                    except Exception:
                        pass
                await asyncio.sleep(max(0.0, 1.0 - (time.monotonic() - probe_started)))
        if phase == "before":
            return ok_count >= 15 and err_count == 0
        return True

    async def _probe_checkout(self, client: httpx.AsyncClient, experiment_id: str, phase: str) -> dict:
        txn_id = f"txn-{experiment_id}-{uuid.uuid4().hex[:8]}"
        start = time.perf_counter()
        recorded_at = utc_now()
        outcome = 0.0
        http_status = 0
        timeout_seen = False
        payment_ms = None
        inventory_ms = None
        try:
            resp = await client.post(
                self._active.probe_url if self._active else CHECKOUT_PROBE_URL,
                json={"transaction_id": txn_id},
                timeout=10.0,
            )
            http_status = resp.status_code
            latency_ms = (time.perf_counter() - start) * 1000
            body = {}
            try:
                body = resp.json()
            except Exception:
                body = {}
            app_status = body.get("status")
            deps = body.get("dependencies", {}) if isinstance(body, dict) else {}
            p = deps.get("payment", {}) if isinstance(deps, dict) else {}
            i = deps.get("inventory", {}) if isinstance(deps, dict) else {}
            if isinstance(p, dict) and p.get("duration_ms") is not None:
                payment_ms = float(p["duration_ms"])
            if isinstance(i, dict) and i.get("duration_ms") is not None:
                inventory_ms = float(i["duration_ms"])
            # HTTP 200 with status=failed counts as application failure
            outcome = 1.0 if (http_status == 200 and app_status == "completed") else 0.0
            if str(p.get("status")) == "timeout" or str(i.get("status")) == "timeout":
                timeout_seen = True
        except httpx.TimeoutException:
            latency_ms = (time.perf_counter() - start) * 1000
            http_status = 504
            outcome = 0.0
            timeout_seen = True
        except Exception:
            latency_ms = (time.perf_counter() - start) * 1000
            http_status = 0
            outcome = 0.0

        resources = {}
        run = self._active
        if run and run.experiment_id == experiment_id and run.import_id:
            sample = await runner_client.telemetry(run.import_id)
            if sample is not None:
                resources = runner_client.telemetry_values(run.previous_telemetry, sample)
                run.previous_telemetry = sample
        with db.connect() as conn:
            for metric, value in resources.items():
                db.insert_observation(conn, experiment_id, phase, "runner", metric, value, utc_now())
            db.insert_observation(conn, experiment_id, phase, "checkout", "checkout_latency_ms", latency_ms, recorded_at)
            db.insert_observation(conn, experiment_id, phase, "checkout", "checkout_outcome", outcome, recorded_at)
            db.insert_observation(conn, experiment_id, phase, "checkout", "checkout_http_status", float(http_status), recorded_at)
            if timeout_seen:
                db.insert_observation(conn, experiment_id, phase, "checkout", "checkout_timeout", 1.0, recorded_at)
            if payment_ms is not None:
                db.insert_observation(conn, experiment_id, phase, "payment", "dependency_latency_ms", payment_ms, recorded_at)
            if inventory_ms is not None:
                db.insert_observation(conn, experiment_id, phase, "inventory", "dependency_latency_ms", inventory_ms, recorded_at)
        return {"outcome": outcome, "latency_ms": latency_ms}

    async def _apply_fault_safe(self, experiment_id: str, payload: dict, run: ActiveRun) -> bool:
        if run.stop_requested:
            return False
        try:
            resp = await gateway_client.apply_fault(payload)
            if resp.status_code == 201:
                body = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
                fault_id = body.get("experiment_id", experiment_id)
                with db.connect() as conn:
                    conn.execute("UPDATE experiments SET gateway_fault_id=? WHERE id=?", (fault_id, experiment_id))
                self._event(experiment_id, "fault_apply_ack", f"gateway status {resp.status_code}")
                return True
            self._event(experiment_id, "fault_apply_uncertain", f"gateway status {resp.status_code}")
        except Exception as e:
            self._event(experiment_id, "fault_apply_uncertain", type(e).__name__)
        # inspect authoritative gateway state
        for _ in range(3):
            if run.stop_requested:
                return False
            try:
                insp = await gateway_client.inspect_fault()
                if insp.status_code == 200:
                    fault = insp.json().get("active_fault")
                    if fault and fault.get("experiment_id") == experiment_id:
                        return True
                    if not fault:
                        # no fault active; do not blindly retry apply to avoid extension
                        return False
            except Exception:
                pass
            await asyncio.sleep(0.5)
        return False

    async def _cleanup_gateway(self, experiment_id: str) -> bool:
        """Return True when no fault for this experiment remains (cleared/expired/absent)."""
        for _ in range(3):
            try:
                resp = await gateway_client.inspect_fault()
                if resp.status_code != 200:
                    await asyncio.sleep(0.5)
                    continue
                fault = resp.json().get("active_fault")
                if not fault:
                    return True
                if fault.get("experiment_id") != experiment_id:
                    return True
                clr = await gateway_client.clear_fault(experiment_id)
                if clr.status_code in (200, 404, 409):
                    # verify
                    insp = await gateway_client.inspect_fault()
                    if insp.status_code == 200 and not insp.json().get("active_fault"):
                        self._event(experiment_id, "fault_cleared", "fault cleared")
                        return True
                    if insp.status_code == 200:
                        fault2 = insp.json().get("active_fault")
                        if not fault2 or fault2.get("experiment_id") != experiment_id:
                            return True
            except Exception as e:
                self._event(experiment_id, "fault_cleanup_warning", type(e).__name__)
            await asyncio.sleep(0.5)
        # uncertain - inspect once more
        try:
            insp = await gateway_client.inspect_fault()
            if insp.status_code == 200:
                fault = insp.json().get("active_fault")
                if not fault or fault.get("experiment_id") != experiment_id:
                    return True
        except Exception:
            pass
        self._event(experiment_id, "cleanup_uncertain", "gateway fault state uncertain; slot held")
        return False

    async def _observe_recovery(self, experiment_id: str, duration_s: int, run: ActiveRun) -> bool:
        obs = db.get_observations(experiment_id)
        report = compute_report(obs)
        b_p95 = (report.get("before") or {}).get("p95_latency_ms")
        if b_p95 is None:
            # fallback: observe 3 successes
            threshold = float("inf")
        else:
            threshold = max(2 * b_p95, b_p95 + 100)
        streak = 0
        deadline = time.monotonic() + duration_s
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
            while time.monotonic() < deadline:
                if run.stop_requested:
                    return False
                rec = await self._probe_checkout(client, experiment_id, "after")
                if rec["outcome"] == 1.0 and rec["latency_ms"] <= threshold:
                    streak += 1
                    if streak >= 3:
                        return True
                else:
                    streak = 0
                await asyncio.sleep(1.0)
        return False

    def _set_status(self, experiment_id: str, status: str, started: bool = False) -> None:
        with db.connect() as conn:
            if started:
                conn.execute("UPDATE experiments SET status=?, started_at=COALESCE(started_at,?) WHERE id=?",
                             (status, utc_now(), experiment_id))
            else:
                conn.execute("UPDATE experiments SET status=? WHERE id=?", (status, experiment_id))

    async def _finalize(self, experiment_id: str, status: str, message: str, cleanup_ok: bool = True) -> None:
        # Stop an imported app before the run is reported as finished, so "completed" means it's gone.
        if self._active and self._active.experiment_id == experiment_id and self._active.probe_url != CHECKOUT_PROBE_URL:
            try:
                await runner_client.stop()
            except httpx.HTTPError:
                pass
        with db.connect() as conn:
            if cleanup_ok:
                conn.execute("UPDATE experiments SET status=?, ended_at=? WHERE id=?", (status, utc_now(), experiment_id))
                db.insert_event(conn, experiment_id, status, message)
            else:
                # Hold DB slot (pending/running unique index) until cleanup is certain.
                conn.execute(
                    "UPDATE experiments SET status='running', ended_at=? WHERE id=?",
                    (utc_now(), experiment_id),
                )
                db.insert_event(conn, experiment_id, "cleanup_uncertain", message)

    def _event(self, experiment_id: str, event_type: str, message: str | None = None) -> None:
        with db.connect() as conn:
            db.insert_event(conn, experiment_id, event_type, message)


class ConflictError(Exception):
    pass


class NotFoundError(Exception):
    pass
