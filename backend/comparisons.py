"""Deterministic comparisons of persisted reviewed-demo experiment runs."""

from __future__ import annotations

import hashlib
import json
import uuid

import db
import imports
from experiment_manager import ConflictError, NotFoundError


CONFIG_FIELDS = (
    "target_service",
    "fault_type",
    "fault_params",
    "duration_seconds",
    "workload_id",
    "assertion_id",
    "runtime_config",
)


def _read_saved(comparison_id: str) -> dict | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT result_json FROM comparison_reports WHERE id=?",
            (comparison_id,),
        ).fetchone()
    return json.loads(row["result_json"]) if row else None


def _phase_summary(experiment: dict, phase: str) -> dict:
    stats = (experiment.get("report") or {}).get(phase)
    if not stats:
        raise ConflictError(f"{phase} observations are unavailable for {experiment['id']}")
    return stats


def _analysis(baseline: dict, candidate: dict) -> dict:
    before_a = _phase_summary(baseline, "before")
    during_a = _phase_summary(baseline, "during")
    during_b = _phase_summary(candidate, "during")
    report_a = baseline.get("report") or {}
    report_b = candidate.get("report") or {}
    recovery_a = bool((baseline.get("report") or {}).get("recovery_observed"))
    recovery_b = bool((candidate.get("report") or {}).get("recovery_observed"))
    facts = [
        {
            "kind": "observed",
            "metric": "application_failure_rate",
            "baseline": during_a.get("error_rate"),
            "candidate": during_b.get("error_rate"),
            "baseline_requests": during_a.get("request_count", 0),
            "candidate_requests": during_b.get("request_count", 0),
        },
        {
            "kind": "observed",
            "metric": "latency_degradation_ms",
            "baseline": report_a.get("latency_degradation_ms"),
            "candidate": report_b.get("latency_degradation_ms"),
        },
        {
            "kind": "observed",
            "metric": "fault_phase_median_latency_ms",
            "baseline": during_a.get("median_latency_ms"),
            "candidate": during_b.get("median_latency_ms"),
        },
        {
            "kind": "observed",
            "metric": "fault_phase_timeout_count",
            "baseline": during_a.get("timeout_count"),
            "candidate": during_b.get("timeout_count"),
        },
        {
            "kind": "observed",
            "metric": "fault_phase_timeout_rate",
            "baseline": (during_a.get("timeout_count", 0) / during_a["request_count"]) if during_a.get("request_count") else None,
            "candidate": (during_b.get("timeout_count", 0) / during_b["request_count"]) if during_b.get("request_count") else None,
        },
        {
            "kind": "observed",
            "metric": "recovery_observed",
            "baseline": recovery_a,
            "candidate": recovery_b,
        },
        {
            "kind": "observed",
            "metric": "insufficient_samples",
            "baseline": {phase: (report_a.get(phase) or {}).get("request_count", 0) for phase in ("before", "during", "after") if (report_a.get(phase) or {}).get("insufficient_data")},
            "candidate": {phase: (report_b.get(phase) or {}).get("request_count", 0) for phase in ("before", "during", "after") if (report_b.get(phase) or {}).get("insufficient_data")},
        },
    ]
    suspected_causes = []
    recommendations = []
    if during_b.get("error_rate") is not None and during_a.get("error_rate") is not None:
        if during_b["error_rate"] > during_a["error_rate"]:
            recommendations.append({
                "kind": "suggested_remedy",
                "text": "Inspect the candidate dependency-failure path; its observed application failure rate increased under the same fault.",
                "evidence_metric": "application_failure_rate",
            })
        elif during_b["error_rate"] < during_a["error_rate"]:
            suspected_causes.append({
                "kind": "suspected_cause",
                "metric": "failure_propagation",
                "text": "The baseline application failure rate fell in the candidate under the same dependency fault; this is consistent with the failure being contained by application behavior.",
            })
            recommendations.append({
                "kind": "suggested_remedy",
                "text": "Retain the candidate's observed failure handling and add a regression assertion for the same dependency fault.",
                "evidence_metric": "application_failure_rate",
            })
    if recovery_a and not recovery_b:
        recommendations.append({
            "kind": "suggested_remedy",
            "text": "Investigate why the candidate did not meet the recorded recovery criterion after fault removal.",
            "evidence_metric": "recovery_observed",
        })
    if during_a.get("insufficient_data") or during_b.get("insufficient_data"):
        recommendations.append({
            "kind": "data_limit",
            "text": "Treat this comparison as provisional: at least one fault phase has fewer than five latency samples.",
            "evidence_metric": "request_count",
        })
    return {
        "label": "Rule-based analysis",
        "facts": facts,
        "suspected_causes": suspected_causes,
        "recommendations": recommendations,
    }


