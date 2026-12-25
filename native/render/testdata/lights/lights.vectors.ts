// The light lists' oracle (ADR 0827, task B9: "equals `clusteredLightCulling.ts`, `fog.ts`"). Runs the real
// TypeScript over seeded scenes and writes what it computes as vectors (`lights.vectors.txt`, beside this file);
// `native/render/crates/render-core/tests/lights_vectors.rs` writes the same rows into the core, plans a frame with the
// light stage on, and holds `LightsOut` against them.
//
//   npx vitest run --config native/render/testdata/lights/vitest.config.mts native/render/testdata/lights/lights.vectors.ts            (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/lights/vitest.config.mts native/render/testdata/lights/lights.vectors.ts   (writes)
//
// **What is whose.**
// - Each view's clustered list, its order and the depth slices' ranges and scale and bias are the real
//   `cullClusteredLights` (`src/engine/render/babylon/clusteredLightCulling.ts`), run on a stand-in for Babylon's
//   container (the internals its interface names) holding the case's clustered lights in row order, with a stand-in
//   camera whose view matrix, near and far planes and frustum planes are the view row's. A light is known in the
//   output by its `radius`, which this file sets to its row.
// - The tiles each listed light marks are Babylon's light proxy vertex shader (`ShadersWGSL/lightProxy.vertex.js`),
//   transcribed below (`tiles`) into doubles: no TypeScript computes them today, the GPU does.
// - Each view's fog volumes are the real `fogVolumeShape` and `selectFogVolumes` (`src/engine/render/fogVolumes.ts`),
//   over the candidates `fog.ts`' `syncVolumes` gathers (enabled, density above 0, volumetric-only only while
//   volumetric fog runs), from the eye the core derives from the view matrix (the view table holds no camera position).
// - Each drawable's probes are the real `blendProbes` (`src/engine/render/probeBoxes.ts`) at its world translation, over
//   the boxes `BabylonProbes` holds (enabled reflection probes with a capture), a box's id its row.
// - The main light is the real `worldSun` (`src/engine/render/sunLight.ts`) over the case's lights.
//
// Every input is an f32 (the core's columns are 32-bit) and every float is written as its f32 bits in hex; the
// TypeScript computes in doubles from those, as the core does.
//
// The file's format, one record a line:
//   case NAME VIEWS SHADOW_QUALITY FOG_FLAGS          a scene: its views, `FrameSettings.shadow_quality`, `fog_flags`
//   view V NEAR FAR VIEW(16) PROJECTION(16) PLANES(24) view row V
//   light ROW KIND FLAGS LAYERS COOKIE IES X Y Z RANGE IMPORTANCE INTENSITY R G B
//   fog ROW FLAGS DENSITY WORLD(16)                   a fog volume row (`world`: the unit sphere's matrix)
//   probe ROW FLAGS KIND TEXTURE LAYERS PRIORITY CX CY CZ EX EY EZ BLEND
//   drawable ROW LAYERS X Y Z                         a live drawable at that translation
//   main ROW                                          `worldSun`'s light (0: none)
//   list V COUNT ROWS...                              view V's clustered lights, in order
//   slices V SCALE BIAS FIRST0 LAST0 ... FIRST15 LAST15
//   tiles V X0 X1 Y0 Y1 ...                           each listed light's tiles, inclusive (1 0 1 0: none)
//   volumes V COUNT ROWS...                           view V's fog volumes, nearest first
//   probes ROW PRIMARY SECONDARY WEIGHT               each drawable's (0 0 0: none)
//   end
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import { describe, expect, it } from "vitest";
import { cullClusteredLights } from "../../../../src/engine/render/babylon/clusteredLightCulling";
import { fogVolumeShape, selectFogVolumes, type FogVolumeBounds } from "../../../../src/engine/render/fogVolumes";
import { blendProbes, type BlendBox } from "../../../../src/engine/render/probeBoxes";
import { worldSun } from "../../../../src/engine/render/sunLight";
import type { World } from "../../../../src/engine/core/World";
import { FOG_FLAGS, FOG_VOLUME_FLAGS, LIGHT_FLAGS, PROBE_FLAGS } from "../../../../src/engine/render/core/abi.generated";

const OUT = fileURLToPath(new URL("./lights.vectors.txt", import.meta.url));

