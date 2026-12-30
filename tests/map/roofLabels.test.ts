import { describe, expect, it } from "vitest";
import { applyStyleVariant } from "../../src/map/presets";
import { cameraLabelLayers, occlusionValue, roofLabelValue, type RoofLabelEntry } from "../../src/map/roofLabels";

// 3D labels on the roof (API S-1.0.0-12-004). On React Native the style is JSON, and swapping it on every
// tilt would reload the map, so the lift is baked for the camera pitch the map opens with (the `pitch`
// prop, else the mode's) and again on a mode or pitch-prop change.

const lift = ["interpolate", ["linear"], ["get", "roof"], 0, ["literal", [0, 0]], 200, ["literal", [0, -40]]];
const entry: RoofLabelEntry = { id: "pois", property: "text-offset", base: [0, 1.05], lift };

function roofStyle() {
  return {
    version: 8,
    layers: [{ id: "pois", layout: { "text-offset": roofLabelValue(entry, 60) } }, { id: "buildings-3d", layout: {} }],
    metadata: {
      "sphyra:modes": {
        "2d": { hiddenLayers: ["buildings-3d"], terrain: null, pitch: 0 },
        "3d": { hiddenLayers: [], terrain: null, pitch: 60 },
      },
      "sphyra:roofLabels": { pitch: 60, layers: [entry] },
    },
  };
}

const offset = (style: any) => (style.layers as any[]).find((l) => l.id === "pois").layout["text-offset"];

describe("roofLabelValue", () => {
  it("is the base at pitch 0 and base + sin(pitch) × lift otherwise", () => {
    expect(roofLabelValue(entry, 0)).toEqual([0, 1.05]);
    expect(roofLabelValue(entry, 30)).toEqual(["interpolate", ["linear"], ["get", "roof"], 0, ["literal", [0, 1.05]], 200, ["literal", [0, -18.95]]]);
  });
});

describe("applyStyleVariant lifts roof labels", () => {
  it("for the mode's pitch by default: none in 2D, the 3D pitch in 3D", () => {
    expect(offset(applyStyleVariant(roofStyle() as any, "light", "2d"))).toEqual([0, 1.05]);
    expect(offset(applyStyleVariant(roofStyle() as any, "light", "3d"))).toEqual(roofLabelValue(entry, 60));
  });

  it("for the pitch the camera opens with", () => {
    expect(offset(applyStyleVariant(roofStyle() as any, "light", "3d", 30))).toEqual(roofLabelValue(entry, 30));
  });

  it("leaves a style without the table alone (an older API)", () => {
    const style = roofStyle() as any;
    delete style.metadata["sphyra:roofLabels"];
    expect(offset(applyStyleVariant(style, "light", "2d"))).toEqual(roofLabelValue(entry, 60));
  });
});

describe("occlusionValue", () => {
  it("hides a label where a neighbour rises above the camera's elevation in the direction it looks from", () => {
    expect(occlusionValue(16, 60, 0)).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o8"], -1], ["coalesce", ["get", "o9"], -1]], 20], 0, 1]);
    expect(occlusionValue(16, 45, 90)).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o12"], -1], ["coalesce", ["get", "o13"], -1]], 35], 0, 1]);
    expect(occlusionValue(16, 60, -100)).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o3"], -1], ["coalesce", ["get", "o4"], -1]], 20], 0, 1]);
    expect(occlusionValue(16, 0, 37)).toBe(1);
  });
});

describe("cameraLabelLayers", () => {
  it("groups the lifted and hidden label layers by source, in MapLibre RN style names", () => {
    const style = {
      version: 8,
      layers: [
        { id: "pois", source: "sphyra_pois" },
        { id: "buildings-housenumber-label", source: "sphyra_housenumbers" },
      ],
      metadata: {
        "sphyra:roofLabels": {
          pitch: 60,
          layers: [entry, { id: "gone", property: "text-offset", base: [0, 0], lift }],
          occlusion: { sectors: 16, layers: [{ id: "pois", property: "icon-opacity" }, { id: "buildings-housenumber-label", property: "text-opacity" }] },
        },
      },
    };
    expect(cameraLabelLayers(style as any, 0, 0)).toEqual([
      { source: "sphyra_pois", id: "pois", style: { textOffset: [0, 1.05], iconOpacity: 1 } },
      { source: "sphyra_housenumbers", id: "buildings-housenumber-label", style: { textOpacity: 1 } },
    ]);
  });

  it("is empty for a style without the table", () => {
    expect(cameraLabelLayers({ version: 8, layers: [] } as any, 60, 0)).toEqual([]);
  });
});

