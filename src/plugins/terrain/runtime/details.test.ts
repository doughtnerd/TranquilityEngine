// ADR 0761 §1–§3: terrain details through their own interfaces: the format's `details`, placement (`placeDetails`) and
// one terrain's cells and chunks (`DetailField`) against a recording port.
import { describe, expect, it } from "vitest";
import { DETAIL_CELL_SIZE, placeDetails, type DetailGround } from "./details";
import { DetailField, type TerrainDetailKind, type TerrainDetailsPort } from "./detailField";
import { BUILTIN_GRASS, defaultTerrainDetail, defaultTerrainSettings, formatTerrain, parseTerrain, type TerrainLayerDetail } from "./format";
import { flatHeightmap, HEIGHT_MAX } from "./heightmap";
import { blankSplat } from "./splat";
import { TerrainData } from "./terrainData";
import { grassClump, GRASS_BLADES, GRASS_SEGMENTS } from "./grassClump";

const N = 65;

/** A 64 m square ground, flat at 5 m of 20, all layer 0. */
function ground(): { heights: ReturnType<typeof flatHeightmap>; splat: DetailGround["splat"]; sizeX: number; sizeZ: number; height: number } {
  return { heights: flatHeightmap(N, Math.round((5 / 20) * HEIGHT_MAX)), splat: blankSplat(N, 2), sizeX: 64, sizeZ: 64, height: 20 };
}

const detail = (patch: Partial<TerrainLayerDetail> = {}): TerrainLayerDetail => ({ ...defaultTerrainDetail(), ...patch });

/** Every instance of `d` over the whole 64 m ground. */
function placeAll(g: DetailGround, d: TerrainLayerDetail, layer = 0) {
  let count = 0;
  const all: number[][] = [];
  for (let cz = 0; cz < 4; cz++)
    for (let cx = 0; cx < 4; cx++) {
      const inst = placeDetails(g, layer, 0, d, cx, cz);
      count += inst.count;
      for (let i = 0; i < inst.count; i++) all.push(Array.from(inst.matrices.subarray(i * 16, i * 16 + 16)));
    }
  return { count, all };
}

describe("terrain detail format (ADR 0761 §1)", () => {
  it("reads details leniently and writes them back, leaving layers without any as they were", () => {
    const s = defaultTerrainSettings();
    expect(formatTerrain(s)).not.toContain("details");
    s.layers[0]!.details.push(detail({ mesh: "asset:models/fern.glb", density: 2.5, scale: [0.5, 1.5], colors: ["#88aa44", "#aa9955"], castShadows: true, wind: 0.4 }));
    const back = parseTerrain(JSON.parse(formatTerrain(s)), "t.terrain.json");
    expect(back.problems).toEqual([]);
    expect(back.settings.layers[0]!.details).toEqual(s.layers[0]!.details);

    const { settings, problems } = parseTerrain({ format: "myco.terrain@1", layers: [{ details: [{ density: -1, minWeight: 2, scale: [2, 1], colors: ["red"], maxSlope: 30 }, "grass"] }] }, "t");
    const [first, second] = settings.layers[0]!.details;
    expect(first).toEqual({ ...defaultTerrainDetail(), maxSlope: 30 });
    expect(second).toEqual(defaultTerrainDetail());
    expect(first!.mesh).toBe(BUILTIN_GRASS);
    for (const key of ["density", "minWeight", "scale", "colors", "details[1]"]) expect(problems.some((p) => p.message.includes(key))).toBe(true);
  });
});

