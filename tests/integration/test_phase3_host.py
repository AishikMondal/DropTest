"""Host-side Phase 3 checks requiring Docker control. Run from repo root."""

import json
import subprocess
import time
import unittest
from pathlib import Path


def load_env():
    env = {}
    for line in Path(".env").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def compose(*args, check=True):
    return subprocess.run(
        ["docker", "compose", *args],
        capture_output=True, text=True, check=check,
    )


def backend_api(method, path, payload=None, timeout=20):
    code = """
import json, os, urllib.request, urllib.error
path, method, payload = json.loads(%r)
tok = os.environ['OPERATOR_TOKEN']
url = 'http://127.0.0.1:8000' + path
data = json.dumps(payload).encode() if payload is not None else None
headers = {'X-Operator-Token': tok}
if data is not None:
    headers['Content-Type'] = 'application/json'
req = urllib.request.Request(url, data=data, headers=headers, method=method)
try:
    r = urllib.request.urlopen(req, timeout=20)
    print(r.status)
    print(r.read().decode())
except urllib.error.HTTPError as e:
    print(e.code)
    print(e.read().decode())
""" % (json.dumps([path, method, payload]),)
    r = compose("exec", "-T", "backend", "python", "-c", code)
    lines = r.stdout.strip().splitlines()
    status = int(lines[0])
    body = json.loads(lines[1]) if len(lines) > 1 else {}
    return status, body


def gateway_api(method, path, payload=None):
    code = """
import json, os, urllib.request, urllib.error
path, method, payload = json.loads(%r)
tok = os.environ['GATEWAY_CONTROL_TOKEN']
url = 'http://gateway:8080' + path
data = json.dumps(payload).encode() if payload is not None else None
headers = {'X-Gateway-Control-Token': tok}
if data is not None:
    headers['Content-Type'] = 'application/json'
req = urllib.request.Request(url, data=data, headers=headers, method=method)
try:
    r = urllib.request.urlopen(req, timeout=10)
    print(r.status)
    print(r.read().decode())
except urllib.error.HTTPError as e:
    print(e.code)
    print(e.read().decode())
""" % (json.dumps([path, method, payload]),)
    r = compose("exec", "-T", "backend", "python", "-c", code)
    lines = r.stdout.strip().splitlines()
    status = int(lines[0])
    body = json.loads(lines[1]) if len(lines) > 1 else {}
    return status, body


def wait_backend():
    for _ in range(40):
        r = compose("exec", "-T", "backend", "python", "-c",
                    "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=2)",
                    check=False)
        if r.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError("backend did not become healthy")


def wait_terminal(exp_id, timeout_s=180):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        status, body = backend_api("GET", f"/api/v1/experiments/{exp_id}")
        if status == 200:
            last = body
            if body.get("status") in ("completed", "stopped", "failed"):
                return body
        time.sleep(2)
    return last


class Phase3HostTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = load_env()
        wait_backend()

    def test_persistence_after_backend_restart(self):
        status, body = backend_api("POST", "/api/v1/experiments", {
            "name": "persist-host",
            "target_service": "payment",
            "fault_type": "UNAVAILABLE",
            "params": {},
            "duration_seconds": 10,
        })
        self.assertEqual(status, 201, body)
        exp_id = body["id"]
        final = wait_terminal(exp_id, timeout_s=180)
        self.assertIn(final["status"], ("completed", "stopped", "failed"))
        compose("restart", "backend")
        wait_backend()
        status, body = backend_api("GET", f"/api/v1/experiments/{exp_id}")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["id"], exp_id)
        self.assertIn(body["status"], ("completed", "stopped", "failed"))
        self.assertGreater(len(body.get("events", [])), 0)

    def test_backend_restart_during_experiment_marks_failed_and_reconciles(self):
        status, body = backend_api("POST", "/api/v1/experiments", {
            "name": "restart-mid",
            "target_service": "payment",
            "fault_type": "UNAVAILABLE",
            "params": {},
            "duration_seconds": 60,
        })
        self.assertEqual(status, 201, body)
        exp_id = body["id"]
        # wait until running
        for _ in range(60):
            s, b = backend_api("GET", f"/api/v1/experiments/{exp_id}")
            if s == 200 and b.get("status") == "running":
                break
            time.sleep(1)
        compose("restart", "backend")
        wait_backend()
        # interrupted experiment should be failed
        s, b = backend_api("GET", f"/api/v1/experiments/{exp_id}")
        self.assertEqual(s, 200)
        self.assertEqual(b["status"], "failed", b)
        # gateway should have no active fault
        gs, gb = gateway_api("GET", "/internal/faults")
        self.assertEqual(gs, 200, gb)
        self.assertIsNone(gb.get("active_fault"))

    def test_gateway_restart_during_experiment_handled(self):
        status, body = backend_api("POST", "/api/v1/experiments", {
            "name": "gw-restart-mid",
            "target_service": "payment",
            "fault_type": "UNAVAILABLE",
            "params": {},
            "duration_seconds": 60,
        })
        self.assertEqual(status, 201, body)
        exp_id = body["id"]
        # wait for fault to be active
        for _ in range(60):
            gs, gb = gateway_api("GET", "/internal/faults")
            if gs == 200 and gb.get("active_fault") and gb["active_fault"].get("experiment_id") == exp_id:
                break
            time.sleep(1)
        compose("restart", "gateway")
        # wait for gateway health
        for _ in range(40):
            r = compose("exec", "-T", "gateway", "python", "-c",
                        "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/internal/health',timeout=2)",
                        check=False)
            if r.returncode == 0:
                break
            time.sleep(1)
        final = wait_terminal(exp_id, timeout_s=180)
        self.assertIn(final["status"], ("completed", "stopped", "failed"), final)
        gs, gb = gateway_api("GET", "/internal/faults")
        self.assertEqual(gs, 200)
        self.assertIsNone(gb.get("active_fault"))

    def test_insufficient_baseline_fails(self):
        compose("stop", "payment")
        try:
            status, body = backend_api("POST", "/api/v1/experiments", {
                "name": "bad-baseline",
                "target_service": "payment",
                "fault_type": "UNAVAILABLE",
                "params": {},
                "duration_seconds": 10,
            })
            self.assertEqual(status, 201, body)
            final = wait_terminal(body["id"], timeout_s=120)
            self.assertEqual(final["status"], "failed", final)
            messages = " ".join((e.get("message") or "") for e in final.get("events", []))
            self.assertIn("baseline", messages.lower())
        finally:
            compose("start", "payment")
            # wait healthy
            for _ in range(40):
                r = compose("exec", "-T", "payment", "python", "-c",
                            "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=2)",
                            check=False)
                if r.returncode == 0:
                    break
                time.sleep(1)
            wait_backend()


if __name__ == "__main__":
    unittest.main()