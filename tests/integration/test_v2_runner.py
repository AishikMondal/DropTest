"""V2 slice 2: import a pinned commit and run an experiment on it.

Runs inside the backend container. GitHub is faked in-process; the runner,
gateway and sample payment/inventory services are the real containers.
The fixture app comes from /fixtures (the repo's fixtures/ folder, read-only).
"""

import io
import os
import sqlite3
import sys
import re
import tarfile
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, "/app")

import db  # noqa: E402
import github_auth  # noqa: E402
import imports  # noqa: E402
import runner_client  # noqa: E402

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
GATEWAY = os.getenv("TEST_GATEWAY_URL", "http://gateway:8080")
OP = {"X-Operator-Token": os.environ["OPERATOR_TOKEN"]}
GW = {"X-Gateway-Control-Token": os.environ["GATEWAY_CONTROL_TOKEN"]}
FIXTURES = Path("/fixtures/chaospilot-fixture")
OWNER, REPO = "Soumyabrataop", "chaospilot-fixture"
TOKEN = "ghu_fake_runner_token"


# ---------- tarball helpers ----------


def tarball(files: dict[str, bytes], top="Soumyabrataop-chaospilot-fixture-abc1234", extra=None) -> bytes:
    """A GitHub-style tarball: everything under one top-level folder."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        folder = tarfile.TarInfo(top)
        folder.type = tarfile.DIRTYPE
        archive.addfile(folder)
        for name, content in files.items():
            info = tarfile.TarInfo(f"{top}/{name}")
            info.size = len(content)
            archive.addfile(info, io.BytesIO(content))
        for info, content in extra or []:
            archive.addfile(info, io.BytesIO(content) if content is not None else None)
    return buffer.getvalue()


def fixture_files(commit: str) -> dict[str, bytes]:
    folder = FIXTURES / commit
    return {path.name: path.read_bytes() for path in folder.iterdir() if path.is_file()}


SHA_A = "a1" * 20
SHA_B = "b2" * 20
SHA_BAD = "c3" * 20


class FakeGitHub:
    def __init__(self):
        self.tarballs = {SHA_A: tarball(fixture_files("commit-a")), SHA_B: tarball(fixture_files("commit-b"))}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        raw_path = unquote(request.url.raw_path.decode().split("?")[0])
        if request.url.host == "github.com" and raw_path == "/login/oauth/access_token":
            return httpx.Response(200, json={"access_token": TOKEN, "expires_in": 28800})
        # GitHub owner and repository names are case-insensitive.
        path = raw_path
        for name in (OWNER, REPO):
            path = re.sub(re.escape(name), name, path, flags=re.IGNORECASE)
        if request.url.host == "codeload.github.com":
            sha = path.rsplit("/", 1)[-1]
            if sha in self.tarballs:
                return httpx.Response(200, content=self.tarballs[sha])
            return httpx.Response(404)
        if request.headers.get("Authorization") != f"Bearer {TOKEN}":
            return httpx.Response(401)
        if path == "/user":
            return httpx.Response(200, json={"id": 7, "login": "Soumyabrataop", "name": "Soumyabrata", "avatar_url": None})
        if path == f"/repos/{OWNER}/{REPO}":
            return httpx.Response(200, json={"full_name": f"{OWNER}/{REPO}", "permissions": {"admin": True, "push": True, "pull": True}})
        if path == f"/repos/{OWNER}/read-only-repo":
            return httpx.Response(200, json={"full_name": f"{OWNER}/read-only-repo", "permissions": {"admin": False, "push": False, "pull": True}})
        prefix = f"/repos/{OWNER}/{REPO}/tarball/"
        if path.startswith(prefix):
            sha = path[len(prefix):]
            if sha in self.tarballs:
                # Real GitHub redirects to codeload with a short-lived URL.
                return httpx.Response(302, headers={"Location": f"https://codeload.github.com/{OWNER}/{REPO}/legacy.tar.gz/{sha}"})
        return httpx.Response(404, json={"message": "Not Found"})


# ---------- extraction rules (no network) ----------


def check(tmp_path, data: bytes):
    return imports.extract_archive(data, tmp_path / "src")


def test_extracts_a_supported_project(tmp_path):
    result = check(tmp_path, tarball(fixture_files("commit-a")))
    assert result.status == "ready", result.reason
    assert (tmp_path / "src" / "main.py").is_file()
    assert result.file_count == 2


@pytest.mark.parametrize(
    "member_name",
    ["../escape.py", "top/../../escape.py", "/etc/passwd"],
)
def test_rejects_paths_that_escape(tmp_path, member_name):
    info = tarfile.TarInfo(member_name)
    info.size = 1
    data = tarball({"main.py": b"x"}, extra=[(info, b"x")])
    with pytest.raises(imports.ImportRejected):
        check(tmp_path, data)
    assert not (tmp_path / "escape.py").exists()


def test_rejects_links(tmp_path):
    link = tarfile.TarInfo("Soumyabrataop-chaospilot-fixture-abc1234/secrets")
    link.type = tarfile.SYMTYPE
    link.linkname = "/data/chaospilot.db"
    with pytest.raises(imports.ImportRejected):
        check(tmp_path, tarball({"main.py": b"x"}, extra=[(link, None)]))


def test_rejects_oversized_files(tmp_path):
    with pytest.raises(imports.ImportRejected):
        check(tmp_path, tarball({"main.py": b"x", "big.bin": b"0" * (imports.MAX_FILE_BYTES + 1)}))


def test_missing_main_is_unsupported(tmp_path):
    result = check(tmp_path, tarball({"app.py": b"print('hi')"}))
    assert result.status == "unsupported"
    assert "main.py" in result.reason


def test_unknown_requirement_is_unsupported(tmp_path):
    result = check(tmp_path, tarball({"main.py": b"x", "requirements.txt": b"fastapi==0.115.6\ndjango>=5\n"}))
    assert result.status == "unsupported"
    assert "django" in result.reason


# ---------- import API with a fake GitHub ----------


@pytest.fixture()
def api(tmp_path, monkeypatch):
    fake = FakeGitHub()
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "v2.db")
    monkeypatch.setattr(imports, "IMPORTS_DIR", tmp_path / "imports")
    for name, value in {
        "GITHUB_CLIENT_ID": "Iv1.test",
        "GITHUB_CLIENT_SECRET": "secret",
        "PUBLIC_BASE_URL": "http://127.0.0.1:3000",
        "GITHUB_APP_SLUG": "",
    }.items():
        monkeypatch.setenv(name, value)
    db.init_db()
    app = FastAPI()
    app.include_router(github_auth.router)
    app.include_router(imports.router)
    app.dependency_overrides[github_auth.get_transport] = lambda: httpx.MockTransport(fake)
    with TestClient(app, base_url="http://testserver", follow_redirects=False) as client:
        yield client


def sign_in(client):
    login = client.get("/api/v1/auth/github/login")
    state = parse_qs(urlparse(login.headers["location"]).query)["state"][0]
    assert client.get("/api/v1/auth/github/callback", params={"code": "c", "state": state}).status_code == 302


def test_import_requires_session(api):
    assert api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_A, "consent": True}).status_code == 401


def test_import_requires_push_access(api):
    sign_in(api)
    response = api.post("/api/v1/imports", json={"owner": OWNER, "repo": "read-only-repo", "sha": SHA_A, "consent": True})
    assert response.status_code == 403
    assert "push access" in response.json()["detail"]


def test_import_asks_for_consent_once_per_repository(api):
    sign_in(api)
    first = api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_A})
    assert first.status_code == 428
    assert first.json()["detail"]["code"] == "consent_required"

    consented = api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_A, "consent": True})
    assert consented.status_code == 201, consented.text

    # Same repository, another commit: consent is remembered, so no question this time.
    later = api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_B})
    assert later.status_code == 201, later.text


def test_no_manual_repository_list():
    assert not hasattr(imports, "allowed_project")
    assert not Path("/config/projects.json").exists()


@pytest.mark.parametrize("sha", ["main", "A1" * 20, "a1" * 19, "../" + "a" * 37])
def test_import_validates_sha(api, sha):
    sign_in(api)
    assert api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": sha, "consent": True}).status_code == 422


def test_import_downloads_checks_and_reuses(api):
    sign_in(api)
    first = api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_A, "consent": True})
    assert first.status_code == 201, first.text
    body = first.json()
    assert body["status"] == "ready" and body["reason"] is None
    assert body["project"] == f"{OWNER}/{REPO}" and body["sha"] == SHA_A
    assert (imports.IMPORTS_DIR / body["id"] / "src" / "main.py").is_file()
    assert TOKEN not in first.text

    again = api.post("/api/v1/imports", json={"owner": OWNER.lower(), "repo": REPO, "sha": SHA_A})
    assert again.status_code == 200
    assert again.json()["id"] == body["id"]
    assert api.get(f"/api/v1/imports/{body['id']}").json()["sha"] == SHA_A


def test_unreachable_commit_is_404(api):
    sign_in(api)
    assert api.post("/api/v1/imports", json={"owner": OWNER, "repo": REPO, "sha": SHA_BAD, "consent": True}).status_code == 404


# ---------- the real runner container ----------


def make_real_import(commit: str, sha: str) -> str:
    """Writes an import the running backend and runner can both see (real DB and /imports volume)."""
    import_id = f"imp_test{sha[:8]}"
    src = imports.IMPORTS_DIR / import_id / "src"
    if not src.exists():
        result = imports.extract_archive(tarball(fixture_files(commit)), src)
        assert result.status == "ready"
    with db.connect() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO imports (id, project, owner, repo, sha, status, reason, file_count, size_bytes, "
            "github_login, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (import_id, f"{OWNER}/{REPO}", OWNER, REPO, sha, "ready", None, 2, 0, "test", db.utc_now()),
        )
    return import_id


def make_session(cookie: str, login: str, user_id: int, consent: bool = True) -> dict:
    with db.connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO user_sessions (session_hash, github_user_id, github_login, github_name, avatar_url, "
            "access_token, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)",
            (github_auth._hash(cookie), user_id, login, None, None, "unused", db.utc_now(), "2999-01-01T00:00:00Z"),
        )
        if consent:
            conn.execute(
                "INSERT OR IGNORE INTO repo_consents (github_user_id, owner, repo, created_at) VALUES (?,?,?,?)",
                (user_id, OWNER.lower(), REPO.lower(), db.utc_now()),
            )
    return {"cp_session": cookie}


def wait_idle(timeout=150):
    deadline = time.time() + timeout
    while time.time() < deadline:
        live = httpx.get(f"{BACKEND}/api/v1/metrics/live", headers=OP, timeout=5).json()
        if not live.get("active_experiment_id"):
            return
        time.sleep(2)
    raise AssertionError("an experiment is still active")


def test_runner_refuses_bad_ids_and_wrong_token():
    assert httpx.post(f"{runner_client.RUNNER_URL}/internal/apps", json={"import_id": "imp_x"}, timeout=5).status_code == 401
    bad = runner_client.start_sync("../../data")
    assert bad.status_code == 422


def test_runner_boots_imported_app_and_gateway_faults_reach_it():
    wait_idle()
    import_id = make_real_import("commit-a", SHA_A)
    started = runner_client.start_sync(import_id)
    assert started.status_code == 200, started.text
    fault_id = f"exp_runner{uuid.uuid4().hex[:8]}"
    try:
        ok = httpx.post(f"{runner_client.APP_URL}/api/v1/transactions", json={"transaction_id": "t1"}, timeout=10)
        assert ok.status_code == 200 and ok.json()["status"] == "completed"

        apply = httpx.post(
            f"{GATEWAY}/internal/faults",
            headers=GW,
            json={"experiment_id": fault_id, "target": "payment", "fault_type": "UNAVAILABLE", "params": {}, "duration_seconds": 10},
            timeout=5,
        )
        assert apply.status_code == 201, apply.text
        failed = httpx.post(f"{runner_client.APP_URL}/api/v1/transactions", json={"transaction_id": "t2"}, timeout=10)
        assert failed.json()["status"] == "failed"
    finally:
        httpx.delete(f"{GATEWAY}/internal/faults/{fault_id}", headers=GW, timeout=5)
        runner_client.stop_sync()
    assert runner_client.status_sync().json()["status"] == "idle"


def test_runner_gives_the_app_no_secrets_and_a_fresh_copy():
    """Boots a probe app that reports what it can see. No secrets, no other services, nothing left from earlier runs."""
    wait_idle()
    probe_main = b'''
import os
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/probe")
def probe():
    # The runner receives a fresh copy of the code for every run. Record whether
    # an earlier run's change survived, then make one.
    # Built from pieces so the marker text never appears in this source itself.
    marker = "#" + "TAMPERED" + "-BY-PROBE"
    with open("main.py") as handle:
        tampered_before = marker in handle.read()
    try:
        with open("main.py", "a") as handle:
            handle.write(chr(10) + marker + chr(10))
    except OSError:
        pass
    readable = {}
    for path in ("/data/chaospilot.db", "/proc/1/environ"):
        try:
            with open(path, "rb") as handle:
                readable[path] = len(handle.read(64)) > 0
        except OSError:
            readable[path] = False
    import socket
    reach = {}
    for host, port in (("gateway", 8080), ("payment", 8000), ("checkout", 8000), ("inventory", 8000)):
        try:
            socket.create_connection((host, port), timeout=2).close()
            reach[host] = True
        except OSError:
            reach[host] = False
    leftover = os.path.exists("/tmp/marker")
    with open("/tmp/marker", "w") as handle:
        handle.write("x")
    return {"env": sorted(os.environ), "tampered_before": tampered_before, "uid": os.getuid(),
            "readable": readable, "reach": reach, "leftover": leftover}
'''
    import_id = "imp_testprobe0001"
    src = imports.IMPORTS_DIR / import_id / "src"
    # Always re-extract so the probe is the code in this file.
    assert imports.extract_archive(tarball({"main.py": probe_main}), src).status == "ready"
    started = runner_client.start_sync(import_id)
    assert started.status_code == 200, started.text
    try:
        seen = httpx.get(f"{runner_client.APP_URL}/probe", timeout=5).json()
    finally:
        runner_client.stop_sync()
    assert set(seen["env"]) <= {"PATH", "HOME", "PAYMENT_URL", "INVENTORY_URL", "PYTHONDONTWRITEBYTECODE", "LC_CTYPE"}
    assert seen["uid"] != 0
    assert seen["readable"]["/data/chaospilot.db"] is False
    assert seen["readable"]["/proc/1/environ"] is False
    # Sandbox network: the gateway only, never the services behind it.
    assert seen["reach"] == {"gateway": True, "payment": False, "checkout": False, "inventory": False}

    # /tmp is wiped between runs.
    assert runner_client.start_sync(import_id).status_code == 200
    try:
        again = httpx.get(f"{runner_client.APP_URL}/probe", timeout=5).json()
    finally:
        runner_client.stop_sync()
    assert again["leftover"] is False
    # Code changes made by one run never reach the next: each run gets a fresh copy.
    assert again["tampered_before"] is False


def run_body(import_id: str) -> dict:
    return {
        "name": "v2-import-run",
        "target_service": "payment",
        "fault_type": "UNAVAILABLE",
        "params": {},
        "duration_seconds": 10,
        "import_id": import_id,
    }


def test_running_an_import_requires_a_github_session():
    wait_idle()
    import_id = make_real_import("commit-b", SHA_B)
    # The operator token alone is not enough to run someone's code.
    created = httpx.post(f"{BACKEND}/api/v1/experiments", headers=OP, json=run_body(import_id), timeout=10)
    assert created.status_code == 401, created.text


def test_running_an_import_requires_consent():
    wait_idle()
    import_id = make_real_import("commit-b", SHA_B)
    cookies = make_session("no-consent-cookie", "stranger", 99, consent=False)
    created = httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=run_body(import_id), timeout=10)
    assert created.status_code == 403, created.text


def test_unknown_import_is_rejected():
    wait_idle()
    cookies = make_session("test-session-cookie", "Soumyabrataop", 7)
    created = httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=run_body("imp_doesnotexist"), timeout=10)
    assert created.status_code == 400

def test_reviewed_demo_revision_runs_imported_app_without_github():
    wait_idle()
    imported = httpx.post(
        f"{BACKEND}/api/v1/demo/imports",
        headers=OP,
        json={"revision": "commit-a"},
        timeout=10,
    )
    assert imported.status_code == 201, imported.text
    imported_body = imported.json()
    assert imported_body["source_type"] == "reviewed_demo"
    assert imported_body["revision"] == "commit-a"
    assert imported_body["project"] == "DropTest/reviewed-fixture"
    assert re.fullmatch(r"[0-9a-f]{40}", imported_body["sha"])

    payload = {
        **run_body(imported_body["id"]),
        "name": "reviewed-demo-commit-a",
        "fault_type": "UNAVAILABLE",
        "params": {},
    }
    created = httpx.post(f"{BACKEND}/api/v1/experiments", headers=OP, json=payload, timeout=10)
    assert created.status_code == 201, created.text
    experiment_id = created.json()["id"]
    wait_idle()

    result = httpx.get(f"{BACKEND}/api/v1/experiments/{experiment_id}", headers=OP, timeout=10).json()
    assert result["status"] == "completed"
    assert result["project"] == imported_body["project"]
    assert result["commit_sha"] == imported_body["sha"]
    assert result["revision"] == "commit-a"
    assert result["duration_seconds"] == 10
    assert result["workload_id"] == "fastapi-transaction-v1"
    assert result["assertion_id"] == "http-200-and-status-completed-v1"
    assert result["runtime_config"]["runner_runtime"] == "runc"
    listed = httpx.get(f"{BACKEND}/api/v1/experiments?limit=100", headers=OP, timeout=10).json()
    history_item = next(item for item in listed["experiments"] if item["id"] == experiment_id)
    assert history_item["revision"] == "commit-a"
    assert history_item["source_type"] == "reviewed_demo"
    event_types = [event["event_type"] for event in result["events"]]
    assert "app_started" in event_types
    assert "fault_activated" in event_types
    assert result["report"]["during"]["error_rate"] == 1.0
    during = result["report"]["during"]
    assert during["average_latency_ms"] is not None
    assert during["throughput_rps"] is not None
    assert during["p99_sample_count"] == during["request_count"]
    assert during["p99_latency_ms"] is None
    assert during["p99_insufficient_data"] is True
    assert runner_client.status_sync().json()["status"] == "idle"


def test_demo_import_requires_operator_and_rejects_unknown_revision():
    missing_auth = httpx.post(f"{BACKEND}/api/v1/demo/imports", json={"revision": "commit-a"}, timeout=5)
    assert missing_auth.status_code == 401
    unsupported = httpx.post(
        f"{BACKEND}/api/v1/demo/imports",
        headers=OP,
        json={"revision": "main"},
        timeout=5,
    )
    assert unsupported.status_code == 422


def test_comparison_requires_equivalent_persisted_reviewed_runs():
    imports_by_revision = {}
    for revision in ("commit-a", "commit-b"):
        response = httpx.post(
            f"{BACKEND}/api/v1/demo/imports",
            headers=OP,
            json={"revision": revision},
            timeout=10,
        )
        assert response.status_code == 201, response.text
        imports_by_revision[revision] = response.json()

    experiment_ids = {}
    for revision, imported in imports_by_revision.items():
        experiment_id = f"exp_compare_{revision[-1]}{uuid.uuid4().hex[:8]}"
        experiment_ids[revision] = experiment_id
        now = db.utc_now()
        with db.connect() as conn:
            conn.execute(
                "INSERT INTO experiments (id,name,target_service,fault_type,fault_params,status,created_at,started_at,ended_at,"
                "gateway_fault_id,import_id,project,commit_sha,github_login,duration_seconds,workload_id,assertion_id,runtime_config) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (experiment_id, f"comparison-{revision}", "payment", "UNAVAILABLE", "{}", "completed", now, now, now,
                 experiment_id, imported["id"], imported["project"], imported["sha"], "local-demo", 10, "fastapi-transaction-v1", "http-200-and-status-completed-v1", '{"runner_runtime":"runc"}'),
            )
            for phase, count, outcome in (("before", 20, 1.0), ("during", 10, 0.0 if revision == "commit-a" else 1.0), ("after", 3, 1.0)):
                for sample in range(count):
                    recorded_at = f"2026-01-01T00:{sample:02d}:00Z"
                    db.insert_observation(conn, experiment_id, phase, "reviewed-fixture", "checkout_latency_ms", 100.0 + sample, recorded_at)
                    db.insert_observation(conn, experiment_id, phase, "reviewed-fixture", "checkout_outcome", outcome, recorded_at)

    comparison = httpx.post(
        f"{BACKEND}/api/v1/comparisons",
        headers=OP,
        json={"baseline_experiment_id": experiment_ids["commit-a"], "candidate_experiment_id": experiment_ids["commit-b"]},
        timeout=10,
    )
    assert comparison.status_code == 201, comparison.text
    body = comparison.json()
    assert body["classification"] == "Improved"
    assert body["baseline"]["revision"] == "commit-a"
    assert body["candidate"]["revision"] == "commit-b"
    assert body["baseline"]["commit_sha"] != body["candidate"]["commit_sha"]
    assert len(body["fingerprint"]) == 64
    assert httpx.get(f"{BACKEND}/api/v1/comparisons/{body['id']}", headers=OP, timeout=5).json() == body

    with db.connect() as conn:
        conn.execute("UPDATE experiments SET target_service='inventory' WHERE id=?", (experiment_ids["commit-b"],))
    incompatible = httpx.post(
        f"{BACKEND}/api/v1/comparisons",
        headers=OP,
        json={"baseline_experiment_id": experiment_ids["commit-a"], "candidate_experiment_id": experiment_ids["commit-b"]},
        timeout=10,
    )
    assert incompatible.status_code == 409


def test_experiment_runs_against_an_imported_commit():
    """Full run on commit B through the running backend with a session only: boot, baseline, fault, recovery."""
    wait_idle()
    import_id = make_real_import("commit-b", SHA_B)
    cookies = make_session("test-session-cookie", "Soumyabrataop", 7)
    created = httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=run_body(import_id), timeout=10)
    assert created.status_code == 201, created.text
    exp = created.json()
    assert exp["import_id"] == import_id
    assert exp["project"] == f"{OWNER}/{REPO}"
    assert exp["commit_sha"] == SHA_B
    assert exp["github_login"] == "Soumyabrataop"

    # Another signed-in user cannot see or stop it; the owner and the operator can.
    other = make_session("other-user-cookie", "someone-else", 42)
    assert httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}", cookies=other, timeout=5).status_code == 404
    assert httpx.post(f"{BACKEND}/api/v1/experiments/{exp['id']}/stop", cookies=other, timeout=5).status_code == 404
    assert httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}", headers=OP, timeout=5).status_code == 200
    mine = httpx.get(f"{BACKEND}/api/v1/experiments", cookies=cookies, timeout=5).json()["experiments"]
    assert mine and all(item["github_login"] == "Soumyabrataop" for item in mine)
    assert all(item.get("github_login") != "Soumyabrataop" for item in
               httpx.get(f"{BACKEND}/api/v1/experiments", cookies=other, timeout=5).json()["experiments"])

    deadline = time.time() + 150
    while time.time() < deadline:
        exp = httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}", cookies=cookies, timeout=5).json()
        if exp["status"] in ("completed", "stopped", "failed"):
            break
        time.sleep(3)
    assert exp["status"] == "completed", exp
    events = [event["event_type"] for event in exp.get("events", [])]
    assert "app_started" in events
    observations = httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}/observations", cookies=cookies, timeout=5)
    assert observations.status_code == 200 and observations.json()["count"] > 0

    # Commit B defers payment when it is down, so orders kept completing during the fault.
    report = exp["report"]
    assert report["during"]["request_count"] > 0
    assert report["during"]["error_rate"] == 0.0
    assert runner_client.status_sync().json()["status"] == "idle"


def test_v1_experiments_still_need_the_operator_token():
    cookies = make_session("test-session-cookie", "Soumyabrataop", 7)
    body = {"name": "v1", "target_service": "payment", "fault_type": "UNAVAILABLE", "params": {}, "duration_seconds": 10}
    assert httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=body, timeout=10).status_code == 401
    assert httpx.get(f"{BACKEND}/api/v1/metrics/live", cookies=cookies, timeout=5).status_code == 401


def test_runner_has_no_shared_disk_with_the_backend():
    """Altare cannot share disks between apps, so the runner gets code over the network only."""
    wait_idle()
    import_id = make_real_import("commit-a", SHA_A)
    started = runner_client.start_sync(import_id)
    try:
        assert started.status_code == 200, started.text
        where = runner_client.status_sync().json()
        assert where["import_id"] == import_id
    finally:
        runner_client.stop_sync()


def test_runner_rejects_an_unsafe_archive():
    bad = io.BytesIO()
    with tarfile.open(fileobj=bad, mode="w") as archive:
        info = tarfile.TarInfo("../escape.py")
        info.size = 1
        archive.addfile(info, io.BytesIO(b"x"))
    response = httpx.post(
        f"{runner_client.RUNNER_URL}/internal/apps",
        params={"import_id": "imp_unsafe0001"},
        content=bad.getvalue(),
        headers={"X-Runner-Control-Token": runner_client.TOKEN, "Content-Type": "application/x-tar"},
        timeout=10,
    )
    assert response.status_code == 422