def create_comparison(manager, baseline_id: str, candidate_id: str) -> dict:
    if baseline_id == candidate_id:
        raise ConflictError("choose two different experiment runs")
    baseline = manager.get_experiment(baseline_id)
    candidate = manager.get_experiment(candidate_id)
    if not baseline or not candidate:
        raise NotFoundError("experiment not found")
    if baseline.get("status") != "completed" or candidate.get("status") != "completed":
        raise ConflictError("both experiments must be completed")

    imported_a = imports.get_import(str(baseline.get("import_id") or ""))
    imported_b = imports.get_import(str(candidate.get("import_id") or ""))
    if not imported_a or not imported_b or imported_a["source_type"] != "reviewed_demo" or imported_b["source_type"] != "reviewed_demo":
        raise ConflictError("only completed reviewed-demo fixture runs can be compared")
    if imported_a["project"] != imported_b["project"]:
        raise ConflictError("runs must use the same reviewed repository identity")
    if imported_a["sha"] == imported_b["sha"]:
        raise ConflictError("runs must use different fixture source revisions")

    config_a = {key: baseline.get(key) for key in CONFIG_FIELDS}
    config_b = {key: candidate.get(key) for key in CONFIG_FIELDS}
    if any(value is None for value in config_a.values()) or any(value is None for value in config_b.values()):
        raise ConflictError("runs are not comparable: legacy run is missing execution configuration")
    if config_a != config_b:
        raise ConflictError("runs are not comparable: workload, fault, duration, assertion or runtime config differs")

    fingerprint_config = {"project": imported_a["project"], **config_a}
    fingerprint = hashlib.sha256(
        json.dumps(fingerprint_config, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    existing = None
    with db.connect() as conn:
        row = conn.execute(
            "SELECT result_json FROM comparison_reports WHERE baseline_experiment_id=? AND candidate_experiment_id=?",
            (baseline_id, candidate_id),
        ).fetchone()
        if row:
            existing = json.loads(row["result_json"])
    if existing:
        return existing

    before_a = _phase_summary(baseline, "before")
    before_b = _phase_summary(candidate, "before")
    during_a = _phase_summary(baseline, "during")
    during_b = _phase_summary(candidate, "during")
    if any(
        stats.get("insufficient_data") or stats.get("error_rate") is None
        for stats in (before_a, before_b, during_a, during_b)
    ):
        classification = "Insufficient data"
    elif during_b["error_rate"] < during_a["error_rate"]:
        classification = "Improved"
    elif during_b["error_rate"] > during_a["error_rate"]:
        classification = "Regressed"
    elif during_b.get("timeout_count", 0) / during_b["request_count"] < during_a.get("timeout_count", 0) / during_a["request_count"]:
        classification = "Improved"
    elif during_b.get("timeout_count", 0) / during_b["request_count"] > during_a.get("timeout_count", 0) / during_a["request_count"]:
        classification = "Regressed"
    else:
        latency_a = during_a.get("median_latency_ms")
        latency_b = during_b.get("median_latency_ms")
        tolerance = max(10.0, abs(latency_a or 0.0) * 0.05)
        if latency_a is None or latency_b is None:
            classification = "Insufficient data"
        elif latency_a - latency_b > tolerance:
            classification = "Improved"
        elif latency_b - latency_a > tolerance:
            classification = "Regressed"
        else:
            classification = "Unchanged"

    comparison_id = f"cmp_{uuid.uuid4().hex[:12]}"
    result = {
        "id": comparison_id,
        "project": imported_a["project"],
        "fingerprint": fingerprint,
        "configuration": fingerprint_config,
        "classification": classification,
        "baseline": {
            "experiment_id": baseline_id,
            "revision": imported_a["revision"],
            "revision_kind": imported_a["revision_kind"],
            "commit_sha": imported_a["sha"],
            "report": baseline["report"],
        },
        "candidate": {
            "experiment_id": candidate_id,
            "revision": imported_b["revision"],
            "revision_kind": imported_b["revision_kind"],
            "commit_sha": imported_b["sha"],
            "report": candidate["report"],
        },
        "analysis": _analysis(baseline, candidate),
        "created_at": db.utc_now(),
    }
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO comparison_reports (id, baseline_experiment_id, candidate_experiment_id, project, fingerprint, result_json, created_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (comparison_id, baseline_id, candidate_id, imported_a["project"], fingerprint,
             json.dumps(result, sort_keys=True), result["created_at"]),
        )
    return result


def get_comparison(comparison_id: str) -> dict | None:
    return _read_saved(comparison_id)