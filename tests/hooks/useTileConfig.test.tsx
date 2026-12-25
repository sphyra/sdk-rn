import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useTileConfig } from "../../src/hooks/useTileConfig";
import { SphyraError } from "../../src/errors";
import type { SphyraClient } from "../../src/SphyraClient";
import type { TileConfigResponse } from "../../src/types";
import { __emitAppState } from "../stubs/react-native";

function mockClient(
  over: Partial<Record<"reverseGeocode" | "getTileConfig", unknown>> = {},
): SphyraClient {
  return {
    reverseGeocode: vi.fn(),
    getTileConfig: vi.fn(),
    ...over,
  } as unknown as SphyraClient;
}

/** A tile-config fixture whose expiry is `secondsFromNow` ahead of the (fake) clock. */
function tileFixture(secondsFromNow: number): TileConfigResponse {
  return {
    tileUrlTemplate: "http://127.0.0.1:4000/tiles/{z}/{x}/{y}?sig=abc",
    styleUrl: "http://127.0.0.1:4000/api/v1/map-style.json",
    expiresAt: Math.floor(Date.now() / 1000) + secondsFromNow,
    attribution: "© OpenStreetMap contributors",
  };
}

/** Flush pending promise microtasks under fake timers without advancing real delays. */
async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useTileConfig", () => {
  it("T1 — fetches on mount and returns data", async () => {
    const fixture = tileFixture(3600);
    const getTileConfig = vi.fn().mockResolvedValue(fixture);
    const client = mockClient({ getTileConfig });

    const { result } = renderHook(() => useTileConfig(client));
    await flush();

    expect(result.current.data).toEqual(fixture);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(getTileConfig).toHaveBeenCalledTimes(1);
  });

  it("T2 — auto-refreshes 5 minutes before expiry", async () => {
    // 10 minutes out -> refresh scheduled at +5 min. Second response is far in the
    // future so the refetch does not immediately reschedule into a tight loop.
    const getTileConfig = vi
      .fn()
      .mockResolvedValueOnce(tileFixture(600))
      .mockResolvedValue(tileFixture(100_000));
    const client = mockClient({ getTileConfig });

    renderHook(() => useTileConfig(client));
    await flush();
    expect(getTileConfig).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    });

    expect(getTileConfig).toHaveBeenCalledTimes(2);
  });

  it("T3 — clears the refresh timer on unmount", async () => {
    const getTileConfig = vi.fn().mockResolvedValue(tileFixture(600));
    const client = mockClient({ getTileConfig });

    const { unmount } = renderHook(() => useTileConfig(client));
    await flush();
    expect(getTileConfig).toHaveBeenCalledTimes(1);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });

    // No refetch after unmount, and no setState-after-unmount warning.
    expect(getTileConfig).toHaveBeenCalledTimes(1);
  });

  it("T4 — surfaces a SphyraError from the fetch", async () => {
    const err = new SphyraError("UPSTREAM", "boom", 503);
    const getTileConfig = vi.fn().mockRejectedValue(err);
    const client = mockClient({ getTileConfig });

    const { result } = renderHook(() => useTileConfig(client));
    await flush();

    expect(result.current.error).toBe(err);
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  // B-S-1.0.0-009: a long timer is late after the phone slept or the app was in the background.
  // "Sleep" moves the wall clock without running any timer.
  it("H1 — after sleeping past the expiry, coming to the foreground fetches a new config", async () => {
    const first = tileFixture(3600);
    const getTileConfig = vi.fn().mockResolvedValue(first);
    const client = mockClient({ getTileConfig });
    const { result } = renderHook(() => useTileConfig(client));
    await flush();
    vi.setSystemTime(Date.now() + 56 * 60_000);
    const second = { ...tileFixture(3600), tileUrlTemplate: "http://127.0.0.1:4000/tiles/{z}/{x}/{y}?sig=new" };
    getTileConfig.mockResolvedValue(second);
    await act(async () => {
      __emitAppState("active");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getTileConfig).toHaveBeenCalledTimes(2);
    expect(result.current.data?.tileUrlTemplate).toContain("sig=new");
  });

  it("H2 — a failed refetch keeps the last config and retries on the next check", async () => {
    const first = tileFixture(3600);
    const getTileConfig = vi.fn().mockResolvedValue(first);
    const client = mockClient({ getTileConfig });
    const { result } = renderHook(() => useTileConfig(client));
    await flush();
    getTileConfig.mockRejectedValue(new SphyraError("NETWORK", "offline"));
    vi.setSystemTime(Date.now() + 56 * 60_000);
    await act(async () => {
      __emitAppState("active");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.data).toEqual(first);
    expect(result.current.error).toBeInstanceOf(SphyraError);
    getTileConfig.mockResolvedValue(tileFixture(100_000));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getTileConfig).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });
});
