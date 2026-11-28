"""Small internal client for gateway fault-control endpoints."""

import os

import httpx

GATEWAY_URL = os.getenv("GATEWAY_URL", "http://gateway:8080").rstrip("/")
GATEWAY_CONTROL_TOKEN = os.getenv("GATEWAY_CONTROL_TOKEN", "")


def _headers() -> dict[str, str]:
    return {"X-Gateway-Control-Token": GATEWAY_CONTROL_TOKEN}


async def apply_fault(payload: dict) -> httpx.Response:
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
        return await client.post(f"{GATEWAY_URL}/internal/faults", json=payload, headers=_headers())


async def inspect_fault() -> httpx.Response:
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
        return await client.get(f"{GATEWAY_URL}/internal/faults", headers=_headers())


async def clear_fault(experiment_id: str) -> httpx.Response:
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
        return await client.delete(f"{GATEWAY_URL}/internal/faults/{experiment_id}", headers=_headers())
