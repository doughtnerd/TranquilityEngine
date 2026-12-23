// The Terrain plugin's renderer-neutral modules (ADR 0689 §2): the asset format, the png codec, heights, the patch
// quadtree, the patch index buffers, brushes and splat weights.
import { describe, expect, it } from "vitest";
import { sculpt, paintLayer, brushWeight } from "./brushes";
import { formatTerrain, parseTerrain, defaultTerrainSettings, isTerrainResolution } from "./format";
import { flatHeightmap, HEIGHT_MAX, heightsFromRaw, localHeightAt, localNormalAt, resampleHeights, terrainResolutionFor, type Heightmap } from "./heightmap";
import { GRID_VERTICES, PATCH_VERTEX_COUNT, patchIndices, patchPositions } from "./patchIndices";
import { decodePng, encodePng } from "../../../engine/core/png";
import { PatchSelection, PATCH_CELLS, STITCH_NEG_X, STITCH_POS_X, STITCH_NEG_Z, STITCH_POS_Z, TerrainTree, type TerrainView } from "./quadtree";
import { blankSplat, normalizeSplat } from "./splat";

const ramp = (n: number): Heightmap => {
  const m = flatHeightmap(n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) m.data[j * n + i] = Math.round((i / (n - 1)) * HEIGHT_MAX);
  return m;
};

describe("the myco.terrain@1 format", () => {
  it("round-trips through formatTerrain and parseTerrain", () => {
    const s = defaultTerrainSettings();
    s.heightmap = "asset:terrain/h.png";
    s.splat = ["asset:terrain/s0.png"];
    s.layers.push({ ...s.layers[0]!, tint: "#112233", tiling: 4 });
    const text = formatTerrain(s);
    expect(text.endsWith("\n")).toBe(true);
    const back = parseTerrain(JSON.parse(text), "t.terrain.json");
    expect(back.problems).toEqual([]);
    expect(back.settings).toEqual(s);
  });

  it("is lenient: bad values become defaults, each with a problem", () => {
    const { settings, problems } = parseTerrain({ format: "myco.terrain@1", size: [-3, "x"], height: "tall", layers: new Array(10).fill({}) }, "t");
    expect(settings.size).toEqual(defaultTerrainSettings().size);
    expect(settings.height).toBe(defaultTerrainSettings().height);
    expect(settings.layers.length).toBe(8);
    expect(problems.length).toBeGreaterThanOrEqual(3);
  });

  it("accepts 2ⁿ+1 resolutions from 33 to 4097", () => {
    expect([33, 65, 513, 4097].every(isTerrainResolution)).toBe(true);
    expect([32, 34, 8193, 1].some(isTerrainResolution)).toBe(false);
    expect(terrainResolutionFor(600)).toBe(1025);
    expect(terrainResolutionFor(513)).toBe(513);
    expect(terrainResolutionFor(10)).toBe(33);
  });
});

describe("the png codec", () => {
  it("round-trips 16-bit grey and 8-bit RGBA", async () => {
    const grey = { width: 5, height: 3, channels: 1 as const, depth: 16 as const, data: new Uint16Array(15).map((_, i) => i * 4000) };
    const back = await decodePng(await encodePng(grey));
    expect(back).toMatchObject({ width: 5, height: 3, channels: 1, depth: 16 });
    expect(Array.from(back.data)).toEqual(Array.from(grey.data));
    const rgba = { width: 2, height: 2, channels: 4 as const, depth: 8 as const, data: new Uint8Array([255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 1, 2, 3, 249]) };
    const back2 = await decodePng(await encodePng(rgba));
    expect(Array.from(back2.data)).toEqual(Array.from(rgba.data));
  });

  it("rejects what isn't a png", async () => {
    await expect(decodePng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).rejects.toThrow();
  });
});

describe("heights", () => {
  it("samples bilinearly with the corner sample at the origin", () => {
    const m = ramp(33);
    expect(localHeightAt(m, 100, 100, 50, 0, 10)).toBeCloseTo(0);
    expect(localHeightAt(m, 100, 100, 50, 100, 10)).toBeCloseTo(50);
    expect(localHeightAt(m, 100, 100, 50, 25, 70)).toBeCloseTo(12.5, 2);
  });

  it("gives a ramp's normal", () => {
    const n = localNormalAt(ramp(33), 100, 100, 50, 40, 40, [0, 0, 0]);
    const len = Math.hypot(n[0]!, n[1]!, n[2]!);
    expect(len).toBeCloseTo(1);
    expect(n[0]! / n[1]!).toBeCloseTo(-0.5, 2);
    expect(n[2]).toBeCloseTo(0);
  });

  it("reads 16-bit little-endian .raw files and resamples to a terrain resolution", () => {
    const bytes = new Uint8Array(33 * 33 * 2);
    bytes[2] = 0x34;
    bytes[3] = 0x12;
    const m = heightsFromRaw(bytes);
    expect(m.resolution).toBe(33);
    expect(m.data[1]).toBe(0x1234);
    const r = resampleHeights(new Uint16Array([0, HEIGHT_MAX, 0, HEIGHT_MAX]), 2, 2, 33);
    expect(r.resolution).toBe(33);
    expect(r.data[32]).toBe(HEIGHT_MAX);
  });
});

