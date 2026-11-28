"""Public ChaosPilot API. The only container published to the host."""

from __future__ import annotations

import json
import os
import secrets
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from experiment_manager import ConflictError, ExperimentManager, NotFoundError

REGISTRY_PATH = Path(os.getenv("SERVICE_REGISTRY", "/config/services.json"))
GATEWAY_URL = os.getenv("GATEWAY_URL", "http://gateway:8080").rstrip("/")
OPERATOR_TOKEN = os.getenv("OPERATOR_TOKEN", "")


def load_registry():
    with REGISTRY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)["services"]


registry = load_registry()
app = FastAPI(title="ChaosPilot backend", version="1.0.0")
manager = ExperimentManager(registry)


class TransactionRequest(BaseModel):
    transaction_id: str


class ExperimentCreateRequest(BaseModel):
    name: str
    target_service: str
    fault_type: str
    params: dict = Field(default_factory=dict)
    duration_seconds: int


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


@app.on_event("startup")
async def startup():
    await manager.startup()


@app.on_event("shutdown")
async def shutdown():
    await manager.shutdown()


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


@app.post("/api/v1/experiments", dependencies=[Depends(require_operator)], status_code=201)
async def create_experiment(request: ExperimentCreateRequest, idempotency_key: str | None = Header(default=None, alias="Idempotency-Key")):
    try:
        exp = await manager.create_experiment(request.model_dump(), idempotency_key=idempotency_key)
        return exp
    except ConflictError as e:
        raise HTTPException(status_code=409, detail=str(e)) from None
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None


@app.get("/api/v1/experiments", dependencies=[Depends(require_operator)])
def list_experiments(limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0)):
    items = manager.list_experiments(limit=limit, offset=offset)
    return {"experiments": items, "limit": limit, "offset": offset, "count": len(items)}


@app.get("/api/v1/experiments/{experiment_id}", dependencies=[Depends(require_operator)])
def get_experiment(experiment_id: str):
    exp = manager.get_experiment(experiment_id)
    if not exp:
        raise HTTPException(status_code=404, detail="experiment not found")
    return exp


@app.get("/api/v1/experiments/{experiment_id}/observations", dependencies=[Depends(require_operator)])
def get_experiment_observations(experiment_id: str, phase: str | None = Query(default=None)):
    exp = manager.get_experiment(experiment_id)
    if not exp:
        raise HTTPException(status_code=404, detail="experiment not found")
    obs = manager.get_observations(experiment_id, phase=phase)
    return {"experiment_id": experiment_id, "phase": phase, "observations": obs, "count": len(obs)}


@app.post("/api/v1/experiments/{experiment_id}/stop", dependencies=[Depends(require_operator)])
async def stop_experiment(experiment_id: str):
    try:
        exp = await manager.stop_experiment(experiment_id)
        return exp
    except NotFoundError:
        raise HTTPException(status_code=404, detail="experiment not found") from None


@app.get("/api/v1/metrics/live", dependencies=[Depends(require_operator)])
def live_metrics():
    return manager.get_live_metrics()
