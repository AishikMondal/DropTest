"""Synthetic inventory service. No real stock system is contacted."""

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="ChaosPilot inventory sample", version="1.0.0")


class TransactionRequest(BaseModel):
    transaction_id: str


@app.get("/health")
def health():
    return {"status": "ok", "service": "inventory"}


@app.post("/api/v1/transactions")
def transact(request: TransactionRequest):
    return {
        "service": "inventory",
        "transaction_id": request.transaction_id,
        "status": "reserved",
        "synthetic": True,
    }
