// ADR 0786 §2.2, T20: the `approximate` builder's geometry, rays and bake on tiny synthetic cells (no real scenes:
// those run on a desktop, see the build log).
import { describe, expect, it } from "vitest";
import type { VertexStreams } from "../lod/streams";
import { approximateAtlasSize, buildApproximateGeometry, cullHidden } from "./approximate";
import { bakeApproximateAtlases, bakeApproximateProxy, flatMaterialSampler, hlodBakeSource } from "./bake";
import { TriangleRays, type RayHit } from "./rays";
import type { HlodBuildRequest, HlodSourceMesh } from "./types";

type V3 = [number, number, number];
/** A quad with outward normal `n`, in the engine's winding (a front face's right-hand normal points inward). */
function quad(c: V3, u: V3, v: V3): { p: number[]; i: number[] } {
  const at = (s: number, t: number) => [0, 1, 2].map((k) => c[k]! + u[k]! * s + v[k]! * t);
  // u × v is the outward normal; the engine wants (b - a) × (c - a) inward, so go v-then-u.
  return { p: [...at(-1, -1), ...at(-1, 1), ...at(1, 1), ...at(1, -1)], i: [0, 1, 2, 0, 2, 3] };
}
function mesh(quads: { p: number[]; i: number[] }[], materials: string[], groups = true): HlodSourceMesh {
  const p: number[] = [], i: number[] = [], n: number[] = [], uv: number[] = [];
  quads.forEach((q) => {
    const base = p.length / 3;
    p.push(...q.p);
    i.push(...q.i.map((x) => x + base));
    const a = q.p.slice(0, 3), b = q.p.slice(3, 6), c = q.p.slice(6, 9);
    const e1 = [0, 1, 2].map((k) => b[k]! - a[k]!), e2 = [0, 1, 2].map((k) => c[k]! - a[k]!);
    const out = [e2[1]! * e1[2]! - e2[2]! * e1[1]!, e2[2]! * e1[0]! - e2[0]! * e1[2]!, e2[0]! * e1[1]! - e2[1]! * e1[0]!];
    const l = Math.hypot(...out);
    for (let k = 0; k < 4; k++) n.push(...out.map((x) => x / l)), uv.push(k >> 1, k === 1 || k === 2 ? 1 : 0);
  });
  const streams: VertexStreams = { positions: Float32Array.from(p), normals: Float32Array.from(n), uvs: Float32Array.from(uv), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
  return {
    streams,
    indices: Uint32Array.from(i),
    groups: groups ? quads.map((_, k) => ({ start: k * 6, count: 6, materialIndex: k === 0 ? 0 : 1 })) : [],
    materials,
    matrix: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  };
}
/** A 2 m box on the ground at the origin: top first, then four sides, then the bottom. */
const box = (h = 1, c: V3 = [0, 1, 0]) => [
  quad([c[0], c[1] + h, c[2]], [0, 0, h], [h, 0, 0]),
  quad([c[0] + h, c[1], c[2]], [0, h, 0], [0, 0, h]),
  quad([c[0] - h, c[1], c[2]], [0, 0, h], [0, h, 0]),
  quad([c[0], c[1], c[2] + h], [h, 0, 0], [0, h, 0]),
  quad([c[0], c[1], c[2] - h], [0, h, 0], [h, 0, 0]),
  quad([c[0], c[1] - h, c[2]], [h, 0, 0], [0, 0, h]),
];
const request = (meshes: HlodSourceMesh[], texel = 0.25): HlodBuildRequest => ({ layer: { name: "mid", builder: "approximate", cells: 4, loadRange: 3072, texel }, cell: "1,0,0", origin: [512, 0, 0], meshes });

describe("HLOD rays", () => {
  it("finds the nearest hit with its triangle and barycentrics, both faces, within the range", () => {
    const m = mesh([quad([0, 0, 0], [0, 0, 1], [1, 0, 0]), quad([0, 2, 0], [0, 0, 1], [1, 0, 0])], [""], false);
    const rays = new TriangleRays(m.streams.positions, m.indices);
    const hit: RayHit = { t: 0, triangle: -1, u: 0, v: 0 };
    expect(rays.cast(0.25, 5, 0.5, 0, -1, 0, 0, 10, hit)).toBe(true);
    expect(hit.t).toBeCloseTo(3);
    expect(hit.triangle).toBeGreaterThanOrEqual(2);
    expect(rays.cast(0.25, -5, 0.5, 0, 1, 0, 0, 10, hit)).toBe(true);
    expect(hit.t).toBeCloseTo(5);
    expect(rays.cast(0.25, 5, 0.5, 0, -1, 0, 0, 2.5, hit)).toBe(false);
    expect(rays.cast(3, 5, 0, 0, -1, 0, 0, 10, hit)).toBe(false);
  });
});

describe("the approximate builder", () => {
  it("culls faces facing down and faces nothing reaches from above or the sides", () => {
    // A box, and a small box shut inside it.
    const m = mesh([...box(), ...box(0.2)], [""], false);
    const kept = cullHidden(m.streams.positions, m.indices);
    // The outer box's top and four sides (10 triangles); its bottom faces down; the inner box is hidden.
    expect(kept.length / 3).toBe(10);
    expect(Math.max(...kept)).toBeLessThan(24);
  });

  it("sizes the atlas by area at the texel, within the layer's limit", () => {
    expect(approximateAtlasSize(1, 0.5)).toBe(64);
    expect(approximateAtlasSize(100 * 100, 0.5)).toBe(256);
    expect(approximateAtlasSize(1e9, 0.5)).toBe(2048);
    expect(approximateAtlasSize(1e9, 2)).toBe(1024);
  });

  it("merges every surface into one simplified, culled, unwrapped mesh", async () => {
    const g = await buildApproximateGeometry(request([mesh(box(), ["asset:red.mat", "asset:green.mat"])]));
    expect(g.sourceTriangles).toBe(12);
    expect(g.simplifiedTriangles).toBe(12);
    expect(g.culledTriangles).toBe(2);
    expect(g.indices.length / 3).toBe(10);
    expect(g.atlasWidth).toBe(64);
    const uv = g.streams.uvs!;
    for (let i = 0; i < uv.length; i++) expect(uv[i]).toBeGreaterThanOrEqual(0), expect(uv[i]).toBeLessThanOrEqual(1);
    await expect(buildApproximateGeometry({ ...request([]), layer: { name: "near", builder: "merged", cells: 1, loadRange: 1 } })).rejects.toThrow(/not approximate/);
  });
});

describe("the approximate bake", () => {
  const colors = new Map<string, readonly [number, number, number, number]>([["asset:red.mat", [1, 0, 0, 1]], ["asset:green.mat", [0, 1, 0, 1]]]);

  it("bakes each texel from the source it stands for: colour, normal, ORM and scaled emissive, dilated", () => {
    // The proxy is the box's top as one quad with UVs over the whole atlas; the source is the box.
    const top = mesh([quad([0, 2, 0], [0, 0, 1], [1, 0, 0])], [""], false);
    const source = hlodBakeSource([mesh(box(), ["asset:red.mat", "asset:green.mat"])]);
    expect(source.materials).toEqual(["asset:red.mat", "asset:green.mat"]);
    expect(Array.from(source.triangleMaterial)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const sampler = flatMaterialSampler(colors, new Map([["asset:red.mat", [4, 2, 0] as const]]));
    const a = bakeApproximateAtlases({ streams: top.streams, indices: top.indices }, source, sampler, { width: 8, height: 8, rayLength: 0.5 });
    expect(a.texels).toBe(64);
    expect(a.hits).toBe(64);
    expect(Array.from(a.albedo.subarray(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(a.normal.subarray(0, 4))).toEqual([128, 255, 128, 255]);
    expect(Array.from(a.orm.subarray(0, 4))).toEqual([255, 255, 0, 255]);
    expect(a.emissiveScale).toBe(4);
    expect(Array.from(a.emissive.subarray(0, 4))).toEqual([255, 188, 0, 255]); // 2 ÷ 4 = 0.5 linear, 188 in sRGB
  });

  it("leaves texels no ray hits uncovered, with their neighbours' colour", () => {
    // A proxy quad twice the box's width: its outer ring of texels misses the box.
    const wide = mesh([quad([0, 2, 0], [0, 0, 2], [2, 0, 0])], [""], false);
    const a = bakeApproximateAtlases({ streams: wide.streams, indices: wide.indices }, hlodBakeSource([mesh(box(), ["asset:red.mat", "asset:green.mat"])]), flatMaterialSampler(colors), { width: 8, height: 8, rayLength: 0.5 });
    expect(a.hits).toBe(16);
    expect(a.albedo[3]).toBe(0);
    expect(Array.from(a.albedo.subarray(0, 3))).toEqual([255, 0, 0]);
  });

  it("makes a proxy of one mesh with its atlases", async () => {
    const { proxy, atlases } = await bakeApproximateProxy(request([mesh(box(), ["asset:red.mat", "asset:green.mat"])]), flatMaterialSampler(colors), "hlod/1,0,0.material.json");
    expect(proxy.meshes.length).toBe(1);
    expect(proxy.meshes[0]!.material).toBe("hlod/1,0,0.material.json");
    expect(proxy.triangles).toBe(10);
    expect(proxy.bounds).toEqual([-1, 0, -1, 1, 2, 1]);
    expect(atlases.width).toBe(64);
    expect(atlases.hits).toBe(atlases.texels);
    // Red texels (the top) and green ones (the sides) both appear.
    let red = 0, green = 0;
    for (let i = 0; i < atlases.albedo.length; i += 4) if (atlases.albedo[i + 3]) atlases.albedo[i] ? red++ : atlases.albedo[i + 1] && green++;
    expect(red).toBeGreaterThan(0);
    expect(green).toBeGreaterThan(red);
  });
});
