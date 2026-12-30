import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

// Capture the props handed to the mocked native MapView/Camera so we can assert on them.
const { lastProps, cameraSetCamera } = vi.hoisted(() => ({
  lastProps: {} as { mapView?: any; camera?: any; sources?: Record<string, any>; layers?: Record<string, any> },
  cameraSetCamera: vi.fn(),
}));

vi.mock("@maplibre/maplibre-react-native", async () => {
  const React = await import("react");
  return {
    MapView: (props: any) => {
      lastProps.mapView = props;
      const tiles = props.mapStyle?.sources?.r?.tiles?.[0];
      return React.createElement("div", { "data-testid": "mapview", "data-tiles": tiles ?? "" }, props.children);
    },
    VectorSource: (props: any) => {
      lastProps.sources = { ...(lastProps.sources ?? {}), [props.id]: props };
      return React.createElement("div", { "data-testid": `source-${props.id}` }, props.children);
    },
    SymbolLayer: (props: any) => {
      lastProps.layers = { ...(lastProps.layers ?? {}), [props.id]: props };
      return React.createElement("div", { "data-testid": `layer-${props.id}` });
    },
    Camera: React.forwardRef((props: any, ref: any) => {
      lastProps.camera = props;
      React.useImperativeHandle(ref, () => ({ setCamera: cameraSetCamera }));
      return React.createElement("div", { "data-testid": "camera" });
    }),
  };
});

import { SphyraMap, type SphyraMapHandle } from "../../src/components/SphyraMap";
import { SphyraProvider } from "../../src/context/SphyraProvider";
import { SphyraError } from "../../src/errors";
import type { SphyraClient } from "../../src/SphyraClient";
import { __emitAppState } from "../stubs/react-native";

function fakeStyle() {
  return {
    version: 8,
    light: { anchor: "viewport", color: "#ffffff", intensity: 0.5 },
    layers: [
      { id: "background", paint: { "background-color": "#f5f5f5" } },
      { id: "buildings-3d", layout: {} },
      { id: "terrain-hillshade", layout: {} },
    ],
    metadata: {
      "sphyra:presets": {
        day: {
          light: { anchor: "viewport", color: "#ffffff", intensity: 0.5 },
          layers: { background: { "background-color": "#e8e8e8" } },
        },
        night: {
          light: { anchor: "viewport", color: "#0b1020", intensity: 0.2 },
          layers: { background: { "background-color": "#0b1020" } },
        },
      },
      "sphyra:modes": {
        "2d": { hiddenLayers: ["buildings-3d", "terrain-hillshade"], terrain: null, pitch: 0 },
        "3d": { hiddenLayers: [], terrain: { source: "sphyra_terrain", exaggeration: 1 }, pitch: 45 },
      },
    },
  };
}

function makeClient(getMapStyle = vi.fn().mockResolvedValue(fakeStyle())) {
  return { getMapStyle } as unknown as SphyraClient & { getMapStyle: ReturnType<typeof vi.fn> };
}

const layer = (style: any, id: string) =>
  (style.layers as any[]).find((l) => l.id === id);