const KIND = { directional: 0, point: 1, spot: 2, ambient: 3, area: 4 } as const;
const SLICES = 16;
const TILES = 64;
const MAX_RANGE = 16383;
const ALL = 0xffffffff;

/** The Park-Miller sequence the core's seeded tests use. */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  /** A number in [lo, hi), as an f32. */
  in(lo: number, hi: number): number {
    return Math.fround(lo + (hi - lo) * this.next());
  }
  below(n: number): number {
    return Math.min(Math.floor(this.next() * n), n - 1);
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (x: number): string => {
  f32[0] = x;
  return u32[0]!.toString(16);
};
const fr = Math.fround;

// ---- Views ----------------------------------------------------------------------------------------------------------

interface ViewSpec {
  near: number;
  far: number;
  view: number[];
  projection: number[];
  planes: number[];
}

/** A left-handed camera at `eye` looking along yaw and pitch (radians), every entry rounded to f32. */
function camera(eye: [number, number, number], yaw: number, pitch: number, fovY: number, aspect: number, near: number, far: number): ViewSpec {
  const z = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const up = [0, 1, 0];
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const norm = (a: number[]) => {
    const l = Math.hypot(a[0]!, a[1]!, a[2]!);
    return a.map((v) => v / l);
  };
  const x = norm(cross(up, z));
  const y = cross(z, x);
  const e = eye.map(fr);
  const dot = (a: number[]) => a[0]! * e[0]! + a[1]! * e[1]! + a[2]! * e[2]!;
  const view = [x[0]!, y[0]!, z[0]!, 0, x[1]!, y[1]!, z[1]!, 0, x[2]!, y[2]!, z[2]!, 0, -dot(x), -dot(y), -dot(z), 1].map(fr);
  const f = 1 / Math.tan(fovY / 2);
  const n = fr(near), fa = fr(far);
  const projection = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, fa / (fa - n), 1, 0, 0, (-n * fa) / (fa - n), 0].map(fr);
  // Babylon's frustum planes from projection × view, normalised: near, far, left, right, bottom, top.
  const vp = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) vp[c * 4 + r]! += projection[k * 4 + r]! * view[c * 4 + k]!;
  const row = (i: number) => [vp[i]!, vp[4 + i]!, vp[8 + i]!, vp[12 + i]!];
  const add = (a: number[], b: number[], s: number) => a.map((v, i) => v + s * b[i]!);
  const [r0, r1, r2, r3] = [row(0), row(1), row(2), row(3)];
  const raw = [r2, add(r3, r2, -1), add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1)];
  const planes = raw.flatMap((p) => {
    const l = Math.hypot(p[0]!, p[1]!, p[2]!);
    return p.map((v) => fr(v / l));
  });
  return { near: n, far: fa, view, projection, planes };
}

/** The eye the core derives from a rigid view matrix: `-Rᵀ·t`. */
function eyeOf(m: number[]): [number, number, number] {
  return [-(m[0]! * m[12]! + m[1]! * m[13]! + m[2]! * m[14]!), -(m[4]! * m[12]! + m[5]! * m[13]! + m[6]! * m[14]!), -(m[8]! * m[12]! + m[9]! * m[13]! + m[10]! * m[14]!)];
}

// ---- Rows -----------------------------------------------------------------------------------------------------------

interface LightSpec {
  row: number;
  kind: number;
  flags: number;
  layers: number;
  cookie: number;
  ies: number;
  p: [number, number, number];
  range: number;
  importance: number;
  intensity: number;
  color: [number, number, number];
}

interface FogSpec {
  row: number;
  flags: number;
  density: number;
  world: number[];
}

interface ProbeSpec {
  row: number;
  flags: number;
  kind: number;
  texture: number;
  layers: number;
  priority: number;
  c: [number, number, number];
  e: [number, number, number];
  blend: number;
}

interface DrawableSpec {
  row: number;
  layers: number;
  p: [number, number, number];
}

interface CaseSpec {
  name: string;
  shadowQuality: number;
  fogFlags: number;
  views: ViewSpec[];
  lights: LightSpec[];
  fogs: FogSpec[];
  probes: ProbeSpec[];
  drawables: DrawableSpec[];
}

const ON = LIGHT_FLAGS.LIVE | LIGHT_FLAGS.ENABLED;

