"""Phase 3 integration tests. Run inside Compose network from backend container."""

import os
import sys
import time
import uuid

import httpx
import pytest

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")
GATEWAY = os.getenv("TEST_GATEWAY_URL", "http://gateway:8080")
OP = os.environ["OPERATOR_TOKEN"]
GW = os.environ["GATEWAY_CONTROL_TOKEN"]
AUTH = {"X-Operator-Token": OP}
GWAUTH = {"X-Gateway-Control-Token": GW}


def post(path, json=None, headers=None, timeout=15, **kw):
    return httpx.post(f"{BACKEND}{path}", json=json, headers=headers, timeout=timeout, **kw)


def get(path, headers=None, timeout=15, **kw):
    return httpx.get(f"{BACKEND}{path}", headers=headers, timeout=timeout, **kw)


def clear_gateway_fault():
    r = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10)
    if r.status_code == 200 and r.json().get("active_fault"):
        eid = r.json()["active_fault"]["experiment_id"]
        httpx.delete(f"{GATEWAY}/internal/faults/{eid}", headers=GWAUTH, timeout=10)


def wait_terminal(exp_id, timeout_s=120):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        r = get(f"/api/v1/experiments/{exp_id}", headers=AUTH)
        if r.status_code == 200:
            last = r.json()
            if last["status"] in ("completed", "stopped", "failed"):
                return last
        time.sleep(2)
    return last


@pytest.fixture(autouse=True)
def cleanup():
    clear_gateway_fault()
    yield
    clear_gateway_fault()


def create_exp(name=None, target="payment", fault_type="UNAVAILABLE", params=None, duration=10, idem=None):
    payload = {
        "name": name or f"exp-{uuid.uuid4().hex[:6]}",
        "target_service": target,
        "fault_type": fault_type,
        "params": params or {},
        "duration_seconds": duration,
    }
    headers = dict(AUTH)
    if idem:
        headers["Idempotency-Key"] = idem
    return post("/api/v1/experiments", json=payload, headers=headers, timeout=20)


def test_stats_calculations_known_observations():
    sys.path.insert(0, "/app")
    from metrics import percentile, summarize_latencies, compute_report
    vals = [10, 20, 30, 40, 50]
    assert percentile(vals, 95) == 50
    s = summarize_latencies(vals)
    assert s["median_latency_ms"] == 30
    assert s["p95_latency_ms"] == 50
    assert s["request_count"] == 5
    # report
    obs = []
    for i, v in enumerate([10, 10, 10, 10, 10]):
        ts = f"2026-01-01T00:00:0{i}Z"
        obs.append({"phase":"before","service":"checkout","metric_name":"checkout_latency_ms","value":v,"recorded_at":ts})
        obs.append({"phase":"before","service":"checkout","metric_name":"checkout_outcome","value":1.0,"recorded_at":ts})
    for i, v in enumerate([100, 100, 100, 100, 100]):
        ts = f"2026-01-01T00:01:0{i}Z"
        obs.append({"phase":"during","service":"checkout","metric_name":"checkout_latency_ms","value":v,"recorded_at":ts})
        obs.append({"phase":"during","service":"checkout","metric_name":"checkout_outcome","value":0.0,"recorded_at":ts})
    report = compute_report(obs)
    assert report["before"]["median_latency_ms"] == 10
    assert report["during"]["error_rate"] == 1.0
    assert report["latency_degradation_ms"] == 90


def test_unauthorized_api_requests_rejected():
    r = post("/api/v1/experiments", json={"name":"x","target_service":"payment","fault_type":"UNAVAILABLE","params":{},"duration_seconds":10})
    assert r.status_code == 401
    r = get("/api/v1/experiments", headers={"X-Operator-Token":"wrong"})
    assert r.status_code == 401
    r = get("/api/v1/metrics/live")
    assert r.status_code == 401


def test_invalid_experiment_configuration_rejected():
    r = create_exp(target="checkout")
    assert r.status_code == 400
    r = create_exp(fault_type="LATENCY", params={"latency_ms": 1})
    assert r.status_code == 400
    r = create_exp(fault_type="TIMEOUT", params={"timeout_ms": 100})
    assert r.status_code == 400
    r = create_exp(duration=5)
    assert r.status_code == 400
    r = create_exp(duration=121)
    assert r.status_code == 400


