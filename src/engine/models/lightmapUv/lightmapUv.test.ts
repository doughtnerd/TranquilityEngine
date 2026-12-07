// ADR 0690 §2: the second UV set for lightmaps. The layout checker, generation through xatlas (every stream remapped),
// `auto`'s choice, LOD levels sharing the layout, the built-in shapes' hand-written layouts, the cache key and the
// worker protocol, driven through `checkUvLayout`, `lightmapUvsFor`, `applyLightmapUvs`, `generateLods`,
// `lightmapUvCacheKey` and the two ends of the import worker's port.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILTIN_MESHES, builtinMeshData } from "../../scene/builtinMeshes";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { generateLods } from "../lod/generate";
import type { VertexStreams } from "../lod/streams";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "../lod/workerGenerator";
import { cachedLightmapUvs, lightmapUvCacheKey, memoryLightmapUvCache, type LightmapUvHost } from "./cache";
import { checkUvLayout } from "./check";
import { generateLightmapUvs, isLightmapLayout, lightmapUvsFor } from "./generate";
import { applyLightmapUvs, LIGHTMAP_UV_OPTIONS, type GeneratedLightmapUvs, type LightmapUvSource } from "./layout";
import { XATLAS_VERSION } from "./version";

const { resolution, keepPadding } = LIGHTMAP_UV_OPTIONS;
const check = (uvs: Float32Array, indices: Uint32Array, padding = 8) => checkUvLayout(uvs, indices, { resolution, padding });

/** A mesh with every per-vertex stream: a built-in shape plus colours, tangents, a skin and two morph targets, each value a function of its vertex. */
function everyStream(name: (typeof BUILTIN_MESHES)[number] = "cylinder"): { streams: VertexStreams; indices: Uint32Array } {
  const d = builtinMeshData(name);
  const n = d.positions.length / 3;
  const f = (size: number, k: number) => Float32Array.from({ length: n * size }, (_, i) => Math.sin(i * 0.37 + k) * 0.5 + Math.floor(i / size) * 1e-3);
  return {
    streams: {
      positions: d.positions,
      normals: d.normals,
      uvs: d.uvs,
      uvs2: null,
      colors: f(4, 1),
      tangents: f(4, 2),
      joints: Uint16Array.from({ length: n * 4 }, (_, i) => (Math.floor(i / 4) * 7 + i) % 60),
      weights: f(4, 3),
      influences: 4,
      morphs: [
        { positions: f(3, 4), normals: f(3, 5), tangents: null },
        { positions: f(3, 6), normals: null, tangents: f(3, 7) },
      ],
    },
    indices: d.indices,
  };
}

/** A dense UV sphere with shared vertices (a seam column), smooth enough to simplify well. */
function denseSphere(rows = 48, columns = 96): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const p: number[] = [], n: number[] = [], idx: number[] = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      p.push(x, y, z);
      n.push(x, y, z);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const a = r * (columns + 1) + c, b = a + 1, d = a + columns + 1, e = d + 1;
      if (r > 0) idx.push(a, d, b);
      if (r < rows - 1) idx.push(b, d, e);
    }
  }
  return { positions: new Float32Array(p), normals: new Float32Array(n), indices: new Uint32Array(idx) };
}

const sourceOf = (positions: Float32Array, normals: Float32Array | null, indices: Uint32Array, uvs2: Float32Array | null = null, uvs2InUse = false): LightmapUvSource => ({ positions, normals, indices, uvs2, uvs2InUse });