function light(row: number, kind: number, p: [number, number, number], range: number, extra: Partial<LightSpec> = {}): LightSpec {
  return { row, kind, flags: ON, layers: ALL, cookie: 0, ies: 0, p: p.map(fr) as [number, number, number], range: fr(range), importance: fr(row), intensity: 1, color: [1, 1, 1], ...extra };
}

/** Whether the core clusters the light (the module's head of `lights/mod.rs`; `lighting.ts`' `wantsCluster`). */
function clustered(l: LightSpec, shadowQuality: number): boolean {
  return (
    (l.flags & ON) === ON &&
    (l.kind === KIND.point || l.kind === KIND.spot) &&
    l.layers >>> 0 === ALL &&
    !(shadowQuality !== 0 && l.flags & LIGHT_FLAGS.CASTS_SHADOWS) &&
    !(l.flags & LIGHT_FLAGS.CONTACT_SHADOWS) &&
    l.cookie === 0 &&
    l.ies === 0
  );
}

// ---- The clustered lists: the real `cullClusteredLights` on a stand-in container -----------------------------------

interface ViewResult {
  rows: number[];
  scale: number;
  bias: number;
  ranges: number[];
}

function clusterLists(spec: CaseSpec): ViewResult[] {
  const lights = spec.lights.filter((l) => clustered(l, spec.shadowQuality));
  const sorted = lights.map((l) => ({
    computeTransformedInformation: () => false,
    position: new Vector3(l.p[0], l.p[1], l.p[2]),
    transformedPosition: new Vector3(l.p[0], l.p[1], l.p[2]),
    getScaledIntensity: () => 1,
    diffuse: { r: 1, g: 1, b: 1 },
    specular: { r: 1, g: 1, b: 1 },
    // A light without a range limit is Babylon's `Number.MAX_VALUE`, clipped by the container's `maxRange`.
    range: l.range > 0 ? l.range : Number.MAX_VALUE,
    radius: l.row,
    _inverseSquaredRange: 0,
    getTypeID: () => (l.kind === KIND.spot ? 2 : 0),
    direction: new Vector3(0, 0, 1),
    transformedDirection: new Vector3(0, 0, 1),
    exponent: 2,
    _cosHalfAngle: 0.5,
    _lightAngleScale: 1,
    _lightAngleOffset: 0,
    _currentViewDepth: 0,
  }));
  let renderId = 0;
  const camera = { minZ: 1, maxZ: 2, _frustumPlanes: [] as { normal: { x: number; y: number; z: number }; d: number }[], view: Matrix.Identity(), getViewMatrix() { return this.view; }, _updateFrustumPlanes() {} };
  const container = {
    _scene: { getRenderId: () => renderId, getFrameId: () => 1, activeCamera: camera, useRightHandedSystem: false, floatingOriginOffset: Vector3.Zero(), getEngine: () => ({ isWebGPU: false, snapshotRendering: false, snapshotRenderingMode: 0, flushFramebuffer() {} }) },
    _camera: camera,
    _sortedLights: sorted,
    _lightDataRenderId: -1,
    _depthSlices: SLICES,
    _sliceScale: 0,
    _sliceBias: 0,
    _sliceRanges: new Float32Array(SLICES * 2),
    _lightDataBuffer: new Float32Array(Math.max(1, sorted.length) * 20),
    _lightDataTexture: { update() {} },
    _proxyMesh: { thinInstanceCount: 0 },
    _lastBoundLightIndex: null,
    _uniformBuffer: { updateFloat2() {}, updateFloatArray() {}, update() {} },
    _minInverseSquaredRange: 1 / (MAX_RANGE * MAX_RANGE),
    maxRange: MAX_RANGE,
    _updateLightData() {},
    _updateBatches() { return { render() {} }; },
  };
  cullClusteredLights(container as unknown as ClusteredLightContainer);
  return spec.views.map((v) => {
    camera.minZ = v.near;
    camera.maxZ = v.far;
    camera.view = Matrix.FromArray(v.view);
    camera._frustumPlanes = [0, 1, 2, 3, 4, 5].map((k) => ({ normal: { x: v.planes[k * 4]!, y: v.planes[k * 4 + 1]!, z: v.planes[k * 4 + 2]! }, d: v.planes[k * 4 + 3]! }));
    renderId++;
    container._updateLightData();
    const count = container._proxyMesh.thinInstanceCount;
    const rows: number[] = [];
    for (let j = 0; j < count; j++) rows.push(container._lightDataBuffer[j * 20 + 11]!);
    return { rows, scale: container._sliceScale, bias: container._sliceBias, ranges: [...container._sliceRanges] };
  });
}

