# Agent working agreement

This file is for humans and coding agents working in this repository.

## Current scope

V1 Phase 5 is complete in the original report; preserve it. V2 final integration reconciles GitHub main `99dfe6658de0c389e10435930ab3835cc870c2e2` with the supplied local working tree. It includes GitHub App selection, pinned imports, reviewed source execution, optional Groq planning, deterministic evidence, two comparison paths, local CLI, visual pipeline and runner cgroup telemetry. The runtime contract is narrow FastAPI/HTTP, not arbitrary repository execution. Build/test scripts are not executed; do not claim otherwise. See `docs/FINAL-HANDOFF.md` for actual verification and remaining gates.

## Repository map

- `frontend/` — React/Vite/TypeScript dashboard on `127.0.0.1:3000`; Nginx serves build and proxies `/api` same-origin
- `backend/` — FastAPI public API on `127.0.0.1:8000`
- `fault-engine/` — internal HTTPX pass-through gateway on `8080`
- `sample-app/` — Checkout, Payment and Inventory services
- `runner/` — constrained runner for consented imported FastAPI fixtures
- `fixtures/` — reviewed two-commit resilience demo
- `config/services.json` — fixed allowlist used by backend and gateway
- `contracts/` — agreed API, gateway boundary and database schema
- `tests/integration/` — cross-container tests
- `docs/` — phase plan

## Rules

1. Write a failing test before implementing new behaviour; keep cross-container tests in `tests/integration/` and local pure tests in `tests/unit/`.
2. Smallest change that fully solves the task. Minimal dependencies. Clear module boundaries.
3. Python `3.12` inside Docker. Pin direct dependencies in each `requirements.txt`.
4. Bounded HTTP timeouts on every outgoing call. Checkout dependency timeout is `4000` ms.
5. Keep the safety rules in `README.md`; never accept arbitrary target URLs or execute imported code on the host.
6. Operator, gateway control and runner control tokens are three separate secrets. Never commit them.
7. No privileged containers, Docker socket mounts, public multi-tenant execution or unapproved external requests. Groq planning is optional and consented; do not transmit raw repository source.
8. Never claim tests passed unless they were actually executed in this workspace.
9. Do not commit or push without explicit user approval.

Explain changes in plain language: say what was added, what was skipped and what risk remains.
