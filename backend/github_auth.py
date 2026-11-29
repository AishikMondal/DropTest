"""V2 slice 1: GitHub App sign-in, sessions and repository selection.

The browser only ever holds an opaque session cookie. GitHub user tokens stay
in the backend's SQLite volume and are never returned, logged or forwarded.
Every repository call uses the user's own token, so GitHub enforces the
user-and-installation intersection on each request.
"""

from __future__ import annotations

import hashlib
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse

import db

router = APIRouter()

GITHUB_WEB = "https://github.com"
GITHUB_API = "https://api.github.com"
GITHUB_TIMEOUT = httpx.Timeout(10.0)

SESSION_COOKIE = "cp_session"
STATE_COOKIE = "cp_oauth_state"
STATE_TTL = timedelta(minutes=10)
SESSION_TTL = timedelta(hours=8)

MAX_RESULTS = 100
MAX_PAGES = 5

# GitHub naming rules, checked before any outgoing call.
OWNER_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
REPO_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]{1,255}$")


# ---------- configuration ----------


@dataclass(frozen=True)
class Settings:
    client_id: str
    client_secret: str
    app_slug: str
    public_base_url: str
    cookie_secure: bool

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret and self.public_base_url)

    @property
    def redirect_uri(self) -> str:
        return f"{self.public_base_url}/api/v1/auth/github/callback"

    @property
    def install_url(self) -> str | None:
        return f"{GITHUB_WEB}/apps/{self.app_slug}/installations/new" if self.app_slug else None


def get_settings() -> Settings:
    return Settings(
        client_id=os.getenv("GITHUB_CLIENT_ID", "").strip(),
        client_secret=os.getenv("GITHUB_CLIENT_SECRET", "").strip(),
        app_slug=os.getenv("GITHUB_APP_SLUG", "").strip(),
        public_base_url=os.getenv("PUBLIC_BASE_URL", "").strip().rstrip("/"),
        cookie_secure=os.getenv("COOKIE_SECURE", "false").strip().lower() == "true",
    )


def get_transport() -> httpx.AsyncBaseTransport | None:
    """Overridden in tests with a fake GitHub. None means the real network."""
    return None


# ---------- helpers ----------


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(moment: datetime) -> str:
    return moment.isoformat().replace("+00:00", "Z")


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _set_cookie(response: Response, name: str, value: str, max_age: int, settings: Settings) -> None:
    response.set_cookie(
        name,
        value,
        max_age=max_age,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def _clear_cookie(response: Response, name: str, settings: Settings) -> None:
    response.delete_cookie(name, path="/", httponly=True, samesite="lax", secure=settings.cookie_secure)


def _client(transport: httpx.AsyncBaseTransport | None) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=transport, timeout=GITHUB_TIMEOUT)


def _api_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def _check_owner_repo(owner: str, repo: str) -> None:
    if not OWNER_RE.match(owner) or not REPO_RE.match(repo) or repo in {".", ".."}:
        raise HTTPException(status_code=422, detail="invalid repository name")


def _check_branch(branch: str) -> None:
    if (
        not BRANCH_RE.match(branch)
        or ".." in branch
        or "//" in branch
        or branch.startswith(("-", "/"))
        or branch.endswith(("/", ".", ".lock"))
    ):
        raise HTTPException(status_code=422, detail="invalid branch name")


# ---------- sessions ----------


@dataclass(frozen=True)
class Session:
    session_hash: str
    user_id: int
    login: str
    name: str | None
    avatar_url: str | None
    token: str


def _load_session(request: Request) -> Session | None:
    raw = request.cookies.get(SESSION_COOKIE)
    if not raw:
        return None
    with db.connect() as conn:
        row = conn.execute(
            "SELECT * FROM user_sessions WHERE session_hash=? AND expires_at>?",
            (_hash(raw), _iso(_now())),
        ).fetchone()
    if not row:
        return None
    return Session(
        row["session_hash"], int(row["github_user_id"]), row["github_login"], row["github_name"], row["avatar_url"], row["access_token"]
    )


def _drop_session(session_hash: str) -> None:
    with db.connect() as conn:
        conn.execute("DELETE FROM user_sessions WHERE session_hash=?", (session_hash,))


def require_session(request: Request) -> Session:
    session = _load_session(request)
    if session is None:
        raise HTTPException(status_code=401, detail="sign in with GitHub")
    return session


