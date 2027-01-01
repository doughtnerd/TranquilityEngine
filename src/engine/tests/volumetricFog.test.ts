// ADR 0675: volumetric fog's froxel passes. The maths is checked by running the passes' own shader source (KSL, whose
// WGSL and GLSL outputs the frame graph's passes compile, ADR 0250) as JavaScript over a small grid, with the atlases as
// texel arrays: the media and lighting pass (height fog, the sun, point lights, fog particles from `binSpheres`, GPU
// systems' sphere textures), the temporal reprojection, the prefix scan against a sequential integration, the lookup
// and the apply-to-opaque pass; the height-fog hook's volumetric variant for transparent surfaces; and, on NullEngine,
// the passes the frame graph adds and the material defines.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { describe, expect, it, vi } from "vitest";
import { COOKIE_LOOKUP, COOKIE_ROW_FLOATS, COOKIE_ROW_VEC4S, writeCookieRow } from "../render/lights/cookieRows";
import { FOG_GRAPH_VOLUME_VEC4S, VOLUMETRIC_COOKIE_ATLAS, VOLUMETRIC_COOKIES, VOLUMETRIC_LIGHT_MAX, VOLUMETRIC_LIGHT_VEC4S, type FogMediaCode } from "../render/fog/froxelMedia";
import { VOLUMETRIC_GPU_SYSTEMS, gpuCellsSize } from "../render/volumetricGrid";
import { VOLUMETRIC_PASSES, mediaPass } from "../render/babylon/froxelPasses";
import { FROXEL_FALLOFF } from "../render/fog/froxelFalloff";
import { FROXEL_LOOKUP } from "../render/fog/froxelLookup";
import { FogMediaBuilder, type FogMedia } from "../render/babylon/fogMedia";
import { FOG_VOLUME_MAX, } from "../render/fogVolumes";
import { FOG_VOLUME_VEC4S } from "../render/fog/analyticFog";
import { heightFogShader } from "../render/babylon/heightFog";
import { planCameraPasses, type VolumetricLayout } from "../render/passPlan";
import {
  SPHERE_TEXTURE,
  SphereList,
  TILE_TEXELS,
  binSpheres,
  froxelAtlas,
  matrixRows,
  projectionTerms,
  scanPasses,
  sliceDepth,
  sliceOf,
  sliceRange,
  sphereBins,
  tileCounts,
  type FroxelGrid,
} from "../render/volumetricGrid";
import type { PostEffects } from "../render/postEffects";

type V = number[];
const GRID: FroxelGrid = [4, 2, 8];
const [X, Y, Z] = GRID;
const ATLAS = froxelAtlas(GRID);
const [TILES_X, TILES_Y] = tileCounts(GRID);
const CELLS = gpuCellsSize(GRID);

/** A camera at `eye` looking along `forward`, packed as `BabylonVolumetricView.prepare` packs it, plus its matrices. */
function camera(eye: V = [1, 2, 3], forward: V = [0, 0, 1], distance = 40) {
  const view = Matrix.LookAtLH(new Vector3(eye[0], eye[1], eye[2]), new Vector3(eye[0]! + forward[0]!, eye[1]! + forward[1]!, eye[2]! + forward[2]!), Vector3.Up());
  const proj = Matrix.PerspectiveFovLH(Math.PI / 2, 2, 0.1, 100);
  const { start, end } = sliceRange(0.1, 100, distance);
  const rows: V = [], inv: V = [], p: V = [], q: V = [];
  matrixRows(view.m, rows);
  matrixRows(view.clone().invert().m, inv);
  projectionTerms(proj.m, p, q);
  const split = (a: V) => [a.slice(0, 4), a.slice(4, 8), a.slice(8, 12)];
  const uniforms = {
    mycoVolInfo: [1, Z, start, end],
    mycoVolGrid: [X, Y, ATLAS.tilesX, ATLAS.tilesY],
    mycoVolView: split(rows),
    mycoVolProj: p,
    mycoVolProj2: q,
    mycoVolAtlas: [ATLAS.width, ATLAS.height, CELLS.width, CELLS.height], // the textures, sized for this grid
    mycoVolInvView: split(inv),
  };
  return { eye, view, proj, start, end, uniforms, p, q };
}
type Camera = ReturnType<typeof camera>;

/** An RGBA float texture as texel data, sampled nearest (the passes read texel centres). */
class Texels {
  readonly data: Float64Array;
  constructor(readonly width: number, readonly height: number, data?: ArrayLike<number>) {
    this.data = new Float64Array(width * height * 4);
    if (data) this.data.set(data);
  }
  at(x: number, y: number): V {
    const o = (y * this.width + x) * 4;
    return Array.from(this.data.subarray(o, o + 4));
  }
  set(x: number, y: number, v: V): void {
    this.data.set(v, (y * this.width + x) * 4);
  }
  readonly sample = (uv: V): V => {
    const x = Math.min(this.width - 1, Math.max(0, Math.floor(uv[0]! * this.width)));
    const y = Math.min(this.height - 1, Math.max(0, Math.floor(uv[1]! * this.height)));
    return this.at(x, y);
  };
}

/** A froxel atlas: froxel (i, j, k) at texel (tx·X + i, ty·Y + j) of slice k's tile. */
class Atlas extends Texels {
  constructor() {
    super(ATLAS.width, ATLAS.height);
  }
  texel(i: number, j: number, k: number): [number, number] {
    return [(k % ATLAS.tilesX) * X + i, Math.floor(k / ATLAS.tilesX) * Y + j];
  }
  get(i: number, j: number, k: number): V {
    return this.at(...this.texel(i, j, k));
  }
  put(i: number, j: number, k: number, v: V): void {
    this.set(...this.texel(i, j, k), v);
  }
  /** The atlas uv of froxel (i, j, k)'s texel centre (what a pass is drawn at). */
  uv(i: number, j: number, k: number): V {
    const [x, y] = this.texel(i, j, k);
    return [(x + 0.5) / this.width, (y + 0.5) / this.height];
  }
}

const ZERO = (): V => [0, 0, 0, 0];
const close = (a: V, b: V, digits = 6) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));
};

/** Froxel (i, j) at slice coordinate w (and `at` across its column) as a world point, unprojected independently with Babylon's matrices. */
function froxelWorld(cam: Camera, i: number, j: number, w: number, at: V = [0.5, 0.5]): V {
  const z = sliceDepth(w, Z, cam.start, cam.end);
  const u = ((i + at[0]!) / X) * 2 - 1, v = ((j + at[1]!) / Y) * 2 - 1;
  const m = cam.proj.m;
  const cw = m[11]! * z + m[15]!;
  const viewPoint = new Vector3((u * cw - m[8]! * z - m[12]!) / m[0]!, (v * cw - m[9]! * z - m[13]!) / m[5]!, z);
  const world = Vector3.TransformCoordinates(viewPoint, cam.view.clone().invert());
  return [world.x, world.y, world.z];
}

const hg = (cos: number, g: number) => (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * cos, 1.5));

// --- pass 1: media and lighting ------------------------------------------------------------------------------------

interface MediaScene {
  /** `mycoVolSampling` (ADR 0677): point count, jitter, per-froxel turn, lighting at the point. Default: stable. */
  sampling?: V;
  /** `mycoVolJitter` (ADR 0771): where in its column the froxel samples. Default: the middle. */
  jitter?: V;
  heightFog?: V;
  albedo?: V;
  ambient?: V;
  sun?: V;
  sunDir?: V;
  lights?: V[][];
  spheres?: SphereList;
  gpu?: { texture: Texels; slots: number; center: V; radius: number }[];
  /** Fog volumes: each its eight rows as `fog.ts` packs them (world → unit sphere in rows 0–2, s0…s3, graph index). */
  volumes?: V[][];
  time?: number;
  /** The render origin (`mycoVolTime.yzw`, ADR 0786 §3.2). Default: the world origin. */
  origin?: V;
  code?: FogMediaCode | FogMedia;
  /** The Fog's s0…s3 in place of the ones made from `albedo` and `heightFog`. */
  fog?: V[];
  /** Light probe volumes (ADR 0728): each its three vec4s as `writeVolumeUniforms` packs them. */
  probes?: V[][];
  /** The clouds' shadow map (ADR 0728): `mycoVolCloudMap`, `mycoVolCloudSun` and the map's texels. */
  cloud?: { map: V; sun: V; texture: (uv: V) => V };
  /** ADR 0785 T22: the lights' cookie rows (`COOKIE_ROW_FLOATS` each, in the lights' order) and the atlas's texels at a level. */
  cookies?: { rows: Float32Array; atlas: (uv: V, lod: number) => V };
  /** ADR 0783 T28: the many-lights froxel volume (`VOL_MANY_LIGHTS`): `mycoVolManyLights`, `mycoVolManyLightsAtlas`, its texels. */
  manyLights?: { on: V; atlas: V; texture: (uv: V) => V };
}

/**
 * Fog graphs in the compiled contract's shape (ADR 0676), written by hand so the pass is checked apart from the
 * compiler: the Fog's is height fog's density from s1 (density, base, falloff) with s0's albedo; volume graph 0 is
 * s0.w × (1 − |l|²) with s0's colour and emission s2.xyz; volume graph 1 is the same density, tinted red.
 */
const TEST_FOG: FogMediaCode = {
  key: "test",
  code: `
GLOBAL(KV3, tFogGEmission);
GLOBAL(KV3, tFogV0Emission);
GLOBAL(KV3, tFogV1Emission);
FN(KV4, tFogG, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3) {
  tFogGEmission = KV3(0.0, 0.0, 0.0);
  return KV4(s0.x, s0.y, s0.z, s1.x * exp(-s1.z * (p.y - s1.y)));
}
FN(KV4, tFogV0, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3) {
  tFogV0Emission = s2.xyz;
  return KV4(s0.x, s0.y, s0.z, s0.w * (1.0 - dot(l, l)));
}
FN(KV4, tFogV1, KV3 p, KV3 l, KF t, KV4 s0, KV4 s1, KV4 s2, KV4 s3) {
  tFogV1Emission = KV3(0.0, 0.0, 0.0);
  return KV4(1.0, 0.0, 0.0, s0.w * (1.0 - dot(l, l)));
}`,
  global: { fn: "tFogG", emission: "tFogGEmission" },
  volumes: [{ fn: "tFogV0", emission: "tFogV0Emission" }, { fn: "tFogV1", emission: "tFogV1Emission" }],
  uniforms: [],
};

/** A fog volume's packed rows: a sphere of `radius` at `centre`, colour, density, emission, graph index. */
function volumeRows(centre: V, radius: number, colour: V, density: number, graph = 0, emission: V = [0, 0, 0]): V[] {
  const k = 1 / radius;
  return [[k, 0, 0, -centre[0]! * k], [0, k, 0, -centre[1]! * k], [0, 0, k, -centre[2]! * k], [...colour, density], [0, 0, 0, 0], [...emission, 0], [0, 0, 0, 0], [graph, 0, 0, 0]];
}

