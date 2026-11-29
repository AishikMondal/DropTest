"""Host-side checks: only backend and frontend should be reachable from the host."""

import json
import socket
import subprocess
import unittest
from pathlib import Path


def port_open(port, host="127.0.0.1"):
    try:
        with socket.create_connection((host, port), timeout=1):
            return True
    except OSError:
        return False


class HostBoundaryTest(unittest.TestCase):
    def test_compose_config_is_valid(self):
        result = subprocess.run(
            ["docker", "compose", "config", "--quiet"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_backend_is_published_on_loopback(self):
        self.assertTrue(port_open(8000), "backend port 8000 should be reachable")
        result = subprocess.run(
            ["docker", "compose", "ps", "--format", "{{.Service}}|{{.Ports}}"],
            capture_output=True,
            text=True,
            check=True,
        )
        rows = dict(
            line.split("|", 1)
            for line in result.stdout.splitlines()
            if "|" in line
        )
        self.assertIn("127.0.0.1:8000", rows.get("backend", ""))

    def test_frontend_is_published_on_loopback(self):
        self.assertTrue(port_open(3000), "frontend port 3000 should be reachable")
        result = subprocess.run(
            ["docker", "compose", "ps", "--format", "{{.Service}}|{{.Ports}}"],
            capture_output=True,
            text=True,
            check=True,
        )
        rows = dict(
            line.split("|", 1)
            for line in result.stdout.splitlines()
            if "|" in line
        )
        self.assertIn("127.0.0.1:3000", rows.get("frontend", ""))

    def test_internal_ports_are_not_reachable_from_host(self):
        self.assertFalse(port_open(8080), "gateway port must not be published")
        result = subprocess.run(
            ["docker", "compose", "ps", "--format", "{{.Service}}|{{.Ports}}"],
            capture_output=True,
            text=True,
            check=True,
        )
        rows = dict(
            line.split("|", 1)
            for line in result.stdout.splitlines()
            if "|" in line
        )
        for service in ("gateway", "checkout", "payment", "inventory"):
            self.assertNotIn(
                "->",
                rows.get(service, ""),
                f"{service} must not publish a host port",
            )

    def test_no_privileged_mode_or_docker_socket(self):
        text = Path("docker-compose.yml").read_text(encoding="utf-8")
        self.assertNotIn("privileged", text)
        self.assertNotIn("/var/run/docker.sock", text)
        self.assertNotIn("network_mode: host", text)

    def test_compose_declares_seven_application_services(self):
        text = Path("docker-compose.yml").read_text(encoding="utf-8")
        config = json.loads(subprocess.run(
            ["docker", "compose", "config", "--format", "json"],
            capture_output=True,
            text=True,
            check=True,
        ).stdout)
        expected = {"backend", "frontend", "gateway", "checkout", "payment", "inventory", "runner"}
        self.assertEqual(set(config["services"]), expected)
        self.assertIn("services", text)


if __name__ == "__main__":
    unittest.main()
