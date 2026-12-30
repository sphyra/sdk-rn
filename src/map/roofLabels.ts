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

// ── Occlusion (API S-1.0.0-12-004, owner round 4) ──────────────────────────────────────────────────
// Roof labels carry o0…o15: for each of 16 directions from north, the elevation angle at which the
// neighbours rise above the label. The camera looks from (bearing + 180°) at 90° − pitch above the
// horizon; where a neighbour rises higher in that direction, the label is hidden. Same function as the API.

export interface OcclusionTarget {
  id: string;
  property: "icon-opacity" | "text-opacity";
}

/** Opacity for a camera: 0 where a neighbour rises above the camera's elevation in its direction, else 1. */
export function occlusionValue(sectors: number, pitch: number, bearing: number): unknown {
  if (pitch < 1) return 1;
  const [k1, k2] = cameraSectors(sectors, bearing);
  // 15° for the label's own height: its text hangs below the anchor and would sit on the roof in front
  const elevation = Math.round(90 - pitch - LABEL_MARGIN_DEG);
  const angle = (k: number) => ["coalesce", ["get", `o${k}`], -1];
  return ["case", [">=", ["max", angle(k1), angle(k2)], elevation], 0, 1];
}

/** Degrees kept free above a neighbour for the label's own height. */
const LABEL_MARGIN_DEG = 15;

/** The two direction sectors around the one the camera looks from (bearing + 180°). */
export function cameraSectors(sectors: number, bearing: number): [number, number] {
  const from = (((bearing + 180) % 360) + 360) % 360;
  const k1 = Math.floor(from / (360 / sectors)) % sectors;
  return [k1, (k1 + 1) % sectors];
}

/** MapLibre React Native style names of the properties set here. */
const RN_NAME: Record<string, string> = {
  "icon-offset": "iconOffset",
  "text-offset": "textOffset",
  "icon-opacity": "iconOpacity",
  "text-opacity": "textOpacity",
};

export interface CameraLabelLayer {
  /** The style source the layer reads, so it can be adopted inside its `<VectorSource>`. */
  source: string;
  id: string;
  style: Record<string, unknown>;
}

/**
 * The label layers the camera changes — lift for the pitch, occlusion for pitch and bearing — grouped
 * per style layer, for `<SymbolLayer>` components that adopt the style's own layers (no style reload).
 * Only layers the style has; empty for a style without the table.
 */
export function cameraLabelLayers(style: SphyraStyle, pitch: number, bearing: number): CameraLabelLayer[] {
  const meta = (style as { metadata?: Record<string, unknown> }).metadata;
  const table = meta?.["sphyra:roofLabels"] as
    | { layers?: RoofLabelEntry[]; occlusion?: { sectors?: number; layers?: OcclusionTarget[] } }
    | undefined;
  if (!table) return [];
  const layers = ((style as { layers?: (Layer & { source?: string })[] }).layers ?? []) as (Layer & { source?: string })[];
  const out: CameraLabelLayer[] = [];
  const at = (id: string): CameraLabelLayer | null => {
    const existing = out.find((l) => l.id === id);
    if (existing) return existing;
    const layer = layers.find((l) => l.id === id);
    if (!layer || typeof layer.source !== "string") return null;
    const created = { source: layer.source, id, style: {} };
    out.push(created);
    return created;
  };
  for (const entry of table.layers ?? []) {
    const target = at(entry.id);
    if (target) target.style[RN_NAME[entry.property]!] = roofLabelValue(entry, pitch);
  }
  const sectors = table.occlusion?.sectors ?? 16;
  for (const occ of table.occlusion?.layers ?? []) {
    const target = at(occ.id);
    if (target) target.style[RN_NAME[occ.property]!] = occlusionValue(sectors, pitch, bearing);
  }
  return out;
}