function media(cam: Camera, s: MediaScene = {}) {
  const lights = Array.from({ length: VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S }, ZERO);
  (s.lights ?? []).forEach((l, n) => l.forEach((v, r) => (lights[n * VOLUMETRIC_LIGHT_VEC4S + r] = v)));
  const bins = sphereBins(GRID);
  if (s.spheres) binSpheres(s.spheres, { view: cam.uniforms.mycoVolView.flat(), proj: cam.p, proj2: cam.q, start: cam.start, end: cam.end }, GRID, bins);
  const spheres = new Texels(SPHERE_TEXTURE.width, SPHERE_TEXTURE.height, bins.spheres);
  const tiles = new Texels(TILE_TEXELS, TILES_X * TILES_Y, bins.tiles);
  const gpuInfo = Array.from({ length: VOLUMETRIC_GPU_SYSTEMS * 2 }, ZERO);
  const textures: Record<string, (uv: V) => V> = { mycoVolSpheres: spheres.sample, mycoVolTiles: tiles.sample };
  for (let k = 0; k < VOLUMETRIC_GPU_SYSTEMS; k++) {
    const sys = s.gpu?.[k];
    textures[`mycoVolGpu${k}`] = sys ? sys.texture.sample : ZERO;
    if (sys) {
      gpuInfo[k * 2] = [...sys.center, sys.radius];
      gpuInfo[k * 2 + 1] = [sys.slots, sys.texture.width, 0, 0];
    }
  }
  // The cells pass, drawn into an 8-bit texture (ADR 0750).
  const cellsSize = gpuCellsSize(GRID);
  const cells = new Texels(cellsSize.width, cellsSize.height);
  const cellsAt = VOLUMETRIC_PASSES.cells.source.js({ uniforms: { ...cam.uniforms, mycoVolGpuInfo: gpuInfo }, textures }).fn("mycoVolCellsAt");
  for (let y = 0; y < cells.height; y++) for (let x = 0; x < cells.width; x++) cells.set(x, y, (cellsAt([(x + 0.5) / cells.width, (y + 0.5) / cells.height]) as V).map((v) => Math.round(v * 255) / 255));
  textures.mycoVolGpuCells = cells.sample;
  const volumes = Array.from({ length: FOG_VOLUME_MAX * FOG_GRAPH_VOLUME_VEC4S }, ZERO);
  (s.volumes ?? []).forEach((rows, n) => rows.forEach((v, r) => (volumes[n * FOG_GRAPH_VOLUME_VEC4S + r] = v)));
  const probes = Array.from({ length: 12 }, ZERO);
  (s.probes ?? []).forEach((rows, n) => rows.forEach((v, r) => (probes[n * 3 + r] = v)));
  textures.mycoVolCloud = s.cloud?.texture ?? ZERO;
  if (s.manyLights) textures.mycoVolManyLightsVolume = s.manyLights.texture;
  if (s.cookies) textures[VOLUMETRIC_COOKIE_ATLAS] = s.cookies.atlas as (uv: V) => V;
  const cookieRows = Array.from({ length: VOLUMETRIC_LIGHT_MAX * COOKIE_ROW_VEC4S }, (_, r) => (s.cookies ? [...s.cookies.rows.subarray(r * 4, r * 4 + 4)] : [0, 0, 0, 0]));
  const program = mediaPass(s.code ?? TEST_FOG).source.js({
    defines: s.manyLights ? ["VOL_MANY_LIGHTS"] : [],
    uniforms: {
      ...cam.uniforms,
      mycoVolTime: [s.time ?? 0, ...(s.origin ?? [0, 0, 0])],
      ...Object.fromEntries((s.code && "values" in s.code ? s.code.values : []).map((u) => [u.name, u.size === 1 ? u.value[0]! : [...u.value]])),
      mycoVolFog: s.fog ?? [[...(s.albedo ?? [1, 1, 1]).slice(0, 3), 0], s.heightFog ?? [0, 0, 1, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
      mycoVolVolumeInfo: [s.volumes?.length ?? 0, 0, 0, 0],
      mycoVolVolumes: volumes,
      mycoVolSampling: s.sampling ?? [4, 0.5, 0, 0],
      mycoVolJitter: s.jitter ?? [0.5, 0.5, 0, 0],
      mycoVolAlbedo: s.albedo ?? [1, 1, 1, 0],
      mycoVolAmbient: s.ambient ?? [0, 0, 0, 0],
      mycoVolProbeInfo: [s.probes?.length ?? 0, 0, 0, 0],
      mycoVolProbes: probes,
      mycoVolCloudMap: s.cloud?.map ?? [0, 0, 0, 1],
      mycoVolCloudSun: s.cloud?.sun ?? [0, 0, 0, 0],
      mycoVolSun: s.sun ?? [0, 0, 0, 0],
      mycoVolSunDir: s.sunDir ?? [0, 1, 0, 0],
      mycoVolCascades: Array.from({ length: 16 }, ZERO),
      mycoVolShadowInfo: [1024, 1 / 1024, 0, 1],
      mycoVolLightInfo: [s.lights?.length ?? 0, TILES_X, TILES_X * TILES_Y, s.gpu?.length ?? 0],
      mycoVolLights: lights,
      mycoVolManyLights: s.manyLights?.on ?? [0, 0, 0, 0],
      mycoVolManyLightsAtlas: s.manyLights?.atlas ?? [0, 0, 0, 0],
      mycoVolGpuInfo: gpuInfo,
      [VOLUMETRIC_COOKIES]: cookieRows.map((r) => [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 0]),
    },
    textures,
  });
  const atlas = new Atlas();
  return { at: (i: number, j: number, k: number) => program.fn("mycoVolMediaAt")(atlas.uv(i, j, k)) as V, program };
}

/** A fog of uniform density σ (height fog with next to no falloff, its base at the camera: within 0.01% over these grids). */
const uniformFog = (sigma: number, cam: Camera): V => [sigma, cam.eye[1]!, 1e-6, 1];

describe("the media and lighting pass (ADR 0675)", () => {
  it("has the Henyey-Greenstein phase: normalised over the sphere, isotropic at g = 0, peaked forward for g > 0", () => {
    const phase = media(camera()).program.fn("mycoHGPhase") as (c: number, g: number) => number;
    for (const g of [-0.6, 0, 0.3, 0.8]) {
      let sum = 0;
      const n = 20000;
      for (let s = 0; s < n; s++) {
        const theta = ((s + 0.5) / n) * Math.PI;
        sum += phase(Math.cos(theta), g) * 2 * Math.PI * Math.sin(theta) * (Math.PI / n);
      }
      expect(sum).toBeCloseTo(1, 3);
      expect(phase(0.3, g)).toBeCloseTo(hg(0.3, g), 9);
    }
    expect(phase(1, 0)).toBeCloseTo(1 / (4 * Math.PI), 12);
    expect(phase(1, 0.5)).toBeGreaterThan(phase(-1, 0.5));
  });

  it("is empty with no fog, and with only ambient light scatters albedo × extinction × ambient", () => {
    const cam = camera();
    expect(media(cam, { ambient: [1, 1, 1, 0] }).at(1, 1, 3)).toEqual([0, 0, 0, 0]);
    const lit = media(cam, { heightFog: uniformFog(0.05, cam), albedo: [0.5, 1, 0.25, 0], ambient: [2, 3, 4, 0] });
    for (const [i, j, k] of [[0, 0, 0], [1, 1, 3], [3, 1, 7]] as const) close(lit.at(i, j, k), [0.5 * 0.05 * 2, 0.05 * 3, 0.25 * 0.05 * 4, 0.05], 3);
    // Past the last slice (the atlas's spare tiles), nothing.
    expect(lit.program.fn("mycoVolMediaAt")([0.99, 0.99])).toEqual([0, 0, 0, 0]);
  });

  it("follows height fog's density through the froxel's slice: the mean of four points, the centres of its quarters", () => {
    const cam = camera([0, 0, 0], [0, -1, 0.0001]); // looking down: deeper slices are lower, where the fog is denser
    const fog = [0.1, 0, 0.5, 1];
    const at = (k: number) => media(cam, { heightFog: fog }).at(1, 0, k)[3]!;
    const density = (z: number) => 0.1 * Math.exp(-0.5 * froxelWorld(cam, 1, 0, z)[1]!);
    const expected = (k: number) => [0, 1, 2, 3].reduce((sum, i) => sum + density(k + (i + 0.5) / 4), 0) / 4;
    for (const k of [2, 5]) expect(at(k)).toBeCloseTo(expected(k), 6);
    expect(at(5)).toBeGreaterThan(at(2));
  });

  it("reads the graphs' World Position in world space, render space plus the render origin; a volume's Object Position stays its own (ADR 0786 §3.2)", () => {
    const cam = camera([0, 0, 0], [0, -1, 0.0001]);
    const fog = [0.1, 0, 0.5, 1];
    const density = (z: number, oy: number) => 0.1 * Math.exp(-0.5 * (froxelWorld(cam, 1, 0, z)[1]! + oy));
    const expected = (k: number, oy: number) => [0, 1, 2, 3].reduce((sum, i) => sum + density(k + (i + 0.5) / 4, oy), 0) / 4;
    const at = (origin: V) => media(cam, { heightFog: fog, origin }).at(1, 0, 5)[3]!;
    expect(at([1024, 2, -2048])).toBeCloseTo(expected(5, 2), 6);
    expect(at([1024, 2, -2048])).toBeLessThan(at([0, 0, 0]));
    // A volume placed in render space reads the same wherever the origin is.
    const vol = (origin: V) => media(cam, { volumes: [volumeRows(froxelWorld(cam, 1, 0, 5.5), 3, [1, 1, 1], 0.2)], origin }).at(1, 0, 5)[3]!;
    expect(vol([1024, 0, -2048])).toBeCloseTo(vol([0, 0, 0]), 9);
    expect(vol([0, 0, 0])).toBeGreaterThan(0);
  });

  it("reads one point at the jitter when jittered, and four jittered within their quarters when supersampled (ADR 0677)", () => {
    const cam = camera([0, 0, 0], [0, -1, 0.0001]);
    const fog = [0.1, 0, 0.5, 1];
    const density = (z: number) => 0.1 * Math.exp(-0.5 * froxelWorld(cam, 1, 0, z)[1]!);
    const at = (k: number, sampling: V) => media(cam, { heightFog: fog, sampling }).at(1, 0, k)[3]!;
    for (const j of [0.0625, 0.3, 0.9375]) {
      expect(at(4, [1, j, 0, 1])).toBeCloseTo(density(4 + j), 6);
      expect(at(4, [4, j, 0, 0])).toBeCloseTo([0, 1, 2, 3].reduce((sum, i) => sum + density(4 + (i + j) / 4), 0) / 4, 6);
    }
  });

  it("samples where the frame's jitter puts it in the froxel's column, the same for every froxel (ADR 0771)", () => {
    const cam = camera([0, 0, 0], [0, -0.3, 1]); // tilted down: rows lower on screen are lower in the world, where the fog is denser
    const fog = [0.1, 0, 0.5, 1];
    const density = (i: number, j: number, w: number, at: V) => 0.1 * Math.exp(-0.5 * froxelWorld(cam, i, j, w, at)[1]!);
    for (const at of [[0.5, 0.5], [0.0625, 0.3333], [0.9375, 0.8889]] as V[]) {
      const m = media(cam, { heightFog: fog, sampling: [1, 0.5, 0, 1], jitter: [...at, 0, 0] });
      for (const [i, j, k] of [[0, 0, 3], [2, 1, 5], [3, 1, 6]] as const) expect(m.at(i, j, k)[3]).toBeCloseTo(density(i, j, k + 0.5, at), 6);
    }
    // The density changes across the column, so the jitter is seen.
    const top = media(cam, { heightFog: fog, sampling: [1, 0.5, 0, 1], jitter: [0.5, 0.0625, 0, 0] }).at(1, 1, 4)[3]!;
    const bottom = media(cam, { heightFog: fog, sampling: [1, 0.5, 0, 1], jitter: [0.5, 0.9375, 0, 0] }).at(1, 1, 4)[3]!;
    expect(Math.abs(top / bottom - 1)).toBeGreaterThan(0.01);
  });

  it("turns the jitter by a hash of the froxel: within its slice, a different point per froxel, the slice covered over the 8 frames", () => {
    const cam = camera([0, 0, 0], [0, -1, 0.0001]);
    const m = media(cam, { heightFog: [0.1, 0, 0.5, 1], sampling: [1, 0.5, 1, 1] });
    const density = (i: number, z: number) => 0.1 * Math.exp(-0.5 * froxelWorld(cam, i, 0, z)[1]!);
    // Where in the slice each froxel read (density grows with depth looking down, so it can be solved for).
    const where = (i: number, k: number, v: number) => {
      let lo = 0, hi = 1;
      for (let n = 0; n < 40; n++) {
        const mid = (lo + hi) / 2;
        if (density(i, k + mid) < v) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    const points = [[0, 3], [1, 3], [2, 3], [1, 4], [3, 6]].map(([i, k]) => where(i!, k!, m.at(i!, 0, k!)[3]!));
    for (const t of points) expect(t).toBeGreaterThanOrEqual(0), expect(t).toBeLessThan(1);
    expect(new Set(points.map((t) => t.toFixed(3))).size).toBe(points.length);
    // One froxel through the 8 Halton steps: eight evenly spaced points, whose mean is the slice's middle.
    const steps = [1, 9, 5, 13, 3, 11, 7, 15].map((s) => s / 16);
    const seen = steps.map((j) => where(1, 4, media(cam, { heightFog: [0.1, 0, 0.5, 1], sampling: [1, j, 1, 1] }).at(1, 0, 4)[3]!)).sort((a, b) => a - b);
    for (let n = 1; n < 8; n++) expect(seen[n]! - seen[n - 1]!).toBeCloseTo(1 / 8, 4);
  });

  it("reads the lighting at the point when it's one (jittered), at the slice's middle otherwise (ADR 0677)", () => {
    const cam = camera();
    const fog = uniformFog(0.04, cam);
    const p = froxelWorld(cam, 2, 1, 4.5);
    const lights: V[][] = [[[p[0]! + 1, p[1]! + 2, p[2]!, 0], [5, 5, 5, 1], [0, 0, 1, -2]]];
    const lit = (sampling: V) => media(cam, { heightFog: fog, lights, sampling }).at(2, 1, 4)[0]!;
    expect(lit([1, 0.5, 0, 1])).toBeCloseTo(lit([4, 0.5, 0, 0]), 6);
    expect(Math.abs(lit([1, 0.05, 0, 1]) / lit([1, 0.05, 0, 0]) - 1)).toBeGreaterThan(0.01);
    expect(lit([4, 0.05, 0, 0])).toBeCloseTo(lit([4, 0.5, 0, 0]), 6); // supersampled: lit at the middle
  });

  it("scatters the sun with the phase toward the camera (unshadowed without a map)", () => {
    const cam = camera();
    const fog = uniformFog(0.02, cam);
    const iso = media(cam, { heightFog: fog, sun: [3, 3, 3, 0], sunDir: [0, 1, 0, 0], albedo: [1, 1, 1, 0] }).at(1, 1, 4);
    close(iso, [(0.02 * 3) / (4 * Math.PI), (0.02 * 3) / (4 * Math.PI), (0.02 * 3) / (4 * Math.PI), 0.02], 4);
    // Forward scattering: looking toward the sun (ahead) is brighter than with it behind.
    const toward = media(cam, { heightFog: fog, sun: [3, 3, 3, 0], sunDir: [0, 0, 1, 0], albedo: [1, 1, 1, 0.6] }).at(2, 1, 4)[0]!;
    const behind = media(cam, { heightFog: fog, sun: [3, 3, 3, 0], sunDir: [0, 0, -1, 0], albedo: [1, 1, 1, 0.6] }).at(2, 1, 4)[0]!;
    expect(toward).toBeGreaterThan(behind * 10);
  });

  it("lights the ambient from light probe volumes holding the froxel, faded across their blend distance (ADR 0728)", () => {
    const cam = camera();
    const fog = uniformFog(0.05, cam);
    const p = froxelWorld(cam, 2, 1, 4.5);
    const amb: V = [2, 3, 4, 0.5]; // the scene's ambient × the Fog's share, and the share
    const box = (half: number, blend: number, scale = 1): V[] => [[p[0]! - half, p[1]! - half, p[2]! - half, blend], [2 * half, 2 * half, 2 * half, 0.1], [4, 4, 4, scale]];
    const at = (probes?: V[][]) => media(cam, { heightFog: fog, ambient: amb, probes }).at(2, 1, 4);
    // No volumes: the uniform ambient.
    close(at(), [0.05 * 2, 0.05 * 3, 0.05 * 4, 0.05], 4);
    // Deep inside a volume (no blend): the volume's light in place of the ambient (this glue-less KSL samples no SH: 0).
    close(at([box(5, 0)]), [0, 0, 0, 0.05], 4);
    // Within the blend distance of a face: (1 − w) of the ambient, w the distance in over the blend distance.
    const edge = 5, blend = 20;
    const w = edge / blend;
    close(at([box(edge, blend)]), [0.05 * 2 * (1 - w), 0.05 * 3 * (1 - w), 0.05 * 4 * (1 - w), 0.05], 4);
    // Fading to the next volume first: the second takes what the first leaves (here all of it), then the ambient.
    close(at([box(edge, blend), box(10, 0)]), [0, 0, 0, 0.05], 4);
    // Outside every volume: the ambient.
    const away: V[] = [[p[0]! + 50, p[1]!, p[2]!, 0], [1, 1, 1, 0.1], [2, 2, 2, 1]];
    close(at([away]), [0.05 * 2, 0.05 * 3, 0.05 * 4, 0.05], 4);
  });

  it("shadows the sun with the clouds' shadow map at the froxel, along the sun's ray to the ground (ADR 0728)", () => {
    const cam = camera();
    const fog = uniformFog(0.02, cam);
    const p = froxelWorld(cam, 1, 1, 4.5);
    const sunDir = [0.6, 0.8, 0]; // toward the sun: x / y = 0.75
    const iso = (0.02 * 3) / (4 * Math.PI);
    const ground = [p[0]! - 0.75 * Math.max(p[1]!, 0), p[2]!];
    // A map 100 m a side centred so the ground point is at uv (0.3, 0.6): dark where it is, lit everywhere else.
    const centre = [ground[0]! - (0.3 - 0.5) * 100, ground[1]! - (0.6 - 0.5) * 100];
    const texture = (uv: V): V => (Math.abs(uv[0]! - 0.3) < 0.01 && Math.abs(uv[1]! - 0.6) < 0.01 ? [0.25, 0, 0, 1] : [1, 1, 1, 1]);
    const at = (cloud?: { map: V; sun: V; texture: (uv: V) => V }) =>
      media(cam, { heightFog: fog, sun: [3, 3, 3, 0], sunDir: [...sunDir, 0], albedo: [1, 1, 1, 0], cloud }).at(1, 1, 4)[0]!;
    // No map: unshadowed.
    expect(at()).toBeCloseTo(iso, 5);
    // The map at the froxel's ground point.
    expect(at({ map: [centre[0]!, centre[1]!, 1 / 100, 0.9], sun: [0.75, 0, 1, 0], texture })).toBeCloseTo(iso * 0.25, 5);
    // Outside the map: the light let through at the camera.
    expect(at({ map: [centre[0]! + 1000, centre[1]!, 1 / 100, 0.9], sun: [0.75, 0, 1, 0], texture })).toBeCloseTo(iso * 0.9, 5);
    // The ambient isn't cloud-shadowed.
    const ambientOnly = media(cam, { heightFog: fog, ambient: [1, 1, 1, 1], cloud: { map: [centre[0]!, centre[1]!, 1 / 100, 0.9], sun: [0.75, 0, 1, 0], texture } }).at(1, 1, 4)[0]!;
    expect(ambientOnly).toBeCloseTo(0.02, 5);
  });

  it("scatters point lights with inverse-square falloff, their range's window and a spot's cone", () => {
    const cam = camera();
    const fog = uniformFog(0.04, cam);
    const p = froxelWorld(cam, 2, 1, 4.5);
    const light: V = [p[0]! + 1, p[1]! + 2, p[2]!]; // √5 m from the froxel
    const point = (range: number): V[] => [[...light, range], [5, 5, 5, 1], [0, 0, 1, -2]];
    const lit = media(cam, { heightFog: fog, lights: [point(0)] }).at(2, 1, 4);
    // K130: the inverse square is the froxel's (`fog/froxelFalloff.ts`): its slice's along the view ray, half its width across.
    const apart = (a: V, b: V): V => a.map((c, i) => c - b[i]!);
    const eye = apart(p, [1, 2, 3]), ray = eye.map((c) => c / Math.hypot(...eye));
    const slice = [Math.hypot(...apart(p, froxelWorld(cam, 2, 1, 4))), Math.hypot(...apart(p, froxelWorld(cam, 2, 1, 5))), Math.hypot(...apart(p, froxelWorld(cam, 3, 1, 4.5))) / 2];
    const square = FROXEL_FALLOFF.js().fn("mycoFroxelFalloff")(apart(light, p), ray, slice) as number;
    const expected = (0.04 * 5 * square) / (4 * Math.PI);
    close(lit, [expected, expected, expected, 0.04], 4);
    // Within a range's window, dimmer; out of range, dark.
    const windowed = media(cam, { heightFog: fog, lights: [point(4)] }).at(2, 1, 4)[0]!;
    const x = 5 / 16;
    expect(windowed).toBeCloseTo(expected * (1 - x * x) ** 2, 5);
    expect(media(cam, { heightFog: fog, lights: [point(2)] }).at(2, 1, 4)[0]).toBe(0);
    // A spot pointing at the froxel lights it; one pointing away doesn't.
    const toFroxel = [p[0]! - light[0]!, p[1]! - light[1]!, p[2]! - light[2]!].map((c) => c / Math.sqrt(5));
    const spot = (dir: V): V[] => [[...light, 0], [5, 5, 5, Math.cos(0.2)], [...dir, Math.cos(0.4)]];
    expect(media(cam, { heightFog: fog, lights: [spot(toFroxel)] }).at(2, 1, 4)[0]).toBeCloseTo(expected, 5);
    expect(media(cam, { heightFog: fog, lights: [spot(toFroxel.map((c) => -c))] }).at(2, 1, 4)[0]).toBe(0);
  });

  it("multiplies a local light by its cookie at the froxel, at the level the froxel's footprint spans (ADR 0785 T22)", () => {
    const cam = camera();
    const fog = uniformFog(0.04, cam);
    const p = froxelWorld(cam, 2, 1, 4.5);
    const light: V = [p[0]! + 1, p[1]! + 2, p[2]!];
    const forward = [p[0]! - light[0]!, p[1]! - light[1]!, p[2]! - light[2]!].map((c) => c / Math.sqrt(5)) as [number, number, number];
    const spot: V[] = [[...light, 0], [5, 5, 5, Math.cos(0.2)], [...forward, Math.cos(0.4)]];
    // The cookie's axes: any two unit vectors across the beam.
    const right = [forward[1]!, -forward[0]!, 0].map((c) => c / Math.hypot(forward[0]!, forward[1]!)) as [number, number, number];
    const up: [number, number, number] = [forward[1]! * right[2] - forward[2]! * right[1], forward[2]! * right[0] - forward[0]! * right[2], forward[0]! * right[1] - forward[1]! * right[0]];
    const rows = new Float32Array(VOLUMETRIC_LIGHT_MAX * COOKIE_ROW_FLOATS);
    const rect = { x: 64, y: 32, width: 64, height: 64, mips: 5 };
    writeCookieRow(rows, 0, { kind: "spot", origin: [...light] as [number, number, number], right, up, forward, spotAngle: (0.8 * 180) / Math.PI, size: [10, 10], offset: [0, 0] }, rect, 256);
    const reads: [V, number][] = [];
    const atlas = (uv: V, lod: number): V => (reads.push([uv, lod]), [0.5, 0.25, 1, 0.8]); // rgb × a: (0.4, 0.2, 0.8)
    const plain = media(cam, { heightFog: fog, lights: [spot] }).at(2, 1, 4);
    const cookied = media(cam, { heightFog: fog, lights: [spot], cookies: { rows, atlas } }).at(2, 1, 4);
    close(cookied, [plain[0]! * 0.4, plain[1]! * 0.2, plain[2]! * 0.8, plain[3]!], 6);
    // Where it read: the forward lookup's (`COOKIE_LOOKUP`) at the froxel, its footprint the next froxels across the grid.
    const lookup = COOKIE_LOOKUP.js().fn("mycoCookieLookup");
    const row = (k: number) => [...rows.subarray(k * 4, k * 4 + 4)];
    const sub = (a: V, b: V) => a.map((c, i) => c - b[i]!);
    const expected = lookup(row(0), row(1), row(2), row(3), row(4), p, sub(froxelWorld(cam, 3, 1, 4.5), p), sub(froxelWorld(cam, 2, 2, 4.5), p)) as V;
    expect(reads.length).toBe(1);
    close(reads[0]![0], [expected[0]!, expected[1]!], 6);
    expect(reads[0]![1]).toBeCloseTo(expected[2]!, 5);
    expect(expected[3]).toBe(1); // inside the cookie's square
    // A light without a cookie (kind 0) reads none and isn't changed; a froxel the light doesn't reach reads none either.
    reads.length = 0;
    close(media(cam, { heightFog: fog, lights: [spot], cookies: { rows: new Float32Array(rows.length), atlas } }).at(2, 1, 4), plain, 9);
    expect(reads.length).toBe(0);
  });

  it("reads the local lights from the many-lights froxel volume while it's on, between its two nearest slices (ADR 0783 T28)", () => {
    const cam = camera();
    const fog = uniformFog(0.04, cam);
    // The volume: half the grid on each axis, its slices tiled 'across' wide; each texel holds its slice's index.
    const hx = Math.ceil(X / 2), hy = Math.ceil(Y / 2), hz = Math.ceil(Z / 2), across = Math.ceil(Math.sqrt(hz));
    const width = hx * across + 3, height = hy * Math.ceil(hz / across) + 5; // a texture larger than the atlas
    const slice = (uv: V): V => [Math.floor((uv[1]! * height) / hy) * across + Math.floor((uv[0]! * width) / hx), 0.25, 0, 0.5];
    const manyLights = { on: [1, hx, hy, hz], atlas: [across, width, height, Z], texture: slice };
    const point: V[] = [[...froxelWorld(cam, 2, 1, 4.5), 0], [5, 5, 5, 1], [0, 0, 1, -2]];
    const m = media(cam, { heightFog: fog, lights: [point], manyLights });
    for (const k of [0, 3, 4, Z - 1]) {
      // Stable sampling reads at the slice's middle, w = k + ½: the volume's continuous slice w·hz/Z − ½, clamped.
      const kc = Math.min(Math.max(((k + 0.5) * hz) / Z - 0.5, 0), hz - 1);
      close(m.at(2, 1, k), [0.04 * kc, 0.04 * 0.25, 0, 0.04], 4);
    }
    // Off (the module not ready yet), the nearest lights' loop as before.
    const off = media(cam, { heightFog: fog, lights: [point], manyLights: { ...manyLights, on: [0, hx, hy, hz] } }).at(2, 1, 4);
    close(off, media(cam, { heightFog: fog, lights: [point] }).at(2, 1, 4), 9);
    expect(off[0]).toBeGreaterThan(0);
  });

  it("adds fog particle spheres binned on the CPU: their density and colour inside, nothing outside", () => {
    const cam = camera();
    // At the slice's first point (an eighth of the way in), which is one of four.
    const centre = froxelWorld(cam, 1, 0, 3.125);
    const spheres = new SphereList();
    spheres.push(centre[0]!, centre[1]!, centre[2]!, 0.05, 1, 0.5, 0.25, 3, 2);
    const m = media(cam, { spheres, ambient: [2, 2, 2, 0], albedo: [1, 1, 1, 0] });
    close(m.at(1, 0, 3), [(1 * 3 * 2) / 4, (0.5 * 3 * 2) / 4, (0.25 * 3 * 2) / 4, 3 / 4], 4);
    expect(m.at(2, 0, 3)).toEqual([0, 0, 0, 0]);
    expect(m.at(1, 0, 5)).toEqual([0, 0, 0, 0]);
    // The falloff: density · (1 − (r/R)²)^falloff, sampled off-centre.
    const off = new SphereList();
    off.push(centre[0]! + 0.025, centre[1]!, centre[2]!, 0.05, 1, 1, 1, 3, 2);
    expect(media(cam, { spheres: off }).at(1, 0, 3)[3]).toBeCloseTo((3 * (1 - 0.25) ** 2) / 4, 4);
  });

  it("runs the Fog's graph: its density and albedo at the froxel (ADR 0676)", () => {
    const cam = camera();
    const m = media(cam, { heightFog: uniformFog(0.05, cam), albedo: [0.2, 0.4, 0.8, 0], ambient: [1, 1, 1, 0] });
    close(m.at(2, 1, 5), [0.2 * 0.05, 0.4 * 0.05, 0.8 * 0.05, 0.05], 4);
  });

  it("runs each fog volume's graph inside its unit sphere, by its graph index, with its own colour and emission", () => {
    const cam = camera();
    const c = froxelWorld(cam, 1, 1, 4.5);
    const amb: V = [2, 2, 2, 0];
    // At the centre, |l| = 0: the density in full; colour × density × ambient, plus the emission (light per metre).
    const v = media(cam, { ambient: amb, volumes: [volumeRows(c, 300, [0.5, 1, 0.25], 0.1, 0, [0.03, 0, 0])] });
    close(v.at(1, 1, 4), [0.5 * 0.1 * 2 + 0.03, 0.1 * 2, 0.25 * 0.1 * 2, 0.1], 3);
    // Graph 1 (red) for the same volume; outside the sphere, nothing.
    close(media(cam, { ambient: amb, volumes: [volumeRows(c, 300, [0.5, 1, 0.25], 0.1, 1)] }).at(1, 1, 4), [0.1 * 2, 0, 0, 0.1], 3);
    expect(media(cam, { ambient: amb, volumes: [volumeRows([c[0]! + 50, c[1]!, c[2]!], 3, [1, 1, 1], 0.1)] }).at(1, 1, 4)).toEqual([0, 0, 0, 0]);
    // Two overlapping volumes add; the Fog's own density adds to theirs.
    const two = media(cam, { ambient: amb, volumes: [volumeRows(c, 300, [1, 1, 1], 0.1), volumeRows(c, 300, [1, 1, 1], 0.2)] }).at(1, 1, 4);
    expect(two[3]).toBeCloseTo(0.3, 3);
    expect(media(cam, { heightFog: uniformFog(0.05, cam), volumes: [volumeRows(c, 300, [1, 1, 1], 0.1)] }).at(1, 1, 4)[3]).toBeCloseTo(0.15, 3);
  });

  it("runs the built-in fog graph: height fog broken up by noise that keeps its mean and drifts with the wind", () => {
    const cam = camera([0, 1, 0], [0, 0, 1], 60);
    const code = new FogMediaBuilder(() => {}).build("", [], []);
    const sigma = (noise: number, time: number) => {
      const fog: V[] = [[1, 1, 1, 0], [0.05, cam.eye[1]!, 1e-4, 0], [noise, 4, 0, 0], [3, 0, 0, 0]];
      const m = media(cam, { code, fog, time, sampling: [1, 0.5, 0, 1] }); // one point a froxel: the noise unaveraged
      const out: number[] = [];
      for (let k = 0; k < Z; k++) for (let j = 0; j < Y; j++) for (let i = 0; i < X; i++) out.push(m.at(i, j, k)[3]!);
      return out;
    };
    // No noise: height fog's density everywhere (uniform here).
    for (const d of sigma(0, 0)) expect(d).toBeCloseTo(0.05, 3);
    // Noise: patchy, about the same mean, and different a moment later (the patches drift).
    const a = sigma(1, 0), b = sigma(1, 2.5);
    const mean = a.reduce((x, y) => x + y, 0) / a.length;
    expect(Math.max(...a) - Math.min(...a)).toBeGreaterThan(0.03);
    expect(mean).toBeGreaterThan(0.03);
    expect(mean).toBeLessThan(0.07);
    expect(a.some((d, n) => Math.abs(d - b[n]!) > 0.01)).toBe(true);
  });

  it("adds GPU systems' sphere textures within their bounds", () => {
    const cam = camera();
    const centre = froxelWorld(cam, 3, 1, 6.125); // the slice's first point of four
    const texture = new Texels(4, 3);
    texture.set(0, 0, [0, 0, 0, 0]); // slot 0 dead
    texture.set(1, 0, [...centre, 0.1]);
    texture.set(1, 1, [0, 1, 0, 2]);
    texture.set(1, 2, [0, 0, 0, 0]);
    const sys = { texture, slots: 2, center: centre, radius: 1 };
    const m = media(cam, { gpu: [sys], ambient: [1, 1, 1, 0] });
    close(m.at(3, 1, 6), [0, 2 / 4, 0, 2 / 4], 5);
    expect(m.at(0, 0, 6)).toEqual([0, 0, 0, 0]);
    // Bounds that miss the froxel skip the system; a system past the count isn't read.
    expect(media(cam, { gpu: [{ ...sys, center: [500, 0, 0] }], ambient: [1, 1, 1, 0] }).at(3, 1, 6)).toEqual([0, 0, 0, 0]);
    expect(media(cam, { gpu: [{ ...sys, slots: 1 }], ambient: [1, 1, 1, 0] }).at(3, 1, 6)).toEqual([0, 0, 0, 0]);
  });
});

describe("the GPU systems' cells (ADR 0750)", () => {
  it("list every sphere that reaches a froxel of the cell, and few that don't", () => {
    const grid: FroxelGrid = [24, 16, 32];
    const cam = camera([1, 2, 3], [0.6, -0.2, 0.7]);
    const slots = 70;
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const texture = new Texels(slots, 3);
    const inverse = cam.view.clone().invert(), m = cam.proj.m;
    const inView = (u: number, v: number, z: number): V => Vector3.TransformCoordinates(new Vector3((u * z) / m[0]!, (v * z) / m[5]!, z), inverse).asArray();
    const spheres = Array.from({ length: slots }, () => ({ at: inView(random() * 2.4 - 1.2, random() * 2.4 - 1.2, random() * 45), radius: 0.2 + random() * 2 }));
    spheres.forEach((s, n) => texture.set(n, 0, [...s.at, n === 5 ? 0 : s.radius])); // slot 5 is dead
    const gpuInfo = Array.from({ length: VOLUMETRIC_GPU_SYSTEMS * 2 }, ZERO);
    gpuInfo[2] = [0, 0, 0, 1e9]; // the second system
    gpuInfo[3] = [slots, slots, 0, 0];
    const size = gpuCellsSize(grid);
    const uniforms = { ...cam.uniforms, mycoVolInfo: [1, grid[2], cam.start, cam.end], mycoVolGrid: [grid[0], grid[1], 8, 4], mycoVolAtlas: [grid[0] * 8, grid[1] * 4, size.width, size.height], mycoVolGpuInfo: gpuInfo };
    const at = VOLUMETRIC_PASSES.cells.source.js({ uniforms, textures: { mycoVolGpu0: ZERO, mycoVolGpu1: texture.sample, mycoVolGpu2: ZERO, mycoVolGpu3: ZERO } }).fn("mycoVolCellsAt");
    const [tilesX, tilesY] = tileCounts(grid);
    // ADR 0771: a tile's texels side by side across, a row per tile row, depth cell and system down.
    const across = size.width / tilesX, down = size.height / (tilesY * VOLUMETRIC_GPU_SYSTEMS);
    expect(across).toBe(8);
    expect(down).toBe(4);
    /** Whether the cell lists the slot of the system. */
    const listed = (tx: number, ty: number, cell: number, slot: number, system = 1): boolean => {
      const texel = at([(tx * across + Math.floor(slot / 32) + 0.5) / size.width, ((system * down + cell) * tilesY + ty + 0.5) / size.height]) as V;
      return (Math.round(texel[Math.floor((slot % 32) / 8)]! * 255) >> (slot % 8)) % 2 === 1;
    };
    let held = 0, lists = 0;
    for (let ty = 0; ty < tilesY; ty++) for (let tx = 0; tx < tilesX; tx++) for (let cell = 0; cell < down; cell++) {
      const reach = new Set<number>();
      for (let n = 0; n < 400; n++) {
        const z = sliceDepth((cell + random()) * (grid[2] / down), grid[2], cam.start, cam.end);
        const [x, y, w] = inView(((tx + random()) / tilesX) * 2 - 1, ((ty + random()) / tilesY) * 2 - 1, z);
        spheres.forEach((s, k) => k !== 5 && Math.hypot(x! - s.at[0]!, y! - s.at[1]!, w! - s.at[2]!) < s.radius && reach.add(k));
      }
      for (const k of reach) expect(listed(tx, ty, cell, k)).toBe(true);
      held += reach.size;
      for (let k = 0; k < slots; k++) lists += +listed(tx, ty, cell, k);
      expect(listed(tx, ty, cell, 5)).toBe(false);
      expect(listed(tx, ty, cell, 0, 0)).toBe(false); // no such system
    }
    expect(held).toBeGreaterThan(20);
    expect(lists).toBeLessThan(slots * tilesX * tilesY * down * 0.2); // reading them all is what it saves
  });
});

// --- pass 2: the temporal blend ----------------------------------------------------------------------------------

describe("the temporal blend (ADR 0675)", () => {
  /** This frame's media: `cur` at every froxel, except `lo` and `hi` at the froxel's left and right neighbours. */
  const current = (cur: V, i: number, j: number, k: number, lo: V = cur, hi: V = cur) => {
    const atlas = new Atlas();
    for (let kk = 0; kk < Z; kk++) for (let jj = 0; jj < Y; jj++) for (let ii = 0; ii < X; ii++) atlas.put(ii, jj, kk, cur);
    if (i > 0) atlas.put(i - 1, j, k, lo);
    if (i < X - 1) atlas.put(i + 1, j, k, hi);
    return atlas.sample;
  };
  // This frame's neighbours span 0…10: whatever history the tests hand over is within them, so it's blended unclamped.
  const WIDE_LO: V = [0, 0, 0, 0];
  const WIDE_HI: V = [10, 10, 10, 10];
  const blend = (cam: Camera, prev: Camera | null, cur: V, hist: V, i = 1, j = 1, k = 4, lo = WIDE_LO, hi = WIDE_HI) => {
    const atlas = new Atlas();
    const p = prev?.uniforms;
    return VOLUMETRIC_PASSES.temporal.source.js({
      uniforms: {
        ...cam.uniforms,
        mycoVolPrevInfo: p ? [1, Z, p.mycoVolInfo[2]!, p.mycoVolInfo[3]!] : [0, Z, 0.1, 40],
        mycoVolPrevGrid: cam.uniforms.mycoVolGrid,
        mycoVolPrevView: p ? p.mycoVolView : cam.uniforms.mycoVolView,
        mycoVolPrevProj: p ? p.mycoVolProj : cam.uniforms.mycoVolProj,
        mycoVolPrevProj2: p ? p.mycoVolProj2 : cam.uniforms.mycoVolProj2,
      },
      textures: { mycoVolCurrent: current(cur, i, j, k, lo, hi), mycoVolHistory: () => hist },
    }).fn("mycoVolTemporalAt")(atlas.uv(i, j, k)) as V;
  };

  it("blends 0.9 of the reprojected history with 0.1 of this frame", () => {
    const cam = camera();
    close(blend(cam, cam, [1, 2, 3, 0.5], [3, 2, 1, 0.1]), [0.1 * 1 + 0.9 * 3, 2, 0.1 * 3 + 0.9 * 1, 0.1 * 0.5 + 0.9 * 0.1], 9);
  });

  it("clamps the history to this frame's neighbourhood: fog that moved leaves no echo behind", () => {
    const cam = camera();
    // A patch drifted off this froxel: last frame had dense fog here, this frame and its neighbours have little.
    close(blend(cam, cam, [1, 1, 1, 0.1], [9, 9, 9, 0.9], 1, 1, 4, [0.5, 0.5, 0.5, 0.05], [2, 2, 2, 0.2]), [0.1 * 1 + 0.9 * 2, 0.1 * 1 + 0.9 * 2, 0.1 * 1 + 0.9 * 2, 0.1 * 0.1 + 0.9 * 0.2], 9);
    // All alike around it: history can't move it at all.
    close(blend(cam, cam, [1, 1, 1, 0.1], [9, 9, 9, 0.9], 1, 1, 4, [1, 1, 1, 0.1], [1, 1, 1, 0.1]), [1, 1, 1, 0.1], 9);
  });

  it("takes this frame alone with no history yet, or where the froxel was outside last frame's grid", () => {
    const cam = camera();
    close(blend(cam, null, [1, 2, 3, 0.5], [9, 9, 9, 9]), [1, 2, 3, 0.5], 12);
    // Last frame looked the other way: the froxel was behind it.
    close(blend(cam, camera([1, 2, 3], [0, 0, -1]), [1, 2, 3, 0.5], [9, 9, 9, 9]), [1, 2, 3, 0.5], 12);
    // Last frame looked sideways: off its screen.
    close(blend(cam, camera([1, 2, 3], [1, 0, 0]), [1, 2, 3, 0.5], [9, 9, 9, 9], 0, 0, 4), [1, 2, 3, 0.5], 12);
    // Last frame's grid ended nearer than this froxel.
    close(blend(cam, camera([1, 2, 3], [0, 0, 1], 2), [1, 2, 3, 0.5], [9, 9, 9, 9], 1, 1, 7), [1, 2, 3, 0.5], 12);
  });

  it("reads the history where the froxel was: a camera that moved forward finds it in a nearer slice", () => {
    const cam = camera([1, 2, 3]);
    const prev = camera([1, 2, 1]); // two metres back
    const atlas = new Atlas();
    // History: each slice's index in x.
    for (let k = 0; k < Z; k++) for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) atlas.put(i, j, k, [k, 0, 0, 0]);
    const p = prev.uniforms;
    const out = VOLUMETRIC_PASSES.temporal.source.js({
      uniforms: { ...cam.uniforms, mycoVolPrevInfo: [1, Z, p.mycoVolInfo[2]!, p.mycoVolInfo[3]!], mycoVolPrevGrid: p.mycoVolGrid, mycoVolPrevView: p.mycoVolView, mycoVolPrevProj: p.mycoVolProj, mycoVolPrevProj2: p.mycoVolProj2 },
      textures: { mycoVolCurrent: current([0, 0, 0, 0], 1, 1, 4, [0, 0, 0, 0], [Z, 0, 0, 0]), mycoVolHistory: atlas.sample },
    }).fn("mycoVolTemporalAt")(atlas.uv(1, 1, 4)) as V;
    // The froxel centre's depth from the previous eye, as a slice coordinate, less half a slice (texel centres).
    const w = sliceOf(sliceDepth(4.5, Z, cam.start, cam.end) + 2, Z, prev.start, prev.end) - 0.5;
    expect(out[0]! / 0.9).toBeCloseTo(w, 1);
    expect(out[0]! / 0.9).toBeGreaterThan(4);
  });

  it("reads the history where last frame's grid laid it, when that frame drew at another size (ADR 0821 gap 34)", () => {
    const cam = camera();
    // Last frame drew at half the size: half the columns and rows, laid out from the atlas's first texel. Each of its
    // slices holds its index; the rest of the atlas, which that frame never wrote, holds 99.
    const [px, py] = [X / 2, Y / 2];
    const history = new Texels(ATLAS.width, ATLAS.height);
    for (let y = 0; y < ATLAS.height; y++) for (let x = 0; x < ATLAS.width; x++) history.set(x, y, [99, 0, 0, 0]);
    for (let k = 0; k < Z; k++) for (let j = 0; j < py; j++) for (let i = 0; i < px; i++) history.set((k % ATLAS.tilesX) * px + i, Math.floor(k / ATLAS.tilesX) * py + j, [k, 0, 0, 0]);
    const u = cam.uniforms;
    const out = VOLUMETRIC_PASSES.temporal.source.js({
      uniforms: { ...u, mycoVolPrevInfo: u.mycoVolInfo, mycoVolPrevGrid: [px, py, ATLAS.tilesX, ATLAS.tilesY], mycoVolPrevView: u.mycoVolView, mycoVolPrevProj: u.mycoVolProj, mycoVolPrevProj2: u.mycoVolProj2 },
      textures: { mycoVolCurrent: current([0, 0, 0, 0], 1, 1, 4, [0, 0, 0, 0], [Z, 0, 0, 0]), mycoVolHistory: history.sample },
    }).fn("mycoVolTemporalAt")(new Atlas().uv(1, 1, 4)) as V;
    // A still camera: the froxel's own slice, found in last frame's smaller tiles.
    expect(out[0]! / 0.9).toBeCloseTo(4, 3);
  });
});

// --- pass 3: the prefix scan -------------------------------------------------------------------------------------

describe("the prefix-scan integration (ADR 0675)", () => {
  /** Run the scan passes as the task does (ping-pong), over `input` (scattering, extinction per froxel). */
  function scan(cam: Camera, input: Atlas): Atlas {
    let source: Atlas = input;
    const passes = scanPasses(Z);
    for (let s = 0; s < passes; s++) {
      const target = new Atlas();
      const program = VOLUMETRIC_PASSES.scan.source.js({ uniforms: { ...cam.uniforms, mycoVolScan: [2 ** s, s === 0 ? 1 : 0, 0, 0] }, textures: { mycoVolScanIn: source.sample } });
      const at = program.fn("mycoVolScanAt");
      for (let k = 0; k < Z; k++) for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) target.put(i, j, k, at(target.uv(i, j, k)) as V);
      source = target;
    }
    return source;
  }

  /** The ray's world length across froxel column (i, j)'s slice k: view depth across it × the ray's slope. */
  function segmentLength(cam: Camera, i: number, j: number, k: number): number {
    const m = cam.proj.m;
    const dx = ((((i + 0.5) / X) * 2 - 1) * m[11]! - m[8]!) / m[0]!;
    const dy = ((((j + 0.5) / Y) * 2 - 1) * m[11]! - m[9]!) / m[5]!;
    return (sliceDepth(k + 1, Z, cam.start, cam.end) - sliceDepth(k, Z, cam.start, cam.end)) * Math.sqrt(1 + dx * dx + dy * dy);
  }

  it("each slice holds the light scattered and the transmittance from the camera to its far edge, as a sequential march finds", () => {
    const cam = camera();
    const input = new Atlas();
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < Z; k++) for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) input.put(i, j, k, [random() * 0.1, random() * 0.1, random() * 0.1, random() * 0.2]);
    input.put(2, 1, 3, [0.05, 0, 0, 0]); // a froxel with no extinction: light added along its length
    const out = scan(cam, input);
    for (let i = 0; i < X; i++)
      for (let j = 0; j < Y; j++) {
        let S = [0, 0, 0], T = 1;
        for (let k = 0; k < Z; k++) {
          const [r, g, b, sigma] = input.get(i, j, k) as [number, number, number, number];
          const d = segmentLength(cam, i, j, k);
          const t = Math.exp(-sigma * d);
          // The energy-conserving segment: ∫₀ᵈ L·e^(−σx) dx = L(1 − e^(−σd))/σ (L·d when σ is 0).
          const f = sigma > 0 ? (1 - t) / sigma : d;
          S = [S[0]! + T * r * f, S[1]! + T * g * f, S[2]! + T * b * f];
          T *= t;
          close(out.get(i, j, k), [...S, T], 6);
        }
      }
  });

  it("forms each segment with the energy-conserving integral: splitting a froxel in two doesn't change it, and σ → 0 tends to L·d", () => {
    const fn = VOLUMETRIC_PASSES.scan.source.js({ uniforms: { ...camera().uniforms, mycoVolScan: [1, 1, 0, 0] }, textures: { mycoVolScanIn: ZERO } });
    const segment = fn.fn("mycoFroxelSegment") as (m: V, len: number) => V;
    const compose = fn.fn("mycoFroxelCompose") as (a: V, b: V) => V;
    const medium = [0.3, 0.2, 0.1, 0.7];
    close(compose(segment(medium, 1.25), segment(medium, 1.25)), segment(medium, 2.5), 12);
    // The integral against a numeric march.
    let S = 0;
    for (let n = 0, steps = 100000; n < steps; n++) S += 0.3 * Math.exp(-0.7 * ((n + 0.5) / steps) * 2.5) * (2.5 / steps);
    expect(segment(medium, 2.5)[0]).toBeCloseTo(S, 8);
    expect(segment(medium, 2.5)[3]).toBeCloseTo(Math.exp(-0.7 * 2.5), 12);
    close(segment([0.3, 0.2, 0.1, 1e-9], 2), [0.6, 0.4, 0.2, 1], 6);
    close(segment([0.3, 0.2, 0.1, 0], 2), [0.6, 0.4, 0.2, 1], 12);
    // Composing is associative (what lets the scan group segments any way).
    const a = segment([1, 0, 0, 0.5], 1), b = segment([0, 1, 0, 0.2], 2), c = segment([0, 0, 1, 0.9], 0.5);
    close(compose(compose(a, b), c), compose(a, compose(b, c)), 12);
  });
});

