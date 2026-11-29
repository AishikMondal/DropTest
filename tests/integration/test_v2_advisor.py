"""V2 advisor: static discovery, plan suggestions (rules or Groq), evidence cards and commit comparison.

Adapted from the team's Hacathon AI & evidence engine. Runs inside the backend container.
Groq is replaced by an in-process fake; nothing reaches the network.
"""

import json
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, "/app")

import advisor  # noqa: E402

FIXTURES = Path("/fixtures/chaospilot-fixture")


# ---------- discovery ----------


def test_discovery_reads_the_fixture_without_running_it():
    found = advisor.discover(FIXTURES / "commit-a")
    assert found["framework"] == "FastAPI"
    assert {"method": "GET", "path": "/health"} in found["endpoints"]
    assert {"method": "POST", "path": "/api/v1/transactions"} in found["endpoints"]
    assert found["dependencies"] == ["inventory", "payment"]
    assert found["contract_ok"] is True


def test_discovery_does_not_invent_values(tmp_path):
    (tmp_path / "main.py").write_text("print('hello')\n")
    found = advisor.discover(tmp_path)
    assert found["framework"] is None
    assert found["endpoints"] == []
    assert found["dependencies"] == []
    assert found["contract_ok"] is False
    assert "POST /api/v1/transactions" in found["contract_problems"][0]


def test_discovery_spots_timeouts_in_the_fix():
    assert advisor.discover(FIXTURES / "commit-a")["timeouts"] == "none"
    assert advisor.discover(FIXTURES / "commit-b")["timeouts"] == "set"


# ---------- plans ----------


def test_rules_plan_without_consent_never_calls_groq(monkeypatch):
    def explode(*args, **kwargs):
        raise AssertionError("Groq must not be called without consent")

    monkeypatch.setenv("GROQ_API_KEY", "gsk_test")
    plan = advisor.suggest_plan(advisor.discover(FIXTURES / "commit-a"), use_ai=False, transport=httpx.MockTransport(explode))
    assert plan["planner_source"] == "rules"
    assert plan["target_service"] in ("payment", "inventory")
    assert plan["fault_type"] == "TIMEOUT"  # no timeout in the code: test the slow path first
    assert 10 <= plan["duration_seconds"] <= 120
    assert len(plan["plan_hash"]) == 12


def test_rules_plan_is_deterministic():
    found = advisor.discover(FIXTURES / "commit-a")
    assert advisor.suggest_plan(found, use_ai=False)["plan_hash"] == advisor.suggest_plan(found, use_ai=False)["plan_hash"]


def groq_answer(content: str):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.groq.com"
        sent = json.loads(request.content)
        # Only sanitized metadata leaves: never source code.
        assert "import httpx" not in json.dumps(sent)
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    return httpx.MockTransport(handler)


