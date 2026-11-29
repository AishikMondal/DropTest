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
import comparisons
import advisor
import imports
import operator_auth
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
    plan: dict | None = None


class DemoImportRequest(BaseModel):
    revision: str


class ComparisonCreateRequest(BaseModel):
    baseline_experiment_id: str
    candidate_experiment_id: str


def _is_operator(x_operator_token: str | None) -> bool:
    return operator_auth.is_operator(x_operator_token)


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


@app.post("/api/v1/demo/imports", status_code=201, dependencies=[Depends(require_operator)])
def create_demo_import(request: DemoImportRequest):
    try:
        return imports.create_reviewed_demo_import(request.revision)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from None


@app.post("/api/v1/comparisons", status_code=201, dependencies=[Depends(require_operator)])
def create_comparison(request: ComparisonCreateRequest):
    try:
        return comparisons.create_comparison(manager, request.baseline_experiment_id, request.candidate_experiment_id)
    except ConflictError as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except NotFoundError:
        raise HTTPException(status_code=404, detail="experiment not found") from None


@app.get("/api/v1/comparisons/{comparison_id}", dependencies=[Depends(require_operator)])
def get_comparison(comparison_id: str):
    result = comparisons.get_comparison(comparison_id)
    if not result:
        raise HTTPException(status_code=404, detail="comparison not found")
    return result


@app.post("/api/v1/experiments", status_code=201)
async def create_experiment(
    request: ExperimentCreateRequest,
    http_request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    x_operator_token: str | None = Header(default=None),
):
    payload = request.model_dump()
    plan = payload.pop("plan", None)
    if plan is not None:
        if payload.get("import_id") is None:
            raise HTTPException(status_code=400, detail="a plan can only be attached to a run of an imported commit")
        try:
            choice = advisor.PlanChoice.model_validate(plan)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=f"invalid plan: {error}") from None
        if (choice.target_service, choice.fault_type, choice.duration_seconds) != (
            payload["target_service"], payload["fault_type"], payload["duration_seconds"]
        ):
            raise HTTPException(status_code=400, detail="the plan does not match the experiment's target, fault and duration")
        # The server computes the hash, so equal hashes mean equal plans.
        approved = choice.model_dump()
        approved["planner_source"] = str(plan.get("planner_source") or "user")[:80]
        approved["plan_hash"] = advisor.plan_hash(approved)
        payload["plan"] = approved
    if payload.get("import_id") is None:
        # V1 sample-checkout experiments stay operator-only.
        payload.pop("import_id", None)
        require_operator(x_operator_token)
    elif (found_import := imports.get_import(str(payload["import_id"]))) and found_import["owner"] == imports.LOCAL_OWNER:
        # Uncommitted local code (from the CLI) runs only for the operator of this machine.
        if not _is_operator(x_operator_token):
            raise HTTPException(status_code=403, detail="local code runs only with the operator token")
    else:
        found = imports.get_import(str(payload["import_id"]))
        if found and found["source_type"] == "reviewed_demo":
            require_operator(x_operator_token)
            payload["github_login"] = "local-demo"
        else:
            # Imported repository code runs for the signed-in user who consented to that repository.
            session = github_auth._load_session(http_request)
            if session is None:
                raise HTTPException(status_code=401, detail="sign in with GitHub to run an imported commit")
            if found and not imports.has_consent(session.user_id, found["owner"], found["repo"]):
                raise HTTPException(status_code=403, detail=f"confirm that DropTest may run {found['project']} first")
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


@app.get("/api/v1/experiments/{before_id}/compare/{after_id}")
def compare_experiments(before_id: str, after_id: str, reader: Reader = Depends(experiment_reader)):
    before = visible_experiment(before_id, reader)
    after = visible_experiment(after_id, reader)
    if not before.get("plan") or not after.get("plan"):
        raise HTTPException(status_code=400, detail="both runs need an approved plan to compare")
    if (before.get("project") or "").lower() != (after.get("project") or "").lower():
        raise HTTPException(status_code=400, detail="both runs must be of the same repository")
    if before_id == after_id or before.get("commit_sha") == after.get("commit_sha"):
        raise HTTPException(status_code=409, detail="choose different completed source revisions")
    if any(run.get("status") != "completed" or any(run.get(key) is None for key in comparisons.CONFIG_FIELDS) for run in (before, after)):
        raise HTTPException(status_code=409, detail="both runs must be completed with recorded comparable configuration")
    return advisor.compare(before, after)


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