// --- the lookup and pass 4 ---------------------------------------------------------------------------------------

/** An integrated atlas whose slice k holds I[k] = (k + 1, 2(k + 1), 0, 0.9^(k + 1)) everywhere. */
function integratedAtlas(): Atlas {
  const atlas = new Atlas();
  for (let k = 0; k < Z; k++) for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) atlas.put(i, j, k, [k + 1, 2 * (k + 1), 0, 0.9 ** (k + 1)]);
  return atlas;
}
const I = (k: number): V => (k < 0 ? [0, 0, 0, 1] : [k + 1, 2 * (k + 1), 0, 0.9 ** (k + 1)]);
const lerp = (a: V, b: V, t: number) => a.map((v, n) => v + (b[n]! - v) * t);

describe("the integrated lookup (ADR 0675)", () => {
  const cam = camera();
  const integrated = FROXEL_LOOKUP.js({ uniforms: cam.uniforms, textures: { mycoVolumetricFog: integratedAtlas().sample } }).fn("mycoFroxelIntegrated") as (uv: V, z: number) => V;

  it("is the slice's value at its far edge, nothing at the grid's start, interpolated between, and the last slice's past the end", () => {
    for (let k = 0; k < Z; k++) close(integrated([0.4, 0.6], sliceDepth(k + 1, Z, cam.start, cam.end)), I(k), 6);
    close(integrated([0.4, 0.6], cam.start), [0, 0, 0, 1], 9);
    close(integrated([0.4, 0.6], 0.01), [0, 0, 0, 1], 9);
    close(integrated([0.4, 0.6], sliceDepth(0.5, Z, cam.start, cam.end)), lerp(I(-1), I(0), 0.5), 6);
    close(integrated([0.4, 0.6], sliceDepth(5.25, Z, cam.start, cam.end)), lerp(I(4), I(5), 0.25), 6);
    close(integrated([0.4, 0.6], 99), I(Z - 1), 9);
  });

  // The Ultra tier's 128 slices tile 12 × 11. The GPU divides by multiplying with an approximate reciprocal, so k / 12
  // for k = 12, 24… can land just below the whole number; floored, slice 12 read past the end of the first row, and the
  // fog showed a band across the ground every twelfth slice. A slice index a hair under k (the same rounding) must still
  // find slice k's tile.
  it("finds a slice's tile when the division by the tiles across rounds just below a whole number", () => {
    const tiles = { x: 12, y: 11 };
    const grid = [10, 6, tiles.x, tiles.y];
    const atlasUv = FROXEL_LOOKUP.js({ uniforms: { ...cam.uniforms, mycoVolGrid: grid } }).fn("mycoFroxelAtlasUv") as (uv: V, k: number, g: V, atlas: V) => V;
    const atlas = [grid[0]! * tiles.x, grid[1]! * tiles.y, 1, 1];
    for (let k = 0; k < 128; k++) {
      for (const slice of [k, k * (1 - 1e-7)]) {
        const [u, v] = atlasUv([0.5, 0.5], slice, grid, atlas);
        expect([Math.floor(u! * tiles.x), Math.floor(v! * tiles.y)], `slice ${slice}`).toEqual([k % tiles.x, Math.floor(k / tiles.x)]);
      }
    }
  });

  it("finds a frame's smaller grid from the first texels of an atlas sized for a larger one (ADR 0821 gap 34)", () => {
    // The textures are sized for 240 × 135 columns and rows (1080p, High); dynamic resolution draws this frame at half.
    const tiles = { x: 12, y: 11 };
    const atlas = [240 * tiles.x, 135 * tiles.y, 1, 1];
    const grid = [120, 68, tiles.x, tiles.y];
    const atlasUv = FROXEL_LOOKUP.js({ uniforms: { ...cam.uniforms, mycoVolGrid: grid } }).fn("mycoFroxelAtlasUv") as (uv: V, k: number, g: V, atlas: V) => V;
    for (const k of [0, 5, 12, 77, 127]) {
      const [u, v] = atlasUv([0.25, 0.75], k, grid, atlas);
      // Slice k's tile is the frame's grid in size, and the screen position lies within it as in a full grid.
      expect(u! * atlas[0]!).toBeCloseTo((k % tiles.x) * 120 + 0.25 * 120, 6);
      expect(v! * atlas[1]!).toBeCloseTo(Math.floor(k / tiles.x) * 68 + 0.75 * 68, 6);
    }
    // Taps stay half a texel inside the tile, so the bilinear filter never reads a neighbour's froxels.
    const [u0, v0] = atlasUv([0, 0], 13, grid, atlas);
    expect(u0! * atlas[0]!).toBeCloseTo(120 + 0.5, 6);
    expect(v0! * atlas[1]!).toBeCloseTo(68 + 0.5, 6);
    const [u1, v1] = atlasUv([1, 1], 13, grid, atlas);
    expect(u1! * atlas[0]!).toBeCloseTo(2 * 120 - 0.5, 6);
    expect(v1! * atlas[1]!).toBeCloseTo(2 * 68 - 0.5, 6);
  });
});

