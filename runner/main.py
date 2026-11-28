"""ChaosPilot runner: runs one imported app at a time.

Boundary (contracts/gateway.md, "Runner boundary"):
- internal network only; non-root; read-only root filesystem; no capabilities;
- /imports is mounted read-only, so an app cannot change its own or other code;
- the app gets a minimal environment with no tokens;
- this process marks itself non-dumpable, so the app (same uid) cannot read
  /proc/1/environ to find the runner control token.
"""

from __future__ import annotations

import asyncio
import collections
import ctypes
import os
import re
import resource
import secrets
import shutil
import signal
import sys
import time
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel

PR_SET_DUMPABLE = 4
try:
    ctypes.CDLL(None, use_errno=True).prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)
except (OSError, AttributeError):
    pass

CONTROL_TOKEN = os.environ.get("RUNNER_CONTROL_TOKEN", "")
IMPORTS_DIR = Path(os.getenv("IMPORTS_DIR", "/imports"))
APP_PORT = 8100
START_DEADLINE_S = 20.0
MAX_LIFETIME_S = 30 * 60
IMPORT_ID_RE = re.compile(r"^imp_[a-z0-9]{4,32}$")

APP_ENV = {
    "PATH": "/usr/local/bin:/usr/bin:/bin",
    "HOME": "/tmp",
    "PYTHONDONTWRITEBYTECODE": "1",
    "PAYMENT_URL": os.getenv("APP_PAYMENT_URL", "http://gateway:8080/proxy/payment"),
    "INVENTORY_URL": os.getenv("APP_INVENTORY_URL", "http://gateway:8080/proxy/inventory"),
}

app = FastAPI(title="ChaosPilot runner", version="1.0.0")


class StartRequest(BaseModel):
    import_id: str


class State:
    def __init__(self) -> None:
        self.proc: asyncio.subprocess.Process | None = None
        self.import_id: str | None = None
        self.started_at: float | None = None
        self.log: collections.deque[str] = collections.deque(maxlen=200)
        self.reader: asyncio.Task | None = None
        self.watchdog: asyncio.Task | None = None
        self.lock = asyncio.Lock()


state = State()


def require_control(x_runner_control_token: str | None = Header(default=None)):
    if not CONTROL_TOKEN or not x_runner_control_token or not secrets.compare_digest(x_runner_control_token, CONTROL_TOKEN):
        raise HTTPException(status_code=401, detail="runner control token required")


def _limits() -> None:
    """Runs in the child before exec: cap files, file size and processes; no core dumps."""
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024 * 1024, 16 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_NPROC, (256, 256))


async def _read_output(proc: asyncio.subprocess.Process) -> None:
    assert proc.stdout is not None
    while True:
        line = await proc.stdout.readline()
        if not line:
            return
        state.log.append(line.decode(errors="replace").rstrip()[:500])


def _log_tail(lines: int = 30) -> str:
    return "\n".join(list(state.log)[-lines:])


async def _stop_locked() -> None:
    proc = state.proc
    if state.watchdog:
        state.watchdog.cancel()
        state.watchdog = None
    if proc and proc.returncode is None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=3)
        except asyncio.TimeoutError:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await proc.wait()
    if state.reader:
        state.reader.cancel()
        state.reader = None
    state.proc = None
    state.import_id = None
    state.started_at = None
    _wipe_tmp()


def _wipe_tmp() -> None:
    """Nothing one app writes to /tmp survives into the next run."""
    tmp = Path("/tmp")
    for entry in tmp.iterdir() if tmp.is_dir() else []:
        try:
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
        except OSError:
            pass


async def _expire(proc: asyncio.subprocess.Process) -> None:
    await asyncio.sleep(MAX_LIFETIME_S)
    async with state.lock:
        if state.proc is proc:
            state.log.append("runner: stopped after 30 minutes")
            await _stop_locked()


async def _wait_healthy(proc: asyncio.subprocess.Process) -> str | None:
    deadline = time.monotonic() + START_DEADLINE_S
    async with httpx.AsyncClient(timeout=httpx.Timeout(2.0)) as client:
        while time.monotonic() < deadline:
            if proc.returncode is not None:
                return f"the app exited during start (code {proc.returncode})"
            try:
                response = await client.get(f"http://127.0.0.1:{APP_PORT}/health")
                if response.status_code == 200:
                    return None
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.3)
    return "the app did not answer GET /health within 20 seconds"


@app.get("/internal/health")
def health():
    return {"status": "ok", "service": "runner"}


@app.post("/internal/apps", dependencies=[Depends(require_control)])
async def start_app(body: StartRequest):
    if not IMPORT_ID_RE.match(body.import_id):
        raise HTTPException(status_code=422, detail="invalid import id")
    src = IMPORTS_DIR / body.import_id / "src"
    if not (src / "main.py").is_file():
        raise HTTPException(status_code=422, detail="import not found in the runner")
    async with state.lock:
        await _stop_locked()
        state.log.clear()
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "uvicorn", "main:app",
            "--host", "0.0.0.0", "--port", str(APP_PORT), "--log-level", "warning",
            cwd=str(src),
            env=dict(APP_ENV),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            stdin=asyncio.subprocess.DEVNULL,
            preexec_fn=_limits,
            start_new_session=True,
        )
        state.proc = proc
        state.import_id = body.import_id
        state.started_at = time.time()
        state.reader = asyncio.create_task(_read_output(proc))
        problem = await _wait_healthy(proc)
        if problem:
            log = _log_tail()
            await _stop_locked()
            raise HTTPException(status_code=422, detail={"reason": problem, "log": log})
        state.watchdog = asyncio.create_task(_expire(proc))
        return {"status": "running", "import_id": body.import_id}


@app.get("/internal/apps", dependencies=[Depends(require_control)])
async def app_status():
    proc = state.proc
    if proc is None:
        status = "idle"
    elif proc.returncode is None:
        status = "running"
    else:
        status = "exited"
    return {"status": status, "import_id": state.import_id, "log": _log_tail()}


@app.delete("/internal/apps", dependencies=[Depends(require_control)])
async def stop_app():
    async with state.lock:
        await _stop_locked()
    return {"status": "idle"}


@app.on_event("shutdown")
async def shutdown():
    async with state.lock:
        await _stop_locked()