describe("placeDetails (ADR 0761 §2)", () => {
  it("is deterministic: the same cell and detail give the same instances, other cells others", () => {
    const g = ground();
    const a = placeDetails(g, 0, 0, detail(), 1, 2), b = placeDetails(g, 0, 0, detail(), 1, 2);
    expect(a.count).toBeGreaterThan(0);
    expect(Array.from(b.matrices)).toEqual(Array.from(a.matrices));
    expect(Array.from(b.params)).toEqual(Array.from(a.params));
    expect(Array.from(placeDetails(g, 0, 0, detail(), 2, 2).matrices.subarray(0, 16))).not.toEqual(Array.from(a.matrices.subarray(0, 16)));
    // Another detail of the layer is scattered differently.
    expect(Array.from(placeDetails(g, 0, 1, detail(), 1, 2).matrices.subarray(0, 16))).not.toEqual(Array.from(a.matrices.subarray(0, 16)));
  });

  it("grows the density asked for where the layer weighs 1, on the ground, upright, scaled within its range", () => {
    const g = ground();
    const { count, all } = placeAll(g, detail({ density: 4, alignToGround: 0, scale: [0.5, 2] }));
    expect(count / (64 * 64)).toBeGreaterThan(4 * 0.93);
    expect(count / (64 * 64)).toBeLessThan(4 * 1.07);
    for (const m of all) {
      expect(m[13]).toBeCloseTo(5, 3); // on the flat ground
      expect(m[12]).toBeGreaterThanOrEqual(0);
      expect(m[12]).toBeLessThanOrEqual(64);
      // Upright: its up is +y, its scale the length of each axis.
      const s = m[5]!;
      expect(s).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect(s).toBeLessThanOrEqual(2 + 1e-6);
      expect(Math.hypot(m[4]!, m[6]!)).toBeCloseTo(0, 5);
      expect(Math.hypot(m[0]!, m[1]!, m[2]!)).toBeCloseTo(s, 4);
      expect(Math.hypot(m[8]!, m[9]!, m[10]!)).toBeCloseTo(s, 4);
    }
  });

  it("grows nothing below minWeight, and in proportion to the weight above it", () => {
    const g = ground();
    const setWeight = (w: number) => {
      const map = g.splat.maps[0]!;
      for (let t = 0; t < N * N; t++) {
        map[t * 4] = w;
        map[t * 4 + 1] = 255 - w;
      }
    };
    setWeight(51); // 0.2
    expect(placeAll(g, detail({ minWeight: 0.3 })).count).toBe(0);
    setWeight(128); // ~0.5
    const half = placeAll(g, detail({ minWeight: 0.3, density: 4 })).count / (64 * 64);
    expect(half).toBeGreaterThan(4 * 0.5 * 0.88);
    expect(half).toBeLessThan(4 * 0.5 * 1.12);
    // Layer 1 holds the rest.
    expect(placeAll(g, detail({ minWeight: 0.3 }), 1).count).toBeGreaterThan(0);
  });

  it("grows nothing on ground steeper than maxSlope, and leans with the ground by alignToGround", () => {
    const g = ground();
    // 45°: 64 m up over the 64 m of x.
    g.height = 64;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) g.heights.data[j * N + i] = Math.round((i / (N - 1)) * HEIGHT_MAX);
    expect(placeAll(g, detail({ maxSlope: 35 })).count).toBe(0);
    const { all } = placeAll(g, detail({ maxSlope: 50, alignToGround: 1 }));
    expect(all.length).toBeGreaterThan(0);
    for (const m of all.slice(0, 20)) {
      // Fully aligned: its up axis is the ground normal (−1, 1, 0)/√2.
      const len = Math.hypot(m[4]!, m[5]!, m[6]!);
      expect(m[4]! / len).toBeCloseTo(-Math.SQRT1_2, 3);
      expect(m[5]! / len).toBeCloseTo(Math.SQRT1_2, 3);
      expect(m[13]).toBeCloseTo(m[12]!, 1); // on the ramp: height = x
    }
  });

  it("gives each instance a thinning random and a colour noise value in 0–1", () => {
    const inst = placeDetails(ground(), 0, 0, detail(), 0, 0);
    const noise = new Set<number>();
    for (let i = 0; i < inst.count; i++) {
      for (const k of [0, 1]) {
        expect(inst.params[i * 4 + k]).toBeGreaterThanOrEqual(0);
        expect(inst.params[i * 4 + k]).toBeLessThanOrEqual(1);
      }
      noise.add(Math.round(inst.params[i * 4 + 1]! * 100));
    }
    expect(noise.size).toBeGreaterThan(3);
  });
});

