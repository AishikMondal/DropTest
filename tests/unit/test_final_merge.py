"""Pure and SQLite checks for final branch integration (no Docker needed)."""
import asyncio
from pathlib import Path
from datetime import datetime, timedelta, timezone
import httpx
import pytest
import advisor
import db
import metrics
import imports
from experiment_manager import ExperimentManager


def test_missing_dependency_does_not_invent_a_plan():
    with pytest.raises(ValueError, match="eligible"):
        advisor.suggest_plan({"dependencies": [], "timeouts": "unknown"}, use_ai=False)


def test_discovery_identifies_nonfixture_metadata(tmp_path):
    (tmp_path / "main.py").write_text('from fastapi import FastAPI\napp = FastAPI()\n@app.get("/tasks")\ndef tasks():\n    return os.getenv("NOTIFICATION_URL")\n')
    (tmp_path / "Dockerfile").write_text("FROM python:3.12\n")
    found = advisor.discover(tmp_path)
    assert "notification" in found["observed_dependency_names"]
    assert found["dependencies"] == []
    assert "Dockerfile" in found["runtime_files"]


def test_plan_hash_alone_does_not_allow_different_fault_intensity():
    plan = {"plan_hash":"same", "target_service":"inventory", "fault_type":"LATENCY", "duration_seconds":10, "max_p95_latency_ms":500,"max_error_rate_pct":5,"max_recovery_seconds":10}
    run = {"id":"a", "commit_sha":"a"*40,"project":"owner/repo","plan":plan,"fault_params":{"latency_ms":100},"report":None,"status":"completed"}
    other = {**run,"id":"b","commit_sha":"b"*40,"fault_params":{"latency_ms":1000}}
    assert advisor.compare(run,other)["same_plan"] is False
    assert advisor.compare(run,other)["resilience_improved"] is False


def test_zero_outcomes_do_not_report_success():
    stats = metrics.compute_report([{"phase":"before","metric_name":"checkout_latency_ms","value":12,"recorded_at":"2026-11-29T00:00:00Z"}])["before"]
    assert stats["error_rate"] is None


def test_observed_rate_uses_interarrival_intervals():
    rows = []
    for second in (0,1,2):
        ts=(datetime(2026,11,29,tzinfo=timezone.utc)+timedelta(seconds=second)).isoformat()
        for metric,value in (("checkout_latency_ms",10),("checkout_outcome",1)):
            rows.append({"phase":"during","metric_name":metric,"value":value,"recorded_at":ts})
    assert metrics.compute_report(rows)["during"]["throughput_rps"] == 1.0


def test_plan_and_runtime_are_persisted_together(tmp_path, monkeypatch):
    monkeypatch.setattr(db,"DB_PATH",tmp_path/"merge.db")
    db.init_db()
    fake={"id":"imp_1234","project":"DropTest/reviewed-fixture","sha":"a"*40,"status":"ready","source_type":"reviewed_demo","revision":"commit-a","revision_kind":"source_tree","created_at":"2026-11-29T00:00:00Z"}
    monkeypatch.setattr(imports,"get_import",lambda _:fake)
    manager=ExperimentManager({"inventory": {}})
    async def no_run(*args): pass
    monkeypatch.setattr(manager,"_run_experiment",no_run)
    async def scenario():
        plan={"target_service":"inventory","fault_type":"UNAVAILABLE","duration_seconds":10,"plan_hash":"x"}
        exp=await manager.create_experiment({"name":"merge-check","target_service":"inventory","fault_type":"UNAVAILABLE","duration_seconds":10,"params":{},"import_id":fake["id"],"plan":plan})
        found=manager.get_experiment(exp["id"])
        assert found["plan"] == plan
        assert found["duration_seconds"]==10
        assert found["runtime_config"]["runner_network"]=="sandbox"
        assert found["source_type"]=="reviewed_demo"
    asyncio.run(scenario())


def test_cgroup_telemetry_reports_measured_values_and_missing_data(tmp_path):
    import importlib.util
    spec = importlib.util.spec_from_file_location('runner_telemetry', Path(__file__).resolve().parents[2]/'runner'/'telemetry.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    (tmp_path/'cpu.stat').write_text('usage_usec 500000\nuser_usec 300000\n')
    (tmp_path/'memory.current').write_text('104857600\n')
    (tmp_path/'memory.max').write_text('805306368\n')
    result = module.read_cgroup(tmp_path)
    assert result['cpu_usage_usec']==500000
    assert result['memory_bytes']==104857600
    assert result['memory_limit_bytes']==805306368
    (tmp_path/'memory.current').unlink()
    assert module.read_cgroup(tmp_path)['memory_bytes'] is None


def test_runner_telemetry_cpu_rate_is_delta_and_first_sample_unavailable():
    from runner_client import telemetry_values
    first={'cpu_usage_usec':100000,'monotonic_ns':1000000000,'memory_bytes':104857600,'memory_limit_bytes':805306368}
    second={**first,'cpu_usage_usec':350000,'monotonic_ns':2000000000}
    assert telemetry_values(None,first)=={'runner_memory_mib':100.0,'runner_memory_limit_mib':768.0}
    assert telemetry_values(first,second)['runner_cpu_pct']==25.0
    assert 'runner_cpu_pct' not in telemetry_values(second,first)


def test_evidence_never_turns_missing_outcomes_into_pass():
    plan = {"target_service": "payment", "fault_type": "UNAVAILABLE", "max_p95_latency_ms": 1500,
            "max_error_rate_pct": 5, "max_recovery_seconds": 10, "plan_hash": "test"}
    report = {"before": {"request_count": 20, "error_rate": 0, "p95_latency_ms": 30},
              "during": {"request_count": 10, "error_rate": None, "p95_latency_ms": 40},
              "recovery_observed": True, "recovery_time_seconds": 2}
    card = advisor.evidence_card(report, plan)
    assert card["slo"]["status"] == "NO DATA"
    assert card["slo"]["error_rate_ok"] is None
    assert "missing" in card["observation"].lower()


def test_small_passing_sample_is_not_slo_pass():
    plan = {"target_service": "payment", "fault_type": "UNAVAILABLE", "max_p95_latency_ms": 1500,
            "max_error_rate_pct": 5, "max_recovery_seconds": 10, "plan_hash": "test"}
    report = {"before": {"request_count": 20, "error_rate": 0, "p95_latency_ms": 30},
              "during": {"request_count": 2, "error_rate": 0, "p95_latency_ms": 40, "insufficient_data": True},
              "recovery_observed": True, "recovery_time_seconds": 2}
    assert advisor.evidence_card(report, plan)["slo"]["status"] == "NO DATA"
