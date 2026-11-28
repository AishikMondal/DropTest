"""Internal pass-through gateway with a single expiring fault lease."""

import asyncio
import json
import os
import re
import secrets
import time
import uuid
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field

REGISTRY_PATH = Path(os.getenv("SERVICE_REGISTRY", "/config/services.json"))
CONTROL_TOKEN = os.getenv("GATEWAY_CONTROL_TOKEN", "")
UPSTREAM_TIMEOUT_SECONDS = float(os.getenv("GATEWAY_UPSTREAM_TIMEOUT_SECONDS", "5"))
PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]
FAULT_TARGETS = {"payment", "inventory"}
FAULT_TYPES = {"LATENCY", "TIMEOUT", "UNAVAILABLE"}


def load_registry():
    with REGISTRY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)["services"]


registry = load_registry()
app = FastAPI(title="ChaosPilot gateway", version="1.0.0")


class FaultApplyRequest(BaseModel):
    experiment_id: str = Field(min_length=1)
    target: str
    fault_type: str
    params: dict = Field(default_factory=dict)
    duration_seconds: int


class FaultLease:
    def __init__(self, data: dict, expires_at: float):
        self.data = data
        self.expires_at = expires_at


_state_lock = asyncio.Lock()
_active_fault: FaultLease | None = None
_retired_ids: set[str] = set()


def _now() -> float:
    return time.monotonic()


def _fault_public(lease: FaultLease) -> dict:
    body = dict(lease.data)
    body["active"] = lease.expires_at > _now()
    return body


def _validate_fault(req: FaultApplyRequest) -> dict:
    if req.target not in FAULT_TARGETS or req.target not in registry:
        raise HTTPException(status_code=400, detail="invalid target")
    if req.fault_type not in FAULT_TYPES:
        raise HTTPException(status_code=400, detail="invalid fault type")
    if not 10 <= req.duration_seconds <= 120:
        raise HTTPException(status_code=400, detail="duration_seconds must be between 10 and 120")

    params = dict(req.params or {})
    if req.fault_type == "LATENCY":
        ms = params.get("latency_ms")
        if not isinstance(ms, int) or isinstance(ms, bool) or not 100 <= ms <= 3000:
            raise HTTPException(status_code=400, detail="latency_ms must be an integer between 100 and 3000")
        params = {"latency_ms": ms}
    elif req.fault_type == "TIMEOUT":
        ms = params.get("timeout_ms")
        if not isinstance(ms, int) or isinstance(ms, bool) or not 5000 <= ms <= 8000:
            raise HTTPException(status_code=400, detail="timeout_ms must be an integer between 5000 and 8000")
        params = {"timeout_ms": ms}
    else:
        params = {}

    now = _now()
    return {
        "experiment_id": req.experiment_id,
        "target": req.target,
        "fault_type": req.fault_type,
        "params": params,
        "duration_seconds": req.duration_seconds,
        "activated_at_monotonic": now,
        "expires_at_monotonic": now + req.duration_seconds,
    }


async def _clear_active_if_expired() -> None:
    global _active_fault
    if _active_fault and _active_fault.expires_at <= _now():
        _retired_ids.add(_active_fault.data["experiment_id"])
        _active_fault = None


async def _expire_later(experiment_id: str, expires_at: float) -> None:
    delay = expires_at - _now()
    if delay > 0:
        await asyncio.sleep(delay)
    async with _state_lock:
        global _active_fault
        if _active_fault and _active_fault.data["experiment_id"] == experiment_id:
            _retired_ids.add(experiment_id)
            _active_fault = None


def require_control(x_gateway_control_token: str | None = Header(default=None)):
    if (
        not CONTROL_TOKEN
        or not x_gateway_control_token
        or not secrets.compare_digest(x_gateway_control_token, CONTROL_TOKEN)
    ):
        raise HTTPException(status_code=401, detail="gateway control token required")


@app.get("/internal/health")
def health():
    return {"status": "ok", "service": "gateway", "allowlist": sorted(registry)}


@app.get("/internal/control/status", dependencies=[Depends(require_control)])
def control_status():
    return {"control": "ready", "allowlist": sorted(registry)}


@app.post("/internal/faults", dependencies=[Depends(require_control)], status_code=201)
async def apply_fault(req: FaultApplyRequest):
    global _active_fault
    data = _validate_fault(req)
    async with _state_lock:
        await _clear_active_if_expired()
        if req.experiment_id in _retired_ids:
            raise HTTPException(status_code=409, detail="experiment_id cannot be reactivated")
        if _active_fault is not None:
            if _active_fault.data["experiment_id"] == req.experiment_id:
                raise HTTPException(status_code=409, detail="duplicate activation")
            raise HTTPException(status_code=409, detail="an active fault already exists")
        lease = FaultLease(data=data, expires_at=data["expires_at_monotonic"])
        _active_fault = lease
        asyncio.create_task(_expire_later(req.experiment_id, lease.expires_at))
        return {"active_fault": _fault_public(lease)}