describe("the apply-to-opaque pass (ADR 0675)", () => {
  /** The internal viewport at full scale (ADR 0780 §2.2): the whole target. */
  const FULL = { mycoViewport: [1, 1, 1, 1], mycoViewportTexel: [1e-6, 1e-6, 1e6, 1e6] };
  const applyAt = (cam: Camera, color: (uv: V) => V, depth: (uv: V) => V, heightFog: V = [0, 0, 1, 1], sky = 99.9, view: Record<string, V> = FULL) =>
    VOLUMETRIC_PASSES.apply.source.js({
      defines: ["MYCO_HEIGHT_FOG", "MYCO_FOG_VOLUMES"],
      uniforms: {
        ...cam.uniforms,
        mycoHeightFog: heightFog,
        mycoHeightFogColor: [1, 1, 1, 1], mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0],
        mycoFogVolumeInfo: [0, 0, 0, 0],
        mycoFogVolumes: Array.from({ length: FOG_VOLUME_MAX * FOG_VOLUME_VEC4S }, ZERO),
        mycoVolApply: [sky, 0, 0, 0],
        ...view,
      },
      textures: { mycoVolColor: color, mycoVolDepth: depth, mycoVolumetricFog: integratedAtlas().sample },
    }).fn("mycoVolApplyAt");
  const apply = (cam: Camera, color: V, depth: number, heightFog: V = [0, 0, 1, 1], sky = 99.9) => applyAt(cam, () => color, () => [depth, 0, 0, 0], heightFog, sky)([0.5, 0.5]) as V;
  const fogged = (c: V, s: V) => [c[0]! * s[3]! + s[0]!, c[1]! * s[3]! + s[1]!, c[2]! * s[3]! + s[2]!, c[3]!];

  it("fogs a pixel within the grid with the integrated value at its depth, keeping its alpha", () => {
    const cam = camera();
    close(apply(cam, [0.2, 0.4, 0.6, 0.7], sliceDepth(3, Z, cam.start, cam.end)), fogged([0.2, 0.4, 0.6, 0.7], I(2)), 6);
  });

  it("gives the sky the far slice", () => {
    const cam = camera();
    close(apply(cam, [1, 1, 1, 1], 100), fogged([1, 1, 1, 1], I(Z - 1)), 6);
  });

  it("beyond the grid composes the far slice with the analytic fog from the grid's end to the pixel", () => {
    const cam = camera();
    // No analytic fog: the far slice alone.
    close(apply(cam, [1, 0, 0, 1], 70), fogged([1, 0, 0, 1], I(Z - 1)), 6);
    // Uniform height fog σ over the rest of the ray (the screen centre's ray is the view axis: 30 m past the end at 70).
    const sigma = 0.01;
    const t = Math.exp(-sigma * (70 - cam.end));
    const rest: V = [1 - t, 1 - t, 1 - t, t];
    const far = I(Z - 1);
    const composed = [far[0]! + far[3]! * rest[0]!, far[1]! + far[3]! * rest[1]!, far[2]! + far[3]! * rest[2]!, far[3]! * rest[3]!];
    close(apply(cam, [1, 0, 0, 1], 70, uniformFog(sigma, cam)), fogged([1, 0, 0, 1], composed), 4);
  });

  it("below the max scale, reads the colour and depth in this frame's sub-rectangle and the grid at the whole-view place (ADR 0780 §2.2)", () => {
    const cam = camera();
    const HALF = { mycoViewport: [0.5, 0.5, 1, 1], mycoViewportTexel: [1 / 400, 1 / 200, 400, 200] };
    const read: V[] = [];
    // The scene drawn in the bottom-left half of each axis; stale texels of another frame beyond it.
    const inside = (uv: V) => uv[0]! <= 0.5 && uv[1]! <= 0.5;
    const color = (uv: V) => (read.push(uv), inside(uv) ? [0.2, 0.4, 0.6, 0.7] : [9, 9, 9, 1]);
    const depth = (uv: V) => [inside(uv) ? sliceDepth(3, Z, cam.start, cam.end) : 1, 0, 0, 0];
    const at = applyAt(cam, color, depth, undefined, undefined, HALF);
    close(at([0.5, 0.5]) as V, fogged([0.2, 0.4, 0.6, 0.7], I(2)), 6); // the same as at full scale
    close(read[0]!, [0.25, 0.25]);
    at([1, 1]); // the sub-rectangle's far corner: clamped half a texel inside it
    close(read[1]!, [0.5 - 0.5 / 400, 0.5 - 0.5 / 200]);
  });
});