async def _github_get(
    session: Session,
    path: str,
    transport: httpx.AsyncBaseTransport | None,
    params: dict | None = None,
):
    """GET from the GitHub API with the user's token. Maps failures to our error contract."""
    try:
        async with _client(transport) as client:
            response = await client.get(f"{GITHUB_API}{path}", headers=_api_headers(session.token), params=params)
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="GitHub is unreachable") from None
    if response.status_code == 401:
        # The token was revoked or expired early; the session is no longer usable.
        _drop_session(session.session_hash)
        raise HTTPException(status_code=401, detail="GitHub session expired, sign in again")
    if response.status_code in (403, 404):
        raise HTTPException(status_code=404, detail="not found or not accessible")
    if response.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"GitHub error {response.status_code}")
    return response.json()


# ---------- auth routes ----------


@router.get("/api/v1/auth/me")
def auth_me(request: Request, settings: Settings = Depends(get_settings)):
    session = _load_session(request) if settings.configured else None
    return {
        "configured": settings.configured,
        "authenticated": session is not None,
        "install_url": settings.install_url if settings.configured else None,
        "user": (
            {"login": session.login, "name": session.name, "avatar_url": session.avatar_url}
            if session
            else None
        ),
    }


@router.get("/api/v1/auth/github/login")
def github_login(settings: Settings = Depends(get_settings)):
    if not settings.configured:
        raise HTTPException(status_code=503, detail="GitHub sign-in is not configured")
    state = secrets.token_urlsafe(32)
    now = _now()
    with db.connect() as conn:
        conn.execute("DELETE FROM oauth_states WHERE expires_at<=?", (_iso(now),))
        conn.execute("DELETE FROM user_sessions WHERE expires_at<=?", (_iso(now),))
        conn.execute(
            "INSERT INTO oauth_states (state_hash, created_at, expires_at) VALUES (?,?,?)",
            (_hash(state), _iso(now), _iso(now + STATE_TTL)),
        )
    query = urlencode({"client_id": settings.client_id, "redirect_uri": settings.redirect_uri, "state": state})
    response = RedirectResponse(f"{GITHUB_WEB}/login/oauth/authorize?{query}", status_code=302)
    _set_cookie(response, STATE_COOKIE, state, int(STATE_TTL.total_seconds()), settings)
    return response


def _auth_failure(reason: str, settings: Settings) -> RedirectResponse:
    response = RedirectResponse(f"/workspace?auth_error={reason}", status_code=302)
    _clear_cookie(response, STATE_COOKIE, settings)
    return response


@router.get("/api/v1/auth/github/callback")
async def github_callback(
    request: Request,
    code: str | None = Query(default=None, max_length=200),
    state: str | None = Query(default=None, max_length=200),
    error: str | None = Query(default=None, max_length=200),
    settings: Settings = Depends(get_settings),
    transport: httpx.AsyncBaseTransport | None = Depends(get_transport),
):
    if not settings.configured:
        return _auth_failure("not_configured", settings)
    if error:
        return _auth_failure("denied", settings)

    # The state must match the cookie set on this browser and a stored, unused, unexpired row.
    cookie_state = request.cookies.get(STATE_COOKIE)
    if not code or not state or not cookie_state or not secrets.compare_digest(state, cookie_state):
        return _auth_failure("state", settings)
    with db.connect() as conn:
        used = conn.execute(
            "DELETE FROM oauth_states WHERE state_hash=? AND expires_at>?",
            (_hash(state), _iso(_now())),
        ).rowcount
    if used != 1:
        return _auth_failure("state", settings)

    try:
        async with _client(transport) as client:
            exchange = await client.post(
                f"{GITHUB_WEB}/login/oauth/access_token",
                data={
                    "client_id": settings.client_id,
                    "client_secret": settings.client_secret,
                    "code": code,
                    "redirect_uri": settings.redirect_uri,
                },
                headers={"Accept": "application/json"},
            )
            payload = exchange.json() if exchange.status_code == 200 else {}
            token = payload.get("access_token")
            if not token:
                return _auth_failure("exchange", settings)
            user_response = await client.get(f"{GITHUB_API}/user", headers=_api_headers(token))
    except (httpx.HTTPError, ValueError):
        return _auth_failure("github", settings)
    if user_response.status_code != 200:
        return _auth_failure("github", settings)
    user = user_response.json()

    now = _now()
    lifetime = SESSION_TTL
    expires_in = payload.get("expires_in")
    if isinstance(expires_in, int) and expires_in > 0:
        lifetime = min(lifetime, timedelta(seconds=expires_in))
    raw_session = secrets.token_urlsafe(32)
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO user_sessions (session_hash, github_user_id, github_login, github_name, avatar_url, "
            "access_token, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)",
            (
                _hash(raw_session),
                int(user["id"]),
                str(user["login"]),
                user.get("name"),
                user.get("avatar_url"),
                token,
                _iso(now),
                _iso(now + lifetime),
            ),
        )

    response = RedirectResponse("/workspace", status_code=302)
    _clear_cookie(response, STATE_COOKIE, settings)
    _set_cookie(response, SESSION_COOKIE, raw_session, int(lifetime.total_seconds()), settings)
    return response


