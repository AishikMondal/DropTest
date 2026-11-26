"""Public ChaosPilot API. The only container published to the host."""

import json
import os
import secrets
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel

REGISTRY_PATH = Path(os.getenv("SERVICE_REGISTRY", "/config/services.json"))
GATEWAY_URL = os.getenv("GATEWAY_URL", "http://gateway:8080").rstrip("/")
OPERATOR_TOKEN = os.getenv("OPERATOR_TOKEN", "")


def load_registry():
    with REGISTRY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)["services"]


registry = load_registry()
app = FastAPI(title="ChaosPilot backend", version="1.0.0")


class TransactionRequest(BaseModel):
    transaction_id: str


def require_operator(x_operator_token: str | None = Header(default=None)):
    if (
        not OPERATOR_TOKEN
        or not x_operator_token
        or not secrets.compare_digest(x_operator_token, OPERATOR_TOKEN)
    ):
        raise HTTPException(status_code=401, detail="operator token required")


async def call_gateway(service, path, method="GET", payload=None):
    if service not in registry:
        raise HTTPException(status_code=404, detail=f"unknown service: {service}")
    url = f"{GATEWAY_URL}/proxy/{service}/{path.lstrip('/')}"
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
        response = await client.request(method, url, json=payload)
    if response.status_code >= 400:
        raise HTTPException(status_code=response.status_code, detail=response.text)
    return response


@app.get("/health")
def health():
    return {"status": "ok", "service": "backend", "api_prefix": "/api/v1"}


@app.get("/api/v1/services")
def list_services():
    return {
        "services": [
            {"name": name, "description": config["description"]}
            for name, config in registry.items()
        ]
    }


@app.get("/api/v1/services/{service}/health")
async def service_health(service):
    response = await call_gateway(service, "health")
    return {
        "service": service,
        "status": response.json().get("status", "ok"),
        "via_gateway": True,
        "gateway_header": response.headers.get("X-ChaosPilot-Gateway"),
        "gateway_request_id": response.headers.get("X-ChaosPilot-Request-Id"),
    }


@app.post("/api/v1/checkout/transactions")
async def checkout_transaction(request: TransactionRequest):
    response = await call_gateway(
        "checkout", "api/v1/transactions", "POST", request.model_dump()
    )
    return response.json()


@app.get("/api/v1/operator/status", dependencies=[Depends(require_operator)])
def operator_status():
    return {"authorized": True, "role": "operator", "api_prefix": "/api/v1"}
