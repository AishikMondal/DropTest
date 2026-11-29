"""V2 slice 2: import one pinned commit of a repository the user can push to.

The signed-in user must have push or admin access (GitHub confirms it on every
import) and must consent once per repository to ChaosPilot running its code.
The commit is downloaded as a tarball with the user's token, size-capped, and
extracted with strict rules into the imports volume, which the runner mounts
read-only. Nothing from the archive is executed here.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets
import shutil
import tarfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import advisor
import db
import github_auth
import operator_auth

router = APIRouter()

IMPORTS_DIR = Path(os.getenv("IMPORTS_DIR", "/imports"))
DEMO_FIXTURES_DIR = Path(os.getenv("DEMO_FIXTURES_DIR", "/fixtures/chaospilot-fixture"))
DEMO_PROJECT = "DropTest/reviewed-fixture"
DEMO_OWNER = "DropTest"
DEMO_REPO = "reviewed-fixture"
DEMO_REVISIONS = {"commit-a": "commit-a", "commit-b": "commit-b"}
DEMO_FILES = ("main.py", "requirements.txt")

MAX_ARCHIVE_BYTES = 5 * 1024 * 1024
MAX_EXTRACTED_BYTES = 5 * 1024 * 1024
MAX_FILE_BYTES = 1024 * 1024
MAX_FILES = 500

# Packages the runner image already has. Nothing is installed at run time.
RUNNER_PACKAGES = {"fastapi", "httpx", "uvicorn", "pydantic", "starlette", "anyio"}

SHA_RE = re.compile(r"^[0-9a-f]{40}$")
IMPORT_ID_RE = re.compile(r"^imp_[a-z0-9]{4,32}$")
LOCAL_OWNER = "local"


class ImportRejected(Exception):
    """The archive is unsafe or too large; nothing is kept."""

    def __init__(self, reason: str, status_code: int = 422):
        super().__init__(reason)
        self.reason = reason
        self.status_code = status_code


@dataclass(frozen=True)
class Extracted:
    status: str  # "ready" | "unsupported"
    reason: str | None
    file_count: int
    size_bytes: int


# ---------- consent ----------


def has_consent(user_id: int, owner: str, repo: str) -> bool:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM repo_consents WHERE github_user_id=? AND owner=? AND repo=?",
            (user_id, owner.lower(), repo.lower()),
        ).fetchone()
    return row is not None


def record_consent(user_id: int, owner: str, repo: str) -> None:
    with db.connect() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO repo_consents (github_user_id, owner, repo, created_at) VALUES (?,?,?,?)",
            (user_id, owner.lower(), repo.lower(), db.utc_now()),
        )


# ---------- extraction ----------


def _requirement_name(line: str) -> str:
    return re.split(r"[<>=!~\[;\s@]", line, maxsplit=1)[0].strip().lower().replace("_", "-")


def _check_supported(root: Path) -> str | None:
    if not (root / "main.py").is_file():
        return "No main.py at the top of the repository. The runner starts main:app."
    requirements = root / "requirements.txt"
    if requirements.is_file():
        for raw in requirements.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            if line.startswith("-"):
                return f"requirements.txt uses an option ({line.split()[0]}). Only plain package names are supported."
            name = _requirement_name(line)
            if name not in RUNNER_PACKAGES:
                allowed = ", ".join(sorted(RUNNER_PACKAGES))
                return f"requirements.txt needs {name}, which the runner does not have. Supported: {allowed}."
    return None


def extract_archive(data: bytes, dest: Path, strip_top: bool = True) -> Extracted:
    """Extracts a tarball into dest. GitHub tarballs wrap everything in one folder (strip_top);
    CLI uploads put files at the root. Raises ImportRejected for unsafe or oversized archives."""
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ImportRejected("archive is larger than 5 MB", 413)
    staging = dest.parent / f".staging-{secrets.token_hex(4)}"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    files = 0
    total = 0
    try:
        try:
            archive = tarfile.open(fileobj=io.BytesIO(data), mode="r:gz")
        except tarfile.TarError:
            raise ImportRejected("not a valid tar.gz archive") from None
        with archive:
            for member in archive:
                raw = PurePosixPath(member.name)
                if raw.is_absolute() or ".." in raw.parts:
                    raise ImportRejected(f"unsafe path in archive: {member.name}")
                # GitHub wraps everything in one top-level folder; drop it.
                parts = raw.parts[1:] if strip_top else tuple(part for part in raw.parts if part != ".")
                if not parts:
                    if not member.isdir():
                        raise ImportRejected(f"unexpected file at archive root: {member.name}")
                    continue
                if member.isdir():
                    (staging.joinpath(*parts)).mkdir(mode=0o755, parents=True, exist_ok=True)
                    continue
                if not member.isfile():
                    raise ImportRejected(f"links and special files are not allowed: {member.name}")
                if member.size > MAX_FILE_BYTES:
                    raise ImportRejected(f"{'/'.join(parts)} is larger than 1 MB", 413)
                files += 1
                total += member.size
                if files > MAX_FILES:
                    raise ImportRejected("archive has more than 500 files", 413)
                if total > MAX_EXTRACTED_BYTES:
                    raise ImportRejected("archive is larger than 5 MB when extracted", 413)
                target = staging.joinpath(*parts)
                if not target.resolve().is_relative_to(staging.resolve()):
                    raise ImportRejected(f"unsafe path in archive: {member.name}")
                target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                source = archive.extractfile(member)
                if source is None:
                    raise ImportRejected(f"unreadable file: {member.name}")
                with source, open(target, "wb") as out:
                    shutil.copyfileobj(source, out)
                os.chmod(target, 0o644)
        reason = _check_supported(staging)
        if reason:
            shutil.rmtree(staging, ignore_errors=True)
            return Extracted("unsupported", reason, files, total)
        shutil.rmtree(dest, ignore_errors=True)
        staging.rename(dest)
        os.chmod(dest, 0o755)
        return Extracted("ready", None, files, total)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise


# ---------- API ----------


class ImportRequest(BaseModel):
    owner: str
    repo: str
    sha: str
    consent: bool = False


def _public(row) -> dict:
    is_demo = row["github_login"] == "local-demo" and row["owner"] == DEMO_OWNER and row["repo"] == DEMO_REPO
    is_local = row["owner"] == LOCAL_OWNER and row["github_login"] == "operator"
    return {
        "id": row["id"],
        "project": row["project"],
        "owner": row["owner"],
        "repo": row["repo"],
        "sha": row["sha"],
        "status": row["status"],
        "reason": row["reason"],
        "file_count": row["file_count"],
        "size_bytes": row["size_bytes"],
        "created_at": row["created_at"],
        "source_type": "reviewed_demo" if is_demo else "local" if is_local else "github",
        "revision": _demo_revision_for_sha(row["sha"]) if is_demo else None,
        "revision_kind": "source_tree" if (is_demo or is_local) else "commit",
    }


def _git_tree_sha(files: dict[str, bytes]) -> str:
    entries = b"".join(
        b"100644 " + filename.encode("ascii") + b"\0" + bytes.fromhex(
            hashlib.sha1(b"blob " + str(len(content)).encode() + b"\0" + content, usedforsecurity=False).hexdigest()
        )
        for filename, content in sorted(files.items())
    )
    header = b"tree " + str(len(entries)).encode() + b"\0"
    return hashlib.sha1(header + entries, usedforsecurity=False).hexdigest()


def _demo_revision_for_sha(sha: str) -> str | None:
    for revision, directory in DEMO_REVISIONS.items():
        source = DEMO_FIXTURES_DIR / directory
        try:
            files = {filename: (source / filename).read_bytes() for filename in DEMO_FILES}
        except OSError:
            continue
        if _git_tree_sha(files) == sha:
            return revision
    return None


def create_reviewed_demo_import(revision: str) -> dict:
    """Register only the two checked-in fixture revisions; arbitrary paths are never accepted."""
    if revision not in DEMO_REVISIONS:
        raise ValueError("revision must be commit-a or commit-b")
    source = DEMO_FIXTURES_DIR / DEMO_REVISIONS[revision]
    files: dict[str, bytes] = {}
    for filename in DEMO_FILES:
        path = source / filename
        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(source.resolve()):
            raise RuntimeError(f"reviewed fixture is missing {filename}")
        files[filename] = path.read_bytes()
    size_bytes = sum(len(content) for content in files.values())
    if size_bytes > MAX_EXTRACTED_BYTES or any(len(content) > MAX_FILE_BYTES for content in files.values()):
        raise RuntimeError("reviewed fixture exceeds runner import limits")
    reason = _check_supported_from_files(files)
    if reason:
        raise RuntimeError(f"reviewed fixture is no longer runner-compatible: {reason}")

    sha = _git_tree_sha(files)
    import_id = f"imp_demo{revision[-1]}"
    destination = IMPORTS_DIR / import_id / "src"
    if destination.is_dir():
        existing = get_import(import_id)
        if existing and existing["sha"] == sha:
            return existing

    staging = IMPORTS_DIR / import_id / f".staging-{secrets.token_hex(4)}"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    try:
        for filename, content in files.items():
            target = staging / filename
            target.write_bytes(content)
            os.chmod(target, 0o644)
        shutil.rmtree(destination, ignore_errors=True)
        staging.rename(destination)
        os.chmod(destination, 0o755)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise

    with db.connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO imports (id, project, owner, repo, sha, status, reason, file_count, size_bytes, "
            "github_login, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (import_id, DEMO_PROJECT, DEMO_OWNER, DEMO_REPO, sha, "ready", None, len(files), size_bytes, "local-demo", db.utc_now()),
        )
        row = conn.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _public(row)


def _check_supported_from_files(files: dict[str, bytes]) -> str | None:
    if "main.py" not in files:
        return "No main.py at the top of the reviewed fixture."
    requirements = files.get("requirements.txt", b"").decode("utf-8", errors="replace")
    for raw in requirements.splitlines():
        line = raw.split("#", 1)[0].strip()
        if line and _requirement_name(line) not in RUNNER_PACKAGES:
            return f"requirements.txt needs {_requirement_name(line)}, which the runner does not have."
    return None


def get_import(import_id: str) -> dict | None:
    if not IMPORT_ID_RE.match(import_id):
        return None
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _public(row) if row else None


async def _download(session: github_auth.Session, owner: str, repo: str, sha: str, transport) -> bytes:
    url = f"{github_auth.GITHUB_API}/repos/{owner}/{repo}/tarball/{sha}"
    try:
        # httpx drops the Authorization header when GitHub redirects to codeload.
        async with httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(30.0), follow_redirects=True) as client:
            async with client.stream("GET", url, headers=github_auth._api_headers(session.token)) as response:
                if response.status_code == 401:
                    github_auth._drop_session(session.session_hash)
                    raise HTTPException(status_code=401, detail="GitHub session expired, sign in again")
                if response.status_code in (403, 404, 422):
                    raise HTTPException(status_code=404, detail="commit not found or not accessible")
                if response.status_code >= 400:
                    raise HTTPException(status_code=502, detail=f"GitHub error {response.status_code}")
                chunks = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_ARCHIVE_BYTES:
                        raise HTTPException(status_code=413, detail="archive is larger than 5 MB")
                    chunks.append(chunk)
                return b"".join(chunks)
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="GitHub is unreachable") from None


@router.post("/api/v1/imports", status_code=201)
async def create_import(
    body: ImportRequest,
    session: github_auth.Session = Depends(github_auth.require_session),
    transport=Depends(github_auth.get_transport),
):
    github_auth._check_owner_repo(body.owner, body.repo)
    if not SHA_RE.match(body.sha):
        raise HTTPException(status_code=422, detail="sha must be a full 40-character commit hash")
    # GitHub confirms the user can push to this repository, using their own token.
    info = await github_auth._github_get(session, f"/repos/{body.owner}/{body.repo}", transport)
    permissions = info.get("permissions") or {}
    project = str(info.get("full_name") or f"{body.owner}/{body.repo}")
    if not (permissions.get("push") or permissions.get("admin")):
        raise HTTPException(
            status_code=403,
            detail=f"You need push access to {project} to run its code here.",
        )
    owner, repo = project.split("/", 1)
    if not has_consent(session.user_id, owner, repo):
        if not body.consent:
            raise HTTPException(
                status_code=428,
                detail={
                    "code": "consent_required",
                    "message": f"Confirm that ChaosPilot may run the code in {project}.",
                },
            )
        record_consent(session.user_id, owner, repo)

    with db.connect() as conn:
        existing = conn.execute(
            "SELECT * FROM imports WHERE lower(owner)=lower(?) AND lower(repo)=lower(?) AND sha=?",
            (owner, repo, body.sha),
        ).fetchone()
    if existing and (existing["status"] != "ready" or (IMPORTS_DIR / existing["id"] / "src").is_dir()):
        return JSONResponse(_public(existing), status_code=200)

    data = await _download(session, owner, repo, body.sha, transport)
    import_id = existing["id"] if existing else f"imp_{secrets.token_hex(6)}"
    try:
        result = extract_archive(data, IMPORTS_DIR / import_id / "src")
    except ImportRejected as error:
        raise HTTPException(status_code=error.status_code, detail=error.reason) from None

    with db.connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO imports (id, project, owner, repo, sha, status, reason, file_count, size_bytes, "
            "github_login, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (import_id, project, owner, repo, body.sha, result.status, result.reason, result.file_count,
             result.size_bytes, session.login, db.utc_now()),
        )
        row = conn.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _public(row)


@router.get("/api/v1/imports/{import_id}")
def read_import(import_id: str, request: Request, session: github_auth.Session = Depends(github_auth.require_session)):
    found = get_import(import_id)
    if not found:
        raise HTTPException(status_code=404, detail="import not found")
    if found["source_type"] != "github" or not has_consent(session.user_id, found["owner"], found["repo"]):
        raise HTTPException(status_code=404, detail="import not found")
    return found


@router.get("/api/v1/imports/{import_id}/plan")
def suggest_import_plan(
    import_id: str,
    request: Request,
    use_ai: bool = False,
    x_operator_token: str | None = Header(default=None),
):
    """Static discovery of the imported code and a suggested plan. Advisory: nothing runs from here."""
    operator = operator_auth.is_operator(x_operator_token)
    session = None if operator else github_auth._load_session(request)
    if not operator and session is None:
        raise HTTPException(status_code=401, detail="sign in with GitHub")
    found = get_import(import_id)
    if not found:
        raise HTTPException(status_code=404, detail="import not found")
    if session is not None and not has_consent(session.user_id, found["owner"], found["repo"]):
        raise HTTPException(status_code=403, detail=f"confirm that ChaosPilot may run {found['project']} first")
    src = IMPORTS_DIR / import_id / "src"
    if found["status"] != "ready" or not src.is_dir():
        raise HTTPException(status_code=409, detail="this import cannot run, so there is nothing to plan")
    discovery = advisor.discover(src)
    try:
        plan = advisor.suggest_plan(discovery, use_ai=use_ai)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    return {
        "import_id": import_id,
        "discovery": discovery,
        "plan": plan,
        "ai_available": bool(os.getenv("GROQ_API_KEY", "").strip()),
    }


# ---------- local mode: uncommitted code from the CLI ----------


def _tree_hash(root: Path) -> str:
    """A content hash of the files, so the same code always gets the same id."""
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        if path.is_file():
            digest.update(str(path.relative_to(root)).encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()[:40]


@router.post("/api/v1/local-imports", status_code=201)
async def create_local_import(
    request: Request,
    name: str = Query(max_length=100),
    x_operator_token: str | None = Header(default=None),
):
    """Uncommitted code from `chaospilot test`. Operator-only: the person running this ChaosPilot."""
    if not operator_auth.is_operator(x_operator_token):
        raise HTTPException(status_code=401, detail="operator token required")
    if not github_auth.REPO_RE.match(name) or name in {".", ".."}:
        raise HTTPException(status_code=422, detail="name may only use letters, digits, '.', '_' and '-'")
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_ARCHIVE_BYTES:
            raise HTTPException(status_code=413, detail="folder is larger than 5 MB when packed")
        chunks.append(chunk)
    data = b"".join(chunks)

    staging_root = IMPORTS_DIR / f".local-{secrets.token_hex(6)}"
    try:
        result = extract_archive(data, staging_root / "src", strip_top=False)
    except ImportRejected as error:
        shutil.rmtree(staging_root, ignore_errors=True)
        raise HTTPException(status_code=error.status_code, detail=error.reason) from None
    content_sha = _tree_hash(staging_root / "src") if result.status == "ready" else hashlib.sha256(data).hexdigest()[:40]

    with db.connect() as conn:
        existing = conn.execute(
            "SELECT * FROM imports WHERE owner=? AND repo=? AND sha=?", (LOCAL_OWNER, name, content_sha)
        ).fetchone()
    if existing and (existing["status"] != "ready" or (IMPORTS_DIR / existing["id"] / "src").is_dir()):
        shutil.rmtree(staging_root, ignore_errors=True)
        return JSONResponse(_public(existing), status_code=200)

    import_id = existing["id"] if existing else f"imp_{secrets.token_hex(6)}"
    if result.status == "ready":
        target = IMPORTS_DIR / import_id
        shutil.rmtree(target, ignore_errors=True)
        staging_root.rename(target)
    else:
        shutil.rmtree(staging_root, ignore_errors=True)
    with db.connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO imports (id, project, owner, repo, sha, status, reason, file_count, size_bytes, "
            "github_login, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (import_id, f"{LOCAL_OWNER}/{name}", LOCAL_OWNER, name, content_sha, result.status, result.reason,
             result.file_count, result.size_bytes, "operator", db.utc_now()),
        )
        row = conn.execute("SELECT * FROM imports WHERE id=?", (import_id,)).fetchone()
    return _public(row)
