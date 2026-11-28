"""Demo checkout API for ChaosPilot.

Commit B: the fix. Payment gets a 1.5 s timeout. If payment is slow or down,
the order is still accepted and the charge is queued to retry later.
Inventory stays required: no stock, no order.
"""

import asyncio
import os

import httpx
from fastapi import FastAPI
from pydantic import BaseModel

PAYMENT_URL = os.environ["PAYMENT_URL"].rstrip("/")
INVENTORY_URL = os.environ["INVENTORY_URL"].rstrip("/")
PAYMENT_TIMEOUT = httpx.Timeout(1.5)
INVENTORY_TIMEOUT = httpx.Timeout(3.0)

app = FastAPI(title="Demo checkout API")
retry_queue: list[str] = []


class Order(BaseModel):
    transaction_id: str


@app.get("/health")
def health():
    return {"status": "ok"}


async def call(base: str, order: Order, timeout: httpx.Timeout) -> dict:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(f"{base}/api/v1/transactions", json=order.model_dump())
    except httpx.TimeoutException:
        return {"status": "timeout", "http_status": 504}
    except httpx.HTTPError:
        return {"status": "error", "http_status": 0}
    return {"status": "ok" if response.status_code == 200 else "error", "http_status": response.status_code}


@app.post("/api/v1/transactions")
async def checkout(order: Order):
    payment, inventory = await asyncio.gather(
        call(PAYMENT_URL, order, PAYMENT_TIMEOUT),
        call(INVENTORY_URL, order, INVENTORY_TIMEOUT),
    )
    if inventory["status"] != "ok":
        status = "failed"
    elif payment["status"] == "ok":
        status = "completed"
    else:
        # Fallback: accept the order and charge it later.
        retry_queue.append(order.transaction_id)
        payment = {**payment, "status": "deferred"}
        status = "completed"
    return {
        "transaction_id": order.transaction_id,
        "status": status,
        "dependencies": {"payment": payment, "inventory": inventory},
    }