describe("builtin:grass (ADR 0761 §4)", () => {
  it("is 7 blades of 3 segments, 42 triangles, normals leaning up, dark roots and light tips", () => {
    const g = grassClump();
    expect(g.indices.length / 3).toBe(GRASS_BLADES * GRASS_SEGMENTS * 2);
    expect(g.indices.length / 3).toBe(42);
    expect(g.height).toBeGreaterThan(0.3);
    for (let v = 0; v < g.normals.length / 3; v++) expect(g.normals[v * 3 + 1]).toBeGreaterThan(0.5);
    // Vertex 0 is a root, vertex 6 a tip of the first blade.
    expect(g.colors[6 * 4 + 1]).toBeGreaterThan(g.colors[1]! * 3);
  });
});

/** A port that records the chunks it is handed. */
function recorder() {
  const chunks = new Map<string, number>();
  const calls: string[] = [];
  let kinds: readonly TerrainDetailKind[] = [];
  const port: TerrainDetailsPort = {
    setKinds: (k) => {
      kinds = k;
      chunks.clear();
      calls.push(`kinds ${k.length}`);
    },
    setChunk: (chunk, kind, count) => {
      calls.push(`chunk ${chunk}:${kind} ${count}`);
      if (count) chunks.set(`${chunk}:${kind}`, count);
      else chunks.delete(`${chunk}:${kind}`);
    },
    setMatrix: () => {},
    setFrame: () => {},
    setVisible: () => {},
    casters: () => {},
    dispose: () => void calls.push("dispose"),
  };
  return { port, chunks, calls, kinds: () => kinds };
}

/** A 128 m terrain (8 × 8 cells, 2 × 2 chunks), flat, all layer 0, one grass detail. */
function terrain(d: Partial<TerrainLayerDetail> = {}) {
  const s = defaultTerrainSettings();
  s.size = [128, 128];
  s.height = 20;
  s.layers[0]!.details = [detail({ density: 2, ...d })];
  return new TerrainData(s, flatHeightmap(N), blankSplat(N, 1));
}

const now = () => 0;
const total = (chunks: Map<string, number>) => [...chunks.values()].reduce((a, b) => a + b, 0);

