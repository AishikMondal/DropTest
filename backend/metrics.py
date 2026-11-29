"""Simple statistics for experiment observations."""

from __future__ import annotations

import math
from datetime import datetime
from statistics import fmean, median


def percentile(values: list[float], p: float) -> float | None:
    """Nearest-rank percentile: rank = ceil(p/100 * n), 1-based."""
    if not values:
        return None
    ordered = sorted(values)
    k = max(1, math.ceil((p / 100.0) * len(ordered)))
    return float(ordered[k - 1])


def summarize_latencies(latencies_ms: list[float]) -> dict:
    sample_count = len(latencies_ms)
    p99_available = sample_count >= 100
    if not latencies_ms:
        return {
            "request_count": 0,
            "median_latency_ms": None,
            "p95_latency_ms": None,
            "average_latency_ms": None,
            "p99_latency_ms": None,
            "p99_sample_count": 0,
            "p99_insufficient_data": True,
            "insufficient_data": True,
        }
    return {
        "request_count": sample_count,
        "median_latency_ms": round(float(median(latencies_ms)), 2),
        "p95_latency_ms": round(float(percentile(latencies_ms, 95)), 2),
        "average_latency_ms": round(float(fmean(latencies_ms)), 2),
        "p99_latency_ms": round(float(percentile(latencies_ms, 99)), 2) if p99_available else None,
        "p99_sample_count": sample_count,
        "p99_insufficient_data": not p99_available,
        "insufficient_data": sample_count < 5,
    }


def compute_report(observations: list[dict]) -> dict:
    phases = {"before": [], "during": [], "after": []}
    for obs in observations:
        phase = obs.get("phase")
        if phase in phases and obs.get("metric_name") == "checkout_latency_ms":
            phases[phase].append(obs)

    def phase_stats(rows: list[dict]) -> dict:
        latencies = [float(r["value"]) for r in rows]
        outcomes = [r for r in observations if r.get("phase") == (rows[0]["phase"] if rows else None) and r.get("metric_name") == "checkout_outcome"]
        # outcomes collected separately below
        return summarize_latencies(latencies)

    def phase_full(phase: str) -> dict:
        rows = [o for o in observations if o.get("phase") == phase]
        latencies = [float(o["value"]) for o in rows if o.get("metric_name") == "checkout_latency_ms"]
        outcomes = [float(o["value"]) for o in rows if o.get("metric_name") == "checkout_outcome"]
        timeouts = [o for o in rows if o.get("metric_name") == "checkout_timeout"]
        errors = [o for o in outcomes if o != 1.0]
        timeout_count = len(timeouts)
        request_count = len(outcomes) if outcomes else len(latencies)
        error_rate = round(len(errors) / len(outcomes), 4) if outcomes else None
        stats = summarize_latencies(latencies)
        stats.update({
            "error_count": len(errors),
            "error_rate": error_rate,
            "timeout_count": timeout_count,
            "request_count": request_count,
        })
        request_times = [
            datetime.fromisoformat(row["recorded_at"].replace("Z", "+00:00"))
            for row in rows
            if row.get("metric_name") == "checkout_outcome"
        ]
        elapsed = (max(request_times) - min(request_times)).total_seconds() if len(request_times) > 1 else 0
        stats["throughput_rps"] = round((len(request_times) - 1) / elapsed, 3) if elapsed > 0 else None
        if request_count == 0 or len(outcomes) != len(latencies):
            stats["insufficient_data"] = True
        return stats

    before = phase_full("before")
    during = phase_full("during")
    after = phase_full("after")

    degradation = None
    if before.get("median_latency_ms") is not None and during.get("median_latency_ms") is not None:
        degradation = round(during["median_latency_ms"] - before["median_latency_ms"], 2)

    # recovery time: first time in after phase where 3 consecutive successes met criterion
    recovery_time_s = None
    recovery_observed = False
    b_p95 = before.get("p95_latency_ms")
    if b_p95 is not None:
        threshold = max(2 * b_p95, b_p95 + 100)
        after_rows = [o for o in observations if o.get("phase") == "after" and o.get("metric_name") in ("checkout_latency_ms", "checkout_outcome")]
        # build per-request records by timestamp
        after_lat = [o for o in observations if o.get("phase") == "after" and o.get("metric_name") == "checkout_latency_ms"]
        after_out = {o["recorded_at"]: float(o["value"]) for o in observations if o.get("phase") == "after" and o.get("metric_name") == "checkout_outcome"}
        # pair by recorded_at order
        streak = 0
        fault_end = None
        for e in [o for o in observations if o.get("metric_name") == "fault_cleared_at"]:
            fault_end = e.get("recorded_at")
        # simpler: look at after observations in order, use checkout_latency_ms entries and match outcome by same timestamp
        for o in after_lat:
            ok = after_out.get(o["recorded_at"]) == 1.0
            lat = float(o["value"])
            if ok and lat <= threshold:
                streak += 1
                if streak >= 3 and not recovery_observed:
                    recovery_observed = True
                    # recovery time relative to first after observation
                    if after_lat:
                        try:
                            t0 = datetime.fromisoformat(after_lat[0]["recorded_at"].replace("Z", "+00:00"))
                            t1 = datetime.fromisoformat(o["recorded_at"].replace("Z", "+00:00"))
                            recovery_time_s = round((t1 - t0).total_seconds(), 2)
                        except Exception:
                            recovery_time_s = None
                    break
            else:
                streak = 0

    return {
        "before": before,
        "during": during,
        "after": after,
        "latency_degradation_ms": degradation,
        "recovery_time_seconds": recovery_time_s,
        "recovery_observed": recovery_observed,
        "recovery_threshold_ms": (round(max(2 * b_p95, b_p95 + 100), 2) if b_p95 is not None else None),
    }
