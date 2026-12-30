import type { SphyraStyle } from "../types";

// 3D labels on the roof (API S-1.0.0-12-004). The tiles carry the roof height under each POI and house
// number; the style lists, in metadata["sphyra:roofLabels"], each lifted property with its base and its
// lift for sin(pitch) = 1. Same function as the API's roofLabels.ts and @sphyra/js.

type Offset = [number, number];

export interface RoofLabelEntry {
  id: string;
  property: "icon-offset" | "text-offset";
  base: Offset;
  lift: unknown;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

function mapLiterals(value: unknown, f: (xy: Offset) => Offset): unknown {
  if (!Array.isArray(value)) return value;
  if (value[0] === "literal" && Array.isArray(value[1]) && value[1].length === 2) return ["literal", f(value[1] as Offset)];
  return value.map((child) => mapLiterals(child, f));
}

/** The base plus sin(pitch) × the lift; the plain base at pitch 0. */
export function roofLabelValue(entry: RoofLabelEntry, pitch: number): unknown {
  const s = Math.sin((pitch * Math.PI) / 180);
  if (Math.abs(s) < 1e-6) return [...entry.base];
  return mapLiterals(entry.lift, ([x, y]) => [round(entry.base[0] + s * x), round(entry.base[1] + s * y)]);
}

export function readRoofLabels(style: SphyraStyle): RoofLabelEntry[] {
  const meta = (style as { metadata?: Record<string, unknown> }).metadata;
  const table = meta?.["sphyra:roofLabels"] as { layers?: RoofLabelEntry[] } | undefined;
  return Array.isArray(table?.layers) ? table!.layers : [];
}

type Layer = { id: string; layout?: Record<string, unknown> };

/** Bake the lift for `pitch` into the style's layers, in place. */
export function bakeRoofLabels(style: SphyraStyle, pitch: number): void {
  const layers = ((style as { layers?: Layer[] }).layers ?? []) as Layer[];
  for (const entry of readRoofLabels(style)) {
    const layer = layers.find((l) => l.id === entry.id);
    if (layer) layer.layout = { ...(layer.layout ?? {}), [entry.property]: roofLabelValue(entry, pitch) };
  }
}