describe("transparent surfaces under volumetric fog (ADR 0675)", () => {
  const cam = camera();
  const hook = (on: number) =>
    heightFogShader().source.js({
      defines: ["MYCO_HEIGHT_FOG", "MYCO_VOLUMETRIC_FOG"],
      uniforms: { ...cam.uniforms, mycoVolInfo: [on, ...cam.uniforms.mycoVolInfo.slice(1)], mycoHeightFog: [0.05, 0, 0.2, 1], mycoHeightFogColor: [1, 1, 1, 1], mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0], mycoFogVolumeInfo: [0, 0, 0, 0], mycoFogVolumes: Array.from({ length: FOG_VOLUME_MAX * FOG_VOLUME_VEC4S }, ZERO) },
      textures: { mycoVolumetricFog: integratedAtlas().sample },
    });
  const analytic = heightFogShader().source.js({ defines: ["MYCO_HEIGHT_FOG"], uniforms: { mycoHeightFog: [0.05, 0, 0.2, 1], mycoHeightFogColor: [1, 1, 1, 1], mycoHeightFogSun: [0, 0, 0, 0], mycoHeightFogSunDir: [0, 1, 0, 0] } });

  it("read the camera's integrated atlas at the fragment through the same hook", () => {
    const depth = sliceDepth(3, Z, cam.start, cam.end);
    const p = [cam.eye[0]!, cam.eye[1]!, cam.eye[2]! + depth];
    const s = I(2);
    close(hook(1).fn("mycoApplyHeightFog")([0.5, 0.5, 0.5], p, cam.eye) as V, [0.5 * s[3]! + s[0]!, 0.5 * s[3]! + s[1]!, 0.5 * s[3]! + s[2]!], 6);
    expect(hook(1).fn("mycoHeightFogFactor")(p, cam.eye)).toBeCloseTo(1 - s[3]!, 6);
  });

  it("fall back to the analytic fog where the camera has no grid this frame", () => {
    const p = [4, 1, 30];
    close(hook(0).fn("mycoApplyHeightFog")([0.5, 0.2, 0.1], p, cam.eye) as V, analytic.fn("mycoApplyHeightFog")([0.5, 0.2, 0.1], p, cam.eye) as V, 12);
  });
});

