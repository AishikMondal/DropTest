# Agent working agreement

This file is for humans and coding agents working in this repository.

## Current scope

Phase 1 only: core application (backend, gateway, sample services, registry, Compose, tests). Do not implement Phase 2 fault injection, experiments, metrics or frontend without explicit approval.

## Repository map

- `frontend/` — future dashboard on port `3000`
- `backend/` — FastAPI public API on `127.0.0.1:8000`
- `fault-engine/` — internal HTTPX pass-through gateway on `8080`
- `sample-app/` — Checkout, Payment and Inventory services
- `config/services.json` — fixed allowlist used by backend and gateway
- `contracts/` — agreed API, gateway boundary and database schema
- `tests/integration/` — cross-container tests
- `docs/` — phase plan

## Rules

1. Write a failing test before implementing new behaviour; keep tests in `tests/integration/`.
2. Smallest change that fully solves the task. Minimal dependencies. Clear module boundaries.
3. Python `3.12` inside Docker. Pin direct dependencies in each `requirements.txt`.
4. Bounded HTTP timeouts on every outgoing call. Checkout dependency timeout is `4000` ms.
5. Keep the safety rules in `README.md`; never accept arbitrary target URLs.
6. Operator token (`X-Operator-Token`) and gateway control token (`X-Gateway-Control-Token`) are separate secrets. Never commit them.
7. No privileged containers, Docker socket mounts, cloud services, ML or external datasets.
8. Never claim tests passed unless they were actually executed in this workspace.
9. Do not commit or push without explicit user approval.

Explain changes in plain language: say what was added, what was skipped and what risk remains.
