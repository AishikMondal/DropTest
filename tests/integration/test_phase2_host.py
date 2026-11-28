"""Host-side Phase 2 checks requiring Docker control. Run from repo root."""

import json
import os
import subprocess
import time
import unittest
import urllib.request
from pathlib import Path


def load_env():
    env = {}
    for line in Path(".env").read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def http_json(method, url, token=None, payload=None, timeout=10):
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    if token:
        headers["X-Gateway-Control-Token"] = token
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        body = e.read().decode()
        try:
            return e.code, json.loads(body)
        except Exception:
            return e.code, {"raw": body}


def compose(*args, check=True):
    return subprocess.run(
        ["docker", "compose", *args],
        capture_output=True, text=True, check=check,
    )


class Phase2HostTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.env = load_env()
        cls.token = cls.env.get("GATEWAY_CONTROL_TOKEN", "")
        cls.gateway = "http://127.0.0.1:8080"

    def _gateway_url(self, path):
        # Gateway is not published; run requests from inside compose network.
        return path

    def _gw(self, method, path, payload=None):
        code = """
import json, os, urllib.request, urllib.error
path, method, payload = json.loads(%r)
tok = os.environ["GATEWAY_CONTROL_TOKEN"]
url = "http://gateway:8080" + path
data = json.dumps(payload).encode() if payload is not None else None
headers = {"X-Gateway-Control-Token": tok}
if data is not None:
    headers["Content-Type"] = "application/json"
req = urllib.request.Request(url, data=data, headers=headers, method=method)
try:
    r = urllib.request.urlopen(req, timeout=10)
    print(r.status)
    print(r.read().decode())
except urllib.error.HTTPError as e:
    print(e.code)
    print(e.read().decode())
""" % (json.dumps([path, method, payload]),)
        cmd = ["docker", "compose", "exec", "-T", "backend", "python", "-c", code]
        r = subprocess.run(cmd, capture_output=True, text=True, check=True)
        lines = r.stdout.strip().splitlines()
        status = int(lines[0])
        body = json.loads(lines[1]) if len(lines) > 1 else {}
        return status, body

    def test_gateway_restart_clears_active_faults(self):
        status, body = self._gw("POST", "/internal/faults", {
            "experiment_id": "exp-host-restart",
            "target": "payment", "fault_type": "UNAVAILABLE",
            "params": {}, "duration_seconds": 60,
        })
        self.assertEqual(status, 201, body)
        compose("restart", "gateway")
        # wait for health
        for _ in range(30):
            r = compose("exec", "-T", "gateway", "python", "-c",
                        "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/internal/health',timeout=2)",
                        check=False)
            if r.returncode == 0:
                break
            time.sleep(1)
        status, body = self._gw("GET", "/internal/faults")
        self.assertEqual(status, 200, body)
        self.assertIsNone(body.get("active_fault"))

    def test_expiry_works_while_backend_stopped(self):
        status, body = self._gw("POST", "/internal/faults", {
            "experiment_id": "exp-host-expiry",
            "target": "payment", "fault_type": "UNAVAILABLE",
            "params": {}, "duration_seconds": 10,
        })
        self.assertEqual(status, 201, body)
        compose("stop", "backend")
        try:
            time.sleep(12)
            # check from gateway container itself
            r = subprocess.run(
                ["docker", "compose", "exec", "-T", "gateway", "python", "-c",
                 "import json,os,urllib.request; "
                 "tok=os.environ['GATEWAY_CONTROL_TOKEN']; "
                 "req=urllib.request.Request('http://127.0.0.1:8080/internal/faults',"
                 "headers={'X-Gateway-Control-Token':tok}); "
                 "resp=urllib.request.urlopen(req,timeout=10); print(resp.read().decode())"],
                capture_output=True, text=True, check=True,
            )
            body = json.loads(r.stdout.strip())
            self.assertIsNone(body.get("active_fault"))
        finally:
            compose("start", "backend")
            # give backend time to come up
            for _ in range(30):
                r = compose("exec", "-T", "backend", "python", "-c",
                            "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=2)",
                            check=False)
                if r.returncode == 0:
                    break
                time.sleep(1)


if __name__ == "__main__":
    unittest.main()