/**
 * The tiles a light marks in the tile mask: Babylon's light proxy vertex shader (`lightProxy.vertex`, left-handed), in
 * doubles: per axis, the sphere's two tangents in the view's xz (yz) plane projected, snapped outward to whole tiles.
 * `[x0, x1, y0, y1]` inclusive, y from the bottom; `[1, 0, 1, 0]` for none.
 */
function tiles(view: number[], p: number[], s: [number, number, number, number]): number[] {
  const m = view;
  const [x, y, z, r] = s;
  const vx = x * m[0]! + y * m[4]! + z * m[8]! + m[12]!;
  const vy = x * m[1]! + y * m[5]! + z * m[9]! + m[13]!;
  const vz = x * m[2]! + y * m[6]! + z * m[10]! + m[14]!;
  const out: number[] = [];
  for (const axis of [0, 1]) {
    const a = axis === 0 ? vx : vy;
    const distSq = a * a + vz * vz;
    const sinSq = (r * r) / distSq;
    const cosSq = Math.max(1 - sinSq, 0.01);
    const sc = Math.sqrt(sinSq * cosSq);
    const edges: number[] = [];
    for (const sign of [-1, 1]) {
      const sinCos = sign * sc;
      const ra = cosSq * a + sinCos * vz;
      const rz = -sinCos * a + cosSq * vz;
      const clip = axis === 0 ? p[0]! * ra + p[8]! * rz + p[12]! : p[5]! * ra + p[9]! * rz + p[13]!;
      const w = (axis === 0 ? p[3]! : p[7]!) * ra + p[11]! * rz + p[15]!;
      const proj = clip / Math.max(w, 0.01);
      const ndc = cosSq > 0.01 ? proj : sign;
      const tile = (ndc + 1) * (TILES / 2);
      edges.push(sign > 0 ? Math.ceil(tile) : Math.floor(tile));
    }
    const [lo0, hi0] = edges as [number, number];
    if (Number.isNaN(lo0) || Number.isNaN(hi0)) return [1, 0, 1, 0];
    const lo = Math.max(Math.min(lo0, hi0), 0);
    const hi = Math.min(Math.max(lo0, hi0) - 1, TILES - 1);
    if (lo > hi) return [1, 0, 1, 0];
    out.push(lo, hi);
  }
  return out;
}

// ---- Scenes ---------------------------------------------------------------------------------------------------------

const front = (fov = Math.PI / 3) => camera([0, 1, 0], 0, 0, fov, 16 / 9, 0.1, 500);

/** A unit-sphere matrix: scale (sx, sy, sz) turned by `yaw` about y, at `t`; f32. */
function ellipsoid(t: [number, number, number], s: [number, number, number], yaw = 0): number[] {
  const c = Math.cos(yaw), n = Math.sin(yaw);
  return [c * s[0], 0, -n * s[0], 0, 0, s[1], 0, 0, n * s[2], 0, c * s[2], 0, t[0], t[1], t[2], 1].map(fr);
}

const FOG_ON = FOG_VOLUME_FLAGS.LIVE | FOG_VOLUME_FLAGS.ENABLED;
const PROBE_ON = PROBE_FLAGS.LIVE | PROBE_FLAGS.ENABLED;

function probe(row: number, c: [number, number, number], e: [number, number, number], blend = 0, extra: Partial<ProbeSpec> = {}): ProbeSpec {
  return { row, flags: PROBE_ON, kind: 0, texture: 1, layers: ALL, priority: 0, c: c.map(fr) as [number, number, number], e: e.map(fr) as [number, number, number], blend: fr(blend), ...extra };
}

