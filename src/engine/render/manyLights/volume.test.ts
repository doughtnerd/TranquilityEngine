// ADR 0783 §7 (T27): the froxel volume's rules as the JavaScript twins of the KSL its kernel compiles (the fog's slice
// distribution, the sampling point in its block, the atlas texel, the stride, the phase, the ratio), its kernel variants'
// bindings, and its CPU side on a recording device (one dispatch over the sampling froxels, the texture made again only
// when a grid outgrows it, nothing made in a steady frame).
import { describe, expect, it } from "vitest";
import { sliceDepth, froxelAtlas } from "../volumetricGrid";
import { fakeGpu } from "./fakeGpu.testSupport";
import type { ManyLightsTexture, ManyLightsVolumeGrid } from "./index";
import type { TraceDistanceField } from "./sdfSource";
import { TRACE_VARIANT } from "./trace";
import { Volume, VOLUME_CANDIDATES, VOLUME_CELL, VOLUME_CELL_LIGHTS, volumeCells, VOLUME_PARAMS, VOLUME_RULES, volumeGrid, volumeKernel } from "./volume";

type F = (...a: (number | boolean | number[])[]) => unknown;
const rules = VOLUME_RULES.js();
const depth = rules.fn("mlVolumeDepth") as F as (w: number, slices: number, start: number, end: number) => number;
const point = rules.fn("mlVolumePoint") as F as (cell: number[], jitter: number[], extent: number[], slices: number) => number[];
const texel = rules.fn("mlVolumeTexel") as F as (i: number, j: number, k: number, x: number, y: number, across: number) => number[];
const stride = rules.fn("mlVolumeStride") as F as (count: number, candidates: number) => number;
const phase = rules.fn("mlHenyeyGreenstein") as F as (cosTheta: number, g: number) => number;
const ratio = rules.fn("mlVolumeRatio") as F as (blocked: number, all: number) => number;

const GRID: ManyLightsVolumeGrid = { columns: 160, rows: 90, slices: 64, start: 0.5, end: 120, anisotropy: 0.3, frame: 5 };

describe("the froxel volume's rules (ADR 0783 §7)", () => {
  it("puts slices where volumetric fog does (Unreal's distribution, `sliceDepth`)", () => {
    for (const w of [0, 1, 7.5, 32, 64]) expect(depth(w, 64, 0.5, 120)).toBeCloseTo(sliceDepth(w, 64, 0.5, 120), 3);
  });

  it("samples a point in its 2 × 2 × 2 block of the fog's froxels: the block's centre at jitter ½", () => {
    const g = volumeGrid(GRID.columns, GRID.rows, GRID.slices);
    const [u, v, w] = point([3, 4, 5], [0.5, 0.5, 0.5], [g.x, g.y, g.z], GRID.slices);
    expect([u! * GRID.columns, v! * GRID.rows, w]).toEqual([7, 9, 11]);
    const [u0, , w0] = point([3, 4, 5], [0, 0, 0], [g.x, g.y, g.z], GRID.slices);
    expect([u0! * GRID.columns, w0]).toEqual([6, 10]);
  });

  it("lays its slices out as the fog's atlas lays out a grid of its size, tile by tile", () => {
    const g = volumeGrid(GRID.columns, GRID.rows, GRID.slices);
    const fog = froxelAtlas([g.x, g.y, g.z] as never);
    expect([g.tilesAcross, g.tilesDown, g.width, g.height]).toEqual([fog.tilesX, fog.tilesY, fog.width, fog.height]);
    expect(texel(2, 3, 0, g.x, g.y, g.tilesAcross)).toEqual([2, 3]);
    expect(texel(2, 3, g.tilesAcross + 1, g.x, g.y, g.tilesAcross)).toEqual([g.x + 2, g.y + 3]);
    // Odd grids round up: a 7-wide fog has 4 sampling columns.
    expect(volumeGrid(7, 5, 3)).toMatchObject({ x: 4, y: 3, z: 2 });
  });

  it("weighs at most the candidates a froxel, every stride-th light", () => {
    expect([stride(1000, VOLUME_CANDIDATES), stride(64, 64), stride(65, 64), stride(10, 64), stride(0, 64)]).toEqual([16, 1, 2, 1, 1]);
  });

  it("scatters by Henyey–Greenstein: isotropic at g 0, forward for g > 0, a unit integral over the sphere", () => {
    expect(phase(0.3, 0)).toBeCloseTo(1 / (4 * Math.PI), 6);
    expect(phase(1, 0.5)).toBeGreaterThan(phase(-1, 0.5));
    let sum = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) sum += phase(-1 + (2 * (i + 0.5)) / n, 0.6) * 2 * Math.PI * (2 / n);
    expect(sum).toBeCloseTo(1, 3);
  });

  it("gives the ratio as the share of the light that nothing blocks, 1 where there is none", () => {
    expect([ratio(1, 2), ratio(0, 2), ratio(2, 2), ratio(3, 2), ratio(0, 0)]).toEqual([0.5, 1, 0, 0, 1]);
  });
});