// --- the passes, registered and planned -------------------------------------------------------------------------

describe("the froxel passes' shaders (ADR 0675)", () => {
  it("are registered in WGSL and GLSL with an entry, each declaring every uniform and sampler", async () => {
    await import("../render/babylon/volumetricFog");
    for (const pass of Object.values(VOLUMETRIC_PASSES)) {
      const wgsl = ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`]!;
      const glsl = ShaderStore.ShadersStore[`${pass.name}PixelShader`]!;
      expect(wgsl).toContain(`fragmentOutputs.color = ${pass.entry}(input.vUV);`);
      expect(glsl).toContain(`gl_FragColor = ${pass.entry}(vUV);`);
      for (const u of pass.uniforms) {
        expect(wgsl).toMatch(new RegExp(`uniform ${u}: `));
        expect(glsl).toMatch(new RegExp(`uniform vec4 ${u}[;\\[]`));
      }
      for (const s of pass.samplers) {
        expect(wgsl).toContain(`var ${s}: texture_2d<f32>;`);
        expect(glsl).toContain(`uniform sampler2D ${s};`);
      }
    }
    // The media pass is built per set of fog graphs (ADR 0676): the graphs' code, their uniforms, and the sun's shadow
    // glue only with its define (without, the KSL fallback: lit).
    const media = mediaPass(TEST_FOG);
    expect(media.name).toBe("mycoVolMedia_test");
    const wgsl = media.source.text("wgsl"), glsl = media.source.text("glsl");
    for (const u of media.uniforms) {
      expect(wgsl).toMatch(new RegExp(`uniform ${u}: `));
      expect(glsl).toMatch(new RegExp(`uniform vec4 ${u}[;\\[]`));
    }
    expect(wgsl).toContain("fn tFogV1(");
    expect(media.wgsl).toContain("#ifdef VOL_SUN_CSM\nvar volShadowSampler: sampler_comparison;\nvar volShadow: texture_depth_2d_array;");
    expect(media.glsl).toContain("uniform highp sampler2DArrayShadow volShadow;");
    // ADR 0728: the probe volumes' 3D textures, declared and sampled by the glue under the define the pass always has,
    // the KSL's stand-in only without it; the cloud shadow map a KSL texture.
    expect(media.defines).toContain("#define VOL_PROBE_TAP");
    for (let i = 0; i < 4; i++) {
      expect(media.samplers).toContain(`mycoVolPV${i}`);
      expect(media.wgsl).toContain(`var mycoVolPV${i}Sampler: sampler;\nvar mycoVolPV${i}: texture_3d<f32>;`);
      expect(media.wgsl).toContain(`if (i == ${i}) { return textureSampleLevel(mycoVolPV${i}, mycoVolPV${i}Sampler, uvw, 0.0); }`);
      expect(media.glsl).toContain(`uniform highp sampler3D mycoVolPV${i};`);
      expect(media.glsl).toContain(`if (i == ${i}) { return textureLod(mycoVolPV${i}, uvw, 0.0); }`);
    }
    expect(media.wgsl).toContain("#ifdef VOL_PROBE_TAP");
    expect(media.wgsl).toContain("fn mycoVolProbeTap(i: i32, uvw: vec3f) -> vec4f");
    expect(media.glsl).toContain("vec4 mycoVolProbeTap(int i, vec3 uvw)");
    expect(wgsl).toMatch(/#ifndef VOL_PROBE_TAP\s*\nfn mycoVolProbeTap\(/);
    expect(wgsl).toContain("mycoVolProbeTap(i, uvw)");
    expect(media.samplers).toContain("mycoVolCloud");
    expect(wgsl).toContain("var mycoVolCloud: texture_2d<f32>;");
    expect(glsl).toContain("uniform sampler2D mycoVolCloud;");
    for (const u of ["mycoVolProbeInfo", "mycoVolProbes", "mycoVolCloudMap", "mycoVolCloudSun"]) expect(media.uniforms).toContain(u);
    // At most 16 textures a stage on WebGPU: the pass's own plus the sun's shadow map, or the virtual maps' two pools.
    expect(media.samplers.length + 2).toBeLessThanOrEqual(16);
    // ADR 0782 §5 (T17): under VOL_SUN_VSM (WebGPU only) the WGSL glue declares the virtual maps' resources and replaces
    // the KSL's sun shadow with the lookup at the froxel's width (ADR 0812: the pages its froxels marked); GLSL has none.
    const vsm = media.wgsl!.slice(media.wgsl!.indexOf("#ifdef VOL_SUN_VSM"));
    expect(vsm).toContain("var<storage, read> mycoVsmPageTable : array<vec2u>;");
    expect(vsm).toContain("var mycoVsmStaticPool: texture_depth_2d;");
    expect(vsm).toContain("fn mycoVolSunShadow(p: vec3f) -> f32 {");
    expect(vsm).toContain("let width = 2.0 * abs(w) / max(abs(uniforms.mycoVolProj.x) * uniforms.mycoVolGrid.x, 1e-6);\n  return mycoVsmSunOrCoarse(p, width, i32(uniforms.mycoVolVsm.w), vec4f(uniforms.mycoVolVsm.xyz, 0.0), uniforms.mycoVolVsmPools);");
    expect(wgsl).toMatch(/#ifndef VOL_SUN_VSM\s*\nfn mycoVolSunShadow\(/);
    expect(media.glsl).not.toContain("VOL_SUN_VSM");
    expect(media.glsl).not.toContain("mycoVsm");
    for (const u of ["mycoVolVsm", "mycoVolVsmPools"]) expect(media.uniforms).toContain(u);
    expect(() => mediaPass({ ...TEST_FOG, volumes: [] })).toThrow();
  });
});

const fx = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });

describe("a camera's passes with volumetric fog (ADR 0675)", () => {
  const layout: VolumetricLayout = { grid: [128, 72, 48], temporal: true, shadow: "cascades", media: "m1" };

  it("adds the froxel passes before the render pass and the apply pass after it, with the geometry pass for depth", () => {
    expect(planCameraPasses(null, false, null, false, layout).passes).toEqual(["clear", "geometry", "volumetric", "render", "volumetricApply", "finish"]);
    const all = planCameraPasses(fx({ ambientOcclusion: { intensity: 1, radius: 1, quality: "low" }, bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }), false, null, false, layout);
    expect(all.passes).toEqual(["clear", "geometry", "volumetric", "render", "volumetricApply", "ao", "bloom", "finish"]);
    expect(planCameraPasses(null, false, null, false, layout).geometry).toEqual({ normals: false, velocity: false, blurVelocity: false, reflectivity: false, albedo: false, reactive: false });    // Half-res particles (ADR 0673) composite after the opaque surfaces are fogged and the transparent ones drawn.
    expect(planCameraPasses(null, false, null, true, layout).passes).toEqual(["clear", "geometry", "volumetric", "render", "volumetricApply", "lowres", "finish"]);
  });

  it("rebuilds for a new grid, temporal, shadow source or set of fog graphs, not for the fog's values", () => {
    const key = (l: VolumetricLayout | null) => planCameraPasses(null, false, null, false, l).key;
    expect(key(layout)).toBe("clear geometry(depth) volumetric(128x72x48,t,cascades,m1) render(msaa) volumetricApply finish");
    expect(key({ ...layout, grid: [160, 90, 64] })).not.toBe(key(layout));
    expect(key({ ...layout, temporal: false })).not.toBe(key(layout));
    expect(key({ ...layout, shadow: "none" })).not.toBe(key(layout));
    expect(key({ ...layout, media: "m2" })).not.toBe(key(layout)); // another set of fog graphs (ADR 0676)
    expect(key(null)).toBe("clear render(msaa) finish");
  });
});

describe("volumetric fog on the Babylon backend (ADR 0675)", () => {
  const settings = (temporal = true) => ({
    froxels: { pixels: 16, slices: 32 },
    distance: 60,
    albedo: [1, 1, 1] as [number, number, number],
    anisotropy: 0.2,
    ambient: 1,
    temporal,
    sampling: "stable" as const,
    sunScale: 1,
    lights: new Float32Array(VOLUMETRIC_LIGHT_MAX * VOLUMETRIC_LIGHT_VEC4S * 4),
    lightCount: 0,
    media: { ...TEST_FOG, values: [] },
    time: 0,
    fog: new Float32Array(16),
    volumes: new Float32Array(FOG_VOLUME_MAX * FOG_GRAPH_VOLUME_VEC4S * 4),
    volumeCount: 0,
  });

  it("hands the media pass the scene's ready probe volumes, the Fog's ambient share and the cloud shadow map on its sun (ADR 0728)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { RawTexture } = await import("@babylonjs/core/Materials/Textures/rawTexture.js");
    const { BabylonVolumetricView, setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const { setProbeVolumes } = await import("../render/babylon/probeVolumePlugin");
    const { setCloudShadow } = await import("../render/babylon/cloudShadowMaterial");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const camera = new TargetCamera("c", Vector3.Zero(), scene);
      setVolumetricFog(scene, { ...settings(false), ambient: 0.4 });
      const view = new BabylonVolumetricView(new FrameGraph(scene), scene, camera, 0, { grid: [96, 54, 32], temporal: false, shadow: "none", media: "test" }, null);
      const sunLight = {};
      const sun = { direction: [0.6, 0.8, 0], color: [2, 3, 4], light: sunLight };
      // Two volumes, the second's texture still loading: the pass reads the first only.
      const data = new Float32Array(48).map((_, i) => i);
      const ready = { isReady: () => true }, loading = { isReady: () => false };
      setProbeVolumes(scene, 2, data, [ready, loading] as never);
      const texture = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);
      setCloudShadow(scene, sunLight, { texture, x: 10, z: -20, extent: 500, atCamera: 0.3 }, sun.direction);
      view.prepare(sun);
      let v = view.frame;
      expect(v.probeInfo[0]).toBe(1);
      expect(v.probeTextures).toEqual([ready, null, null, null]);
      // The two volumes as given; the slots past them hold no volume (a box of negative size).
      expect(Array.from(v.probes.subarray(0, 24))).toEqual(Array.from(data.subarray(0, 24)));
      for (let slot = 2; slot < 4; slot++) expect(v.probes[slot * 12 + 4]).toBeLessThan(0);
      expect(v.ambient[3]).toBeCloseTo(0.4, 6);
      expect(Array.from(v.sun.subarray(0, 3))).toEqual([2, 3, 4]); // the sun as the rig gives it, unshadowed: the map shadows it per froxel
      close(Array.from(v.cloudMap), [10, -20, 1 / 500, 0.3]);
      close(Array.from(v.cloudSun), [0.75, 0, 1, 0]);
      expect(v.cloudTexture).toBe(texture);
      // Another light, or no map: no cloud term; no volumes: none read.
      view.prepare({ ...sun, light: {} });
      expect(view.frame.cloudSun[2]).toBe(0);
      setCloudShadow(scene, null, null, null);
      setProbeVolumes(scene, 0, data, []);
      view.prepare(sun);
      v = view.frame;
      expect(v.cloudSun[2]).toBe(0);
      expect(v.cloudTexture).toBeNull();
      expect(v.probeInfo[0]).toBe(0);
      view.dispose();
    } finally {
      setVolumetricFog(scene, null);
      scene.dispose();
      engine.dispose();
    }
  });

  it("gives a frame drawn smaller its own grid within the textures, and the history last frame's (ADR 0821 gap 34)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { FrameGraph } = await import("@babylonjs/core/FrameGraph/frameGraph.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { BabylonVolumetricView, setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const camera = new TargetCamera("c", Vector3.Zero(), scene);
      setVolumetricFog(scene, settings(true)); // 16 pixels a froxel
      // The textures are sized for 1536 × 864: 96 × 54 columns and rows, 32 slices in 6 × 6 tiles.
      const view = new BabylonVolumetricView(new FrameGraph(scene), scene, camera, 0, { grid: [96, 54, 32], temporal: true, shadow: "none", media: "test" }, null);
      const grid = () => Array.from(view.frame.lookup.subarray(4, 8));
      const sizes = () => Array.from(view.frame.lookup.subarray(28, 32));
      const cells = gpuCellsSize([96, 54, 32]);
      view.prepare(null, false, { width: 1536, height: 864 });
      expect(grid()).toEqual([96, 54, 6, 6]);
      expect(sizes()).toEqual([96 * 6, 54 * 6, cells.width, cells.height]);
      expect([view.atlasRegion.width, view.atlasRegion.height, view.cellsRegion.width, view.cellsRegion.height]).toEqual([1, 1, 1, 1]);
      // Dynamic resolution draws the next frame at half: a quarter of the froxels, in the textures' first texels.
      view.prepare(null, false, { width: 768, height: 432 });
      expect([...view.grid]).toEqual([48, 27, 32]);
      expect(grid()).toEqual([48, 27, 6, 6]);
      expect(sizes()).toEqual([96 * 6, 54 * 6, cells.width, cells.height]); // the textures don't change
      // The passes draw that part alone (a share Babylon floors to its whole texels).
      expect(Math.floor(view.atlasRegion.width * 96 * 6)).toBe(48 * 6);
      expect(Math.floor(view.atlasRegion.height * 54 * 6)).toBe(27 * 6);
      const part = gpuCellsSize([48, 27, 32]);
      expect(Math.floor(view.cellsRegion.width * cells.width)).toBe(part.width);
      expect(Math.floor(view.cellsRegion.height * cells.height)).toBe(part.height);
      // The sphere tiles are indexed by the frame's tiles across; the many-lights volume takes the frame's grid.
      expect(view.frame.lightInfo[1]).toBe(Math.ceil(48 / 8));
      expect([view.manyLightsGrid.columns, view.manyLightsGrid.rows, view.manyLightsGrid.slices]).toEqual([48, 27, 32]);
      // The history was laid out by the frame before: the temporal pass reads it with that grid, and still blends.
      expect(Array.from(view.frame.prev.subarray(4, 8))).toEqual([96, 54, 6, 6]);
      expect(view.frame.prevValid).toBe(true);
      // Back up, and never past what the textures hold; without a size, the layout's grid.
      view.prepare(null, false, { width: 4000, height: 3000 });
      expect(grid()).toEqual([96, 54, 6, 6]);
      expect(Array.from(view.frame.prev.subarray(4, 8))).toEqual([48, 27, 6, 6]);
      view.prepare(null, false, { width: 768, height: 432 });
      view.prepare(null);
      expect(grid()).toEqual([96, 54, 6, 6]);
      expect(view.atlasRegion.width).toBe(1);
      view.dispose();
    } finally {
      engine.dispose();
    }
  });

  it("leaves the temporal blend out on its first frame and on a camera cut's frame (ADR 0821)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { FrameGraph } = await import("@babylonjs/core/FrameGraph/frameGraph.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { BabylonVolumetricView, setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const camera = new TargetCamera("c", Vector3.Zero(), scene);
      setVolumetricFog(scene, settings(true));
      const view = new BabylonVolumetricView(new FrameGraph(scene), scene, camera, 0, { grid: [96, 54, 32], temporal: true, shadow: "none", media: "test" }, null);
      view.prepare(null);
      expect(view.frame.prevValid).toBe(false); // nothing to blend with yet
      view.prepare(null);
      expect(view.frame.prevValid).toBe(true);
      view.prepare(null, true);
      expect(view.frame.prevValid).toBe(false); // another shot's fog
      view.prepare(null);
      expect(view.frame.prevValid).toBe(true);
      view.dispose();
    } finally {
      engine.dispose();
    }
  });

  it("binds the virtual shadow maps' resources and the sun's level bias to the media pass, and hands its grid to their marking (ADR 0782 §5, T17; ADR 0812)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Effect } = await import("@babylonjs/core/Materials/effect.js");
    const { BabylonVolumetricView, setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const { setVirtualShadowMaterials } = await import("../render/babylon/virtualShadowMaterial");
    const { setProbeVolumes } = await import("../render/babylon/probeVolumePlugin");
    const engine = new NullEngine();
    const storage: Record<string, unknown> = {};
    (engine as unknown as { setStorageBuffer(n: string, b: unknown): void }).setStorageBuffer = (n, b) => void (storage[n] = b);
    const scene = new Scene(engine);
    const sunLight = {};
    const buffer = (label: string) => ({ getBuffer: () => ({ label }) });
    const pool = (label: string) => ({ label, getInternalTexture: () => null, isReady: () => true });
    const state = { sun: sunLight, pageTable: buffer("pt"), maps: buffer("maps"), lists: buffer("lists"), items: buffer("items"), staticPool: pool("static"), compositePool: pool("composite"), levels: 12, staticColumns: 32, compositeColumns: 16, sunBias: 0.5, coarseLevel: 9 };
    const floats: Record<string, number[]> = {};
    const textures: Record<string, unknown> = {};
    vi.spyOn(Effect.prototype, "setFloat4").mockImplementation(function (this: unknown, n: string, x: number, y: number, z: number, w: number) {
      floats[n] = [x, y, z, w];
      return this as never;
    });
    vi.spyOn(Effect.prototype, "setTexture").mockImplementation((n: string, t: unknown) => void (textures[n] = t));
    for (const setter of ["setFloat", "setFloat2", "setFloat3", "setFloatArray4"] as const) vi.spyOn(Effect.prototype, setter).mockImplementation(function (this: unknown) {
      return this as never;
    });
    try {
      const camera = new TargetCamera("c", Vector3.Zero(), scene);
      setVolumetricFog(scene, settings(false));
      setVirtualShadowMaterials(scene, state as never);
      const graph = new FrameGraph(scene);
      // The passes' draws, run with a context that only calls their bindings (NullEngine draws nothing).
      const draws = new Map<string, (context: unknown) => void>();
      const addRenderPass = graph.addRenderPass.bind(graph);
      vi.spyOn(graph, "addRenderPass").mockImplementation((name: string) => {
        const pass = addRenderPass(name);
        pass.setExecuteFunc = (f) => void draws.set(name, f as never);
        return pass;
      });
      const view = new BabylonVolumetricView(graph, scene, camera, 0, { grid: [96, 54, 32], temporal: false, shadow: "virtual", media: "test" }, null);
      // Every probe slot filled (an empty slot's placeholder is a 3D texture NullEngine can't make).
      const ready = { isReady: () => true };
      setProbeVolumes(scene, 4, new Float32Array(96), [ready, ready, ready, ready] as never);
      view.prepare({ direction: [0, 1, 0], color: [1, 1, 1], light: sunLight });
      graph.addTask(view.task);
      await graph.buildAsync(false).catch(() => {}); // records the task; the GPU side of the build may fail on NullEngine
      const context = { applyFullScreenEffect: (_w: unknown, bind: () => void) => bind(), bindTextureHandle() {}, setTextureSamplingMode() {}, setViewport() {} };
      draws.get("volumetric0_media")!(context);
      // The lookup's footprint is the froxel's width the shader works out (×1, +0), with the sun's level bias, and
      // the coarse level a froxel whose pages aren't in yet falls back to.
      expect(floats.mycoVolVsm).toEqual([1, 0, 0.5, 9]);
      expect(view.vsmFroxels).toMatchObject({ columns: 96, rows: 54, slices: 32 });
      // Fog the sun doesn't light reads no page, so its froxels mark none.
      view.prepare({ direction: [0, 1, 0], color: [0, 0, 0], light: sunLight });
      expect(view.vsmFroxels).toBeNull();
      view.prepare(null);
      expect(view.vsmFroxels).toBeNull();
      view.prepare({ direction: [0, 1, 0], color: [1, 1, 1], light: sunLight });
      expect(view.vsmFroxels).toMatchObject({ columns: 96, rows: 54, slices: 32 });
      expect(floats.mycoVolVsmPools).toEqual([0, 12, 32, 16]);
      expect(floats.mycoVolSunDir![3]).toBe(1);
      expect(textures.mycoVsmStaticPool).toBe(state.staticPool);
      expect(textures.mycoVsmCompositePool).toBe(state.compositePool);
      expect(storage).toEqual({ mycoVsmPageTable: state.pageTable, mycoVsmMaps: state.maps, mycoVsmLists: state.lists, mycoVsmItems: state.items });
      view.dispose();
    } finally {
      setVirtualShadowMaterials(scene, null);
      setProbeVolumes(scene, 0, new Float32Array(0), []);
      setVolumetricFog(scene, null);
      scene.dispose();
      engine.dispose();
    }
  });

  it("reads the sun's shadow from its shadow request: its cascades, a plain map, or none", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { setVolumetricFog, volumetricLayout } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const sunLight = {}, other = {};
    const sun = { direction: [0, 1, 0], color: [1, 1, 1], light: sunLight };
    const size = { width: 1536, height: 864 };
    expect(volumetricLayout(scene, [], sun, size)).toBeNull(); // off
    setVolumetricFog(scene, settings());
    expect(volumetricLayout(scene, [{ light: other, cascaded: true }, { light: sunLight, cascaded: true }], sun, size)).toEqual({ grid: [96, 54, 32], temporal: true, shadow: "cascades", media: "test" });
    expect(volumetricLayout(scene, [{ light: sunLight, cascaded: false }], sun, size)?.shadow).toBe("map");
    expect(volumetricLayout(scene, [{ light: other, cascaded: true }], sun, size)?.shadow).toBe("none");
    expect(volumetricLayout(scene, [{ light: sunLight, cascaded: true }], null, size)?.shadow).toBe("none");
    // ADR 0782 §5 (T17): the sun on virtual shadow maps (its Babylon light has no shadow request) reads their pages;
    // a request still wins, and another light's virtual maps aren't this sun's.
    const { setVirtualShadowMaterials } = await import("../render/babylon/virtualShadowMaterial");
    setVirtualShadowMaterials(scene, { sun: sunLight } as never);
    expect(volumetricLayout(scene, [], sun, size)?.shadow).toBe("virtual");
    expect(volumetricLayout(scene, [{ light: sunLight, cascaded: true }], sun, size)?.shadow).toBe("cascades");
    expect(volumetricLayout(scene, [], { ...sun, light: other }, size)?.shadow).toBe("none");
    expect(volumetricLayout(scene, [], null, size)?.shadow).toBe("none");
    setVirtualShadowMaterials(scene, null);
    expect(volumetricLayout(scene, [], sun, size)?.shadow).toBe("none");
    // ADR 0771: the grid follows the camera's render size, its textures within the GPU's limit.
    expect(volumetricLayout(scene, [], sun, { width: 1920, height: 1080 })?.grid).toEqual([120, 68, 32]);
    expect(volumetricLayout(scene, [], sun, { width: 1920, height: 1080 }, 512)?.grid).toEqual([84, 47, 32]);
    setVolumetricFog(scene, null);
    expect(volumetricLayout(scene, [], sun, size)).toBeNull();
    scene.dispose();
    engine.dispose();
  });

  it("keeps drawing instanced meshes in the split passes: each clears the mark on the meshes it sorts but doesn't draw", async () => {
    // Babylon marks a mesh active when a pass sorts it and clears the mark only when it draws; an instance's source mesh
    // still marked is skipped by every later pass. The transparent pass sorts the opaque meshes without drawing them, so
    // before the fix every instanced mesh (hulls, sails, palms) vanished from the frame after volumetric fog came on.
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { CreateBox } = await import("@babylonjs/core/Meshes/Builders/boxBuilder.js");
    const { StandardMaterial } = await import("@babylonjs/core/Materials/standardMaterial.js");
    await import("@babylonjs/core/Meshes/instancedMesh.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const { setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", new Vector3(0, 0, -10), scene);
    const source = CreateBox("hull", { size: 1 }, scene);
    source.material = new StandardMaterial("wood", scene);
    source.isVisible = false;
    const instance = source.createInstance("hull1");
    const frame = new BabylonFrame(scene);
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve()); // the graph goes live (a failed build disposes its tasks)
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const drawn = vi.spyOn(source, "render");
    try {
      setVolumetricFog(scene, settings());
      frame.render([{ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "agx" as const, exposure: 1 }], [], [], 1);
      await new Promise((r) => setTimeout(r, 0));
      type Renderer = { renderList: unknown[] | null; activeCamera: unknown; initRender(w: number, h: number): void; render(): void; finishRender(): void };
      const renderer = (name: string) => (added.mock.calls.map(([t]) => t).find((t) => t.name === name) as unknown as { objectRenderer: Renderer }).objectRenderer;
      const passes = [renderer("render0"), renderer("renderTransparent0")];
      for (const r of passes) {
        r.renderList = [instance];
        r.activeCamera = camera;
      }
      for (let f = 0; f < 3; f++) {
        scene.incrementRenderId();
        drawn.mockClear();
        for (const r of passes) {
          r.initRender(1, 1);
          r.render();
          r.finishRender();
        }
        expect(drawn, `frame ${f}`).toHaveBeenCalled();
      }
    } finally {
      setVolumetricFog(scene, null);
      drawn.mockRestore();
      added.mockRestore();
      build.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it("adds each camera's froxel task before its render pass, then fogs the opaque scene before drawing transparent surfaces and particles over it", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const { setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const view = (effects: PostEffects | null) => ({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.reject(new Error("no GPU")));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const tasks = async (effects: PostEffects | null) => {
      added.mockClear();
      frame.render([view(effects)], [], [], 1);
      type Task = { name: string; reads?: unknown[]; sourceTexture?: unknown; targetTexture?: unknown; outputTexture?: unknown; depthTexture?: unknown; outputDepthTexture?: unknown; renderOpaqueMeshes?: boolean; renderAlphaTestMeshes?: boolean; renderTransparentMeshes?: boolean; renderParticles?: boolean };
      const list = added.mock.calls.map(([task]) => task as unknown as Task);
      await new Promise((r) => setTimeout(r, 0));
      return list;
    };
    try {
      let list = await tasks(null);
      expect(list.map((t) => t.name)).not.toContain("volumetric0");
      const readsBefore = list.find((t) => t.name === "render0")!.reads!.length;

      const disposed = vi.spyOn(FrameGraphTask.prototype, "dispose");
      setVolumetricFog(scene, settings());
      list = await tasks(fx({ bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }));
      const names = list.map((t) => t.name);
      expect(names.indexOf("geometry0")).toBeGreaterThanOrEqual(0);
      expect(names.indexOf("geometry0")).toBeLessThan(names.indexOf("volumetric0"));
      expect(names.indexOf("volumetric0")).toBeLessThan(names.indexOf("render0"));
      expect(names.indexOf("render0")).toBeLessThan(names.indexOf("volumetricOpaque0"));
      expect(names.indexOf("volumetricOpaque0")).toBeLessThan(names.indexOf("volumetricApply0"));
      expect(names.indexOf("volumetricApply0")).toBeLessThan(names.indexOf("renderTransparent0"));
      expect(names.indexOf("renderTransparent0")).toBeLessThan(names.indexOf("bloomPrefilter0"));
      const task = (name: string) => list.find((t) => t.name === name)!;
      const render = task("render0"), transparent = task("renderTransparent0");
      expect(render.reads!.length).toBe(readsBefore + 2); // the geometry pass's depth (which the fog brings) and the atlas
      expect(transparent.reads).toEqual(render.reads);
      // The render pass draws the opaque scene; the apply pass fogs a copy of it back into its colour; the transparent
      // pass draws the rest over it, depth-tested against the opaque scene's depth; the effects take that.
      expect([render.renderOpaqueMeshes, render.renderAlphaTestMeshes, render.renderTransparentMeshes, render.renderParticles]).toEqual([true, true, false, false]);
      expect([transparent.renderOpaqueMeshes, transparent.renderAlphaTestMeshes, transparent.renderTransparentMeshes, transparent.renderParticles]).toEqual([false, false, true, true]);
      expect(task("volumetricOpaque0").sourceTexture).toBe(render.outputTexture);
      expect(transparent.targetTexture).toBe(render.outputTexture);
      expect(transparent.depthTexture).toBe(render.outputDepthTexture);
      expect(task("bloomPrefilter0").sourceTexture).toBe(transparent.outputTexture);

      // ADR 0762: with screen-space GI and reflections they light the opaque image first, and the fog's apply reads their
      // result straight into the opaque colour (no copy), before the transparent pass.
      const lit = await tasks(fx({ ssgi: { intensity: 1, radius: 5, quality: "high" }, ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" } }));
      const litNames = lit.map((t) => t.name);
      const at = (name: string) => litNames.indexOf(name);
      expect(at("render0")).toBeGreaterThanOrEqual(0);
      expect(at("render0")).toBeLessThan(at("ssgi0"));
      expect(at("ssgi0")).toBeLessThan(at("ssr0"));
      expect(at("ssr0")).toBeLessThan(at("volumetricApply0"));
      expect(at("volumetricApply0")).toBeLessThan(at("renderTransparent0"));
      expect(litNames).not.toContain("volumetricOpaque0");
      expect(litNames).not.toContain("litOpaque0");
      const litRender = lit[at("render0")]!;
      expect(lit[at("ssgi0")]!.sourceTexture).toBe(litRender.outputTexture);
      expect(lit[at("ssr0")]!.sourceTexture).toBe(lit[at("ssgi0")]!.outputTexture);
      expect(lit[at("volumetricApply0")]!.outputTexture).toBe(litRender.outputTexture);
      expect(lit[at("renderTransparent0")]!.targetTexture).toBe(litRender.outputTexture);

      // Off again: the passes go. The fogged graph's tasks were disposed with it (here when its build failed; Babylon's
      // FrameGraph.dispose only resets them): the froxel task takes the camera's grid back, so no material binds its
      // released texture.
      setVolumetricFog(scene, null);
      expect((await tasks(fx({ bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }))).map((t) => t.name)).not.toContain("volumetric0");
      const gone = new Set(disposed.mock.contexts);
      disposed.mockRestore();
      for (const t of list) expect(gone.has(t as unknown as FrameGraphTask), t.name).toBe(true);
    } finally {
      added.mockRestore();
      build.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it("does the same for custom shaders using the height-fog hook: opaque ones compile no fog, transparent ones read the grid", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { ShaderMaterial } = await import("@babylonjs/core/Materials/shaderMaterial.js");
    const { setHeightFog, useHeightFog } = await import("../render/babylon/heightFog");
    const { setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const shader = (needAlphaBlending: boolean) => {
      const m = new ShaderMaterial("k", scene, { vertexSource: "", fragmentSource: "" }, { uniforms: heightFogShader().uniforms, samplers: [], defines: [], needAlphaBlending });
      useHeightFog(m, scene);
      return m;
    };
    const opaque = shader(false), particles = shader(true);
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    expect(opaque.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    setVolumetricFog(scene, settings());
    expect(opaque.options.defines).toEqual([]);
    expect(opaque.options.samplers).toEqual([]);
    expect(particles.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES", "#define MYCO_VOLUMETRIC_FOG"]);
    expect(particles.options.samplers).toEqual(["mycoVolumetricFog"]);
    setVolumetricFog(scene, null);
    expect(opaque.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    expect(particles.options.defines).toEqual(["#define MYCO_HEIGHT_FOG", "#define MYCO_FOG_VOLUMES"]);
    expect(particles.options.samplers).toEqual([]);
    scene.dispose();
    engine.dispose();
  });

  it("makes opaque materials skip their own fog while it runs, and transparent ones read the grid", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { setHeightFog } = await import("../render/babylon/heightFog");
    const { setVolumetricFog } = await import("../render/babylon/volumetricFog");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const opaque = new PBRMaterial("o", scene);
    const glass = new PBRMaterial("g", scene);
    glass.alpha = 0.5;
    type Defines = { MYCO_HEIGHT_FOG: boolean; MYCO_FOG_VOLUMES: boolean; MYCO_VOLUMETRIC_FOG: boolean };
    const definesOf = (m: InstanceType<typeof PBRMaterial>) => {
      const plugin = m.pluginManager!.getPlugin("MycoHeightFog") as unknown as { prepareDefines(d: Defines, s: unknown, mesh: unknown): void };
      const d: Defines = { MYCO_HEIGHT_FOG: false, MYCO_FOG_VOLUMES: false, MYCO_VOLUMETRIC_FOG: false };
      const mesh = new Mesh("m", scene);
      mesh.material = m;
      plugin.prepareDefines(d, scene, mesh);
      return { MYCO_HEIGHT_FOG: d.MYCO_HEIGHT_FOG, MYCO_FOG_VOLUMES: d.MYCO_FOG_VOLUMES, MYCO_VOLUMETRIC_FOG: d.MYCO_VOLUMETRIC_FOG }; // the three this test is about
    };
    setHeightFog(scene, { on: true, density: 0.1, base: 0, falloff: 0.5, color: [1, 1, 1] });
    expect(definesOf(opaque)).toEqual({ MYCO_HEIGHT_FOG: true, MYCO_FOG_VOLUMES: true, MYCO_VOLUMETRIC_FOG: false });
    setVolumetricFog(scene, settings());
    expect(definesOf(opaque)).toEqual({ MYCO_HEIGHT_FOG: false, MYCO_FOG_VOLUMES: false, MYCO_VOLUMETRIC_FOG: false });
    expect(definesOf(glass)).toEqual({ MYCO_HEIGHT_FOG: true, MYCO_FOG_VOLUMES: true, MYCO_VOLUMETRIC_FOG: true });
    setVolumetricFog(scene, null);
    expect(definesOf(opaque).MYCO_HEIGHT_FOG).toBe(true);
    expect(definesOf(glass).MYCO_VOLUMETRIC_FOG).toBe(false);
    scene.dispose();
    engine.dispose();
  });
});