describe("checkUvLayout", () => {
  const quad = new Float32Array([0.1, 0.1, 0.4, 0.1, 0.4, 0.4, 0.1, 0.4]);

  it("passes two triangles sharing an edge, and counts their overlap when one is copied on top", () => {
    const shared = check(quad, new Uint32Array([0, 1, 2, 0, 2, 3]));
    expect(shared).toEqual({ outOfRange: 0, overlaps: 0, minPadding: Infinity, charts: 1 });
    // The same triangle twice, and a third crossing both.
    const uvs = new Float32Array([...quad, 0.2, 0.05, 0.3, 0.05, 0.25, 0.3]);
    const r = check(uvs, new Uint32Array([0, 1, 2, 0, 1, 2, 4, 5, 6]));
    expect(r.overlaps).toBe(3);
    expect(checkUvLayout(uvs, new Uint32Array([0, 1, 2, 0, 1, 2, 4, 5, 6]), { resolution, padding: 8, maxOverlaps: 1 }).overlaps).toBe(1);
  });

  it("measures the space between charts in texels, and counts coordinates outside the unit square", () => {
    // Two squares 0.01 apart (5.12 texels at 512), unwelded (charts joined by coordinates, not shared vertices).
    const uvs = new Float32Array([0.1, 0.1, 0.4, 0.1, 0.4, 0.4, 0.1, 0.1, 0.4, 0.4, 0.1, 0.4, 0.41, 0.1, 0.7, 0.1, 0.7, 0.4]);
    const r = check(uvs, new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]));
    expect(r.charts).toBe(2);
    expect(r.overlaps).toBe(0);
    expect(r.minPadding).toBeCloseTo(5.12, 3);
    expect(check(uvs, new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]), 4).minPadding).toBe(Infinity); // nothing closer than 4
    const outside = new Float32Array([-0.1, 0, 1, 0, 1, 1.2]);
    expect(check(outside, new Uint32Array([0, 1, 2])).outOfRange).toBe(2);
  });

  it("finds every overlap of a large layout, not only those within one grid cell", () => {
    // A 40 × 40 grid of quads, and a second copy shifted by half a cell: every shifted quad overlaps four.
    const cells = 40, uvs: number[] = [], idx: number[] = [];
    const add = (x: number, y: number) => {
      const s = 1 / cells, b = uvs.length / 2;
      uvs.push(x, y, x + s, y, x + s, y + s, x, y + s);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    };
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) add(x / cells, y / cells);
    const grid = check(new Float32Array(uvs), new Uint32Array(idx));
    expect(grid.overlaps).toBe(0);
    expect(grid.charts).toBe(1);
    for (let y = 0; y < cells - 1; y++) for (let x = 0; x < cells - 1; x++) add((x + 0.5) / cells, (y + 0.5) / cells);
    expect(check(new Float32Array(uvs), new Uint32Array(idx)).overlaps).toBeGreaterThanOrEqual((cells - 1) * (cells - 1) * 4);
  });
});

describe("generated lightmap UVs", () => {
  it("lie in [0, 1] without overlaps, with at least the padding a kept layout needs, on smooth, hard-edged and capped shapes", async () => {
    for (const name of ["cube", "sphere", "capsule", "cylinder"] as const) {
      const d = builtinMeshData(name);
      const g = await generateLightmapUvs({ positions: d.positions, normals: d.normals, indices: d.indices });
      const r = check(g.uvs, g.indices);
      expect(r.outOfRange, name).toBe(0);
      expect(r.overlaps, name).toBe(0);
      expect(r.minPadding, name).toBeGreaterThanOrEqual(keepPadding);
      expect(isLightmapLayout(g.uvs, g.indices, d.positions, keepPadding), name).toBe(true);
      expect(g.indices.length, name).toBe(d.indices.length);
      expect(Math.max(...g.uvs), name).toBeGreaterThan(0.9); // normalised by the atlas's larger side
    }
  });

  it("remap every stream with one table, keeping each triangle's corners and their order", async () => {
    const { streams, indices } = everyStream();
    const generated = await generateLightmapUvs({ positions: streams.positions, normals: streams.normals, indices });
    const out = applyLightmapUvs(streams, generated);
    const s = out.streams;
    expect(s.positions.length / 3).toBe(generated.source.length);
    expect(s.positions.length / 3).toBeGreaterThan(streams.positions.length / 3); // split where charts meet
    expect(s.uvs2).toBe(generated.uvs);
    // Each new vertex carries its source vertex's every value.
    const same = (a: ArrayLike<number> | null, b: ArrayLike<number> | null, size: number, what: string) => {
      for (let v = 0; v < generated.source.length; v++) for (let k = 0; k < size; k++) if (a![v * size + k] !== b![generated.source[v] * size + k]) throw new Error(`${what} differs at vertex ${v}`);
    };
    same(s.positions, streams.positions, 3, "positions");
    same(s.normals, streams.normals, 3, "normals");
    same(s.uvs, streams.uvs, 2, "uvs");
    same(s.colors, streams.colors, 4, "colors");
    same(s.tangents, streams.tangents, 4, "tangents");
    same(s.joints, streams.joints, 4, "joints");
    same(s.weights, streams.weights, 4, "weights");
    expect(s.joints).toBeInstanceOf(Uint16Array);
    expect(s.influences).toBe(4);
    same(s.morphs[0].positions, streams.morphs[0].positions, 3, "morph 0 positions");
    same(s.morphs[0].normals, streams.morphs[0].normals, 3, "morph 0 normals");
    same(s.morphs[1].tangents, streams.morphs[1].tangents, 3, "morph 1 tangents");
    expect(s.morphs[0].tangents).toBeNull();
    expect(s.morphs[1].normals).toBeNull();
    // Triangle t still has the same three positions, in the same order (so submesh groups stay valid).
    for (let k = 0; k < indices.length; k++) {
      for (let c = 0; c < 3; c++) expect(s.positions[out.indices[k] * 3 + c]).toBe(streams.positions[indices[k] * 3 + c]);
    }
  });
});