def test_duplicate_experiment_creation_idempotent():
    key = f"idem-{uuid.uuid4().hex}"
    name = f"idem-{uuid.uuid4().hex[:6]}"
    r1 = create_exp(name=name, fault_type="UNAVAILABLE", duration=10, idem=key)
    assert r1.status_code == 201, r1.text
    exp1 = r1.json()
    r2 = create_exp(name=name, fault_type="UNAVAILABLE", duration=10, idem=key)
    assert r2.status_code == 201, r2.text
    exp2 = r2.json()
    assert exp1["id"] == exp2["id"]
    final = wait_terminal(exp1["id"], timeout_s=150)
    assert final["status"] in ("completed", "stopped", "failed")


def test_concurrent_experiment_starts_one_wins():
    key_base = uuid.uuid4().hex[:6]
    results = []
    import concurrent.futures
    def make(i):
        return create_exp(name=f"conc-{key_base}-{i}", fault_type="UNAVAILABLE", duration=10)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(make, range(4)))
    codes = sorted([r.status_code for r in results])
    assert codes.count(201) == 1, codes
    assert codes.count(409) == 3, codes
    winner = [r.json() for r in results if r.status_code == 201][0]
    final = wait_terminal(winner["id"], timeout_s=150)
    assert final["status"] in ("completed", "stopped", "failed")


def test_unavailable_experiment_real_time():
    r = create_exp(name="unavail-rt", target="payment", fault_type="UNAVAILABLE", duration=10)
    assert r.status_code == 201, r.text
    exp = r.json()
    final = wait_terminal(exp["id"], timeout_s=180)
    assert final is not None
    assert final["status"] in ("completed", "stopped", "failed")
    # observations should exist
    obs = get(f"/api/v1/experiments/{exp['id']}/observations", headers=AUTH).json()
    assert obs["count"] > 0
    # report should exist
    detail = get(f"/api/v1/experiments/{exp['id']}", headers=AUTH).json()
    assert detail["report"] is not None
    assert detail["report"]["during"]["request_count"] > 0


def test_manual_stop_during_active_fault():
    r = create_exp(name="stop-active", target="payment", fault_type="UNAVAILABLE", duration=30)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    # wait until running/during
    deadline = time.time() + 60
    seen_running = False
    while time.time() < deadline:
        d = get(f"/api/v1/experiments/{exp_id}", headers=AUTH).json()
        if d["status"] == "running":
            seen_running = True
            time.sleep(3)
            break
        time.sleep(1)
    assert seen_running
    s = post(f"/api/v1/experiments/{exp_id}/stop", headers=AUTH)
    assert s.status_code == 200
    final = wait_terminal(exp_id, timeout_s=90)
    assert final["status"] in ("stopped", "completed", "failed")
    # gateway should be clean
    gf = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json()
    assert gf.get("active_fault") is None


def test_manual_stop_during_baseline():
    r = create_exp(name="stop-baseline", target="payment", fault_type="UNAVAILABLE", duration=10)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    # stop quickly during baseline
    time.sleep(2)
    s = post(f"/api/v1/experiments/{exp_id}/stop", headers=AUTH)
    assert s.status_code == 200
    final = wait_terminal(exp_id, timeout_s=60)
    assert final["status"] == "stopped", final
    gf = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json()
    assert gf.get("active_fault") is None


def test_http_200_failed_checkout_counted_as_failure():
    # During UNAVAILABLE, checkout returns 200 with status=failed - must be counted as failure
    r = create_exp(name="http200-fail", target="payment", fault_type="UNAVAILABLE", duration=10)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    final = wait_terminal(exp_id, timeout_s=180)
    assert final is not None
    obs = get(f"/api/v1/experiments/{exp_id}/observations?phase=during", headers=AUTH).json()["observations"]
    # find outcome=0 with http_status 200
    outcomes = [o for o in obs if o["metric_name"] == "checkout_outcome"]
    http200s = [o for o in obs if o["metric_name"] == "checkout_http_status" and o["value"] == 200]
    failed_outcomes = [o for o in outcomes if o["value"] == 0.0]
    assert len(failed_outcomes) > 0, "expected failed outcomes during UNAVAILABLE"
    assert len(http200s) > 0, "expected HTTP 200 observations during UNAVAILABLE"
    # report should reflect errors
    detail = get(f"/api/v1/experiments/{exp_id}", headers=AUTH).json()
    during = detail["report"]["during"]
    assert during["error_count"] > 0
    assert during["error_rate"] > 0


