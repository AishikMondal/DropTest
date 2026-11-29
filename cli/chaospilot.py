#!/usr/bin/env python3
"""chaospilot: test uncommitted code against a failing dependency before you commit.

    python chaospilot.py test              # run in your project folder
    python chaospilot.py pack --list       # show which files would be sent
    python chaospilot.py install-hook      # run `test` before every commit

Needs only the Python standard library and a running ChaosPilot (docker compose up).
Settings come from the environment:
    CHAOSPILOT_TOKEN   the OPERATOR_TOKEN from ChaosPilot's .env (required for `test`)
    CHAOSPILOT_URL     the backend, default http://127.0.0.1:8000
    CHAOSPILOT_UI      the dashboard, default http://127.0.0.1:3000

Exit codes: 0 the plan passed, 1 it failed, 2 the test could not run.
Never sent: .git, .env files, keys, virtual environments, node_modules and build output.
"""

from __future__ import annotations

import argparse
import fnmatch
import io
import json
import os
import re
import stat
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

MAX_BYTES = 5 * 1024 * 1024
SKIP_DIRS = {".git", ".hg", ".svn", "node_modules", "venv", ".venv", "env", "__pycache__", ".mypy_cache",
             ".pytest_cache", ".ruff_cache", ".tox", "dist", "build", ".idea", ".vscode", ".taste-skill"}
SKIP_FILES = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*", "*.pyc", ".DS_Store", "Thumbs.db"]
FAULT_PARAMS = {"TIMEOUT": {"timeout_ms": 6000}, "LATENCY": {"latency_ms": 800}, "UNAVAILABLE": {}}
DONE = ("completed", "stopped", "failed")


class CliError(Exception):
    """The test could not run. Exit code 2."""


# ---------- packing ----------


def files_to_send(root: Path) -> list[Path]:
    chosen = []
    for current, dirs, names in os.walk(root):
        dirs[:] = sorted(name for name in dirs if name not in SKIP_DIRS and not Path(current, name).is_symlink())
        for name in sorted(names):
            path = Path(current, name)
            if path.is_symlink() or any(fnmatch.fnmatch(name, pattern) for pattern in SKIP_FILES):
                continue
            chosen.append(path)
    return chosen


def pack(root: Path) -> bytes:
    buffer = io.BytesIO()
    total = 0
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for path in files_to_send(root):
            total += path.stat().st_size
            if total > MAX_BYTES:
                raise CliError("the folder is larger than 5 MB without .git, node_modules and build output")
            archive.add(path, arcname=path.relative_to(root).as_posix(), recursive=False)
    return buffer.getvalue()


# ---------- HTTP ----------


