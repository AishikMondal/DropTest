"""Client for the internal runner container. Bounded timeouts on every call."""

from __future__ import annotations

import os

import httpx

RUNNER_URL = os.getenv("RUNNER_URL", "http://runner:9000").rstrip("/")
APP_URL = os.getenv("RUNNER_APP_URL", "http://runner:8100").rstrip("/")
TOKEN = os.getenv("RUNNER_CONTROL_TOKEN", "")

START_TIMEOUT = httpx.Timeout(35.0)
CONTROL_TIMEOUT = httpx.Timeout(10.0)


def _headers() -> dict[str, str]:
    return {"X-Runner-Control-Token": TOKEN}


async def start(import_id: str) -> httpx.Response:
    async with httpx.AsyncClient(timeout=START_TIMEOUT) as client:
        return await client.post(f"{RUNNER_URL}/internal/apps", json={"import_id": import_id}, headers=_headers())


async def stop() -> httpx.Response:
    async with httpx.AsyncClient(timeout=CONTROL_TIMEOUT) as client:
        return await client.delete(f"{RUNNER_URL}/internal/apps", headers=_headers())


def start_sync(import_id: str) -> httpx.Response:
    return httpx.post(f"{RUNNER_URL}/internal/apps", json={"import_id": import_id}, headers=_headers(), timeout=START_TIMEOUT)


def stop_sync() -> httpx.Response:
    return httpx.delete(f"{RUNNER_URL}/internal/apps", headers=_headers(), timeout=CONTROL_TIMEOUT)


def status_sync() -> httpx.Response:
    return httpx.get(f"{RUNNER_URL}/internal/apps", headers=_headers(), timeout=CONTROL_TIMEOUT)