/** A view looking from `eye` (local metres) at a perspective of 1000 pixels per metre at 1 m. */
const view = (eye: number[], threshold = 2, pixelsPerMetre = 1000): TerrainView => ({ eye, pixelsPerMetre, orthographic: false, threshold, planes: null });

describe("the patch quadtree", () => {
  const n = 257;
  const bumpy = (): Heightmap => {
    const m = flatHeightmap(n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) m.data[j * n + i] = Math.round((0.5 + 0.5 * Math.sin(i * 0.3) * Math.cos(j * 0.2)) * HEIGHT_MAX);
    return m;
  };

  it("is one patch for flat ground, however close the eye", () => {
    const tree = new TerrainTree(flatHeightmap(n));
    expect(tree.depth).toBe(3); // 256 cells / 32 per patch = 8 = 2³
    const sel = new PatchSelection(tree);
    sel.select({ tree, sizeX: 256, sizeZ: 256, height: 100 }, view([1, 1, 1]));
    expect(sel.count).toBe(1);
  });

  it("splits near the eye, covers the terrain exactly once, and stitches only toward coarser neighbours", () => {
    const tree = new TerrainTree(bumpy());
    const sel = new PatchSelection(tree);
    sel.select({ tree, sizeX: 256, sizeZ: 256, height: 100 }, view([10, 20, 10], 4, 40));
    const side = 1 << tree.depth;
    const owner = new Int32Array(side * side).fill(-1);
    const levelAt = (x: number, z: number) => sel.level[owner[z * side + x]!]!;
    for (let p = 0; p < sel.count; p++) {
      const cs = side >> sel.level[p]!;
      for (let z = sel.iz[p]! * cs; z < (sel.iz[p]! + 1) * cs; z++)
        for (let x = sel.ix[p]! * cs; x < (sel.ix[p]! + 1) * cs; x++) {
          expect(owner[z * side + x]).toBe(-1);
          owner[z * side + x] = p;
        }
    }
    expect(owner.every((o) => o >= 0)).toBe(true);
    expect(sel.level[owner[0]!]).toBeGreaterThan(sel.level[owner[side * side - 1]!]!);
    // Neighbours differ by at most one level; the finer side of a step stitches.
    for (let p = 0; p < sel.count; p++) {
      const l = sel.level[p]!, cs = side >> l, x0 = sel.ix[p]! * cs, z0 = sel.iz[p]! * cs, mid = cs >> 1;
      const sides: [number, number, number][] = [
        [x0 - 1, z0 + mid, STITCH_NEG_X],
        [x0 + cs, z0 + mid, STITCH_POS_X],
        [x0 + mid, z0 - 1, STITCH_NEG_Z],
        [x0 + mid, z0 + cs, STITCH_POS_Z],
      ];
      for (const [x, z, bit] of sides) {
        if (x < 0 || z < 0 || x >= side || z >= side) {
          expect(sel.stitch[p]! & bit).toBe(0);
          continue;
        }
        const other = levelAt(x, z);
        expect(Math.abs(other - l)).toBeLessThanOrEqual(1);
        expect((sel.stitch[p]! & bit) !== 0).toBe(other < l);
      }
    }
  });

  it("gives each chosen patch the lowest and highest sample under it", () => {
    const map = bumpy();
    const tree = new TerrainTree(map);
    const sel = new PatchSelection(tree);
    sel.select({ tree, sizeX: 256, sizeZ: 256, height: 100 }, view([10, 20, 10], 4, 40));
    expect(sel.count).toBeGreaterThan(4);
    const levels = new Set<number>();
    for (let p = 0; p < sel.count; p++) {
      levels.add(sel.level[p]!);
      const span = tree.cells >> sel.level[p]!, x0 = sel.ix[p]! * span, z0 = sel.iz[p]! * span;
      let lo = HEIGHT_MAX, hi = 0;
      for (let z = z0; z <= z0 + span; z++)
        for (let x = x0; x <= x0 + span; x++) {
          const h = map.data[z * n + x]!;
          if (h < lo) lo = h;
          if (h > hi) hi = h;
        }
      expect(sel.low[p]).toBeCloseTo(lo / HEIGHT_MAX, 6);
      expect(sel.high[p]).toBeCloseTo(hi / HEIGHT_MAX, 6);
    }
    expect(levels.size).toBeGreaterThan(1);
  });

  it("keeps errors up to date after an edit", () => {
    const map = flatHeightmap(n);
    const tree = new TerrainTree(map);
    expect(tree.error[0]).toBe(0);
    map.data[100 * n + 101] = HEIGHT_MAX;
    tree.update(map, 101, 100, 101, 100);
    expect(tree.error[0]).toBeGreaterThan(0);
    expect(tree.max[0]).toBeCloseTo(1);
  });
});