describe("DetailField (ADR 0761 §3)", () => {
  it("builds the cells within reach into chunks, and does nothing more while the camera stays", () => {
    const data = terrain({ distance: 400 });
    const r = recorder();
    const field = new DetailField(r.port);
    field.sync(data, 10, 10, 1, { density: 1, distance: 1 }, Infinity, now);
    expect(r.kinds().map((k) => k.mesh)).toEqual([BUILTIN_GRASS]);
    expect(field.diagnostics().cells).toBe(64);
    expect([...r.chunks.keys()].sort()).toEqual(["0:0", "1:0", "2:0", "3:0"]);
    expect(total(r.chunks)).toBe(field.diagnostics().instances);
    expect(field.diagnostics().instances / (128 * 128)).toBeCloseTo(2, 0);
    r.calls.length = 0;
    field.sync(data, 12, 11, 1, { density: 1, distance: 1 }, Infinity, now);
    expect(r.calls).toEqual([]);
  });

  it("builds nearest first, one cell a frame when the budget is spent, and drops cells far behind", () => {
    const data = terrain({ distance: 20 });
    const r = recorder();
    const field = new DetailField(r.port);
    field.sync(data, 8, 8, 1, { density: 1, distance: 1 }, 0, now);
    expect(field.diagnostics().cells).toBe(1);
    expect([...r.chunks.keys()]).toEqual(["0:0"]);
    // The four cells whose centres lie within 20 m and half a cell's diagonal, one a frame.
    field.sync(data, 8, 8, 1, { density: 1, distance: 1 }, 0, now);
    expect(field.diagnostics().cells).toBe(2);
    for (let i = 0; i < 20; i++) field.sync(data, 8, 8, 1, { density: 1, distance: 1 }, 0, now);
    expect(field.diagnostics().cells).toBe(4);
    // Across the terrain: the old corner's chunk goes.
    for (let i = 0; i < 40; i++) field.sync(data, 120, 120, 1, { density: 1, distance: 1 }, 0, now);
    expect(r.chunks.has("0:0")).toBe(false);
    expect(r.chunks.has("3:0")).toBe(true);
  });

  it("rebuilds only the chunks whose cells a paint stroke touched", () => {
    const data = terrain({ distance: 400 });
    const r = recorder();
    const field = new DetailField(r.port);
    const tier = { density: 1, distance: 1 };
    field.sync(data, 10, 10, 1, tier, Infinity, now);
    const before = r.chunks.get("0:0")!;
    // Paint layer 0 away over texels 4–12 (metres 8–24: cells 0–1 of chunk 0).
    const map = data.splat.maps[0]!;
    for (let z = 4; z <= 12; z++) for (let x = 4; x <= 12; x++) map[(z * N + x) * 4] = 0;
    data.splatChanged({ x0: 4, z0: 4, x1: 12, z1: 12 });
    r.calls.length = 0;
    field.sync(data, 10, 10, 1, tier, Infinity, now);
    expect(r.calls).toEqual([`chunk 0:0 ${r.chunks.get("0:0")}`]);
    expect(r.chunks.get("0:0")!).toBeLessThan(before);
    // A height change anywhere it can't place (no rectangle) rebuilds every chunk.
    data.heightsChanged(null);
    r.calls.length = 0;
    field.sync(data, 10, 10, 1, tier, Infinity, now);
    expect(r.calls.length).toBe(4);
  });

  it("follows the tier: fewer instances at a lower density, none at 0, and starts again when it changes", () => {
    const data = terrain({ distance: 400 });
    const r = recorder();
    const field = new DetailField(r.port);
    field.sync(data, 10, 10, 1, { density: 1, distance: 1 }, Infinity, now);
    const all = field.diagnostics().instances;
    field.sync(data, 10, 10, 1, { density: 0.25, distance: 1 }, Infinity, now);
    expect(r.calls.filter((c) => c.startsWith("kinds"))).toEqual(["kinds 1", "kinds 1"]);
    expect(field.diagnostics().instances / all).toBeCloseTo(0.25, 1);
    expect(r.kinds()[0]!.density).toBe(0.25);
    field.sync(data, 10, 10, 1, { density: 0, distance: 1 }, Infinity, now);
    expect(r.kinds()).toEqual([]);
    expect(field.diagnostics().instances).toBe(0);
    // The tier's distance scales the kind's, in the terrain's local metres (a node scaled 2× halves them).
    field.sync(data, 10, 10, 2, { density: 1, distance: 0.5 }, Infinity, now);
    expect(r.kinds()[0]!.distance).toBe(100);
  });

  it("starts again when the settings change, and lets the port go when disposed", () => {
    const data = terrain();
    const r = recorder();
    const field = new DetailField(r.port);
    field.sync(data, 10, 10, 1, { density: 1, distance: 1 }, Infinity, now);
    const s = { ...data.settings, layers: [{ ...data.settings.layers[0]!, details: [detail(), detail({ mesh: "builtin:cube", distance: 30 })] }] };
    data.setSettings(s);
    field.sync(data, 10, 10, 1, { density: 1, distance: 1 }, Infinity, now);
    expect(r.kinds().map((k) => k.mesh)).toEqual([BUILTIN_GRASS, "builtin:cube"]);
    expect(r.kinds()[1]!.distance).toBe(30);
    expect(r.chunks.has("0:1")).toBe(true);
    field.dispose();
    expect(r.calls.at(-1)).toBe("dispose");
    expect(DETAIL_CELL_SIZE).toBe(16);
  });
});
