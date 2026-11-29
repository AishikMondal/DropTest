"""V2 local mode: test uncommitted code from a folder before committing.

Runs inside the backend container against the running stack. Local imports are
operator-only: on a developer machine that is the person running ChaosPilot.
"""

import io
import os
import sys
import tarfile
import time

import httpx

sys.path.insert(0, "/app")

from test_v2_runner import FIXTURES, make_session, wait_idle  # noqa: E402

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
OP = {"X-Operator-Token": os.environ["OPERATOR_TOKEN"]}


def folder_archive(commit: str, extra: dict[str, bytes] | None = None) -> bytes:
    """What the CLI sends: the folder's files at the archive root, gzipped."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        files = {path.name: path.read_bytes() for path in (FIXTURES / commit).iterdir() if path.is_file()}
        files.update(extra or {})
        for name, content in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            archive.addfile(info, io.BytesIO(content))
    return buffer.getvalue()


def upload(data: bytes, name="checkout-demo", headers=OP):
    return httpx.post(
        f"{BACKEND}/api/v1/local-imports",
        params={"name": name},
        content=data,
        headers={**headers, "Content-Type": "application/gzip"},
        timeout=20,
    )


def test_local_import_needs_the_operator_token():
    assert upload(folder_archive("commit-a"), headers={}).status_code == 401
    # A GitHub session is not enough to upload a folder.
    cookies = make_session("local-session", "Soumyabrataop", 7)
    response = httpx.post(
        f"{BACKEND}/api/v1/local-imports",
        params={"name": "checkout-demo"},
        content=folder_archive("commit-a"),
        cookies=cookies,
        timeout=20,
    )
    assert response.status_code == 401


def test_local_import_checks_and_labels_the_code():
    response = upload(folder_archive("commit-a"))
    assert response.status_code in (200, 201), response.text
    body = response.json()
    assert body["status"] == "ready"
    assert body["owner"] == "local" and body["repo"] == "checkout-demo"
    assert body["project"] == "local/checkout-demo"
    assert len(body["sha"]) == 40  # content hash, so the same files give the same id

    again = upload(folder_archive("commit-a"))
    assert again.json()["id"] == body["id"]
    changed = upload(folder_archive("commit-b"))
    assert changed.json()["id"] != body["id"]


def test_local_import_rejects_bad_names_and_unsafe_archives():
    assert upload(folder_archive("commit-a"), name="../etc").status_code == 422
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        info = tarfile.TarInfo("../escape.py")
        info.size = 1
        archive.addfile(info, io.BytesIO(b"x"))
    assert upload(buffer.getvalue()).status_code == 422


def test_local_import_reports_unsupported_code():
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        info = tarfile.TarInfo("app.js")
        info.size = 2
        archive.addfile(info, io.BytesIO(b"//"))
    body = upload(buffer.getvalue(), name="timer-app").json()
    assert body["status"] == "unsupported"
    assert "main.py" in body["reason"]


def test_plan_works_with_the_operator_token_for_local_code():
    import_id = upload(folder_archive("commit-a")).json()["id"]
    response = httpx.get(f"{BACKEND}/api/v1/imports/{import_id}/plan", headers=OP, timeout=10)
    assert response.status_code == 200, response.text
    assert response.json()["discovery"]["timeouts"] == "none"


def test_github_users_cannot_run_someone_elses_local_code():
    wait_idle()
    import_id = upload(folder_archive("commit-a")).json()["id"]
    cookies = make_session("local-session", "Soumyabrataop", 7)
    body = {"name": "x", "target_service": "payment", "fault_type": "UNAVAILABLE", "params": {},
            "duration_seconds": 10, "import_id": import_id}
    assert httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=body, timeout=10).status_code == 403


def test_local_code_runs_with_the_operator_token():
    wait_idle()
    import_id = upload(folder_archive("commit-b")).json()["id"]
    body = {"name": "local run", "target_service": "payment", "fault_type": "UNAVAILABLE", "params": {},
            "duration_seconds": 10, "import_id": import_id}
    created = httpx.post(f"{BACKEND}/api/v1/experiments", headers=OP, json=body, timeout=10)
    assert created.status_code == 201, created.text
    exp = created.json()
    assert exp["project"] == "local/checkout-demo"
    deadline = time.time() + 150
    while time.time() < deadline:
        exp = httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}", headers=OP, timeout=5).json()
        if exp["status"] in ("completed", "stopped", "failed"):
            break
        time.sleep(3)
    assert exp["status"] == "completed", exp