def test_groq_plan_is_used_when_valid(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_test")
    answer = json.dumps({
        "target_service": "payment", "fault_type": "UNAVAILABLE", "duration_seconds": 30,
        "max_p95_latency_ms": 1500, "max_error_rate_pct": 5.0, "max_recovery_seconds": 10,
        "rationale": "Payment calls have no fallback.",
    })
    plan = advisor.suggest_plan(advisor.discover(FIXTURES / "commit-a"), use_ai=True, transport=groq_answer(answer))
    assert plan["planner_source"].startswith("groq:")
    assert plan["fault_type"] == "UNAVAILABLE" and plan["duration_seconds"] == 30
    assert plan["rationale"] == "Payment calls have no fallback."


@pytest.mark.parametrize(
    "answer",
    [
        "not json at all",
        json.dumps({"target_service": "database", "fault_type": "TIMEOUT", "duration_seconds": 30,
                    "max_p95_latency_ms": 800, "max_error_rate_pct": 5, "max_recovery_seconds": 10}),
        json.dumps({"target_service": "payment", "fault_type": "rm -rf /", "duration_seconds": 30,
                    "max_p95_latency_ms": 800, "max_error_rate_pct": 5, "max_recovery_seconds": 10}),
        json.dumps({"target_service": "payment", "fault_type": "TIMEOUT", "duration_seconds": 9999,
                    "max_p95_latency_ms": 800, "max_error_rate_pct": 5, "max_recovery_seconds": 10}),
    ],
)
def test_bad_groq_answers_fall_back_to_rules(monkeypatch, answer):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_test")
    plan = advisor.suggest_plan(advisor.discover(FIXTURES / "commit-a"), use_ai=True, transport=groq_answer(answer))
    assert plan["planner_source"] == "rules (AI answer rejected)"
    assert plan["fault_type"] in ("LATENCY", "TIMEOUT", "UNAVAILABLE")


def test_no_key_means_rules(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    plan = advisor.suggest_plan(advisor.discover(FIXTURES / "commit-a"), use_ai=True)
    assert plan["planner_source"] == "rules (no AI key configured)"


def test_groq_outage_falls_back(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk_test")

    def down(request):
        raise httpx.ConnectTimeout("down")

    plan = advisor.suggest_plan(advisor.discover(FIXTURES / "commit-a"), use_ai=True, transport=httpx.MockTransport(down))
    assert plan["planner_source"] == "rules (AI unavailable)"


# ---------- evidence ----------


def report(before_err, during_err, during_p95, recovery_s, samples=10):
    return {
        "before": {"request_count": 20, "error_rate": before_err, "p95_latency_ms": 40.0, "median_latency_ms": 30.0},
        "during": {"request_count": samples, "error_rate": during_err, "p95_latency_ms": during_p95, "median_latency_ms": during_p95},
        "after": {"request_count": 3, "error_rate": 0.0, "p95_latency_ms": 41.0},
        "recovery_observed": recovery_s is not None,
        "recovery_time_seconds": recovery_s,
    }


PLAN = {"target_service": "payment", "fault_type": "TIMEOUT", "max_p95_latency_ms": 1500,
        "max_error_rate_pct": 5.0, "max_recovery_seconds": 10, "plan_hash": "abc123def456"}


def test_evidence_flags_a_failing_dependency():
    card = advisor.evidence_card(report(0.0, 1.0, 4047.0, 2.4), PLAN)
    assert "error rate rose from 0% to 100%" in card["observation"]
    assert "payment" in card["hypothesis"]
    assert card["slo"]["status"] == "FAIL"
    assert card["slo"]["error_rate_ok"] is False
    assert "abc123def456" in card["verification"]
    assert card["confidence"].startswith("Moderate")


def test_evidence_passes_a_resilient_run():
    card = advisor.evidence_card(report(0.0, 0.0, 30.0, 2.1, samples=40), PLAN)
    assert card["slo"]["status"] == "PASS"
    assert card["confidence"].startswith("High")


def test_evidence_without_data_says_so():
    card = advisor.evidence_card(None, PLAN)
    assert card["slo"]["status"] == "NO DATA"


def test_compare_shows_the_fix_improved():
    before = {"id": "exp_a", "commit_sha": "a" * 40, "plan": PLAN, "report": report(0.0, 1.0, 4047.0, 2.4)}
    after = {"id": "exp_b", "commit_sha": "b" * 40, "plan": PLAN, "report": report(0.0, 0.0, 30.0, 2.1)}
    result = advisor.compare(before, after)
    assert result["same_plan"] is True
    assert result["improvement"]["error_rate_change_pct"] == -100.0
    assert result["before"]["slo_status"] == "FAIL" and result["after"]["slo_status"] == "PASS"
    assert result["resilience_improved"] is True


def test_compare_warns_when_plans_differ():
    before = {"id": "exp_a", "commit_sha": "a" * 40, "plan": PLAN, "report": report(0.0, 1.0, 4047.0, 2.4)}
    after = {"id": "exp_b", "commit_sha": "b" * 40, "plan": {**PLAN, "plan_hash": "zzz999zzz999"}, "report": report(0.0, 0.0, 30.0, 2.1)}
    assert advisor.compare(before, after)["same_plan"] is False


# ---------- API on the running backend ----------

import os  # noqa: E402
import time  # noqa: E402

from test_v2_runner import OWNER, REPO, SHA_A, SHA_B, make_real_import, make_session, wait_idle  # noqa: E402

BACKEND = os.getenv("TEST_BACKEND_URL", "http://127.0.0.1:8000")


def test_plan_requires_a_session():
    import_id = make_real_import("commit-a", SHA_A)
    assert httpx.get(f"{BACKEND}/api/v1/imports/{import_id}/plan", timeout=10).status_code == 401


def test_plan_needs_consent_for_that_repository():
    import_id = make_real_import("commit-a", SHA_A)
    stranger = make_session("advisor-stranger", "stranger", 98, consent=False)
    assert httpx.get(f"{BACKEND}/api/v1/imports/{import_id}/plan", cookies=stranger, timeout=10).status_code == 403


def test_plan_suggests_from_the_imported_code():
    import_id = make_real_import("commit-a", SHA_A)
    cookies = make_session("advisor-owner", "Soumyabrataop", 7)
    response = httpx.get(f"{BACKEND}/api/v1/imports/{import_id}/plan", cookies=cookies, timeout=10)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["discovery"]["dependencies"] == ["inventory", "payment"]
    assert body["discovery"]["timeouts"] == "none"
    assert body["plan"]["planner_source"] == "rules"
    assert body["plan"]["fault_type"] == "TIMEOUT"
    assert body["ai_available"] in (True, False)


def run_with_plan(import_id: str, cookies: dict, plan: dict) -> dict:
    body = {
        "name": "advisor-run",
        "target_service": plan["target_service"],
        "fault_type": plan["fault_type"],
        "params": {"timeout_ms": 6000} if plan["fault_type"] == "TIMEOUT" else {"latency_ms": 800} if plan["fault_type"] == "LATENCY" else {},
        "duration_seconds": plan["duration_seconds"],
        "import_id": import_id,
        "plan": plan,
    }
    created = httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=body, timeout=10)
    assert created.status_code == 201, created.text
    exp = created.json()
    deadline = time.time() + 180
    while time.time() < deadline:
        exp = httpx.get(f"{BACKEND}/api/v1/experiments/{exp['id']}", cookies=cookies, timeout=5).json()
        if exp["status"] in ("completed", "stopped", "failed"):
            return exp
        time.sleep(3)
    raise AssertionError("experiment did not finish")


PLAN_UNAVAILABLE = {
    "target_service": "payment", "fault_type": "UNAVAILABLE", "duration_seconds": 10,
    "max_p95_latency_ms": 1500, "max_error_rate_pct": 5.0, "max_recovery_seconds": 10,
    "rationale": "test", "planner_source": "rules", "plan_hash": "client-sent-ignored",
}


def test_plan_must_match_the_experiment():
    wait_idle()
    import_id = make_real_import("commit-a", SHA_A)
    cookies = make_session("advisor-owner", "Soumyabrataop", 7)
    body = {"name": "x", "target_service": "inventory", "fault_type": "UNAVAILABLE", "params": {},
            "duration_seconds": 10, "import_id": import_id, "plan": PLAN_UNAVAILABLE}
    assert httpx.post(f"{BACKEND}/api/v1/experiments", cookies=cookies, json=body, timeout=10).status_code == 400


def test_evidence_and_comparison_from_two_real_runs():
    """Commit A fails under payment outage, commit B defers payment. Same plan, measured results."""
    wait_idle()
    cookies = make_session("advisor-owner", "Soumyabrataop", 7)
    before = run_with_plan(make_real_import("commit-a", SHA_A), cookies, PLAN_UNAVAILABLE)
    wait_idle()
    after = run_with_plan(make_real_import("commit-b", SHA_B), cookies, PLAN_UNAVAILABLE)

    assert before["status"] == "completed" and after["status"] == "completed"
    # The server computes the plan hash itself.
    assert before["plan"]["plan_hash"] != "client-sent-ignored"
    assert before["plan"]["plan_hash"] == after["plan"]["plan_hash"]

    assert before["evidence"]["slo"]["status"] == "FAIL"
    assert "error rate rose" in before["evidence"]["observation"]
    assert after["evidence"]["slo"]["error_rate_ok"] is True

    compared = httpx.get(f"{BACKEND}/api/v1/experiments/{before['id']}/compare/{after['id']}", cookies=cookies, timeout=10)
    assert compared.status_code == 200, compared.text
    result = compared.json()
    assert result["same_plan"] is True
    assert result["before"]["commit_sha"] == SHA_A and result["after"]["commit_sha"] == SHA_B
    assert result["improvement"]["error_rate_change_pct"] < 0

    other = make_session("advisor-other", "someone-else", 43)
    assert httpx.get(f"{BACKEND}/api/v1/experiments/{before['id']}/compare/{after['id']}", cookies=other, timeout=10).status_code == 404
