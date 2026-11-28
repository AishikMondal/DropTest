import { useEffect, useRef } from "react";

/**
 * Runs `fn` immediately and then every `intervalMs`, never overlapping calls.
 * Stops on unmount or when `enabled`/deps change. No obsolete timers survive.
 */
export function usePolling(
  fn: () => Promise<void>,
  intervalMs: number,
  enabled: boolean,
  deps: unknown[] = [],
) {
  const saved = useRef(fn);
  saved.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: number | undefined;
    let running = false;

    const tick = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        await saved.current();
      } catch {
        // callers surface their own errors
      } finally {
        running = false;
        if (!cancelled) timer = window.setTimeout(tick, intervalMs);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, intervalMs, ...deps]);
}
