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
import github_auth
from github_auth import router as github_router
import imports
from imports import router as imports_router

REGISTRY_PATH = Path(os.getenv("SERVICE_REGISTRY", "/config/services.json"))
GATEWAY_URL = os.getenv("GATEWAY_URL", "http://gateway:8080").rstrip("/")
OPERATOR_TOKEN = os.getenv("OPERATOR_TOKEN", "")


def load_registry():
    with REGISTRY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)["services"]


registry = load_registry()
app = FastAPI(title="ChaosPilot backend", version="1.0.0")
manager = ExperimentManager(registry)
app.include_router(github_router)
app.include_router(imports_router)


class TransactionRequest(BaseModel):
    transaction_id: str


class ExperimentCreateRequest(BaseModel):
    name: str
    target_service: str
    fault_type: str
    params: dict = Field(default_factory=dict)
    duration_seconds: int
    import_id: str | None = None


def _is_operator(x_operator_token: str | None) -> bool:
    return bool(OPERATOR_TOKEN and x_operator_token and secrets.compare_digest(x_operator_token, OPERATOR_TOKEN))


def require_operator(x_operator_token: str | None = Header(default=None)):
    if not _is_operator(x_operator_token):
        raise HTTPException(status_code=401, detail="operator token required")


class Reader:
    """Who is reading experiments: the operator sees everything, a GitHub user sees only their own runs."""

    def __init__(self, login: str | None):
        self.login = login

    @property
    def is_operator(self) -> bool:
        return self.login is None

    def may_see(self, experiment: dict) -> bool:
        return self.is_operator or (bool(experiment.get("github_login")) and experiment["github_login"] == self.login)


def experiment_reader(request: Request, x_operator_token: str | None = Header(default=None)) -> Reader:
    if _is_operator(x_operator_token):
        return Reader(None)
    session = github_auth._load_session(request)
    if session is None:
        raise HTTPException(status_code=401, detail="operator token or GitHub sign-in required")
    return Reader(session.login)


def visible_experiment(experiment_id: str, reader: Reader) -> dict:
    exp = manager.get_experiment(experiment_id)
    # Someone else's run looks exactly like a missing one.
    if not exp or not reader.may_see(exp):
        raise HTTPException(status_code=404, detail="experiment not found")
    return exp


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


@app.post("/api/v1/experiments", status_code=201)
async def create_experiment(
    request: ExperimentCreateRequest,
    http_request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    x_operator_token: str | None = Header(default=None),
):
    payload = request.model_dump()
    if payload.get("import_id") is None:
        # V1 sample-checkout experiments stay operator-only.
        payload.pop("import_id", None)
        require_operator(x_operator_token)
    else:
        # Imported code runs for the signed-in user who consented to run that repository.
        session = github_auth._load_session(http_request)
        if session is None:
            raise HTTPException(status_code=401, detail="sign in with GitHub to run an imported commit")
        found = imports.get_import(str(payload["import_id"]))
        if found and not imports.has_consent(session.user_id, found["owner"], found["repo"]):
            raise HTTPException(status_code=403, detail=f"confirm that ChaosPilot may run {found['project']} first")
        payload["github_login"] = session.login
    try:
        exp = await manager.create_experiment(payload, idempotency_key=idempotency_key)
        return exp
    except ConflictError as e:
        raise HTTPException(status_code=409, detail=str(e)) from None
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None


@app.get("/api/v1/experiments")
def list_experiments(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    reader: Reader = Depends(experiment_reader),
):
    items = manager.list_experiments(limit=limit, offset=offset, github_login=reader.login)
    return {"experiments": items, "limit": limit, "offset": offset, "count": len(items)}


@app.get("/api/v1/experiments/{experiment_id}")
def get_experiment(experiment_id: str, reader: Reader = Depends(experiment_reader)):
    return visible_experiment(experiment_id, reader)


@app.get("/api/v1/experiments/{experiment_id}/observations")
def get_experiment_observations(
    experiment_id: str,
    phase: str | None = Query(default=None),
    reader: Reader = Depends(experiment_reader),
):
    visible_experiment(experiment_id, reader)
    obs = manager.get_observations(experiment_id, phase=phase)
    return {"experiment_id": experiment_id, "phase": phase, "observations": obs, "count": len(obs)}


@app.post("/api/v1/experiments/{experiment_id}/stop")
async def stop_experiment(experiment_id: str, reader: Reader = Depends(experiment_reader)):
    visible_experiment(experiment_id, reader)
    try:
        exp = await manager.stop_experiment(experiment_id)
        return exp
    except NotFoundError:
        raise HTTPException(status_code=404, detail="experiment not found") from None


@app.get("/api/v1/metrics/live", dependencies=[Depends(require_operator)])
def live_metrics():
    return manager.get_live_metrics()
