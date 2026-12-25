// The clustered container's light lists from the render core (task B24), at the container's interface: on every case of
// the light stage's vectors (`native/render/testdata/lights/lights.vectors.txt`, B9's), a container whose scene has a core
// host with `extraction` on hands Babylon the light data, slices and proxy count that `cullClusteredLights`' own culling
// gives, view for view, and still does when lights move, arrive and go between frames.
//
// How the test knows the core's lists drew: the container under test is given cameras whose frustum planes reach
// everywhere (its own culling would keep lights beside and behind the view), while the core's view rows hold the true
// planes; the reference container culls with the true planes. They are equal only when the core's lists drew.
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIGHT_FLAGS, TABLE_LIGHT, VIEW } from "../core/abi";
import { CoreHost, type FrameClock } from "../core/CoreHost";
import { renderCoreSwitches } from "../core/flags";
import { cullClusteredLights } from "./clusteredLightCulling";
import { coreFeedsOf, offerCoreFeed } from "./coreFeeds";

/** The view rows the mesh feature would have: by scene, the row each camera (by its id) draws. */
const viewRows = new WeakMap<object, Map<string, number>>();
vi.mock("./coreFeeds", async (importOriginal) => {
  const real = await importOriginal<typeof import("./coreFeeds")>();
  return { ...real, coreViewRowsOf: (scene: object) => (viewRows.has(scene) ? { cameraRowOf: (camera: { id: string }) => viewRows.get(scene)!.get(camera.id) ?? -1 } : null) };
});

const VECTORS = fileURLToPath(new URL("../../../../native/render/testdata/lights/lights.vectors.txt", import.meta.url));
const FLOATS = 20;
const SLICES = 16;
const MAX_RANGE = 16383;
const ALL = 0xffffffff;

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const hex = (s: string): number => {
  u32[0] = parseInt(s, 16);
  return f32[0]!;
};

interface View {
  near: number;
  far: number;
  view: number[];
  projection: number[];
  planes: number[];
}
interface Lamp {
  row: number;
  spot: boolean;
  p: [number, number, number];
  range: number;
}
interface Case {
  name: string;
  views: View[];
  lamps: Lamp[];
}

/** The vectors' cases: their views and the lights the core clusters (`lights.vectors.ts`' `clustered`). */
function cases(): Case[] {
  const out: Case[] = [];
  let c: Case | null = null;
  let shadowQuality = 0;
  for (const line of readFileSync(VECTORS, "utf8").split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    if (w[0] === "case") {
      c = { name: w[1]!, views: [], lamps: [] };
      shadowQuality = Number(w[3]);
    } else if (w[0] === "view" && c) {
      const f = w.slice(2).map(hex);
      c.views.push({ near: f[0]!, far: f[1]!, view: f.slice(2, 18), projection: f.slice(18, 34), planes: f.slice(34, 58) });
    } else if (w[0] === "light" && c) {
      const [row, kind, flags, layers, cookie, ies] = w.slice(1, 7).map(Number) as [number, number, number, number, number, number];
      const on = LIGHT_FLAGS.LIVE | LIGHT_FLAGS.ENABLED;
      const clustered =
        (flags & on) === on && (kind === 1 || kind === 2) && layers >>> 0 === ALL && !(shadowQuality !== 0 && flags & LIGHT_FLAGS.CASTS_SHADOWS) && !(flags & LIGHT_FLAGS.CONTACT_SHADOWS) && cookie === 0 && ies === 0;
      if (clustered) c.lamps.push({ row, spot: kind === 2, p: [hex(w[7]!), hex(w[8]!), hex(w[9]!)], range: hex(w[10]!) });
    } else if (w[0] === "end" && c) out.push(c);
  }
  return out;
}

/** A stand-in for Babylon's light, as `lights.vectors.ts` makes it: its `radius` is its row, to know it in the data. */
function lightOf(l: Lamp): Record<string, unknown> {
  const position = new Vector3(...l.p);
  return {
    computeTransformedInformation: () => false,
    position,
    transformedPosition: position,
    getScaledIntensity: () => 1,
    diffuse: { r: 1, g: 0.5, b: 0.25 },
    specular: { r: 1, g: 1, b: 1 },
    range: l.range > 0 ? l.range : Number.MAX_VALUE,
    radius: l.row,
    _inverseSquaredRange: 0,
    getTypeID: () => (l.spot ? 2 : 0),
    direction: new Vector3(0, 0, 1),
    transformedDirection: new Vector3(0, 0, 1),
    exponent: 2,
    _cosHalfAngle: 0.5,
    _lightAngleScale: 1,
    _lightAngleOffset: 0,
    _currentViewDepth: 0,
  };
}

