import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHECK_INTERVAL_MS,
  MIN_REFRESH_MS,
  checkMapStyle,
  subscribeMapStyle,
} from "../../src/map/styleRefresher";
import type { SphyraClient } from "../../src/SphyraClient";
import { __appStateListenerCount, __emitAppState } from "../stubs/react-native";

// B-S-1.0.0-009: on Android a long JS timer stops while the phone sleeps and never fires in the background.
// "Sleep" in these tests moves the wall clock (setSystemTime) without running any timer.
const MINUTE = 60_000;
const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);
const flush = () => vi.advanceTimersByTimeAsync(0);

/** A style whose tiles are signed for `minutes` from now (glyphs for a week, like the API). */
function signed(minutes: number, tag = "s") {
  const now = Math.floor(Date.now() / 1000);
  return {
    version: 8,
    tag,
    glyphs: `https://x/{fontstack}/{range}.pbf?sig=a&expires=${now + 7 * 86_400}`,
    sources: { r: { type: "vector", tiles: [`https://x/tiles/r/{z}/{x}/{y}?sig=a&expires=${now + minutes * 60}`] } },
    layers: [],
  };
}

function makeClient(impl: () => Promise<unknown>) {
  const getMapStyle = vi.fn(impl);
  return { client: { getMapStyle } as unknown as SphyraClient, getMapStyle };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T10:55:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("styleRefresher", () => {
  it("R1 — the first subscriber fetches the style and gets it", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(65));
    const onStyle = vi.fn();
    const stop = subscribeMapStyle(client, {}, onStyle);
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(1);
    expect(onStyle).toHaveBeenCalledTimes(1);
    stop();
  });

  it("R2 — after the phone slept past the expiry, coming to the foreground fetches a fresh style at once", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(60, "old"));
    const onStyle = vi.fn();
    const stop = subscribeMapStyle(client, {}, onStyle);
    await flush();
    getMapStyle.mockImplementation(async () => signed(60, "new"));
    sleep(56 * MINUTE);
    __emitAppState("active");
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(2);
    expect(getMapStyle.mock.calls[1]).toEqual([{}, { fresh: true }]);
    expect(onStyle).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "new" }));
    stop();
  });

  it("R3 — a short wall-clock check catches the expiry even when a long timer would still be waiting", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(60));
    const stop = subscribeMapStyle(client, {}, vi.fn());
    await flush();
    sleep(56 * MINUTE);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(getMapStyle).toHaveBeenCalledTimes(2);
    stop();
  });

  it("R4 — checkMapStyle fetches only when due, and once for many calls", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(60));
    const stop = subscribeMapStyle(client, {}, vi.fn());
    await flush();
    checkMapStyle(client, {});
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(1);
    sleep(56 * MINUTE);
    for (let i = 0; i < 20; i++) checkMapStyle(client, {});
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(2);
    stop();
  });

  it("R5 — all maps of one client share one refresh and get the same new style", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(60, "old"));
    const a = vi.fn();
    const b = vi.fn();
    const stopA = subscribeMapStyle(client, {}, a);
    const stopB = subscribeMapStyle(client, {}, b);
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(1);
    getMapStyle.mockImplementation(async () => signed(60, "new"));
    sleep(56 * MINUTE);
    __emitAppState("active");
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(2);
    const newA = a.mock.calls.at(-1)?.[0];
    const newB = b.mock.calls.at(-1)?.[0];
    expect(newA).toMatchObject({ tag: "new" });
    expect(newB).toBe(newA);
    stopA();
    stopB();
  });

  it("R6 — a failed refresh keeps the old style, reports the error and retries later", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(60, "old"));
    const onStyle = vi.fn();
    const onError = vi.fn();
    const stop = subscribeMapStyle(client, {}, onStyle, onError);
    await flush();
    getMapStyle.mockImplementation(async () => {
      throw new Error("offline");
    });
    sleep(56 * MINUTE);
    __emitAppState("active");
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onStyle).toHaveBeenCalledTimes(1);
    getMapStyle.mockImplementation(async () => signed(60, "new"));
    await vi.advanceTimersByTimeAsync(MIN_REFRESH_MS);
    expect(onStyle).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "new" }));
    stop();
  });

  it("R7 — a phone whose clock runs ahead never refetches faster than once a minute", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(-30));
    const stop = subscribeMapStyle(client, {}, vi.fn());
    await flush();
    for (let s = 0; s < 30; s++) {
      checkMapStyle(client, {});
      __emitAppState("active");
      await vi.advanceTimersByTimeAsync(10_000);
    }
    // 1 first fetch + at most 1 per minute over 5 minutes
    expect(getMapStyle.mock.calls.length).toBeLessThanOrEqual(6);
    stop();
  });

  it("R8 — the last unsubscribe stops the checks and the AppState listener", async () => {
    const before = __appStateListenerCount();
    const { client, getMapStyle } = makeClient(async () => signed(60));
    const stop = subscribeMapStyle(client, {}, vi.fn());
    await flush();
    expect(__appStateListenerCount()).toBe(before + 1);
    stop();
    expect(__appStateListenerCount()).toBe(before);
    sleep(56 * MINUTE);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    __emitAppState("active");
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(1);
  });
});

describe("styleRefresher — 2D volume fallback (S-1.0.0-12-004)", () => {
  it("keeps a flat-2D style apart from the default one, and forwards volume2d: false", async () => {
    const { client, getMapStyle } = makeClient(async () => signed(65));
    const stopDefault = subscribeMapStyle(client, { facades: true }, vi.fn());
    const stopFlat = subscribeMapStyle(client, { facades: true, volume2d: false }, vi.fn());
    await flush();
    expect(getMapStyle).toHaveBeenCalledTimes(2);
    expect(getMapStyle.mock.calls.map((call) => call[0])).toEqual([{ facades: true }, { facades: true, volume2d: false }]);
    stopDefault();
    stopFlat();
  });
});
