import { useEffect, useRef, useState } from "react";
import type { SphyraClient } from "../SphyraClient";
import { SphyraError } from "../errors";
import { onAppActive } from "../map/appState";
import type { TileConfigResponse } from "../types";

export interface TileConfigState {
  data: TileConfigResponse | null;
  loading: boolean;
  error: SphyraError | null;
}

/** Refetch this far ahead of expiry so a fresh URL is always ready before the old one dies. */
const REFRESH_LEAD_MS = 5 * 60 * 1000;
/** Wall-clock backstop: a long timer is late after the phone slept or the app was in the background (B-S-1.0.0-009). */
const CHECK_INTERVAL_MS = 60 * 1000;
/** Never refetch faster than this, also when the server or a clock ahead makes every config look expired. */
const MIN_REFETCH_MS = 60 * 1000;

function toSphyraError(err: unknown): SphyraError {
  return err instanceof SphyraError
    ? err
    : new SphyraError("UNKNOWN", err instanceof Error ? err.message : "Unknown error");
}

/**
 * Fetches the signed tile config on mount and refetches 5 minutes before `expiresAt` (Unix epoch
 * *seconds*). Besides the timer, the expiry is checked against the wall clock when the app returns to the
 * foreground and every minute. A failed refetch keeps the last config and is retried on the next check.
 * Everything is cleared on unmount to avoid setState-after-unmount.
 */
export function useTileConfig(client: SphyraClient): TileConfigState {
  const [state, setState] = useState<TileConfigState>({
    data: null,
    loading: true,
    error: null,
  });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let expiresAtMs: number | null = null;

    const clearTimer = (): void => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const load = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await client.getTileConfig();
        if (cancelled) return;
        expiresAtMs = data.expiresAt * 1000;
        setState({ data, loading: false, error: null });
        clearTimer();
        // Never sooner than a minute: a config that is already (nearly) expired must not refetch in a tight loop.
        const delay = Math.max(MIN_REFETCH_MS, expiresAtMs - Date.now() - REFRESH_LEAD_MS);
        timerRef.current = setTimeout(() => {
          void load();
        }, delay);
      } catch (err) {
        if (cancelled) return;
        // Keep the last config: its links may still work, and the next check retries.
        setState((prev) => ({ data: prev.data, loading: false, error: toSphyraError(err) }));
      } finally {
        inFlight = false;
      }
    };

    const check = (): void => {
      if (expiresAtMs === null || expiresAtMs - Date.now() <= REFRESH_LEAD_MS) void load();
    };

    void load();
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    const offActive = onAppActive(check);

    return () => {
      cancelled = true;
      clearTimer();
      clearInterval(interval);
      offActive();
    };
  }, [client]);

  return state;
}
