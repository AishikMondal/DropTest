"""Phase 2 integration checks. Run inside the Compose network from the backend container."""

import os
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
GATEWAY = os.getenv("TEST_GATEWAY_URL", "http://gateway:8080")
CONTROL = os.environ["GATEWAY_CONTROL_TOKEN"]
OPERATOR = os.environ["OPERATOR_TOKEN"]
HEADERS = {"X-Gateway-Control-Token": CONTROL}


def gateway_post(path, json=None, headers=None):
    return httpx.post(f"{GATEWAY}{path}", json=json, headers=headers, timeout=15)


def gateway_get(path, headers=None):
    return httpx.get(f"{GATEWAY}{path}", headers=headers, timeout=15)


def gateway_delete(path, headers=None):
    return httpx.delete(f"{GATEWAY}{path}", headers=headers, timeout=15)


def clear_active_fault():
    response = gateway_get("/internal/faults", headers=HEADERS)
    if response.status_code != 200:
        return
    body = response.json()
    fault = body.get("active_fault")
    if fault:
        gateway_delete(f"/internal/faults/{fault['experiment_id']}", headers=HEADERS)


@pytest.fixture(autouse=True)
def cleanup_fault():
    clear_active_fault()
    yield
    clear_active_fault()


def apply_fault(experiment_id=None, target="payment", fault_type="UNAVAILABLE",
                params=None, duration_seconds=10):
    experiment_id = experiment_id or f"exp-{uuid.uuid4().hex[:12]}"
    payload = {
        "experiment_id": experiment_id,
        "target": target,
        "fault_type": fault_type,
        "params": params or {},
        "duration_seconds": duration_seconds,
    }
    return experiment_id, gateway_post("/internal/faults", json=payload, headers=HEADERS)


def test_normal_checkout_succeeds():
    response = httpx.post(
        f"{BACKEND}/api/v1/checkout/transactions",
        json={"transaction_id": "txn-phase2-normal"},
        timeout=15,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "completed"
    assert body["dependencies"]["payment"]["http_status"] == 200
    assert body["dependencies"]["inventory"]["http_status"] == 200


def test_latency_increases_response_time():
    baseline_start = time.perf_counter()
    baseline = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-baseline-latency"},
        timeout=15,
    )
    baseline_elapsed = time.perf_counter() - baseline_start
    assert baseline.status_code == 200, baseline.text

    _, apply = apply_fault(
        target="payment", fault_type="LATENCY",
        params={"latency_ms": 1000}, duration_seconds=15,
    )
    assert apply.status_code == 201, apply.text

    start = time.perf_counter()
    injected = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-latency"},
        timeout=15,
    )
    elapsed = time.perf_counter() - start
    assert injected.status_code == 200, injected.text
    assert elapsed >= baseline_elapsed + 0.8, (baseline_elapsed, elapsed)


def test_timeout_causes_caller_deadline_to_expire():
    _, apply = apply_fault(
        target="payment", fault_type="TIMEOUT",
        params={"timeout_ms": 6000}, duration_seconds=15,
    )
    assert apply.status_code == 201, apply.text

    start = time.perf_counter()
    response = httpx.post(
        f"{BACKEND}/api/v1/checkout/transactions",
        json={"transaction_id": "txn-timeout"},
        timeout=20,
    )
    elapsed = time.perf_counter() - start
    # The checkout dependency deadline is 4000ms; a 6000ms hold must trip it.
    assert elapsed < 12, f"checkout should fail near 4s deadline, took {elapsed}s"
    if response.status_code == 200:
        body = response.json()
        assert body["dependencies"]["payment"]["http_status"] != 200
        assert body["dependencies"]["inventory"]["http_status"] == 200
    else:
        # Checkout may surface the dependency timeout as a gateway error.
        assert response.status_code in (502, 504), response.text


def test_unavailable_returns_503_for_selected_dependency_only():
    _, apply = apply_fault(
        target="payment", fault_type="UNAVAILABLE", duration_seconds=15,
    )
    assert apply.status_code == 201, apply.text

    payment = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-unavailable"},
        timeout=10,
    )
    assert payment.status_code == 503, payment.text

    inventory = httpx.post(
        f"{GATEWAY}/proxy/inventory/api/v1/transactions",
        json={"transaction_id": "txn-unavailable-inv"},
        timeout=10,
    )
    assert inventory.status_code == 200, inventory.text


def test_manual_stop_restores_normal_behaviour():
    exp_id, apply = apply_fault(target="payment", fault_type="UNAVAILABLE", duration_seconds=60)
    assert apply.status_code == 201, apply.text

    blocked = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-manual-stop"},
        timeout=10,
    )
    assert blocked.status_code == 503

    cleared = gateway_delete(f"/internal/faults/{exp_id}", headers=HEADERS)
    assert cleared.status_code == 200, cleared.text

    restored = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-manual-restored"},
        timeout=10,
    )
    assert restored.status_code == 200, restored.text


