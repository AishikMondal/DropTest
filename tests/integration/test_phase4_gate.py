"""Phase 4 gate: database integrity, idempotency and activation-race checks."""

import os
import sqlite3
import sys
import time
import uuid

import httpx
import pytest

sys.path.insert(0, "/app")

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
GATEWAY = os.getenv("TEST_GATEWAY_URL", "http://gateway:8080")
OP = os.environ["OPERATOR_TOKEN"]
GW = os.environ["GATEWAY_CONTROL_TOKEN"]
AUTH = {"X-Operator-Token": OP}
GWAUTH = {"X-Gateway-Control-Token": GW}

LEGACY_SCHEMA = """
CREATE TABLE experiments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    target_service TEXT NOT NULL,
    fault_type TEXT NOT NULL,
    fault_params TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    gateway_fault_id TEXT
);
CREATE UNIQUE INDEX idx_experiments_one_active
    ON experiments(status) WHERE status IN ('pending', 'running');
CREATE TABLE observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id TEXT NOT NULL,
    phase TEXT NOT NULL,
    service TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    value REAL NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE TABLE experiment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    message TEXT,
    occurred_at TEXT NOT NULL
);
"""


def insert_exp(conn, exp_id, status, created_at, name=None):
    conn.execute(
        "INSERT INTO experiments (id,name,target_service,fault_type,fault_params,status,created_at) "
        "VALUES (?,?,?,?,?,?,?)",
        (exp_id, name or exp_id, "payment", "UNAVAILABLE", "{}", status, created_at),
    )


def test_legacy_index_allowed_one_pending_and_one_running(tmp_path, monkeypatch):
    import db

    path = tmp_path / "legacy.db"
    conn = sqlite3.connect(path)
    conn.executescript(LEGACY_SCHEMA)
    insert_exp(conn, "exp_pending", "pending", "2026-01-01T00:00:00Z")
    insert_exp(conn, "exp_running", "running", "2026-01-01T00:00:01Z")
    conn.commit()
    conn.close()

    monkeypatch.setattr(db, "DB_PATH", path)
    db.init_db()

    with db.connect() as conn:
        index_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_experiments_one_active'"
        ).fetchone()["sql"]
        assert "(1)" in index_sql
        active = conn.execute(
            "SELECT id FROM experiments WHERE status IN ('pending','running')"
        ).fetchall()
        assert len(active) == 1
        # The newest active row is retained; the other is failed with an event, not deleted.
        assert active[0]["id"] == "exp_running"
        failed = conn.execute("SELECT status FROM experiments WHERE id='exp_pending'").fetchone()
        assert failed["status"] == "failed"
        event = conn.execute(
            "SELECT event_type FROM experiment_events WHERE experiment_id='exp_pending'"
        ).fetchone()
        assert event["event_type"] == "failed"


def test_new_database_rejects_second_active_row(tmp_path, monkeypatch):
    import db

    monkeypatch.setattr(db, "DB_PATH", tmp_path / "new.db")
    db.init_db()
    with db.transaction() as conn:
        insert_exp(conn, "exp_pending", "pending", "2026-01-01T00:00:00Z")
    with pytest.raises(sqlite3.IntegrityError):
        with db.transaction() as conn:
            insert_exp(conn, "exp_running", "running", "2026-01-01T00:00:01Z")
    # Completed rows do not consume the active slot.
    with db.transaction() as conn:
        insert_exp(conn, "exp_done", "completed", "2026-01-01T00:00:02Z")
        insert_exp(conn, "exp_done2", "completed", "2026-01-01T00:00:03Z")


def test_existing_observations_and_events_survive_migration(tmp_path, monkeypatch):
    import db

    path = tmp_path / "history.db"
    monkeypatch.setattr(db, "DB_PATH", path)
    db.init_db()
    with db.transaction() as conn:
        insert_exp(conn, "exp_old", "completed", "2026-01-01T00:00:00Z")
        db.insert_event(conn, "exp_old", "finished", "recovery observed")
        db.insert_observation(conn, "exp_old", "before", "checkout", "checkout_latency_ms", 42.0)
    # Re-run initialization to simulate a later startup on an existing database.
    db.init_db()
    assert db.get_experiment("exp_old")["status"] == "completed"
    assert len(db.get_events("exp_old")) == 1
    assert len(db.get_observations("exp_old")) == 1


def post(path, json=None, headers=None, timeout=20):
    return httpx.post(f"{BACKEND}{path}", json=json, headers=headers, timeout=timeout)


def get(path, headers=None, timeout=15):
    return httpx.get(f"{BACKEND}{path}", headers=headers, timeout=timeout)


def clear_gateway_fault():
    r = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10)
    if r.status_code == 200 and r.json().get("active_fault"):
        eid = r.json()["active_fault"]["experiment_id"]
        httpx.delete(f"{GATEWAY}/internal/faults/{eid}", headers=GWAUTH, timeout=10)


def wait_terminal(exp_id, timeout_s=120):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        r = get(f"/api/v1/experiments/{exp_id}", headers=AUTH)
        if r.status_code == 200:
            last = r.json()
            if last["status"] in ("completed", "stopped", "failed"):
                return last
        time.sleep(1)
    return last


@pytest.fixture(autouse=True)
def cleanup():
    clear_gateway_fault()
    yield
    clear_gateway_fault()


def create_payload(fault_type="UNAVAILABLE", params=None, duration=10):
    return {
        "name": f"gate-{uuid.uuid4().hex[:6]}",
        "target_service": "payment",
        "fault_type": fault_type,
        "params": params or {},
        "duration_seconds": duration,
    }


def test_same_idempotency_key_different_config_rejected():
    key = f"gate-idem-{uuid.uuid4().hex}"
    payload = create_payload()
    headers = dict(AUTH, **{"Idempotency-Key": key})
    first = post("/api/v1/experiments", payload, headers)
    assert first.status_code == 201, first.text
    exp_id = first.json()["id"]

    changed = create_payload(fault_type="LATENCY", params={"latency_ms": 500})
    second = post("/api/v1/experiments", changed, headers)
    assert second.status_code == 409, second.text

    replay = post("/api/v1/experiments", payload, headers)
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == exp_id

    post(f"/api/v1/experiments/{exp_id}/stop", headers=AUTH)
    final = wait_terminal(exp_id, timeout_s=90)
    assert final["status"] in ("stopped", "completed", "failed")


def test_stop_during_in_flight_activation_leaves_no_fault():
    created = post("/api/v1/experiments", create_payload(duration=10), AUTH)
    assert created.status_code == 201, created.text
    exp_id = created.json()["id"]

    stopped = False
    deadline = time.time() + 40
    while time.time() < deadline:
        detail = get(f"/api/v1/experiments/{exp_id}", headers=AUTH)
        if detail.status_code == 200 and detail.json().get("phase") == "RUNNING":
            stop = post(f"/api/v1/experiments/{exp_id}/stop", headers=AUTH)
            assert stop.status_code == 200
            stopped = True
            break
        time.sleep(0.1)
    assert stopped, "never observed the RUNNING phase"

    final = wait_terminal(exp_id, timeout_s=90)
    assert final["status"] in ("stopped", "completed", "failed")
    for _ in range(10):
        body = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json()
        if body.get("active_fault") is None:
            break
        time.sleep(1)
    assert httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json().get("active_fault") is None
