"""Synthetic checkout. Both dependencies are reached through the internal gateway."""

import asyncio
import os
import time

import httpx
from fastapi import FastAPI
from pydantic import BaseModel

GATEWAY_URL = os.getenv("GATEWAY_URL", "http://gateway:8080").rstrip("/")
TIMEOUT_SECONDS = int(os.getenv("CHECKOUT_DEPENDENCY_TIMEOUT_MS", "4000")) / 1000

app = FastAPI(title="ChaosPilot checkout sample", version="1.0.0")


class TransactionRequest(BaseModel):
    transaction_id: str


@app.get("/health")
def health():
    return {"status": "ok", "service": "checkout"}


async def call_dependency(client, service, payload):
    start = time.perf_counter()
    try:
        response = await client.post(
            f"{GATEWAY_URL}/proxy/{service}/api/v1/transactions", json=payload
        )
    except httpx.TimeoutException:
        return {
            "status": "timeout",
            "http_status": 504,
            "via_gateway": True,
            "gateway_header": None,
            "gateway_request_id": None,
            "duration_ms": round((time.perf_counter() - start) * 1000, 2),
            "error": "dependency timed out",
        }
    except httpx.RequestError:
        return {
            "status": "unavailable",
            "http_status": 502,
            "via_gateway": True,
            "gateway_header": None,
            "gateway_request_id": None,
            "duration_ms": round((time.perf_counter() - start) * 1000, 2),
            "error": "dependency unavailable",
        }
    duration_ms = round((time.perf_counter() - start) * 1000, 2)
    try:
        body = response.json()
    except ValueError:
        body = {"error": response.text}
    return {
        "status": body.get("status", "error"),
        "http_status": response.status_code,
        "via_gateway": True,
        "gateway_header": response.headers.get("X-ChaosPilot-Gateway"),
        "gateway_request_id": response.headers.get("X-ChaosPilot-Request-Id"),
        "duration_ms": duration_ms,
    }


@app.post("/api/v1/transactions")
async def checkout(request: TransactionRequest):
    payload = request.model_dump()
    async with httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT_SECONDS)) as client:
        payment, inventory = await asyncio.gather(
            call_dependency(client, "payment", payload),
            call_dependency(client, "inventory", payload),
        )
    completed = payment["http_status"] == 200 and inventory["http_status"] == 200
    return {
        "transaction_id": request.transaction_id,
        "status": "completed" if completed else "failed",
        "synthetic": True,
        "dependencies": {"payment": payment, "inventory": inventory},
    }
