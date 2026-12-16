// ADR 0784 §1: the mesh-field builder through its wasm boundary (the committed module), the import worker's
// `distanceField` request and the cache key.
import { describe, expect, it } from "vitest";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "../lod/workerGenerator";
import { buildMeshField, unpackMeshField, type MeshFieldSource } from "./build";
import { cachedMeshField, distanceFieldCacheKey, memoryDistanceFieldCache, type DistanceFieldHost } from "./cache";
import { fieldByteToVoxels, type MeshField } from "./format";

/** An axis-aligned box of half-size `h` centred on the origin, its faces in the engine's winding (ADR 0546). */
function box(h: number): MeshFieldSource {
  const positions: number[] = [];
  for (let i = 0; i < 8; i++) positions.push(i & 1 ? h : -h, i & 2 ? h : -h, i & 4 ? h : -h);
  // Each face as a quad whose outward normal is (c − a) × (b − a), the engine's front face.
  const quads = [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]];
  const indices: number[] = [];
  for (const [a, b, c, d] of quads) indices.push(a!, b!, c!, a!, c!, d!);
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/** The voxel value (in voxels) at the cell holding `p` (mesh space). */
function valueAt(field: MeshField, p: readonly [number, number, number]): number {
  const c = p.map((x, a) => Math.min(field.dims[a]! - 1, Math.max(0, Math.floor((x - field.min[a]!) / field.voxel))));
  return fieldByteToVoxels(field.voxels[c[0]! + field.dims[0] * (c[1]! + field.dims[1] * c[2]!)]!);
}

const SETTING = { resolution: 32, twoSided: false };

describe("buildMeshField", () => {
  it("builds a box: deep inside at the centre, outside past its faces, a half-size mip", async () => {
    const field = await buildMeshField(box(1), SETTING);
    expect(field.dims[0]).toBeLessThanOrEqual(32);
    expect(field.mipDims).toEqual(field.dims.map((d) => Math.ceil(d / 2)));
    expect(field.voxels.length).toBe(field.dims[0] * field.dims[1] * field.dims[2]);
    expect(field.mip.length).toBe(field.mipDims[0] * field.mipDims[1] * field.mipDims[2]);
    expect(field.triangles).toBe(12);
    expect(field.flags).toBe(0);
    expect(valueAt(field, [0, 0, 0])).toBe(-4);
    expect(valueAt(field, [field.min[0] + field.voxel * 0.5, 0, 0])).toBeGreaterThan(0);
    // One voxel inside the +x face reads about −1 voxel (the band is exact for a plane).
    expect(valueAt(field, [1 - field.voxel, 0, 0])).toBeCloseTo(-1, 0);
    // Both arrays view one buffer, so a worker reply transfers it whole.
    expect(field.voxels.buffer).toBe(field.mip.buffer);
  });

  it("rejects a mesh the builder refuses", async () => {
    await expect(buildMeshField({ positions: new Float32Array(9), indices: new Uint32Array([0, 1, 7]) }, SETTING)).rejects.toThrow();
  });
});

describe("unpackMeshField", () => {
  it("refuses bytes that aren't a packed field", () => {
    expect(() => unpackMeshField(new Uint8Array(8))).toThrow(/cut short/);
    expect(() => unpackMeshField(new Uint8Array(64))).toThrow(/another layout/);
  });
});

describe("the import worker's distanceField request", () => {
  it("builds through the port and transfers the field's buffer", async () => {
    const channel = new MessageChannel();
    serveImportGeneration(channel.port2 as unknown as LodPort);
    const generators = importGeneratorsOver(channel.port1 as unknown as LodPort);
    channel.port1.start();
    channel.port2.start();
    try {
      const field = await generators.distanceField(box(1), SETTING);
      expect(valueAt(field, [0, 0, 0])).toBe(-4);
      expect(field.voxels.buffer).toBe(field.mip.buffer);
      await expect(generators.distanceField({ positions: new Float32Array(9), indices: new Uint32Array([0, 1, 7]) }, SETTING)).rejects.toThrow();
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  });
});

describe("distanceFieldCacheKey", () => {
  it("changes with the mesh and the setting, and only with them", () => {
    const key = distanceFieldCacheKey(box(1), SETTING);
    expect(distanceFieldCacheKey(box(1), { ...SETTING })).toBe(key);
    expect(distanceFieldCacheKey(box(2), SETTING)).not.toBe(key);
    expect(distanceFieldCacheKey(box(1), { ...SETTING, resolution: 64 })).not.toBe(key);
    expect(distanceFieldCacheKey(box(1), { ...SETTING, twoSided: true })).not.toBe(key);
  });

  it("builds once per key through a host's cache", async () => {
    let builds = 0;
    const host: DistanceFieldHost = { generate: (s, setting) => (builds++, buildMeshField(s, setting)), cache: memoryDistanceFieldCache() };
    const a = await cachedMeshField(host, box(1), SETTING);
    const b = await cachedMeshField(host, box(1), SETTING);
    expect(b).toBe(a);
    expect(builds).toBe(1);
  });
});
