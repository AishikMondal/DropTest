"""V2 slice 1: GitHub App sign-in, sessions and repository selection.

Runs inside the backend container. GitHub is replaced by an in-process fake
(httpx.MockTransport), so no real credentials or network access are needed.
"""

import os
import sqlite3
import sys
from urllib.parse import parse_qs, unquote, urlparse

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, "/app")

import db  # noqa: E402
import github_auth  # noqa: E402

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
FAKE_TOKEN = "ghu_fake_user_token_do_not_leak"
SHA_MAIN = "a" * 40
SHA_FIX = "b" * 40

REPOS = [
    {
        "id": 101,
        "name": "checkout-api",
        "full_name": "team/checkout-api",
        "owner": {"login": "team"},
        "private": True,
        "default_branch": "main",
    },
    {
        "id": 102,
        "name": "notification-service",
        "full_name": "team/notification-service",
        "owner": {"login": "team"},
        "private": False,
        "default_branch": "main",
    },
]


class FakeGitHub:
    """Minimal fake of the GitHub endpoints the backend uses."""

    def __init__(self):
        self.fail_with = None
        self.calls = []
        self.checks_unavailable = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.fail_with:
            raise self.fail_with
        host = request.url.host
        path = unquote(request.url.raw_path.decode().split("?")[0])

        if host == "github.com" and path == "/login/oauth/access_token":
            body = dict(parse_qs(request.content.decode()))
            if body.get("code") == ["good"] and body.get("client_secret") == ["test-secret"]:
                return httpx.Response(200, json={"access_token": FAKE_TOKEN, "expires_in": 28800, "token_type": "bearer"})
            return httpx.Response(200, json={"error": "bad_verification_code"})

        if host != "api.github.com":
            return httpx.Response(404)
        if request.headers.get("Authorization") != f"Bearer {FAKE_TOKEN}":
            return httpx.Response(401, json={"message": "Bad credentials"})

        if path == "/user":
            return httpx.Response(200, json={"id": 1, "login": "octo", "name": "Octo Cat", "avatar_url": "https://avatars.example/octo.png"})
        if path == "/user/installations":
            return httpx.Response(200, json={"total_count": 1, "installations": [{"id": 11}]})
        if path == "/user/installations/11/repositories":
            return httpx.Response(200, json={"total_count": len(REPOS), "repositories": REPOS})
        if path == "/repos/team/checkout-api":
            return httpx.Response(200, json=REPOS[0])
        if path == "/repos/team/checkout-api/branches":
            return httpx.Response(200, json=[{"name": "main"}, {"name": "fix/timeout"}])
        for name, sha, message in (("main", SHA_MAIN, "Initial checkout"), ("fix/timeout", SHA_FIX, "Add payment timeout")):
            if path == f"/repos/team/checkout-api/branches/{name}":
                return httpx.Response(
                    200,
                    json={
                        "name": name,
                        "commit": {
                            "sha": sha,
                            "author": {"login": "octo"},
                            "commit": {
                                "message": message,
                                "author": {"name": "Octo Cat", "date": "2026-11-20T10:00:00Z"},
                                "committer": {"date": "2026-11-20T10:00:00Z"},
                            },
                        },
                    },
                )
        for sha in (SHA_MAIN, SHA_FIX):
            if path == f"/repos/team/checkout-api/commits/{sha}/check-runs":
                if self.checks_unavailable:
                    return httpx.Response(404)
                return httpx.Response(
                    200,
                    json={
                        "total_count": 2,
                        "check_runs": [
                            {"name": "tests", "status": "completed", "conclusion": "success", "html_url": "https://github.com/team/checkout-api/actions/runs/1"},
                            {"name": "build", "status": "in_progress", "conclusion": None, "html_url": "https://github.com/team/checkout-api/actions/runs/2"},
                        ],
                    },
                )
        return httpx.Response(404, json={"message": "Not Found"})


@pytest.fixture()
def fake():
    return FakeGitHub()


@pytest.fixture()
def configured(monkeypatch):
    monkeypatch.setenv("GITHUB_CLIENT_ID", "Iv1.testclient")
    monkeypatch.setenv("GITHUB_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("GITHUB_APP_SLUG", "chaospilot-test")
    monkeypatch.setenv("PUBLIC_BASE_URL", "http://127.0.0.1:3000")
    monkeypatch.setenv("COOKIE_SECURE", "false")


@pytest.fixture()
def client(tmp_path, monkeypatch, fake):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "v2.db")
    db.init_db()
    app = FastAPI()
    app.include_router(github_auth.router)
    app.dependency_overrides[github_auth.get_transport] = lambda: httpx.MockTransport(fake)
    with TestClient(app, base_url="http://testserver", follow_redirects=False) as test_client:
        yield test_client