describe("the volume kernel (ADR 0783 §7)", () => {
  it("binds the view's params, lights, its own params and texture, then the screen's chain, then the map's in its variants", () => {
    // The cookie atlas and its sampler (ADR 0785 T22), then the volume grid, sit past every source's bindings.
    const kinds = (v: number) => volumeKernel(v).bindings.map((b) => `${b.binding}:${b.kind}`).filter((k) => !k.startsWith("64:") && !k.startsWith("65:") && !k.startsWith("66:"));
    expect(volumeKernel(0).bindings.slice(-3).map((b) => `${b.binding}:${b.kind}`)).toEqual(["64:filterTexture", "65:sampler", "66:storage"]);
    expect(kinds(0)).toEqual(["0:read", "1:read", "2:read", "3:writeTexture", "4:read"]);
    expect(kinds(TRACE_VARIANT.VIRTUAL_MAP)).toEqual([...kinds(0), "5:read", "6:read", "7:read", "8:read", "9:depthTexture", "10:depthTexture", "11:uniform"]);
    // Only a variant with the map reads its coarse mips (the froxel's footprint).
    expect(volumeKernel(TRACE_VARIANT.VIRTUAL_MAP).code).toContain("mlVsmFootprintScale = params.size.y");
    expect(volumeKernel(0).code).not.toContain("mlVsmFootprintScale");
  });
});