beforeEach(() => {
  lastProps.mapView = undefined;
  lastProps.camera = undefined;
  lastProps.sources = undefined;
  lastProps.layers = undefined;
  cameraSetCamera.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("<SphyraMap>", () => {
  it("S1 — renders MapView with the baked style once loaded (preset honoured)", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap preset="night" mode="3d" />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(layer(lastProps.mapView.mapStyle, "background").paint["background-color"]).toBe("#0b1020");
    expect(lastProps.mapView.localIdeographFontFamily).toBe("sans-serif");
  });

  it("S2 — passes camera props (pitch defaults to the mode table value)", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" center={[44.5, 40.18]} zoom={12} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.centerCoordinate).toEqual([44.5, 40.18]);
    expect(lastProps.camera.zoomLevel).toBe(12);
    expect(lastProps.camera.pitch).toBe(45);
  });

  // B-S-1.0.0-008: without a start position MapLibre begins at its own default and animates for 2 s,
  // which showed the sea and loaded every tile on the way.
  it("S2b — starts at the first centre and zoom, and keeps that start when the centre moves", async () => {
    const client = makeClient();
    const map = (center: [number, number]) => (
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" center={center} zoom={2} minZoom={5} bearing={10} />
      </SphyraProvider>
    );
    const { rerender } = render(map([44.5, 40.18]));
    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    const start = { centerCoordinate: [44.5, 40.18], zoomLevel: 5, pitch: 45, heading: 10 };
    expect(lastProps.camera.defaultSettings).toEqual(start);

    rerender(map([43.8, 40.79]));
    expect(lastProps.camera.centerCoordinate).toEqual([43.8, 40.79]);
    expect(lastProps.camera.defaultSettings).toEqual(start);
  });

  it("S2c — sets no start position when the caller gives none", async () => {
    render(
      <SphyraProvider client={makeClient()}>
        <SphyraMap />
      </SphyraProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.defaultSettings).toBeUndefined();
  });

  it("S2d — refreshes before the tile signatures end, and never in a tight loop", async () => {
    vi.useFakeTimers();
    try {
      const signed = (minutes: number) => ({
        ...fakeStyle(),
        glyphs: `https://x/{range}.pbf?expires=${Math.floor(Date.now() / 1000) + 7 * 86_400}`,
        sources: { r: { type: "vector", tiles: [`https://x/{z}/{x}/{y}?expires=${Math.floor(Date.now() / 1000) + minutes * 60}`] } },
      });
      const getMapStyle = vi.fn(async () => signed(60));
      render(
        <SphyraProvider client={makeClient(getMapStyle as never)}>
          <SphyraMap />
        </SphyraProvider>,
      );
      await act(async () => void (await vi.advanceTimersByTimeAsync(54 * 60_000)));
      expect(getMapStyle).toHaveBeenCalledTimes(1);
      // A phone whose clock runs ahead sees every style as expired already.
      getMapStyle.mockImplementation(async () => signed(-30));
      await act(async () => void (await vi.advanceTimersByTimeAsync(61_000)));
      expect(getMapStyle).toHaveBeenCalledTimes(2);
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      expect(getMapStyle.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("S3 — changing mode re-bakes locally without a second getMapStyle call", async () => {
    const client = makeClient();

    const { rerender } = render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" />
      </SphyraProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(layer(lastProps.mapView.mapStyle, "buildings-3d").layout.visibility).toBe("visible");

    rerender(
      <SphyraProvider client={client}>
        <SphyraMap mode="2d" />
      </SphyraProvider>,
    );
    await waitFor(() =>
      expect(layer(lastProps.mapView.mapStyle, "buildings-3d").layout.visibility).toBe("none"),
    );
    expect(client.getMapStyle).toHaveBeenCalledTimes(1);
  });

  it("S4 — onLoad fires from onDidFinishLoadingMap; onRegionChange forwards onRegionDidChange", async () => {
    const client = makeClient();
    const onLoad = vi.fn();
    const onRegionChange = vi.fn();

    render(
      <SphyraProvider client={client}>
        <SphyraMap onLoad={onLoad} onRegionChange={onRegionChange} />
      </SphyraProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());

    act(() => lastProps.mapView.onDidFinishLoadingMap());
    expect(onLoad).toHaveBeenCalledTimes(1);

    const region = { properties: { zoom: 12 } };
    act(() => lastProps.mapView.onRegionDidChange(region));
    expect(onRegionChange).toHaveBeenCalledWith(region);
  });

  it("S5 — fetch failure → onError(SphyraError) and renders nothing", async () => {
    const err = new SphyraError("UPSTREAM", "style boom", 502);
    const client = makeClient(vi.fn().mockRejectedValue(err));
    const onError = vi.fn();

    render(
      <SphyraProvider client={client}>
        <SphyraMap onError={onError} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError.mock.calls[0]![0]).toBeInstanceOf(SphyraError);
    expect(screen.queryByTestId("mapview")).toBeNull();
  });

  it("S6 — the imperative ref exposes a working setCamera that delegates to the Camera", async () => {
    const client = makeClient();
    const ref = createRef<SphyraMapHandle>();

    render(
      <SphyraProvider client={client}>
        <SphyraMap ref={ref} mode="3d" />
      </SphyraProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());

    expect(typeof ref.current?.setCamera).toBe("function");
    act(() => ref.current!.setCamera({ center: [44.6, 40.2], zoom: 14 }));
    expect(cameraSetCamera).toHaveBeenCalledTimes(1);
    expect(cameraSetCamera.mock.calls[0]![0]).toMatchObject({
      centerCoordinate: [44.6, 40.2],
      zoomLevel: 14,
    });
  });

  it("language prop is forwarded to getMapStyle", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap language="ka" />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(client.getMapStyle).toHaveBeenCalledWith(expect.objectContaining({ language: "ka" }));
  });

  it("S7 — minZoom/maxZoom are forwarded to the Camera as minZoomLevel/maxZoomLevel", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap minZoom={3} maxZoom={18} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.minZoomLevel).toBe(3);
    expect(lastProps.camera.maxZoomLevel).toBe(18);
  });

  it("S8 — omitting minZoom/maxZoom leaves the Camera unconstrained (MapLibre defaults)", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.minZoomLevel).toBeUndefined();
    expect(lastProps.camera.maxZoomLevel).toBeUndefined();
  });

  it("S9 — an initial `zoom` below `minZoom` is clamped up to the floor", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap zoom={0} minZoom={3} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.zoomLevel).toBe(3);
  });

  it("S10 — setCamera() through the ref also respects the floor", async () => {
    const client = makeClient();
    const ref = createRef<SphyraMapHandle>();

    render(
      <SphyraProvider client={client}>
        <SphyraMap ref={ref} minZoom={3} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    act(() => ref.current!.setCamera({ zoom: 1 }));

    expect(cameraSetCamera).toHaveBeenCalledWith(expect.objectContaining({ zoomLevel: 3 }));
  });


  it("S11 — maxBounds is forwarded to the Camera in MapLibre's {ne, sw} shape", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap maxBounds={{ ne: [180, 80], sw: [-180, -80] }} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.maxBounds).toEqual({ ne: [180, 80], sw: [-180, -80] });
  });

  it("S12 — omitting maxBounds leaves the Camera unbounded", async () => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap minZoom={3} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("camera")).not.toBeNull());
    expect(lastProps.camera.maxBounds).toBeUndefined();
  });

  // B-S-1.0.0-009: the style must be refreshed by the wall clock, not only by one long timer.
  describe("refresh after sleep (B-S-1.0.0-009)", () => {
    const signedStyle = (minutes: number, tag: string) => ({
      ...fakeStyle(),
      glyphs: `https://x/{range}.pbf?expires=${Math.floor(Date.now() / 1000) + 7 * 86_400}`,
      sources: { r: { type: "vector", tiles: [`https://x/{z}/{x}/{y}?tag=${tag}&expires=${Math.floor(Date.now() / 1000) + minutes * 60}`] } },
    });
    const tilesOf = (props: any) => props.mapStyle.sources.r.tiles[0] as string;
    const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-20T10:55:00Z"));
    });
    afterEach(() => vi.useRealTimers());

    it("M1 — after the phone slept past the expiry, the foreground brings new links to the map", async () => {
      const getMapStyle = vi.fn(async () => signedStyle(60, "old"));
      render(
        <SphyraProvider client={makeClient(getMapStyle as never)}>
          <SphyraMap />
        </SphyraProvider>,
      );
      await flush();
      expect(tilesOf(lastProps.mapView)).toContain("tag=old");
      getMapStyle.mockImplementation(async () => signedStyle(60, "new"));
      vi.setSystemTime(Date.now() + 56 * 60_000);
      await act(async () => {
        __emitAppState("active");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(tilesOf(lastProps.mapView)).toContain("tag=new");
    });

    it("M2 — two maps share one refresh and both get the new links", async () => {
      const getMapStyle = vi.fn(async () => signedStyle(60, "old"));
      const client = makeClient(getMapStyle as never);
      render(
        <SphyraProvider client={client}>
          <SphyraMap />
          <SphyraMap />
        </SphyraProvider>,
      );
      await flush();
      getMapStyle.mockImplementation(async () => signedStyle(60, "new"));
      vi.setSystemTime(Date.now() + 56 * 60_000);
      await act(async () => {
        __emitAppState("active");
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(getMapStyle).toHaveBeenCalledTimes(2);
      const maps = screen.getAllByTestId("mapview");
      expect(maps).toHaveLength(2);
      for (const el of maps) expect(el.getAttribute("data-tiles")).toContain("tag=new");
    });

    it("M3 — moving the camera checks the expiry and still calls the caller's handler", async () => {
      const getMapStyle = vi.fn(async () => signedStyle(60, "old"));
      const onRegionIsChanging = vi.fn();
      render(
        <SphyraProvider client={makeClient(getMapStyle as never)}>
          <SphyraMap onRegionIsChanging={onRegionIsChanging} />
        </SphyraProvider>,
      );
      await flush();
      getMapStyle.mockImplementation(async () => signedStyle(60, "new"));
      vi.setSystemTime(Date.now() + 56 * 60_000);
      await act(async () => {
        lastProps.mapView.onRegionIsChanging({});
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(onRegionIsChanging).toHaveBeenCalledTimes(1);
      expect(getMapStyle).toHaveBeenCalledTimes(2);
      expect(tilesOf(lastProps.mapView)).toContain("tag=new");
    });
  });
});

describe("window facades (S-1.0.0-12-002)", () => {
  it.each([
    [undefined, true],
    [false, false],
  ])("facades prop %s asks the API with facades=%s", async (facades, sent) => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap {...(facades === undefined ? {} : { facades })} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(client.getMapStyle.mock.calls[0]![0]).toEqual(sent ? { facades: true } : {});
  });
});

describe("2D volume fallback (S-1.0.0-12-004)", () => {
  it.each([
    [undefined, { facades: true }],
    [true, { facades: true }],
    [false, { facades: true, volume2d: false }],
  ])("volume2d prop %s asks the API with %j", async (volume2d, sent) => {
    const client = makeClient();

    render(
      <SphyraProvider client={client}>
        <SphyraMap {...(volume2d === undefined ? {} : { volume2d })} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(client.getMapStyle.mock.calls[0]![0]).toEqual(sent);
  });
});

describe("3D labels on the roof (API S-1.0.0-12-004)", () => {
  it("bakes the roof lift for the pitch prop", async () => {
    const style = fakeStyle() as any;
    style.layers.push({ id: "pois", layout: {} });
    style.metadata["sphyra:roofLabels"] = {
      pitch: 60,
      layers: [{ id: "pois", property: "icon-offset", base: [0, 0], lift: ["literal", [0, -10]] }],
    };
    const client = makeClient(vi.fn().mockResolvedValue(style));

    render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" pitch={30} />
      </SphyraProvider>,
    );

    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(layer(lastProps.mapView.mapStyle, "pois").layout["icon-offset"]).toEqual(["literal", [0, -5]]);
  });
});

describe("3D roof labels follow the camera (API S-1.0.0-12-004)", () => {
  function roofStyle() {
    const style = fakeStyle() as any;
    style.layers.push({ id: "pois", source: "sphyra_pois", layout: {}, paint: {} });
    style.metadata["sphyra:roofLabels"] = {
      pitch: 60,
      layers: [{ id: "pois", property: "icon-offset", base: [0, 0], lift: ["literal", [0, -10]] }],
      occlusion: { sectors: 16, layers: [{ id: "pois", property: "text-opacity" }] },
    };
    return style;
  }

  it("adopts the style's label layers inside their source and sets lift and occlusion for the camera", async () => {
    const client = makeClient(vi.fn().mockResolvedValue(roofStyle()));
    render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" pitch={60} bearing={0} />
      </SphyraProvider>,
    );
    await waitFor(() => expect(lastProps.layers?.["pois"]).toBeDefined());
    expect(lastProps.sources?.["sphyra_pois"]).toBeDefined();
    const style = lastProps.layers!["pois"].style;
    expect(style.iconOffset).toEqual(["literal", [0, -8.66]]);
    expect(style.textOpacity).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o8"], -1], ["coalesce", ["get", "o9"], -1]], 20], 0, 1]);
  });

  it("re-lifts and re-hides when the camera tilts or turns, without a new style", async () => {
    const client = makeClient(vi.fn().mockResolvedValue(roofStyle()));
    render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" pitch={60} bearing={0} />
      </SphyraProvider>,
    );
    await waitFor(() => expect(lastProps.layers?.["pois"]).toBeDefined());
    const styleBefore = lastProps.mapView.mapStyle;
    act(() => lastProps.mapView.onRegionDidChange({ properties: { pitch: 30, heading: 90 } }));
    const style = lastProps.layers!["pois"].style;
    expect(style.iconOffset).toEqual(["literal", [0, -5]]);
    expect(style.textOpacity).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o12"], -1], ["coalesce", ["get", "o13"], -1]], 50], 0, 1]);
    expect(lastProps.mapView.mapStyle).toBe(styleBefore);
  });

  it("adds nothing for a style without the table (an older API)", async () => {
    const client = makeClient();
    render(
      <SphyraProvider client={client}>
        <SphyraMap mode="3d" />
      </SphyraProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("mapview")).not.toBeNull());
    expect(lastProps.layers).toBeUndefined();
  });
});