@app.get("/internal/faults", dependencies=[Depends(require_control)])
async def inspect_fault():
    async with _state_lock:
        await _clear_active_if_expired()
        return {"active_fault": _fault_public(_active_fault) if _active_fault else None}


@app.delete("/internal/faults/{experiment_id}", dependencies=[Depends(require_control)])
async def clear_fault(experiment_id: str):
    global _active_fault
    async with _state_lock:
        await _clear_active_if_expired()
        if _active_fault is None:
            if experiment_id in _retired_ids:
                raise HTTPException(status_code=409, detail="stale or retired experiment_id")
            raise HTTPException(status_code=404, detail="no active fault")
        if _active_fault.data["experiment_id"] != experiment_id:
            raise HTTPException(status_code=409, detail="stale stop command")
        _retired_ids.add(experiment_id)
        cleared = _fault_public(_active_fault)
        _active_fault = None
        cleared["active"] = False
        return {"cleared": True, "fault": cleared}


def _is_transaction_path(path: str) -> bool:
    return path == "api/v1/transactions" or path.startswith("api/v1/transactions/")


async def _active_fault_for(service: str, path: str) -> dict | None:
    async with _state_lock:
        await _clear_active_if_expired()
        if _active_fault is None:
            return None
        fault = _active_fault.data
        if fault["target"] != service:
            return None
        if not _is_transaction_path(path):
            return None
        return dict(fault)


@app.api_route("/proxy/{service}/{path:path}", methods=PROXY_METHODS)
async def proxy(service: str, path: str, request: Request):
    if not re.fullmatch(r"[a-z][a-z0-9-]*", service) or service not in registry:
        raise HTTPException(status_code=404, detail="unknown service")
    if any(segment in ("", ".", "..") for segment in path.split("/")):
        raise HTTPException(status_code=400, detail="invalid upstream path")

    fault = await _active_fault_for(service, path)
    request_id = str(uuid.uuid4())
    if fault is not None:
        if fault["fault_type"] == "UNAVAILABLE":
            print(
                f"gateway fault service={service} path=/{path} "
                f"type=UNAVAILABLE experiment_id={fault['experiment_id']} request_id={request_id}",
                flush=True,
            )
            return Response(
                content=json.dumps({"detail": "service unavailable (fault injected)"}),
                status_code=503,
                media_type="application/json",
                headers={
                    "X-ChaosPilot-Gateway": "fault-engine",
                    "X-ChaosPilot-Request-Id": request_id,
                    "X-ChaosPilot-Fault": fault["fault_type"],
                },
            )
        if fault["fault_type"] == "LATENCY":
            await asyncio.sleep(fault["params"]["latency_ms"] / 1000)
        elif fault["fault_type"] == "TIMEOUT":
            await asyncio.sleep(fault["params"]["timeout_ms"] / 1000)
            print(
                f"gateway fault service={service} path=/{path} "
                f"type=TIMEOUT experiment_id={fault['experiment_id']} request_id={request_id}",
                flush=True,
            )
            return Response(
                content=json.dumps({"detail": "upstream timeout (fault injected)"}),
                status_code=504,
                media_type="application/json",
                headers={
                    "X-ChaosPilot-Gateway": "fault-engine",
                    "X-ChaosPilot-Request-Id": request_id,
                    "X-ChaosPilot-Fault": fault["fault_type"],
                },
            )

    target = registry[service]["url"].rstrip("/")
    url = f"{target}/{path}"
    if request.url.query:
        url = f"{url}?{request.url.query}"

    excluded = {
        "host", "content-length", "connection", "accept-encoding",
        "x-operator-token", "x-gateway-control-token",
    }
    headers = {
        key: value
        for key, value in request.headers.items()
        if key.lower() not in excluded
    }
    headers["X-ChaosPilot-Request-Id"] = request_id

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(UPSTREAM_TIMEOUT_SECONDS), follow_redirects=False
    ) as client:
        try:
            upstream = await client.request(
                request.method, url, content=await request.body(), headers=headers
            )
        except httpx.TimeoutException:
            raise HTTPException(status_code=504, detail="upstream timeout") from None
        except httpx.RequestError:
            raise HTTPException(status_code=502, detail="upstream unavailable") from None

    response_headers = {
        key: value
        for key, value in upstream.headers.items()
        if key.lower()
        not in {"content-length", "content-encoding", "transfer-encoding", "connection"}
    }
    response_headers["X-ChaosPilot-Gateway"] = "fault-engine"
    response_headers["X-ChaosPilot-Request-Id"] = request_id
    if fault is not None:
        response_headers["X-ChaosPilot-Fault"] = fault["fault_type"]
    print(
        f"gateway proxy service={service} method={request.method} "
        f"path=/{path} status={upstream.status_code} request_id={request_id}",
        flush=True,
    )
    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=response_headers,
    )