type Plane = { normal: { x: number; y: number; z: number }; d: number };
const planesOf = (p: number[]): Plane[] => [0, 1, 2, 3, 4, 5].map((k) => ({ normal: { x: p[k * 4]!, y: p[k * 4 + 1]!, z: p[k * 4 + 2]! }, d: p[k * 4 + 3]! }));
/** Planes every sphere is inside of. */
const EVERYWHERE: Plane[] = planesOf(new Array(24).fill(0).map((_, i) => (i % 4 === 3 ? 1 : 0)));

function cameraOf(id: string, v: View, planes: Plane[]): Record<string, unknown> {
  return {
    id,
    minZ: v.near,
    maxZ: v.far,
    _frustumPlanes: planes,
    view: Matrix.FromArray(v.view),
    projection: Matrix.FromArray(v.projection),
    getViewMatrix() {
      return this.view;
    },
    getProjectionMatrix() {
      return this.projection;
    },
    _updateFrustumPlanes() {},
  };
}

/** A stand-in for Babylon's container (its internals as `clusteredLightCulling.ts` names them), on `scene`. */
function containerOf(scene: Record<string, unknown>, lights: Record<string, unknown>[]) {
  return {
    _scene: scene,
    _camera: null as unknown,
    _sortedLights: lights,
    _lightDataRenderId: -1,
    _depthSlices: SLICES,
    _sliceScale: 0,
    _sliceBias: 0,
    _sliceRanges: new Float32Array(SLICES * 2),
    _lightDataBuffer: new Float32Array(512 * FLOATS),
    _lightDataTexture: { update() {} },
    _proxyMesh: { thinInstanceCount: 0 },
    _lastBoundLightIndex: null,
    _uniformBuffer: { updateFloat2() {}, updateFloatArray() {}, update() {} },
    _minInverseSquaredRange: 1 / (MAX_RANGE * MAX_RANGE),
    maxRange: MAX_RANGE,
    _updateLightData() {},
    _updateBatches() {
      return { render() {} };
    },
    dispose() {},
  };
}
type Container = ReturnType<typeof containerOf>;

/** A scene stand-in whose frame and render ids the test moves. */
function sceneOf() {
  const ids = { render: 0, frame: 0 };
  const scene = {
    getRenderId: () => ids.render,
    getFrameId: () => ids.frame,
    activeCamera: null,
    useRightHandedSystem: false,
    floatingOriginOffset: Vector3.Zero(),
    getEngine: () => ({ isWebGPU: false, snapshotRendering: false, snapshotRenderingMode: 0, flushFramebuffer() {} }),
  };
  return { scene, ids };
}

/** What a view's draw handed Babylon. */
function drawn(c: Container) {
  const n = c._proxyMesh.thinInstanceCount;
  return { count: n, data: Array.from(c._lightDataBuffer.subarray(0, n * FLOATS)), ranges: Array.from(c._sliceRanges), scale: Math.fround(c._sliceScale), bias: Math.fround(c._sliceBias) };
}

const hosts: CoreHost[] = [];
afterEach(() => {
  for (const h of hosts.splice(0)) h.dispose();
  renderCoreSwitches.extraction = false;
});

/**
 * A scene with a core host, the container under test (cameras that see everywhere) and a reference container (true
 * planes, no host) over the same lights; `frame()` runs the core's frame then draws every view in both.
 */