describe("Volume (ADR 0783 §7)", () => {
  const b = (label: string) => ({ label, destroy() {} });
  const inputs = { params: b("params"), lights: b("lights"), chain: b("chain"), version: 1, virtualMaps: null, distanceField: null as TraceDistanceField | null, cookieAtlas: { atlas: 1 } as unknown, cookieSampler: {} as unknown };

  function setup() {
    const gpu = fakeGpu();
    const made: string[] = [];
    const retired: string[] = [];
    const make = (w: number, h: number, label: string): ManyLightsTexture => {
      made.push(`${label} ${w}x${h}`);
      return { storage: { s: made.length }, sampled: { t: made.length }, destroy() {} };
    };
    const volume = new Volume(gpu.device, make, (t) => retired.push(String((t.sampled as { t: number }).t)));
    return { gpu, volume, made, retired };
  }

  it("lists each grid cell's lights, then dispatches over the sampling froxels into its texture, made again only when a grid outgrows it", () => {
    const { gpu, volume, made, retired } = setup();
    const enc = gpu.encoder();
    const out = volume.encode(enc, inputs, GRID);
    const g = volumeGrid(GRID.columns, GRID.rows, GRID.slices);
    const cells = volumeCells(g.x, g.y, g.z);
    expect([cells.x, cells.y, cells.z]).toEqual([Math.ceil(g.x / VOLUME_CELL), Math.ceil(g.y / VOLUME_CELL), Math.ceil(g.z / VOLUME_CELL)]);
    // A workgroup a cell, then a thread a sampling froxel, in one pass (the grid's writes are seen by the next dispatch).
    expect(enc.log).toEqual(["begin", "pipeline grid", "group", `dispatch ${cells.count} 1`, "pipeline main", "group", `dispatch ${Math.ceil((g.x * g.y * g.z) / 64)} 1`, "end"]);
    // Its count and list a cell, bound with the rest.
    const grid = gpu.groups.at(-1)!.entries.find((e) => e.binding === 66)!.resource as { buffer: { size: number; label: string } };
    expect(grid.buffer).toMatchObject({ size: cells.count * (VOLUME_CELL_LIGHTS + 1) * 4, label: "many lights volume grid" });
    expect(made).toEqual([`many lights volume ${g.width}x${g.height}`]);
    expect(out).toMatchObject({ columns: g.x, rows: g.y, slices: g.z, tilesAcross: g.tilesAcross, version: 1 });
    // A smaller grid fits; a larger one makes a texture again, the old one retired.
    expect(volume.encode(gpu.encoder(), inputs, { ...GRID, columns: 80 })).toBe(out);
    expect(made.length).toBe(1);
    volume.encode(gpu.encoder(), inputs, { ...GRID, rows: 200 });
    expect([made.length, retired, out.version]).toEqual([2, ["1"], 2]);
    const steady = gpu.made.length;
    for (let i = 0; i < 3; i++) volume.encode(gpu.encoder(), inputs, { ...GRID, rows: 200 });
    expect(gpu.made.slice(steady)).toEqual([]);
  });

  it("binds the scene's distance field after the depth chain in its field variant (T31)", () => {
    const { gpu, volume } = setup();
    const field = { clipmaps: [{ k: 0 }, { k: 1 }, { k: 2 }, { k: 3 }], uniforms: b("field uniforms"), counters: b("field counters"), version: 1 };
    const withField = { ...inputs, distanceField: field };
    volume.encode(gpu.encoder(), withField, GRID);
    const entries = gpu.groups.at(-1)!.entries;
    expect(entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 64, 65, 66]);
    expect(entries[5]!.resource).toEqual({ k: 0 });
    expect(volumeKernel(TRACE_VARIANT.DISTANCE_FIELD).code).toContain("fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {\n  let r = fieldMarchShadow(");
    const steady = gpu.made.length;
    volume.encode(gpu.encoder(), withField, GRID);
    expect(gpu.made.slice(steady)).toEqual([]);
  });

  it("writes the grid, the tier's samples and the frame's jitter into its parameters", () => {
    const { volume } = setup();
    const f = volume.paramWords(GRID, 2);
    const g = volumeGrid(GRID.columns, GRID.rows, GRID.slices);
    expect([f[VOLUME_PARAMS.COLUMNS], f[VOLUME_PARAMS.SLICES], f[VOLUME_PARAMS.SAMPLES], f[VOLUME_PARAMS.HALF_X], f[VOLUME_PARAMS.HALF_Z], f[VOLUME_PARAMS.TILES_ACROSS]]).toEqual([160, 64, 2, g.x, g.z, g.tilesAcross]);
    expect(f[VOLUME_PARAMS.ANISOTROPY]).toBeCloseTo(0.3, 6);
    const a = Array.from(f.subarray(VOLUME_PARAMS.JITTER_X, VOLUME_PARAMS.JITTER_Z + 1));
    const next = Array.from(volume.paramWords({ ...GRID, frame: 6 }, 2).subarray(VOLUME_PARAMS.JITTER_X, VOLUME_PARAMS.JITTER_Z + 1));
    expect(next).not.toEqual(a);
    for (const j of [...a, ...next]) expect(j >= 0 && j < 1).toBe(true);
  });
});
