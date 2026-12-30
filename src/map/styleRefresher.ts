import type { SphyraClient } from "../SphyraClient";
import type { SphyraStyle } from "../types";
import { onAppActive } from "./appState";
import { STYLE_REFRESH_LEAD_MS, styleExpiresMs } from "./styleExpiry";

export type StyleQuery = { language?: string; facades?: boolean; volume2d?: boolean };
export type StyleListener = (style: SphyraStyle) => void;
export type StyleErrorListener = (error: unknown) => void;

/** Never fetch faster than this, also for a phone whose clock runs ahead. */
export const MIN_REFRESH_MS = 60 * 1000;
/**
 * Backstop: wall-clock check while at least one map is subscribed. On Android a JS timer counts a clock that
 * stops while the phone sleeps and fires only in the foreground, so one long timer to the expiry is late
 * (B-S-1.0.0-009). A short one plus the foreground event and camera moves is not.
 */
export const CHECK_INTERVAL_MS = 60 * 1000;

interface Subscriber {
  onStyle: StyleListener;
  onError?: StyleErrorListener;
}

interface Refresher {
  style: SphyraStyle | null;
  subscribers: Set<Subscriber>;
  inFlight: boolean;
  lastFetchAt: number;
  stop: () => void;
  check: () => void;
}

const refreshers = new WeakMap<SphyraClient, Map<string, Refresher>>();

function keyOf(query: StyleQuery): string {
  return `${query.language ?? ""}|${query.facades === true ? "facades" : ""}|${query.volume2d === false ? "flat2d" : ""}`;
}

function queryOf(query: StyleQuery): StyleQuery {
  return {
    ...(query.language !== undefined ? { language: query.language } : {}),
    ...(query.facades === true ? { facades: true } : {}),
    ...(query.volume2d === false ? { volume2d: false } : {}),
  };
}

function isDue(style: SphyraStyle | null, now: number): boolean {
  if (style === null) return true; // the first fetch failed: try again
  const expiresMs = styleExpiresMs(style);
  return expiresMs !== null && now >= expiresMs - STYLE_REFRESH_LEAD_MS;
}

function createRefresher(client: SphyraClient, query: StyleQuery): Refresher {
  const q = queryOf(query);
  const r: Refresher = {
    style: null,
    subscribers: new Set(),
    inFlight: false,
    lastFetchAt: Number.NEGATIVE_INFINITY,
    stop: () => undefined,
    check: () => undefined,
  };

  const fetchStyle = (fresh: boolean): void => {
    if (r.inFlight) return;
    const now = Date.now();
    if (now - r.lastFetchAt < MIN_REFRESH_MS) return;
    r.inFlight = true;
    r.lastFetchAt = now;
    const request = fresh ? client.getMapStyle(q, { fresh: true }) : client.getMapStyle(q);
    request.then(
      (style) => {
        r.inFlight = false;
        r.style = style;
        for (const s of [...r.subscribers]) s.onStyle(style);
      },
      (error: unknown) => {
        r.inFlight = false; // keep the current style; the next check retries
        for (const s of [...r.subscribers]) s.onError?.(error);
      },
    );
  };

  r.check = () => {
    if (isDue(r.style, Date.now())) fetchStyle(r.style !== null);
  };

  const interval = setInterval(r.check, CHECK_INTERVAL_MS);
  const offActive = onAppActive(r.check);
  r.stop = () => {
    clearInterval(interval);
    offActive();
  };

  fetchStyle(false);
  return r;
}

/**
 * Subscribe a map to the shared, self-refreshing style of `client` + `query`. `onStyle` gets the current style at
 * once if it is known, else after the first fetch, and again after every refresh (all maps get the same object).
 * Returns the unsubscribe; the last one stops the checks.
 */
export function subscribeMapStyle(
  client: SphyraClient,
  query: StyleQuery,
  onStyle: StyleListener,
  onError?: StyleErrorListener,
): () => void {
  let byKey = refreshers.get(client);
  if (byKey === undefined) {
    byKey = new Map();
    refreshers.set(client, byKey);
  }
  const key = keyOf(query);
  let r = byKey.get(key);
  if (r === undefined) {
    r = createRefresher(client, query);
    byKey.set(key, r);
  }
  const subscriber: Subscriber = onError !== undefined ? { onStyle, onError } : { onStyle };
  r.subscribers.add(subscriber);
  if (r.style !== null) onStyle(r.style);

  const refresher = r;
  return () => {
    refresher.subscribers.delete(subscriber);
    if (refresher.subscribers.size === 0) {
      refresher.stop();
      if (byKey.get(key) === refresher) byKey.delete(key);
    }
  };
}

/** Cheap wall-clock check (no fetch unless due), e.g. on camera moves. Single-flight. */
export function checkMapStyle(client: SphyraClient, query: StyleQuery): void {
  refreshers.get(client)?.get(keyOf(query))?.check();
}
