"""Integration checks that run inside the Compose network from the backend container."""

import os

import httpx
import pytest

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
GATEWAY = os.getenv("TEST_GATEWAY_URL", "http://gateway:8080")
CHECKOUT = os.getenv("TEST_CHECKOUT_URL", "http://checkout:8000")
PAYMENT = os.getenv("TEST_PAYMENT_URL", "http://payment:8000")
INVENTORY = os.getenv("TEST_INVENTORY_URL", "http://inventory:8000")
SERVICES = ("checkout", "payment", "inventory")


def test_backend_health():
    response = httpx.get(f"{BACKEND}/health", timeout=10)
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "ok"
    assert response.json()["api_prefix"] == "/api/v1"


def test_configured_services_are_listed():
    response = httpx.get(f"{BACKEND}/api/v1/services", timeout=10)
    assert response.status_code == 200, response.text
    names = {item["name"] for item in response.json()["services"]}
    assert names == set(SERVICES)
    for item in response.json()["services"]:
        assert "url" not in item


@pytest.mark.parametrize("service", SERVICES)
def test_backend_service_health_uses_gateway(service):
    response = httpx.get(f"{BACKEND}/api/v1/services/{service}/health", timeout=10)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["service"] == service
    assert body["status"] == "ok"
    assert body["via_gateway"] is True
    assert body["gateway_header"] == "fault-engine"
    assert body["gateway_request_id"]


@pytest.mark.parametrize(
    ("base", "service", "expected"),
    [
        (PAYMENT, "payment", "processed"),
        (INVENTORY, "inventory", "reserved"),
    ],
)
def test_payment_and_inventory_respond(base, service, expected):
    response = httpx.post(
        f"{base}/api/v1/transactions",
        json={"transaction_id": f"txn-{service}-direct"},
        timeout=10,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["service"] == service
    assert body["status"] == expected
    assert body["synthetic"] is True


def test_checkout_calls_both_dependencies_through_gateway():
    response = httpx.post(
        f"{CHECKOUT}/api/v1/transactions",
        json={"transaction_id": "txn-checkout-gateway"},
        timeout=10,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "completed"
    assert body["synthetic"] is True
    assert set(body["dependencies"]) == {"payment", "inventory"}

    for name in ("payment", "inventory"):
        dependency = body["dependencies"][name]
        assert dependency["http_status"] == 200
        assert dependency["via_gateway"] is True
        assert dependency["gateway_header"] == "fault-engine"
        assert dependency["gateway_request_id"]


def test_public_checkout_endpoint_returns_real_dependency_outcomes():
    response = httpx.post(
        f"{BACKEND}/api/v1/checkout/transactions",
        json={"transaction_id": "txn-via-backend"},
        timeout=15,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["transaction_id"] == "txn-via-backend"
    assert body["status"] == "completed"
    assert set(body["dependencies"]) == {"payment", "inventory"}


def test_gateway_rejects_unknown_service_name():
    response = httpx.get(f"{GATEWAY}/proxy/not-a-service/health", timeout=10)
    assert response.status_code == 404, response.text
    assert "unknown service" in response.text.lower()


def test_gateway_rejects_url_as_service_name():
    response = httpx.get(f"{GATEWAY}/proxy/http%3A%2F%2Fexample.com/health", timeout=10)
    assert response.status_code == 404, response.text


def test_gateway_marks_proxied_responses():
    response = httpx.get(f"{GATEWAY}/proxy/payment/health", timeout=10)
    assert response.status_code == 200, response.text
    assert response.headers["X-ChaosPilot-Gateway"] == "fault-engine"
    assert response.headers["X-ChaosPilot-Request-Id"]


def test_protected_backend_api_rejects_missing_token():
    response = httpx.get(f"{BACKEND}/api/v1/operator/status", timeout=10)
    assert response.status_code == 401, response.text


def test_protected_backend_api_accepts_operator_token():
    token = os.environ["OPERATOR_TOKEN"]
    response = httpx.get(
        f"{BACKEND}/api/v1/operator/status",
        headers={"X-Operator-Token": token},
        timeout=10,
    )
    assert response.status_code == 200, response.text
    assert response.json()["authorized"] is True


def test_gateway_control_rejects_missing_token():
    response = httpx.get(f"{GATEWAY}/internal/control/status", timeout=10)
    assert response.status_code == 401, response.text


def test_gateway_control_rejects_operator_token():
    token = os.environ["OPERATOR_TOKEN"]
    response = httpx.get(
        f"{GATEWAY}/internal/control/status",
        headers={"X-Operator-Token": token},
        timeout=10,
    )
    assert response.status_code == 401, response.text


def test_gateway_control_accepts_its_own_token():
    token = os.environ["GATEWAY_CONTROL_TOKEN"]
    response = httpx.get(
        f"{GATEWAY}/internal/control/status",
        headers={"X-Gateway-Control-Token": token},
        timeout=10,
    )
    assert response.status_code == 200, response.text
    assert response.json()["control"] == "ready"
    assert set(response.json()["allowlist"]) == set(SERVICES)