@router.post("/api/v1/auth/logout", status_code=204)
def logout(request: Request, settings: Settings = Depends(get_settings)):
    raw = request.cookies.get(SESSION_COOKIE)
    if raw:
        _drop_session(_hash(raw))
    response = Response(status_code=204)
    _clear_cookie(response, SESSION_COOKIE, settings)
    return response


# ---------- repository routes ----------


@router.get("/api/v1/github/repositories")
async def list_repositories(
    q: str = Query(default="", max_length=100),
    session: Session = Depends(require_session),
    transport: httpx.AsyncBaseTransport | None = Depends(get_transport),
):
    installations = await _github_get(session, "/user/installations", transport, {"per_page": 100})
    seen: dict[str, dict] = {}
    for installation in installations.get("installations", []):
        installation_id = int(installation["id"])
        for page in range(1, MAX_PAGES + 1):
            data = await _github_get(
                session,
                f"/user/installations/{installation_id}/repositories",
                transport,
                {"per_page": 100, "page": page},
            )
            repos = data.get("repositories", [])
            for repo in repos:
                seen.setdefault(
                    repo["full_name"],
                    {
                        "owner": repo["owner"]["login"],
                        "name": repo["name"],
                        "full_name": repo["full_name"],
                        "private": bool(repo.get("private")),
                        "default_branch": repo.get("default_branch") or "main",
                    },
                )
            if len(repos) < 100:
                break
    needle = q.strip().lower()
    matches = [repo for name, repo in seen.items() if needle in name.lower()]
    return {"repositories": matches[:MAX_RESULTS], "count": len(matches[:MAX_RESULTS])}


@router.get("/api/v1/github/repositories/{owner}/{repo}/branches")
async def list_branches(
    owner: str,
    repo: str,
    session: Session = Depends(require_session),
    transport: httpx.AsyncBaseTransport | None = Depends(get_transport),
):
    _check_owner_repo(owner, repo)
    data = await _github_get(session, f"/repos/{owner}/{repo}/branches", transport, {"per_page": MAX_RESULTS})
    return {"owner": owner, "repo": repo, "branches": [branch["name"] for branch in data][:MAX_RESULTS]}


@router.get("/api/v1/github/repositories/{owner}/{repo}/commits/{branch:path}")
async def resolve_commit(
    owner: str,
    repo: str,
    branch: str,
    session: Session = Depends(require_session),
    transport: httpx.AsyncBaseTransport | None = Depends(get_transport),
):
    _check_owner_repo(owner, repo)
    _check_branch(branch)
    data = await _github_get(session, f"/repos/{owner}/{repo}/branches/{quote(branch, safe='/')}", transport)
    commit = data.get("commit") or {}
    detail = commit.get("commit") or {}
    sha = commit.get("sha")
    checks_available = True
    checks = []
    if sha:
        try:
            check_data = await _github_get(
                session,
                f"/repos/{owner}/{repo}/commits/{sha}/check-runs",
                transport,
                {"per_page": MAX_RESULTS},
            )
            checks = [
                {
                    "name": str(item.get("name") or "Unnamed check"),
                    "status": str(item.get("status") or "unknown"),
                    "conclusion": item.get("conclusion"),
                }
                for item in check_data.get("check_runs", [])[:MAX_RESULTS]
            ]
        except HTTPException as error:
            if error.status_code != 404:
                raise
            checks_available = False
    author = commit.get("author") or {}
    author_detail = detail.get("author") or {}
    return {
        "owner": owner,
        "repo": repo,
        "branch": branch,
        "sha": sha,
        "message": (detail.get("message") or "").split("\n", 1)[0],
        "committed_at": (detail.get("committer") or {}).get("date"),
        "author": {
            "name": author_detail.get("name") or author.get("login"),
            "login": author.get("login"),
        },
        "checks_available": checks_available,
        "checks": checks,
    }
