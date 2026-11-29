"""SQLite persistence for experiments, observations and events."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path(os.getenv("DATABASE_PATH", "/data/chaospilot.db"))


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def init_db() -> None:
    with connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS experiments (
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
            CREATE INDEX IF NOT EXISTS idx_experiments_created_at
                ON experiments(created_at DESC);

            CREATE TABLE IF NOT EXISTS observations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                experiment_id TEXT NOT NULL,
                phase TEXT NOT NULL,
                service TEXT NOT NULL,
                metric_name TEXT NOT NULL,
                value REAL NOT NULL,
                recorded_at TEXT NOT NULL,
                FOREIGN KEY (experiment_id) REFERENCES experiments(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_observations_experiment_phase_time
                ON observations(experiment_id, phase, recorded_at);

            CREATE TABLE IF NOT EXISTS experiment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                experiment_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                message TEXT,
                occurred_at TEXT NOT NULL,
                FOREIGN KEY (experiment_id) REFERENCES experiments(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_events_experiment_time
                ON experiment_events(experiment_id, occurred_at);

            CREATE TABLE IF NOT EXISTS idempotency_keys (
                key TEXT PRIMARY KEY,
                experiment_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            -- V2: GitHub sign-in. Only hashes of the state and session values are stored.
            CREATE TABLE IF NOT EXISTS oauth_states (
                state_hash TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS user_sessions (
                session_hash TEXT PRIMARY KEY,
                github_user_id INTEGER NOT NULL,
                github_login TEXT NOT NULL,
                github_name TEXT,
                avatar_url TEXT,
                access_token TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_user_sessions_expires
                ON user_sessions(expires_at);

            -- V2: imported commits. Source lives in the imports volume, not here.
            CREATE TABLE IF NOT EXISTS imports (
                id TEXT PRIMARY KEY,
                project TEXT NOT NULL,
                owner TEXT NOT NULL,
                repo TEXT NOT NULL,
                sha TEXT NOT NULL,
                status TEXT NOT NULL,
                reason TEXT,
                file_count INTEGER NOT NULL DEFAULT 0,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                github_login TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_imports_commit
                ON imports(lower(owner), lower(repo), sha);

            -- V2: a user's one-time consent to run a repository they can push to. Lowercase owner/repo.
            CREATE TABLE IF NOT EXISTS repo_consents (
                github_user_id INTEGER NOT NULL,
                owner TEXT NOT NULL,
                repo TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (github_user_id, owner, repo)
            );

            CREATE TABLE IF NOT EXISTS comparison_reports (
                id TEXT PRIMARY KEY,
                baseline_experiment_id TEXT NOT NULL,
                candidate_experiment_id TEXT NOT NULL,
                project TEXT NOT NULL,
                fingerprint TEXT NOT NULL,
                result_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (baseline_experiment_id) REFERENCES experiments(id),
                FOREIGN KEY (candidate_experiment_id) REFERENCES experiments(id)
            );
            """
        )
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(idempotency_keys)")}
        if "request_hash" not in columns:
            conn.execute("ALTER TABLE idempotency_keys ADD COLUMN request_hash TEXT")
        experiment_columns = {row["name"] for row in conn.execute("PRAGMA table_info(experiments)")}
        for column in ("import_id", "project", "commit_sha", "github_login", "plan"):
            if column not in experiment_columns:
                conn.execute(f"ALTER TABLE experiments ADD COLUMN {column} TEXT")
        experiment_columns = {row["name"] for row in conn.execute("PRAGMA table_info(experiments)")}
        for column, sql_type in (
            ("duration_seconds", "INTEGER"),
            ("workload_id", "TEXT"),
            ("assertion_id", "TEXT"),
            ("runtime_config", "TEXT"),
        ):
            if column not in experiment_columns:
                conn.execute(f"ALTER TABLE experiments ADD COLUMN {column} {sql_type}")
        ensure_single_active_index(conn)


def ensure_single_active_index(conn: sqlite3.Connection) -> None:
    """Migrate the Phase 3 index (unique per status) to one unique active row overall."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_experiments_one_active'"
    ).fetchone()
    if row and "ON experiments(status)" in (row["sql"] or ""):
        conn.execute("DROP INDEX idx_experiments_one_active")
    # Existing databases may already contain one pending and one running row.
    rows = conn.execute(
        "SELECT id FROM experiments WHERE status IN ('pending','running') "
        "ORDER BY created_at DESC, rowid DESC"
    ).fetchall()
    for stale in rows[1:]:
        conn.execute(
            "UPDATE experiments SET status='failed', ended_at=? WHERE id=?",
            (utc_now(), stale["id"]),
        )
        insert_event(conn, stale["id"], "failed", "duplicate active experiment reconciled during schema upgrade")
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_experiments_one_active "
        "ON experiments((1)) WHERE status IN ('pending','running')"
    )


@contextmanager
def transaction():
    conn = connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def row_to_dict(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    d = dict(row)
    if "fault_params" in d and isinstance(d["fault_params"], str):
        d["fault_params"] = json.loads(d["fault_params"])
    if "runtime_config" in d and isinstance(d["runtime_config"], str):
        d["runtime_config"] = json.loads(d["runtime_config"])
    if isinstance(d.get("plan"), str):
        d["plan"] = json.loads(d["plan"])
    return d


def insert_event(conn: sqlite3.Connection, experiment_id: str, event_type: str, message: str | None = None) -> None:
    conn.execute(
        "INSERT INTO experiment_events (experiment_id, event_type, message, occurred_at) VALUES (?, ?, ?, ?)",
        (experiment_id, event_type, message, utc_now()),
    )


def insert_observation(conn: sqlite3.Connection, experiment_id: str, phase: str, service: str,
                       metric_name: str, value: float, recorded_at: str | None = None) -> None:
    conn.execute(
        """INSERT INTO observations (experiment_id, phase, service, metric_name, value, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (experiment_id, phase, service, metric_name, float(value), recorded_at or utc_now()),
    )


def get_experiment(experiment_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM experiments WHERE id = ?", (experiment_id,)).fetchone()
        return row_to_dict(row)


def list_experiments(limit: int = 50, offset: int = 0, github_login: str | None = None) -> list[dict]:
    with connect() as conn:
        if github_login is None:
            rows = conn.execute(
                "SELECT * FROM experiments ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM experiments WHERE github_login = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?",
                (github_login, limit, offset),
            ).fetchall()
        return [row_to_dict(r) for r in rows]


def get_events(experiment_id: str) -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM experiment_events WHERE experiment_id = ? ORDER BY occurred_at ASC, id ASC",
            (experiment_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def get_observations(experiment_id: str, phase: str | None = None) -> list[dict]:
    with connect() as conn:
        if phase:
            rows = conn.execute(
                """SELECT * FROM observations WHERE experiment_id = ? AND phase = ?
                   ORDER BY recorded_at ASC, id ASC""",
                (experiment_id, phase),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM observations WHERE experiment_id = ? ORDER BY recorded_at ASC, id ASC",
                (experiment_id,),
            ).fetchall()
        return [dict(r) for r in rows]