async function rig(k: Case) {
  const { scene, ids } = sceneOf();
  const ref = sceneOf();
  const lights = k.lamps.map(lightOf);
  const container = containerOf(scene, lights);
  const reference = containerOf(ref.scene, lights);
  const rows = new Map<string, number>();
  k.views.forEach((_, v) => rows.set(`cam${v}`, v));
  viewRows.set(scene, rows);
  // The mesh feature's view rows: the planes, near, far, view matrix and projection of each view, the last two its
  // camera's (`coreViewRows.ts` writes them; task B26 took the container's own writes out). Its feed is offered first.
  offerCoreFeed(scene, {
    part: null,
    prepare(_host, capacities, settings) {
      capacities.views = Math.max(capacities.views, k.views.length);
      capacities.visSlots = Math.max(capacities.visSlots, 4);
      settings.viewCount = k.views.length;
    },
    write(host) {
      const t = host.table(VIEW);
      k.views.forEach((v, row) => {
        t.near[row] = v.near;
        t.far[row] = v.far;
        t.planes.set(v.planes, row * 24);
        t.viewMatrix.set(v.view, row * 16);
        t.projection.set(v.projection, row * 16);
      });
    },
    apply() {},
    detach() {},
  });
  cullClusteredLights(container as unknown as ClusteredLightContainer);
  cullClusteredLights(reference as unknown as ClusteredLightContainer);
  const host = await CoreHost.create(coreFeedsOf(scene));
  hosts.push(host);
  const cameras = k.views.map((v, i) => cameraOf(`cam${i}`, v, EVERYWHERE));
  const trueCameras = k.views.map((v, i) => cameraOf(`cam${i}`, v, planesOf(v.planes)));
  const clock: { -readonly [K in keyof FrameClock]: FrameClock[K] } = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
  /** The core's frame. */
  const core = (): void => {
    clock.frame++;
    expect(host.frame(clock).refused).toBe(false);
  };
  /** Babylon's draw of each view, `frames` Babylon frames after the last. */
  const draw = (frames = 1): { got: ReturnType<typeof drawn>; want: ReturnType<typeof drawn> }[] => {
    ids.frame += frames;
    ref.ids.frame += frames;
    return k.views.map((_, v) => {
      ids.render++;
      ref.ids.render++;
      container._camera = cameras[v];
      reference._camera = trueCameras[v];
      container._updateLightData();
      reference._updateLightData();
      return { got: drawn(container), want: drawn(reference) };
    });
  };
  const frame = (): { got: ReturnType<typeof drawn>; want: ReturnType<typeof drawn> }[] => {
    core();
    return draw();
  };
  return { host, lights, frame, core, draw };
}

describe("cullClusteredLights with the render core's lists (B24)", () => {
  const all = cases();

  it("reads the vectors' cases", () => {
    expect(all.length).toBeGreaterThan(3);
    expect(all.some((k) => k.lamps.length > 50)).toBe(true);
  });

  it.each(all.filter((k) => k.lamps.length > 0).map((k) => [k.name, k] as const))("case %s: the data, slices and count Babylon is handed are the culling's, every view", async (_, k) => {
    renderCoreSwitches.extraction = true;
    const { frame } = await rig(k);
    for (let f = 0; f < 4; f++) {
      for (const { got, want } of frame()) expect(got).toEqual(want);
    }
  });

  it("a light moved, added and removed is drawn as the culling draws it the same frame", async () => {
    renderCoreSwitches.extraction = true;
    const k = all.reduce((a, b) => (b.lamps.length > a.lamps.length ? b : a));
    const { lights, frame } = await rig(k);
    frame();
    for (const { got, want } of frame()) expect(got).toEqual(want);
    const steps: (() => void)[] = [
      () => ((lights[3]!.position as Vector3).z += 7), // moved
      () => void lights.push(lightOf({ row: 900, spot: false, p: [0, 1, 20], range: 6 })), // added
      () => void lights.splice(5, 1), // removed: the places after it move
      () => ((lights[0]!.range as number) = 0.001), // parked as the rig parks a light
    ];
    for (const step of steps) {
      step();
      for (const { got, want } of frame()) expect(got).toEqual(want);
    }
  });

  it("lists left by a frame that drew no clustered view are not taken by a later frame", async () => {
    renderCoreSwitches.extraction = true;
    const k = all.reduce((a, b) => (b.lamps.length > a.lamps.length ? b : a));
    const { frame, core, draw } = await rig(k);
    frame();
    for (const { got, want } of frame()) expect(got).toEqual(want);
    // The core's frame, then Babylon frames that draw no clustered view and run no core frame (a refused frame, a
    // feed that threw before this one prepared): the lists are an older frame's by the time a view is drawn.
    core();
    const views = draw(3);
    // The container under test sees everywhere: on its own culling it keeps lights the true planes leave out.
    expect(views.some(({ got, want }) => got.count > want.count)).toBe(true);
    // The next frame the core runs is drawn from its lists again.
    for (const { got, want } of frame()) expect(got).toEqual(want);
  });

  it("with extraction off nothing reaches the core and the container culls as it always did", async () => {
    const k = all.reduce((a, b) => (b.lamps.length > a.lamps.length ? b : a));
    const { host, frame } = await rig(k);
    frame();
    const views = frame();
    expect(host.memory.capacity(TABLE_LIGHT)).toBe(0);
    // The container under test sees everywhere: with its own culling it keeps lights the true planes leave out.
    expect(views.some(({ got, want }) => got.count > want.count)).toBe(true);
  });
});
