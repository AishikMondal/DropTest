import { formatErrorRate, formatMs, formatSeconds, remainingSeconds } from "../api/format";

describe("metric formatting", () => {
  it("converts backend error fractions to percentages exactly once", () => {
    expect(formatErrorRate(0)).toBe("0.0%");
    expect(formatErrorRate(0.1234)).toBe("12.3%");
    expect(formatErrorRate(1)).toBe("100.0%");
    expect(formatErrorRate(null)).toBe("—");
  });

  it("preserves milliseconds and seconds units", () => {
    expect(formatMs(503.56)).toBe("503.6 ms");
    expect(formatSeconds(2.25)).toBe("2.25 s");
    expect(formatMs(null)).toBe("—");
    expect(formatSeconds(undefined)).toBe("—");
  });

  it("derives a countdown from the authoritative fault_activated event", () => {
    const now = Date.now();
    const events = [{ event_type: "fault_activated", occurred_at: new Date(now).toISOString() }];
    expect(remainingSeconds(events, 30)).toBeGreaterThanOrEqual(29);
    expect(remainingSeconds(events, 30)).toBeLessThanOrEqual(30);
    expect(remainingSeconds([], 30)).toBeNull();
    expect(remainingSeconds(events, undefined)).toBeNull();
  });
});