describe("patch index buffers", () => {
  /** Twice the area the triangles cover in the unit square, projected on y (skirts have none). */
  const area = (idx: Uint16Array, pos: Float32Array) => {
    let a = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const [p, q, r] = [idx[t]!, idx[t + 1]!, idx[t + 2]!];
      if (p >= GRID_VERTICES || q >= GRID_VERTICES || r >= GRID_VERTICES) continue;
      a += Math.abs((pos[q * 3]! - pos[p * 3]!) * (pos[r * 3 + 2]! - pos[p * 3 + 2]!) - (pos[r * 3]! - pos[p * 3]!) * (pos[q * 3 + 2]! - pos[p * 3 + 2]!));
    }
    return a / 2;
  };

  it("covers the patch exactly, with or without stitched sides", () => {
    const pos = patchPositions();
    expect(pos.length).toBe(PATCH_VERTEX_COUNT * 3);
    for (const mask of [0, 1, 5, 15]) expect(area(patchIndices(mask), pos)).toBeCloseTo(1, 6);
  });

  it("uses only even vertices along a stitched side", () => {
    const idx = patchIndices(STITCH_NEG_X);
    const V = PATCH_CELLS + 1;
    for (let t = 0; t < idx.length; t++) {
      const v = idx[t]!;
      if (v >= GRID_VERTICES) continue;
      if (v % V === 0) expect(Math.floor(v / V) % 2).toBe(0); // i = 0 column: only even j
    }
  });

  it("winds grid triangles facing up (+y)", () => {
    const pos = patchPositions(), idx = patchIndices(0);
    const [p, q, r] = [idx[0]!, idx[1]!, idx[2]!];
    const ux = pos[q * 3]! - pos[p * 3]!, uz = pos[q * 3 + 2]! - pos[p * 3 + 2]!, vx = pos[r * 3]! - pos[p * 3]!, vz = pos[r * 3 + 2]! - pos[p * 3 + 2]!;
    // y of (u × v) = uz·vx − ux·vz: negative, as in the renderer's own ground mesh (its front faces, culled from below).
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t]!, idx[t + 1]!, idx[t + 2]!];
      if (a >= GRID_VERTICES || b >= GRID_VERTICES || c >= GRID_VERTICES) continue;
      const ax = pos[b * 3]! - pos[a * 3]!, az = pos[b * 3 + 2]! - pos[a * 3 + 2]!, bx = pos[c * 3]! - pos[a * 3]!, bz = pos[c * 3 + 2]! - pos[a * 3 + 2]!;
      expect(az * bx - ax * bz).toBeLessThan(0);
    }
    expect(uz * vx - ux * vz).toBeLessThan(0);
  });
});

describe("brushes", () => {
  it("falls off from the centre to zero at the rim", () => {
    expect(brushWeight(0, 0.5)).toBe(1);
    expect(brushWeight(1, 0.5)).toBe(0);
    expect(brushWeight(0.3, 0)).toBe(1);
  });

  it("raises, lowers, flattens and smooths inside the brush only", () => {
    const m = flatHeightmap(33, 1000);
    const rect = sculpt(m, "raise", 16, 16, { radius: 4, strength: 1, falloff: 0.5 });
    expect(rect).toEqual({ x0: 12, z0: 12, x1: 20, z1: 20 });
    expect(m.data[16 * 33 + 16]).toBe(1000 + Math.round(0.01 * HEIGHT_MAX));
    expect(m.data[0]).toBe(1000);
    sculpt(m, "lower", 16, 16, { radius: 4, strength: 1, falloff: 0.5 });
    expect(m.data[16 * 33 + 16]).toBe(1000);
    sculpt(m, "setHeight", 16, 16, { radius: 2, strength: 1, falloff: 0 }, 0.5);
    expect(m.data[16 * 33 + 16]).toBe(Math.round(0.5 * HEIGHT_MAX));
    m.data[16 * 33 + 16] = HEIGHT_MAX; // a spike on the plateau
    sculpt(m, "smooth", 16, 16, { radius: 6, strength: 1, falloff: 0 });
    expect(m.data[16 * 33 + 16]!).toBeLessThan(HEIGHT_MAX);
    expect(m.data[16 * 33 + 18]!).toBeGreaterThan(1000); // just outside the plateau, pulled up toward it
    expect(sculpt(m, "raise", 100, 100, { radius: 2, strength: 1, falloff: 0 })).toBeNull();
  });

  it("paints a layer while the weights still sum to 255", () => {
    const splat = blankSplat(33, 6);
    expect(splat.maps.length).toBe(2);
    paintLayer(splat, 5, 10, 10, { radius: 3, strength: 0.6, falloff: 0.5 });
    const t = 10 * 33 + 10;
    const sum = [0, 1, 2, 3].reduce((s, k) => s + splat.maps[0]![t * 4 + k]! + splat.maps[1]![t * 4 + k]!, 0);
    expect(sum).toBe(255);
    expect(splat.maps[1]![t * 4 + 1]).toBeGreaterThan(100);
    normalizeSplat(splat);
    expect(splat.maps[0]![0]).toBe(255);
  });
});