def test_automatic_expiry_restores_normal_behaviour():
    _, apply = apply_fault(target="payment", fault_type="UNAVAILABLE", duration_seconds=10)
    assert apply.status_code == 201, apply.text

    blocked = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-expiry-blocked"},
        timeout=10,
    )
    assert blocked.status_code == 503

    time.sleep(11)

    restored = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-expiry-restored"},
        timeout=10,
    )
    assert restored.status_code == 200, restored.text


def test_invalid_targets_parameters_and_unauthorized_requests_rejected():
    bad_target, resp = apply_fault(target="checkout", fault_type="UNAVAILABLE")
    assert resp.status_code == 400, resp.text

    _, resp = apply_fault(target="payment", fault_type="LATENCY", params={"latency_ms": 50})
    assert resp.status_code == 400, resp.text

    _, resp = apply_fault(target="payment", fault_type="TIMEOUT", params={"timeout_ms": 1000})
    assert resp.status_code == 400, resp.text

    _, resp = apply_fault(target="payment", fault_type="UNAVAILABLE", duration_seconds=5)
    assert resp.status_code == 400, resp.text

    _, resp = apply_fault(target="payment", fault_type="UNAVAILABLE", duration_seconds=121)
    assert resp.status_code == 400, resp.text

    no_auth = gateway_post("/internal/faults", json={
        "experiment_id": "exp-noauth", "target": "payment",
        "fault_type": "UNAVAILABLE", "params": {}, "duration_seconds": 10,
    })
    assert no_auth.status_code == 401

    wrong_auth = gateway_get("/internal/faults", headers={"X-Gateway-Control-Token": "wrong"})
    assert wrong_auth.status_code == 401

    op_auth = gateway_get("/internal/faults", headers={"X-Operator-Token": OPERATOR})
    assert op_auth.status_code == 401


def test_concurrent_activation_cannot_create_multiple_active_faults():
    def attempt(i):
        exp_id = f"exp-concurrent-{i}-{uuid.uuid4().hex[:6]}"
        return gateway_post("/internal/faults", json={
            "experiment_id": exp_id, "target": "payment",
            "fault_type": "UNAVAILABLE", "params": {}, "duration_seconds": 15,
        }, headers=HEADERS)

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(attempt, range(8)))

    created = [r for r in results if r.status_code == 201]
    rejected = [r for r in results if r.status_code == 409]
    assert len(created) == 1, [r.status_code for r in results]
    assert len(rejected) == 7, [r.status_code for r in results]

    status = gateway_get("/internal/faults", headers=HEADERS)
    assert status.status_code == 200
    assert status.json()["active_fault"] is not None


def test_duplicate_replayed_and_stale_control_requests_handled_safely():
    exp_id, apply = apply_fault(target="payment", fault_type="UNAVAILABLE", duration_seconds=15)
    assert apply.status_code == 201, apply.text

    # Duplicate activation cannot extend expiration.
    _, dup = apply_fault(experiment_id=exp_id, target="payment", fault_type="UNAVAILABLE", duration_seconds=60)
    assert dup.status_code in (400, 409), dup.text

    cleared = gateway_delete(f"/internal/faults/{exp_id}", headers=HEADERS)
    assert cleared.status_code == 200

    # Cleared experiment ID cannot reactivate within current gateway process.
    _, replay = apply_fault(experiment_id=exp_id, target="payment", fault_type="UNAVAILABLE", duration_seconds=10)
    assert replay.status_code in (400, 409), replay.text

    # Stale stop cannot clear newer fault.
    exp_new, apply_new = apply_fault(target="inventory", fault_type="UNAVAILABLE", duration_seconds=15)
    assert apply_new.status_code == 201
    stale = gateway_delete(f"/internal/faults/{exp_id}", headers=HEADERS)
    assert stale.status_code in (404, 409), stale.text
    status = gateway_get("/internal/faults", headers=HEADERS)
    assert status.json()["active_fault"]["experiment_id"] == exp_new


def test_timeout_does_not_forward_after_withhold():
    _, apply = apply_fault(
        target="payment", fault_type="TIMEOUT",
        params={"timeout_ms": 5000}, duration_seconds=15,
    )
    assert apply.status_code == 201, apply.text

    start = time.perf_counter()
    response = httpx.post(
        f"{GATEWAY}/proxy/payment/api/v1/transactions",
        json={"transaction_id": "txn-timeout-no-forward"},
        timeout=15,
    )
    elapsed = time.perf_counter() - start
    assert elapsed >= 4.8, elapsed
    assert response.status_code == 504, response.text
    assert response.headers.get("X-ChaosPilot-Fault") == "TIMEOUT"