function scenes(): CaseSpec[] {
  const out: CaseSpec[] = [];
  const empty = (name: string, views = [front()]): CaseSpec => ({ name, shadowQuality: 3, fogFlags: 0, views, lights: [], fogs: [], probes: [], drawables: [] });

  out.push(empty("no-lights"));

  {
    const c = empty("one-of-each");
    c.lights.push(
      light(1, KIND.directional, [0, 0, 0], 0, { intensity: 3 }),
      light(2, KIND.point, [0, 1, 10], 4),
      light(3, KIND.spot, [2, 1, 20], 6),
      light(4, KIND.ambient, [0, 0, 0], 0),
      light(5, KIND.area, [0, 2, 8], 5),
      light(6, KIND.point, [0, 1, 30], 0), // no range limit: the container's maxRange
      light(7, KIND.point, [3, 1, 12], 3, { flags: ON | LIGHT_FLAGS.CASTS_SHADOWS }),
      light(8, KIND.point, [-3, 1, 12], 3, { cookie: 2 }),
      light(9, KIND.spot, [-3, 1, 14], 3, { ies: 1 }),
      light(10, KIND.point, [-1, 1, 9], 3, { layers: 1 }),
      light(11, KIND.point, [1, 1, 9], 3, { flags: LIGHT_FLAGS.LIVE }), // disabled
    );
    out.push(c);
  }

  {
    // Hundreds of lights, a clump of them in one cluster.
    const c = empty("hundreds", [front(), camera([5, 3, -10], 0.4, -0.1, Math.PI / 2.5, 1.5, 0.5, 300)]);
    const s = new Sequence(9001);
    let row = 1;
    for (let i = 0; i < 300; i++) c.lights.push(light(row++, s.below(2) ? KIND.point : KIND.spot, [s.in(-60, 60), s.in(-5, 15), s.in(-40, 200)], s.in(0.5, 25)));
    for (let i = 0; i < 120; i++) c.lights.push(light(row++, KIND.point, [s.in(-0.05, 0.05), s.in(0.95, 1.05), s.in(20, 20.1)], s.in(0.01, 0.02)));
    out.push(c);
  }

  {
    // Forty lights each reaching every cluster: more than the core's budget of cluster entries (16 a cluster on
    // average), which keeps the first clusters' entries and counts the rest.
    const c = empty("over-budget");
    const s = new Sequence(1234);
    for (let row = 1; row <= 40; row++) c.lights.push(light(row, KIND.point, [s.in(-1, 1), s.in(0, 2), s.in(1, 5)], s.in(800, 1000)));
    out.push(c);
  }

  {
    // Behind the camera, straddling the near plane, the camera inside a sphere, past the far plane.
    const c = empty("behind-and-near");
    c.lights.push(
      light(1, KIND.point, [0, 1, -5], 2), // behind, out of reach
      light(2, KIND.point, [0, 1, -1], 3), // behind, the camera inside it
      light(3, KIND.point, [0.5, 1, 0.12], 0.05), // straddles the near plane
      light(4, KIND.point, [3, 1, -1], 3.1), // behind, its sphere reaching past the near plane beside the camera
      light(5, KIND.point, [0, 1, 0], 0.5), // at the eye
      light(6, KIND.point, [0, 1, 499], 2), // straddles the far plane
      light(7, KIND.point, [0, 1, 503], 2), // past it
      light(8, KIND.spot, [-2, 1, 0.05], 1),
    );
    out.push(c);
  }

  {
    // Spot lights whose spheres graze the frustum's sides: the cone is not tested, the sphere is.
    const c = empty("spot-grazing");
    const v = c.views[0]!;
    let row = 1;
    for (const k of [2, 3, 4, 5]) {
      const pl = v.planes.slice(k * 4, k * 4 + 4);
      for (const off of [-0.01, 0, 0.01]) {
        // a point 20 m ahead, pushed out through plane k so the sphere's edge sits at `off` from it
        const base = [0, 1, 20];
        const d = pl[0]! * base[0]! + pl[1]! * base[1]! + pl[2]! * base[2]! + pl[3]!;
        const r = 1;
        const t = d + r + off;
        c.lights.push(light(row++, KIND.spot, [base[0]! - pl[0]! * t, base[1]! - pl[1]! * t, base[2]! - pl[2]! * t], r));
      }
    }
    out.push(c);
  }

  {
    // Several views, each with its own set.
    const c = empty("several-views", [front(), camera([0, 1, 50], Math.PI, 0, Math.PI / 3, 1, 0.1, 100), camera([20, 10, 20], -2.3, -0.4, 1.2, 2, 1, 1000), camera([0, 40, 0], 0, -1.5, 1, 1, 5, 80)]);
    const s = new Sequence(77);
    for (let row = 1; row <= 80; row++) c.lights.push(light(row, s.below(3) ? KIND.point : KIND.spot, [s.in(-40, 40), s.in(0, 20), s.in(-40, 90)], s.in(1, 15)));
    out.push(c);
  }

  {
    // The main light: flagged beats brighter, the brightest flagged, ties to the first, disabled ones out.
    const c = empty("main-flagged");
    c.lights.push(
      light(1, KIND.directional, [0, 0, 0], 0, { intensity: 10 }),
      light(2, KIND.directional, [0, 0, 0], 0, { intensity: 2, flags: ON | LIGHT_FLAGS.MAIN }),
      light(3, KIND.directional, [0, 0, 0], 0, { intensity: 3, color: [fr(0.5), 1, 1], flags: ON | LIGHT_FLAGS.MAIN }),
      light(4, KIND.directional, [0, 0, 0], 0, { intensity: 50, flags: LIGHT_FLAGS.LIVE | LIGHT_FLAGS.MAIN }),
    );
    out.push(c);
    const d = empty("main-brightest");
    d.lights.push(
      light(1, KIND.directional, [0, 0, 0], 0, { intensity: 2 }),
      light(2, KIND.directional, [0, 0, 0], 0, { intensity: 2 }),
      light(3, KIND.directional, [0, 0, 0], 0, { intensity: 4, color: [fr(0.2), fr(0.3), fr(0.9)] }),
      light(4, KIND.point, [0, 1, 5], 2, { intensity: 100 }),
    );
    out.push(d);
  }

  {
    // Fog volumes: overlapping, nested, behind, volumetric-only with and without volumetric fog, degenerate, more than
    // eight in view, the eye inside some.
    for (const volumetric of [false, true]) {
      const c = empty(volumetric ? "fog-volumes-volumetric" : "fog-volumes", [front(), camera([0, 1, 40], Math.PI, 0, Math.PI / 3, 1, 0.1, 200)]);
      c.fogFlags = volumetric ? FOG_FLAGS.VOLUMETRIC : 0;
      let row = 1;
      const s = new Sequence(volumetric ? 5 : 6);
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([0, 1, 10], [3, 3, 3]) });
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([0, 1, 10], [1, 1, 1]) }); // nested
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([2, 1, 11], [3, 3, 3], 0.6) }); // overlapping
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([0, 1, -30], [2, 2, 2]) }); // behind
      c.fogs.push({ row: row++, flags: FOG_ON | FOG_VOLUME_FLAGS.VOLUMETRIC_ONLY, density: fr(0.1), world: ellipsoid([0, 1, 5], [2, 2, 2]) });
      c.fogs.push({ row: row++, flags: FOG_ON, density: 0, world: ellipsoid([0, 1, 6], [2, 2, 2]) }); // no density
      c.fogs.push({ row: row++, flags: FOG_VOLUME_FLAGS.LIVE, density: fr(0.1), world: ellipsoid([0, 1, 6], [2, 2, 2]) }); // disabled
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([0, 1, 7], [2, 0, 2]) }); // flat: no shape
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([0, 1, 0], [5, 2, 5]) }); // around the eye
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([4, 1, 14], [3, 3, 3]) }); // the same distance to its surface as a later one
      c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.1), world: ellipsoid([-4, 1, 14], [3, 3, 3]) });
      for (let i = 0; i < 10; i++) c.fogs.push({ row: row++, flags: FOG_ON, density: fr(0.05), world: ellipsoid([s.in(-30, 30), s.in(-2, 6), s.in(-20, 120)], [s.in(0.5, 6), s.in(0.5, 4), s.in(0.5, 6)], s.in(0, 3)) });
      out.push(c);
    }
    out.push(empty("fog-off"));
  }

  {
    // Probes: nested, overlapping with equal priority, equal volumes (to the lower row), blending near the faces, a
    // probe without a capture, a disabled one, a planar one, points outside every box.
    const c = empty("probes");
    c.probes.push(
      probe(1, [0, 0, 0], [10, 5, 10], 1), // the room
      probe(2, [0, 0, 0], [2, 2, 2], 0.5), // nested
      probe(3, [9, 0, 0], [3, 3, 3], 2), // overlapping the room's face
      probe(4, [9, 0, 6], [3, 3, 3], 1), // the same volume as 3, overlapping it
      probe(5, [0, 20, 0], [4, 4, 4], 1, { texture: 0 }), // not captured
      probe(6, [0, -20, 0], [4, 4, 4], 1, { flags: PROBE_FLAGS.LIVE }), // disabled
      probe(7, [0, 0, 30], [4, 4, 0], 1, { kind: 1 }), // planar
      probe(8, [20, 0, 20], [1, 1, 1], 0, { blend: fr(0) }), // a hard edge
      probe(9, [20, 0, 20], [2, 2, 2], 3),
    );
    const s = new Sequence(31);
    let row = 1;
    const at = (p: [number, number, number]) => c.drawables.push({ row: row++, layers: ALL, p: p.map(fr) as [number, number, number] });
    for (const p of [[0, 0, 0], [1.9, 0, 0], [2, 2, 2], [2.1, 0, 0], [9.5, 0, 0], [7, 0, 0], [6.5, 1, 0], [9, 0, 3], [9, 0, 3.1], [10, 5, 10], [10, 5, 10.0001], [0, 20, 0], [0, -20, 0], [0, 0, 30], [20, 0, 20], [21.5, 0, 20], [50, 50, 50]] as [number, number, number][]) at(p);
    for (let i = 0; i < 60; i++) at([s.in(-12, 25), s.in(-6, 6), s.in(-12, 25)]);
    out.push(c);
  }

  {
    // Everything at once, seeded.
    const s = new Sequence(424242);
    const c = empty("mixed", [front(1.1), camera([-10, 4, 30], 2.4, -0.2, 0.9, 1.3, 0.3, 250)]);
    c.fogFlags = FOG_FLAGS.VOLUMETRIC;
    for (let row = 1; row <= 150; row++) {
      const kind = s.below(5);
      const flags = ON | (s.below(6) === 0 ? LIGHT_FLAGS.CASTS_SHADOWS : 0) | (s.below(9) === 0 ? LIGHT_FLAGS.MAIN : 0);
      c.lights.push(light(row, kind, [s.in(-50, 50), s.in(-3, 20), s.in(-50, 150)], s.below(10) === 0 ? 0 : s.in(0.2, 30), { flags, importance: s.in(0, 10), intensity: s.in(0, 5) }));
    }
    for (let row = 1; row <= 14; row++) c.fogs.push({ row, flags: FOG_ON | (s.below(4) === 0 ? FOG_VOLUME_FLAGS.VOLUMETRIC_ONLY : 0), density: fr(0.1), world: ellipsoid([s.in(-30, 30), s.in(-2, 8), s.in(-20, 120)], [s.in(0.5, 8), s.in(0.5, 4), s.in(0.5, 8)], s.in(0, 3)) });
    for (let row = 1; row <= 10; row++) c.probes.push(probe(row, [s.in(-20, 20), s.in(-2, 2), s.in(-20, 20)], [s.in(1, 12), s.in(1, 5), s.in(1, 12)], s.in(0, 3)));
    for (let row = 1; row <= 100; row++) c.drawables.push({ row, layers: ALL, p: [s.in(-25, 25), s.in(-4, 4), s.in(-25, 25)] });
    out.push(c);
  }
  return out;
}

