"""Demo checkout API for ChaosPilot.

Commit A: calls payment and inventory with no timeout of its own and no fallback.
A slow or failing payment provider makes every order slow or failed.
"""

import asyncio
import os

import httpx
from fastapi import FastAPI
from pydantic import BaseModel

PAYMENT_URL = os.environ["PAYMENT_URL"].rstrip("/")
INVENTORY_URL = os.environ["INVENTORY_URL"].rstrip("/")

app = FastAPI(title="Demo checkout API")


class Order(BaseModel):
    transaction_id: str


@app.get("/health")
def health():
    return {"status": "ok"}


async def call(client: httpx.AsyncClient, base: str, order: Order) -> dict:
    try:
        response = await client.post(f"{base}/api/v1/transactions", json=order.model_dump())
    except httpx.HTTPError:
        return {"status": "error", "http_status": 0}
    return {"status": "ok" if response.status_code == 200 else "error", "http_status": response.status_code}


@app.post("/api/v1/transactions")
async def checkout(order: Order):
    # No timeout: waits as long as the dependency takes.
    async with httpx.AsyncClient(timeout=None) as client:
        payment, inventory = await asyncio.gather(call(client, PAYMENT_URL, order), call(client, INVENTORY_URL, order))
    ok = payment["status"] == "ok" and inventory["status"] == "ok"
    return {
        "transaction_id": order.transaction_id,
        "status": "completed" if ok else "failed",
        "dependencies": {"payment": payment, "inventory": inventory},
    }
