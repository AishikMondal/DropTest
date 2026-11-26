"""Internal pass-through gateway. Fault injection is intentionally not implemented yet."""

import json
import os
import re
import secrets
import uuid
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response

REGISTRY_PATH = Path(os.getenv("SERVICE_REGISTRY", "/config/services.json"))
CONTROL_TOKEN = os.getenv("GATEWAY_CONTROL_TOKEN", "")
UPSTREAM_TIMEOUT_SECONDS = float(os.getenv("GATEWAY_UPSTREAM_TIMEOUT_SECONDS", "5"))
PROXY_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]


def load_registry():
    with REGISTRY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)["services"]


registry = load_registry()
app = FastAPI(title="ChaosPilot gateway", version="1.0.0")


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


@app.api_route("/proxy/{service}/{path:path}", methods=PROXY_METHODS)
async def proxy(service: str, path: str, request: Request):
    if not re.fullmatch(r"[a-z][a-z0-9-]*", service) or service not in registry:
        raise HTTPException(status_code=404, detail="unknown service")
    if any(segment in ("", ".", "..") for segment in path.split("/")):
        raise HTTPException(status_code=400, detail="invalid upstream path")

    target = registry[service]["url"].rstrip("/")
    url = f"{target}/{path}"
    if request.url.query:
        url = f"{url}?{request.url.query}"

    excluded = {"host", "content-length", "connection", "accept-encoding"}
    headers = {
        key: value
        for key, value in request.headers.items()
        if key.lower() not in excluded
    }
    request_id = str(uuid.uuid4())
    headers["X-ChaosPilot-Request-Id"] = request_id

    async with httpx.AsyncClient(timeout=httpx.Timeout(UPSTREAM_TIMEOUT_SECONDS)) as client:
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
