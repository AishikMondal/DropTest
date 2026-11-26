"""Synthetic payment service. No real payments or external APIs."""

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="ChaosPilot payment sample", version="1.0.0")


class TransactionRequest(BaseModel):
    transaction_id: str


@app.get("/health")
def health():
    return {"status": "ok", "service": "payment"}


@app.post("/api/v1/transactions")
def transact(request: TransactionRequest):
    return {
        "service": "payment",
        "transaction_id": request.transaction_id,
        "status": "processed",
        "synthetic": True,
    }