class Api:
    def __init__(self, base: str, token: str):
        self.base = base.rstrip("/")
        self.token = token

    def call(self, method: str, path: str, body: bytes | dict | None = None, content_type: str = "application/json", timeout=30):
        data = json.dumps(body).encode() if isinstance(body, dict) else body
        request = urllib.request.Request(self.base + path, data=data, method=method)
        request.add_header("X-Operator-Token", self.token)
        if data is not None:
            request.add_header("Content-Type", content_type)
        if method == "POST" and path == "/api/v1/experiments":
            request.add_header("Idempotency-Key", str(uuid.uuid4()))
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")
            try:
                detail = json.loads(detail).get("detail", detail)
            except ValueError:
                pass
            if error.code == 401:
                raise CliError("ChaosPilot rejected the token. Set CHAOSPILOT_TOKEN to OPERATOR_TOKEN from its .env.") from None
            if error.code == 409:
                raise CliError("another experiment is running. Wait for it to finish and try again.") from None
            raise CliError(f"{method} {path} failed ({error.code}): {detail}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            raise CliError(f"cannot reach ChaosPilot at {self.base} ({error}). Is it running? Try: docker compose up -d --wait") from None
        return json.loads(raw) if raw else {}


# ---------- output ----------


def line(text: str = "") -> None:
    print(text, flush=True)


def show_evidence(exp: dict) -> None:
    evidence = exp.get("evidence") or {}
    slo = evidence.get("slo", {})
    plan = exp.get("plan") or {}
    line()
    line(f"Result: {slo.get('status', 'NO DATA')}")
    for ok, label in (
        (slo.get("latency_ok"), f"P95 at most {plan.get('max_p95_latency_ms')} ms (was {slo.get('fault_p95_ms')} ms)"),
        (slo.get("error_rate_ok"), f"Error rate at most {plan.get('max_error_rate_pct')}% (was {slo.get('fault_error_rate_pct')}%)"),
        (slo.get("recovery_ok"), f"Recovery within {plan.get('max_recovery_seconds')} s (was {slo.get('recovery_time_seconds')} s)"),
    ):
        if ok is not None:
            line(f"  {'ok  ' if ok else 'FAIL'}  {label}")
    line()
    line(f"Observation:    {evidence.get('observation', '')}")
    if evidence.get("hypothesis"):
        line(f"Likely cause:   {evidence['hypothesis']} (a hypothesis, not proof)")
    line(f"Recommendation: {evidence.get('recommendation', '')}")
    line(f"Confidence:     {evidence.get('confidence', '')}")


def show_comparison(result: dict) -> None:
    before, after = result["before"], result["after"]
    line()
    line("Compared with your previous run of this folder:")
    line(f"  error rate {before['error_rate_pct']}% -> {after['error_rate_pct']}%, "
         f"p95 {before['p95_ms']} ms -> {after['p95_ms']} ms, {before['slo_status']} -> {after['slo_status']}")
    if not result.get("same_plan"):
        line("  (different plans, so only indicative)")
    if result.get("resilience_improved"):
        line("  Resilience improved: this code passes the plan your previous code failed.")


# ---------- commands ----------


def folder_name(root: Path) -> str:
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", root.resolve().name).strip("-.") or "project"
    return name[:100]


def cmd_pack(args) -> int:
    root = Path.cwd()
    for path in files_to_send(root):
        line(path.relative_to(root).as_posix())
    if not args.list:
        line(f"{len(pack(root))} bytes packed")
    return 0


def cmd_test(args) -> int:
    token = os.getenv("CHAOSPILOT_TOKEN", "").strip()
    if not token:
        raise CliError("set CHAOSPILOT_TOKEN to the OPERATOR_TOKEN from ChaosPilot's .env")
    api = Api(os.getenv("CHAOSPILOT_URL", "http://127.0.0.1:8000"), token)
    ui = os.getenv("CHAOSPILOT_UI", "http://127.0.0.1:3000").rstrip("/")
    root = Path.cwd()
    name = args.name or folder_name(root)

    line(f"Packing {root} (nothing under .git, .env or node_modules is sent)")
    imported = api.call("POST", f"/api/v1/local-imports?name={urllib.parse.quote(name)}", pack(root), "application/gzip")
    if imported["status"] != "ready":
        line(f"This code can't run in the sandbox: {imported['reason']}")
        return 2

    suggestion = api.call("GET", f"/api/v1/imports/{imported['id']}/plan{'?use_ai=true' if args.ai else ''}")
    plan = dict(suggestion["plan"])
    edited = False
    for key, value in (("target_service", args.target), ("fault_type", args.fault), ("duration_seconds", args.duration)):
        if value is not None and plan[key] != value:
            plan[key] = value
            edited = True
    if edited:
        plan["planner_source"] = f"{plan['planner_source']}, edited"
    discovery = suggestion["discovery"]
    line(f"Found: {discovery['framework'] or 'no framework'}; dependencies {', '.join(discovery['dependencies']) or 'none found'}")
    if plan.get("rationale") and not edited:
        line(f"Plan ({plan['planner_source']}): {plan['rationale']}")
    elif edited:
        line(f"Plan ({plan['planner_source']}): your settings, with the suggested pass/fail limits.")
    line(f"Breaking {plan['target_service']} with {plan['fault_type']} for {plan['duration_seconds']} s, after a 20 s baseline.")

    exp = api.call("POST", "/api/v1/experiments", {
        "name": f"local {name} {imported['sha'][:7]} {plan['fault_type'].lower()}",
        "target_service": plan["target_service"],
        "fault_type": plan["fault_type"],
        "params": FAULT_PARAMS[plan["fault_type"]],
        "duration_seconds": plan["duration_seconds"],
        "import_id": imported["id"],
        "plan": plan,
    })
    line(f"Watch it live: {ui}/experiments/{exp['id']}")

    seen = None
    try:
        while exp["status"] not in DONE:
            time.sleep(2)
            exp = api.call("GET", f"/api/v1/experiments/{exp['id']}")
            phase = exp.get("phase") or exp["status"]
            if phase != seen:
                line(f"  {phase.lower()}")
                seen = phase
    except KeyboardInterrupt:
        line("Stopping the experiment...")
        api.call("POST", f"/api/v1/experiments/{exp['id']}/stop")
        return 2

    if exp["status"] != "completed" or not exp.get("evidence"):
        reason = next((event.get("message") for event in reversed(exp.get("events", [])) if event.get("message")), "")
        line(f"The experiment {exp['status']}: {reason}")
        return 2
    show_evidence(exp)

    # Compare with the previous finished run of this folder on the same plan.
    runs = api.call("GET", "/api/v1/experiments?limit=50").get("experiments", [])
    previous = next(
        (
            run for run in runs
            if run["id"] != exp["id"] and run.get("project") == exp.get("project") and run.get("status") == "completed"
            and (run.get("plan") or {}).get("plan_hash") == exp["plan"]["plan_hash"]
            and (run.get("commit_sha") or "") != (exp.get("commit_sha") or "")
        ),
        None,
    )
    if previous:
        show_comparison(api.call("GET", f"/api/v1/experiments/{previous['id']}/compare/{exp['id']}"))
    return 0 if exp["evidence"]["slo"]["status"] == "PASS" else 1


HOOK = """#!/bin/sh
# Added by chaospilot install-hook. Tests the code against a failing dependency first.
# Skip once with: git {skip_flag}
if command -v python3 >/dev/null 2>&1; then PY=python3; else PY=python; fi
exec "$PY" "{cli}" test
"""


def cmd_install_hook(args) -> int:
    git_dir = Path.cwd() / ".git"
    if not git_dir.is_dir():
        raise CliError("run this in the top folder of a Git repository")
    hooks = git_dir / "hooks"
    hooks.mkdir(exist_ok=True)
    hook = hooks / args.hook
    if hook.exists() and not args.force:
        raise CliError(f"{hook} already exists. Use --force to replace it.")
    skip = "commit --no-verify" if args.hook == "pre-commit" else "push --no-verify"
    hook.write_text(HOOK.format(cli=Path(__file__).resolve().as_posix(), skip_flag=skip), encoding="utf-8", newline="\n")
    hook.chmod(hook.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    line(f"Installed {hook}. It needs CHAOSPILOT_TOKEN set and ChaosPilot running.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="chaospilot", description="Test code against a failing dependency before you commit.")
    sub = parser.add_subparsers(dest="command", required=True)

    test = sub.add_parser("test", help="run a fault test on the code in this folder")
    test.add_argument("--fault", choices=sorted(FAULT_PARAMS), help="override the suggested fault")
    test.add_argument("--target", choices=["payment", "inventory"], help="override the dependency to break")
    test.add_argument("--duration", type=int, choices=range(10, 121), metavar="10-120", help="fault duration in seconds")
    test.add_argument("--ai", action="store_true", help="ask Groq for the plan (sends framework, route and dependency names, never code)")
    test.add_argument("--name", help="project name in ChaosPilot (default: this folder's name)")
    test.set_defaults(func=cmd_test)

    packer = sub.add_parser("pack", help="show what would be sent")
    packer.add_argument("--list", action="store_true", help="only list the files")
    packer.set_defaults(func=cmd_pack)

    hook = sub.add_parser("install-hook", help="run `test` before every commit (or push)")
    hook.add_argument("--hook", choices=["pre-commit", "pre-push"], default="pre-commit")
    hook.add_argument("--force", action="store_true", help="replace an existing hook")
    hook.set_defaults(func=cmd_install_hook)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except CliError as error:
        print(f"chaospilot: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