// ---- The vectors ----------------------------------------------------------------------------------------------------

function write(spec: CaseSpec): string[] {
  const lines: string[] = [];
  const h = (xs: number[]) => xs.map(bits).join(" ");
  lines.push(`case ${spec.name} ${spec.views.length} ${spec.shadowQuality} ${spec.fogFlags}`);
  spec.views.forEach((v, i) => lines.push(`view ${i} ${h([v.near, v.far])} ${h(v.view)} ${h(v.projection)} ${h(v.planes)}`));
  for (const l of spec.lights) lines.push(`light ${l.row} ${l.kind} ${l.flags} ${l.layers >>> 0} ${l.cookie} ${l.ies} ${h([...l.p, l.range, l.importance, l.intensity, ...l.color])}`);
  for (const f of spec.fogs) lines.push(`fog ${f.row} ${f.flags} ${h([f.density])} ${h(f.world)}`);
  for (const p of spec.probes) lines.push(`probe ${p.row} ${p.flags} ${p.kind} ${p.texture} ${p.layers >>> 0} ${p.priority} ${h([...p.c, ...p.e, p.blend])}`);
  for (const d of spec.drawables) lines.push(`drawable ${d.row} ${d.layers >>> 0} ${h(d.p)}`);

  // The main light: the real `worldSun` over stand-ins of the case's Light components.
  const components = spec.lights.map((l) => ({ row: l.row, type: ["directional", "point", "spot", "ambient", "area"][l.kind], isActiveAndEnabled: (l.flags & ON) === ON, sun: !!(l.flags & LIGHT_FLAGS.MAIN), intensity: l.intensity, color: { r: l.color[0], g: l.color[1], b: l.color[2] } }));
  const sun = worldSun({ _componentsOfType: () => components } as unknown as World).light as unknown as { row: number } | null;
  lines.push(`main ${sun ? sun.row : 0}`);

  const byRow = new Map(spec.lights.map((l) => [l.row, l]));
  clusterLists(spec).forEach((r, v) => {
    const view = spec.views[v]!;
    lines.push(`list ${v} ${r.rows.length}${r.rows.map((x) => ` ${x}`).join("")}`);
    lines.push(`slices ${v} ${h([r.scale, r.bias])} ${r.ranges.join(" ")}`);
    const rects = r.rows.flatMap((row) => {
      const l = byRow.get(row)!;
      const range = Math.min(l.range > 0 ? l.range : MAX_RANGE, MAX_RANGE);
      return tiles(view.view, view.projection, [l.p[0], l.p[1], l.p[2], range]);
    });
    lines.push(`tiles ${v}${rects.map((x) => ` ${x}`).join("")}`);
  });

  // Fog volumes: `syncVolumes`' candidates, then the real `selectFogVolumes` for each view.
  const volumetric = !!(spec.fogFlags & FOG_FLAGS.VOLUMETRIC);
  const candidates: (FogVolumeBounds & { row: number })[] = [];
  for (const f of spec.fogs) {
    if ((f.flags & FOG_ON) !== FOG_ON || !(f.density > 0) || (f.flags & FOG_VOLUME_FLAGS.VOLUMETRIC_ONLY && !volumetric)) continue;
    const bounds = fogVolumeShape(f.world, 0, 1, new Float32Array(12), 0);
    if (bounds) candidates.push({ ...bounds, row: f.row });
  }
  spec.views.forEach((v, i) => {
    const planes = [0, 1, 2, 3, 4, 5].map((k) => v.planes.slice(k * 4, k * 4 + 4));
    const chosen = selectFogVolumes(candidates, eyeOf(v.view), planes, 8);
    lines.push(`volumes ${i} ${chosen.length}${chosen.map((c) => ` ${c.row}`).join("")}`);
  });

  // Probes: `BabylonProbes`' boxes, then the real `blendProbes` at each drawable.
  const boxes: BlendBox[] = spec.probes
    .filter((p) => (p.flags & PROBE_ON) === PROBE_ON && p.kind === 0 && p.texture !== 0)
    .map((p) => ({ id: p.row, center: { x: p.c[0], y: p.c[1], z: p.c[2] }, size: { x: 2 * p.e[0], y: 2 * p.e[1], z: 2 * p.e[2] }, blendDistance: Math.max(0, p.blend) }));
  for (const d of spec.drawables) {
    const pick = boxes.length ? blendProbes({ x: d.p[0], y: d.p[1], z: d.p[2] }, boxes) : null;
    lines.push(pick ? `probes ${d.row} ${pick.primary.id} ${pick.secondary?.id ?? 0} ${bits(pick.weight)}` : `probes ${d.row} 0 0 0`);
  }
  lines.push("end");
  return lines;
}

describe("the light lists' vectors, from the TypeScript (ADR 0827, task B9)", () => {
  it("are what cullClusteredLights, the proxy shader's tiles, selectFogVolumes, blendProbes and worldSun give", () => {
    const text = scenes().flatMap(write).join("\n") + "\n";
    if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(OUT)) {
      writeFileSync(OUT, text);
      return;
    }
    expect(readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") === text, "the committed vectors are not what the TypeScript gives now").toBe(true);
  });
});