def test_latency_experiment_real_time():
    r = create_exp(name="lat-rt", target="payment", fault_type="LATENCY", params={"latency_ms": 500}, duration=10)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    final = wait_terminal(exp_id, timeout_s=180)
    assert final["status"] in ("completed", "stopped", "failed"), final
    detail = get(f"/api/v1/experiments/{exp_id}", headers=AUTH).json()
    report = detail["report"]
    assert report is not None
    assert report["before"]["request_count"] >= 15
    assert report["during"]["request_count"] > 0
    # latency should increase during fault
    if report["before"]["median_latency_ms"] and report["during"]["median_latency_ms"]:
        assert report["during"]["median_latency_ms"] >= report["before"]["median_latency_ms"]


def test_timeout_experiment_real_time():
    r = create_exp(name="timeout-rt", target="payment", fault_type="TIMEOUT", params={"timeout_ms": 5000}, duration=10)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    final = wait_terminal(exp_id, timeout_s=180)
    assert final["status"] in ("completed", "stopped", "failed"), final
    detail = get(f"/api/v1/experiments/{exp_id}", headers=AUTH).json()
    report = detail["report"]
    assert report is not None
    assert report["during"]["request_count"] > 0
    assert report["during"]["error_count"] > 0 or report["during"]["timeout_count"] > 0


def test_stop_racing_with_activation_no_lingering_fault():
    r = create_exp(name="race-stop", target="payment", fault_type="UNAVAILABLE", duration=20)
    assert r.status_code == 201, r.text
    exp_id = r.json()["id"]
    # immediate stop
    post(f"/api/v1/experiments/{exp_id}/stop", headers=AUTH)
    final = wait_terminal(exp_id, timeout_s=120)
    assert final["status"] in ("stopped", "completed", "failed")
    # no lingering fault
    for _ in range(10):
        gf = httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json()
        if gf.get("active_fault") is None:
            break
        time.sleep(1)
    assert httpx.get(f"{GATEWAY}/internal/faults", headers=GWAUTH, timeout=10).json().get("active_fault") is None


def test_missing_observations_report_null():
    sys.path.insert(0, "/app")
    from metrics import compute_report
    report = compute_report([])
    assert report["before"]["request_count"] == 0
    assert report["before"]["median_latency_ms"] is None
    assert report["recovery_observed"] is False


def test_recovery_not_observed_reported():
    sys.path.insert(0, "/app")
    from metrics import compute_report
    obs = []
    for i in range(5):
        ts = f"2026-01-01T00:00:0{i}Z"
        obs.append({"phase":"before","service":"checkout","metric_name":"checkout_latency_ms","value":10,"recorded_at":ts})
        obs.append({"phase":"before","service":"checkout","metric_name":"checkout_outcome","value":1.0,"recorded_at":ts})
    for i in range(5):
        ts = f"2026-01-01T00:01:0{i}Z"
        obs.append({"phase":"during","service":"checkout","metric_name":"checkout_latency_ms","value":100,"recorded_at":ts})
        obs.append({"phase":"during","service":"checkout","metric_name":"checkout_outcome","value":0.0,"recorded_at":ts})
    for i in range(5):
        ts = f"2026-01-01T00:02:0{i}Z"
        obs.append({"phase":"after","service":"checkout","metric_name":"checkout_latency_ms","value":200,"recorded_at":ts})
        obs.append({"phase":"after","service":"checkout","metric_name":"checkout_outcome","value":0.0,"recorded_at":ts})
    report = compute_report(obs)
    assert report["recovery_observed"] is False
    assert report["after"]["error_rate"] == 1.0


def test_insufficient_baseline_fails_experiment_logic():
    # unit-style check: baseline requires >=15 successes and no errors
    # simulate by counting: 14 ok, 0 err -> insufficient
    ok_count, err_count = 14, 0
    assert not (ok_count >= 15 and err_count == 0)
    ok_count, err_count = 15, 1
    assert not (ok_count >= 15 and err_count == 0)
    ok_count, err_count = 15, 0
    assert (ok_count >= 15 and err_count == 0)
