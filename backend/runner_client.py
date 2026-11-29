"""Client for the internal runner container. Bounded timeouts on every call.

The runner shares no disk with the backend (Altare apps can't share disks), so
each start request carries the import's checked code as a tar archive.
"""

from __future__ import annotations

import io
import os
import re
import tarfile
from pathlib import Path

import httpx

RUNNER_URL = os.getenv("RUNNER_URL", "http://runner:9000").rstrip("/")
APP_URL = os.getenv("RUNNER_APP_URL", "http://runner:8100").rstrip("/")
TOKEN = os.getenv("RUNNER_CONTROL_TOKEN", "")

START_TIMEOUT = httpx.Timeout(35.0)
CONTROL_TIMEOUT = httpx.Timeout(10.0)


IMPORT_ID_RE = re.compile(r"^imp_[a-z0-9]{4,32}$")


def _headers() -> dict[str, str]:
    return {"X-Runner-Control-Token": TOKEN, "Content-Type": "application/x-tar"}


def _code_archive(import_id: str) -> bytes:
    """The import's extracted source as an uncompressed tar. Empty if the import isn't here."""
    imports_dir = Path(os.getenv("IMPORTS_DIR", "/imports"))
    src = imports_dir / import_id / "src"
    if not IMPORT_ID_RE.match(import_id) or not src.is_dir():
        return b""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        for path in sorted(src.rglob("*")):
            if path.is_symlink():
                continue
            archive.add(path, arcname=str(path.relative_to(src)), recursive=False)
    return buffer.getvalue()


async def start(import_id: str) -> httpx.Response:
    async with httpx.AsyncClient(timeout=START_TIMEOUT) as client:
        return await client.post(
            f"{RUNNER_URL}/internal/apps",
            params={"import_id": import_id},
            content=_code_archive(import_id),
            headers=_headers(),
        )


async def stop() -> httpx.Response:
    async with httpx.AsyncClient(timeout=CONTROL_TIMEOUT) as client:
        return await client.delete(f"{RUNNER_URL}/internal/apps", headers=_headers())


def start_sync(import_id: str) -> httpx.Response:
    return httpx.post(
        f"{RUNNER_URL}/internal/apps",
        params={"import_id": import_id},
        content=_code_archive(import_id),
        headers=_headers(),
        timeout=START_TIMEOUT,
    )


def stop_sync() -> httpx.Response:
    return httpx.delete(f"{RUNNER_URL}/internal/apps", headers=_headers(), timeout=CONTROL_TIMEOUT)


def status_sync() -> httpx.Response:
    return httpx.get(f"{RUNNER_URL}/internal/apps", headers=_headers(), timeout=CONTROL_TIMEOUT)