describe("auto (lightmapUvsFor)", () => {
  it("keeps a layout that can hold a lightmap, and replaces one that overlaps or has no padding", async () => {
    const cube = builtinMeshData("cube");
    // The hand-written layout: kept.
    expect(await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices, cube.uvs2!))).toEqual({ kind: "kept" });
    // The texture UVs as a second set (every face on the whole square): replaced by a valid generated layout.
    const replaced = await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices, cube.uvs));
    expect(replaced.kind).toBe("generated");
    const g = replaced as GeneratedLightmapUvs;
    expect(isLightmapLayout(g.uvs, g.indices, cube.positions, keepPadding)).toBe(true);
    // Charts touching (no padding): replaced too.
    const touching = new Float32Array(cube.uvs2!.length);
    for (let i = 0; i < touching.length; i++) touching[i] = Math.round(cube.uvs2![i] * 3) / 3; // each face fills its cell
    expect((await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices, touching))).kind).toBe("generated");
    // No second set at all: generated.
    expect((await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices))).kind).toBe("generated");
  });

  it("leaves an overlapping second set alone when the mesh's textures read it", async () => {
    const cube = builtinMeshData("cube");
    expect(await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices, cube.uvs, true))).toEqual({ kind: "inUse" });
    expect(await lightmapUvsFor(sourceOf(cube.positions, cube.normals, cube.indices, cube.uvs2!, true))).toEqual({ kind: "kept" });
  });
});

