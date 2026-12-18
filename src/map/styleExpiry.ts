import type { SphyraStyle } from "../types";

/** Fetch a new style this far before its first signature ends. */
export const STYLE_REFRESH_LEAD_MS = 5 * 60 * 1000;

/**
 * When the first signed URL in the style stops working, in ms since the epoch, or null when nothing
 * is signed. Tiles are signed for about an hour and glyphs for a week, so the earliest one counts.
 */
export function styleExpiresMs(style: SphyraStyle): number | null {
  const { glyphs, sprite, sources } = style as { glyphs?: unknown; sprite?: unknown; sources?: Record<string, { tiles?: unknown }> };
  const urls = [glyphs, sprite, ...Object.values(sources ?? {}).flatMap((source) => source.tiles ?? [])];
  let first: number | null = null;
  for (const url of urls) {
    const match = typeof url === "string" ? /[?&]expires=(\d+)/.exec(url) : null;
    if (match === null) continue;
    const ms = Number(match[1]) * 1000;
    if (first === null || ms < first) first = ms;
  }
  return first;
}