def sign_in(client):
    login = client.get("/api/v1/auth/github/login")
    assert login.status_code == 302, login.text
    state = parse_qs(urlparse(login.headers["location"]).query)["state"][0]
    callback = client.get("/api/v1/auth/github/callback", params={"code": "good", "state": state})
    return login, callback


# ---------- configuration ----------


def test_not_configured_reports_and_refuses_login(client, monkeypatch):
    for name in ("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "PUBLIC_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json() == {"configured": False, "authenticated": False, "install_url": None, "user": None}
    assert client.get("/api/v1/auth/github/login").status_code == 503


# ---------- sign-in ----------


def test_login_redirects_to_github_with_state(client, configured):
    response = client.get("/api/v1/auth/github/login")
    assert response.status_code == 302
    location = urlparse(response.headers["location"])
    assert (location.scheme, location.netloc, location.path) == ("https", "github.com", "/login/oauth/authorize")
    query = parse_qs(location.query)
    assert query["client_id"] == ["Iv1.testclient"]
    assert query["redirect_uri"] == ["http://127.0.0.1:3000/api/v1/auth/github/callback"]
    assert len(query["state"][0]) >= 32
    cookie = response.headers["set-cookie"].lower()
    assert "cp_oauth_state=" in cookie and "httponly" in cookie and "samesite=lax" in cookie


def test_full_sign_in_creates_session_without_exposing_token(client, configured):
    _, callback = sign_in(client)
    assert callback.status_code == 302
    assert callback.headers["location"] == "/workspace"
    assert "cp_session=" in callback.headers["set-cookie"]
    assert "httponly" in callback.headers["set-cookie"].lower()

    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200
    body = me.json()
    assert body["configured"] is True and body["authenticated"] is True
    assert body["user"]["login"] == "octo"
    assert body["install_url"] == "https://github.com/apps/chaospilot-test/installations/new"
    assert FAKE_TOKEN not in me.text
    assert FAKE_TOKEN not in callback.text


def test_session_and_state_are_stored_only_as_hashes(client, configured):
    sign_in(client)
    raw_cookie = client.cookies.get("cp_session")
    conn = sqlite3.connect(db.DB_PATH)
    hashes = [row[0] for row in conn.execute("SELECT session_hash FROM user_sessions")]
    states = conn.execute("SELECT COUNT(*) FROM oauth_states").fetchone()[0]
    conn.close()
    assert len(hashes) == 1
    assert hashes[0] != raw_cookie and len(hashes[0]) == 64
    assert states == 0, "state must be deleted once used"


def test_callback_rejects_state_that_does_not_match_cookie(client, configured):
    client.get("/api/v1/auth/github/login")
    response = client.get("/api/v1/auth/github/callback", params={"code": "good", "state": "forged-state-value-from-attacker"})
    assert response.status_code == 302
    assert response.headers["location"].startswith("/workspace?auth_error=")
    assert "cp_session" not in client.cookies
    assert client.get("/api/v1/auth/me").json()["authenticated"] is False


def test_callback_rejects_reused_state(client, configured):
    login, _ = sign_in(client)
    state = parse_qs(urlparse(login.headers["location"]).query)["state"][0]
    client.cookies.set("cp_oauth_state", state)
    client.cookies.delete("cp_session")
    replay = client.get("/api/v1/auth/github/callback", params={"code": "good", "state": state})
    assert replay.headers["location"].startswith("/workspace?auth_error=")


def test_callback_rejects_bad_code(client, configured):
    login = client.get("/api/v1/auth/github/login")
    state = parse_qs(urlparse(login.headers["location"]).query)["state"][0]
    response = client.get("/api/v1/auth/github/callback", params={"code": "bad", "state": state})
    assert response.headers["location"].startswith("/workspace?auth_error=")
    assert client.get("/api/v1/auth/me").json()["authenticated"] is False


def test_logout_ends_session(client, configured):
    sign_in(client)
    assert client.post("/api/v1/auth/logout").status_code == 204
    assert client.get("/api/v1/auth/me").json()["authenticated"] is False
    conn = sqlite3.connect(db.DB_PATH)
    assert conn.execute("SELECT COUNT(*) FROM user_sessions").fetchone()[0] == 0
    conn.close()


def test_expired_session_is_rejected(client, configured):
    sign_in(client)
    conn = sqlite3.connect(db.DB_PATH)
    conn.execute("UPDATE user_sessions SET expires_at='2000-01-01T00:00:00Z'")
    conn.commit()
    conn.close()
    assert client.get("/api/v1/auth/me").json()["authenticated"] is False
    assert client.get("/api/v1/github/repositories").status_code == 401


# ---------- repositories ----------


def test_repositories_require_session(client, configured):
    assert client.get("/api/v1/github/repositories").status_code == 401
    assert client.get("/api/v1/github/repositories/team/checkout-api/branches").status_code == 401


def test_repository_search_filters_installation_repos(client, configured):
    sign_in(client)
    everything = client.get("/api/v1/github/repositories")
    assert everything.status_code == 200
    assert [repo["full_name"] for repo in everything.json()["repositories"]] == ["team/checkout-api", "team/notification-service"]
    filtered = client.get("/api/v1/github/repositories", params={"q": "CHECKOUT"})
    assert [repo["full_name"] for repo in filtered.json()["repositories"]] == ["team/checkout-api"]
    first = filtered.json()["repositories"][0]
    assert first == {"owner": "team", "name": "checkout-api", "full_name": "team/checkout-api", "private": True, "default_branch": "main"}


def test_branches_and_commit_resolution(client, configured):
    sign_in(client)
    branches = client.get("/api/v1/github/repositories/team/checkout-api/branches")
    assert branches.status_code == 200
    assert branches.json()["branches"] == ["main", "fix/timeout"]

    main = client.get("/api/v1/github/repositories/team/checkout-api/commits/main")
    assert main.status_code == 200
    assert main.json() == {
        "owner": "team",
        "repo": "checkout-api",
        "branch": "main",
        "sha": SHA_MAIN,
        "message": "Initial checkout",
        "committed_at": "2026-11-20T10:00:00Z",
        "author": {"name": "Octo Cat", "login": "octo"},
        "checks_available": True,
        "checks": [
            {"name": "tests", "status": "completed", "conclusion": "success"},
            {"name": "build", "status": "in_progress", "conclusion": None},
        ],
    }
    fix = client.get("/api/v1/github/repositories/team/checkout-api/commits/fix/timeout")
    assert fix.status_code == 200
    assert fix.json()["sha"] == SHA_FIX


def test_commit_resolution_keeps_metadata_when_checks_are_unavailable(client, configured, fake):
    sign_in(client)
    fake.checks_unavailable = True

    response = client.get("/api/v1/github/repositories/team/checkout-api/commits/main")

    assert response.status_code == 200
    assert response.json()["author"] == {"name": "Octo Cat", "login": "octo"}
    assert response.json()["checks_available"] is False
    assert response.json()["checks"] == []


def test_unreachable_repository_is_404(client, configured):
    sign_in(client)
    assert client.get("/api/v1/github/repositories/someone/private-repo/branches").status_code == 404
    assert client.get("/api/v1/github/repositories/team/checkout-api/commits/no-such-branch").status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/github/repositories/bad%20owner/checkout-api/branches",
        "/api/v1/github/repositories/team/check%24out/branches",
        "/api/v1/github/repositories/team/checkout-api/commits/bad..branch",
        "/api/v1/github/repositories/-team/checkout-api/branches",
    ],
)
def test_invalid_names_are_rejected_before_calling_github(client, configured, fake, path):
    sign_in(client)
    before = len(fake.calls)
    assert client.get(path).status_code == 422
    assert len(fake.calls) == before


def test_github_outage_is_502(client, configured, fake):
    sign_in(client)
    fake.fail_with = httpx.ConnectTimeout("timed out")
    assert client.get("/api/v1/github/repositories").status_code == 502


# ---------- the running backend ----------


def test_running_backend_serves_auth_routes():
    me = httpx.get(f"{BACKEND}/api/v1/auth/me", timeout=5)
    assert me.status_code == 200
    assert set(me.json()) == {"configured", "authenticated", "install_url", "user"}
    assert me.json()["authenticated"] is False
    assert httpx.get(f"{BACKEND}/api/v1/github/repositories", timeout=5).status_code == 401