describe("LOD levels and lightmap UVs", () => {
  it("share LOD0's layout: generated first, every level's triangles read it, within its charts and in [0, 1]", async () => {
    const sphere = denseSphere();
    const count = sphere.positions.length / 3;
    const streams: VertexStreams = { ...everyStream().streams, positions: sphere.positions, normals: sphere.normals, uvs: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
    const indices = sphere.indices;
    const generated = await generateLightmapUvs({ positions: streams.positions, normals: streams.normals, indices });
    const withUvs = applyLightmapUvs(streams, generated);
    const lods = await generateLods({ streams: withUvs.streams, indices: withUvs.indices, groups: [] }, DEFAULT_LOD_SETTINGS, "none");
    expect(lods.levels.length).toBe(4);
    expect(lods.levels[1].triangles).toBeLessThan(lods.levels[0].triangles);
    const uvs2 = lods.streams.uvs2!;
    // LOD0 is the generated layout, its vertices only welded and reordered: the same set of UV triangles.
    const triangles = (uvs: Float32Array, idx: Uint32Array) =>
      Array.from({ length: idx.length / 3 }, (_, t) => [0, 1, 2].map((c) => `${uvs[idx[t * 3 + c] * 2]},${uvs[idx[t * 3 + c] * 2 + 1]}`).join(" ")).sort();
    expect(triangles(uvs2, lods.levels[0].indices)).toEqual(triangles(generated.uvs, generated.indices));
    // Each vertex keeps the position its UV belongs to.
    const at = new Map<string, string>();
    for (let v = 0; v < generated.source.length; v++) at.set(`${generated.uvs[v * 2]},${generated.uvs[v * 2 + 1]}`, Array.from(withUvs.streams.positions.subarray(v * 3, v * 3 + 3)).join());
    for (let v = 0; v < uvs2.length / 2; v++) expect(at.get(`${uvs2[v * 2]},${uvs2[v * 2 + 1]}`)).toBe(Array.from(lods.streams.positions.subarray(v * 3, v * 3 + 3)).join());
    // LOD0's charts: its triangles joined by shared vertices.
    const chart = Int32Array.from({ length: uvs2.length / 2 }, (_, i) => i);
    const root = (i: number): number => (chart[i] === i ? i : (chart[i] = root(chart[i])));
    const lod0 = lods.levels[0].indices;
    for (let t = 0; t < lod0.length; t += 3) for (let c = 1; c < 3; c++) chart[root(lod0[t + c])] = root(lod0[t]);
    for (const level of lods.levels) {
      // No triangle of any level stretches across two charts (meshoptimizer keeps the charts' seams)…
      for (let t = 0; t < level.indices.length; t += 3) {
        expect(root(level.indices[t + 1])).toBe(root(level.indices[t]));
        expect(root(level.indices[t + 2])).toBe(root(level.indices[t]));
      }
      // …and all stay in range. Simplification can fold a few triangles over inside a chart (it bounds attribute error,
      // not UV flips): 11 pairs of 2,256 triangles at LOD2 here; LOD0 and LOD1 have none.
      const r = check(uvs2, level.indices);
      expect(r.outOfRange).toBe(0);
      expect(r.overlaps).toBeLessThanOrEqual(level.triangles * 0.01);
    }
    expect(check(uvs2, lods.levels[1].indices).overlaps).toBe(0);
    expect(withUvs.streams.positions.length / 3).toBeGreaterThan(count);
  }, 60_000);
});

describe("the built-in shapes' lightmap UVs", () => {
  for (const name of BUILTIN_MESHES) {
    it(`${name} has a hand-written layout in [0, 1], without overlaps, with 4 texels between charts at 512`, () => {
      const d = builtinMeshData(name);
      expect(d.uvs2).toBeInstanceOf(Float32Array);
      expect(d.uvs2!.length).toBe(d.uvs!.length);
      const r = check(d.uvs2!, d.indices);
      expect(r.outOfRange).toBe(0);
      expect(r.overlaps).toBe(0);
      expect(r.minPadding).toBeGreaterThanOrEqual(4 - 1e-3);
      expect(isLightmapLayout(d.uvs2!, d.indices, d.positions, keepPadding)).toBe(true);
      // Inside the unit square by the margin (2 texels), so neighbouring meshes in an atlas stay apart too.
      expect(Math.min(...d.uvs2!)).toBeGreaterThanOrEqual(2 / 512 - 1e-6);
      expect(Math.max(...d.uvs2!)).toBeLessThanOrEqual(1 - 2 / 512 + 1e-6);
    });
  }
});

describe("lightmap UV caching", () => {
  const cube = builtinMeshData("cube");
  const source = (uvs2: Float32Array | null = cube.uvs, inUse = false) => sourceOf(cube.positions, cube.normals, cube.indices, uvs2, inUse);

  it("keys by the setting, the mesh, whether textures read its second set and the xatlas build", () => {
    const key = lightmapUvCacheKey(source(), "auto");
    expect(lightmapUvCacheKey(source(), "auto")).toBe(key);
    expect(lightmapUvCacheKey(source(), "keep")).not.toBe(key);
    expect(lightmapUvCacheKey(source(), "off")).not.toBe(key);
    expect(lightmapUvCacheKey(source(cube.uvs, true), "auto")).not.toBe(key);
    expect(lightmapUvCacheKey(source(null), "auto")).not.toBe(key);
    expect(lightmapUvCacheKey(source(cube.uvs2!), "auto")).not.toBe(key);
    const moved = Float32Array.from(cube.positions);
    moved[0] += 0.25;
    expect(lightmapUvCacheKey(sourceOf(moved, cube.normals, cube.indices, cube.uvs), "auto")).not.toBe(key);
    expect(lightmapUvCacheKey(source(), "auto", { ...LIGHTMAP_UV_OPTIONS, padding: 4 })).not.toBe(key);
  });

  it("names the installed xatlas build", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../../../node_modules/xatlas-wasm/package.json", import.meta.url), "utf8")) as { name: string; version: string };
    expect(XATLAS_VERSION).toBe(`${pkg.name}@${pkg.version}`);
  });

  it("decides once per mesh", async () => {
    let calls = 0;
    const host: LightmapUvHost = { cache: memoryLightmapUvCache(), generate: async (s) => (calls++, lightmapUvsFor(s)) };
    const a = await cachedLightmapUvs(host, source());
    expect(await cachedLightmapUvs(host, source())).toBe(a);
    await cachedLightmapUvs(host, source(cube.uvs2!));
    expect(calls).toBe(2);
  });
});

describe("the import worker's lightmap UVs", () => {
  it("generates over a message port what lightmapUvsFor gives inline, beside LOD requests", async () => {
    const channel = new MessageChannel();
    serveImportGeneration(channel.port2 as unknown as LodPort);
    const remote = importGeneratorsOver(channel.port1 as unknown as LodPort);
    channel.port1.start();
    channel.port2.start();
    try {
      const d = builtinMeshData("capsule");
      const source = sourceOf(d.positions, d.normals, d.indices, d.uvs);
      const lods = { streams: everyStream("capsule").streams, indices: d.indices, groups: [] };
      const [uvs, levels, inline] = await Promise.all([remote.lightmapUvs(source), remote.lods(lods, DEFAULT_LOD_SETTINGS, "none"), lightmapUvsFor(source)]);
      expect(uvs.kind).toBe("generated");
      const [r, i] = [uvs as GeneratedLightmapUvs, inline as GeneratedLightmapUvs];
      expect(Array.from(r.uvs)).toEqual(Array.from(i.uvs));
      expect(Array.from(r.source)).toEqual(Array.from(i.source));
      expect(Array.from(r.indices)).toEqual(Array.from(i.indices));
      expect(levels.levels.length).toBe(4);
      expect(await remote.lightmapUvs({ ...source, uvs2: d.uvs2! })).toEqual({ kind: "kept" });
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  }, 60_000);
});
