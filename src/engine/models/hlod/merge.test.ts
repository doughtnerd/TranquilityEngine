import { describe, expect, it } from "vitest";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "../lod/workerGenerator";
import { buildMergedProxy } from "./merge";
import type { HlodBuildRequest, HlodLayer, HlodSourceMesh } from "./types";

const layer: HlodLayer = { name: "near", builder: "merged", cells: 2, loadRange: 1024, error: 0.05 };

/** A flat `n × n` grid of quads on y = 0, 1 m across, normals up, UVs across it. */
function plane(n: number, materials: string[] = ["mat/ground"]): Omit<HlodSourceMesh, "matrix"> {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x / n, 0, z / n); normals.push(0, 1, 0); uvs.push(x / n, z / n); }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1;
    indices.push(a, c, b, b, c, d);
  }
  return {
    streams: { positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
    indices: new Uint32Array(indices), groups: [], materials,
  };
}

const translate = (x: number, y: number, z: number, sx = 1) => new Float64Array([sx, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const request = (meshes: HlodSourceMesh[], l: HlodLayer = layer): HlodBuildRequest => ({ layer: l, cell: "0,0,0", origin: [1000, 0, 2000], meshes });

/** A triangle's face normal (counter-clockwise front). */
function faceNormal(p: Float32Array, i: Uint32Array, t: number): number[] {
  const v = (k: number) => [p[i[t * 3 + k] * 3], p[i[t * 3 + k] * 3 + 1], p[i[t * 3 + k] * 3 + 2]];
  const [a, b, c] = [v(0), v(1), v(2)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

describe("HLOD merged builder", () => {
  it("merges surfaces by material in cell space, one mesh a material", async () => {
    const twoSlots = { ...plane(1, ["mat/ground", "mat/roof"]), groups: [{ start: 0, count: 3, materialIndex: 0 }, { start: 3, count: 3, materialIndex: 1 }] };
    const proxy = await buildMergedProxy(request([
      { ...plane(1), matrix: translate(10, 0, 0) },
      { ...twoSlots, matrix: translate(20, 5, 0) },
    ], { ...layer, error: 0 }));
    expect(proxy.meshes.map((m) => m.material)).toEqual(["mat/ground", "mat/roof"]);
    expect(proxy.meshes.map((m) => m.indices.length / 3)).toEqual([3, 1]);
    expect(proxy.sourceTriangles).toBe(4);
    expect(proxy.triangles).toBe(4);
    expect(proxy.bounds).toEqual([10, 0, 0, 21, 5, 1]);
    expect(proxy.origin).toEqual([1000, 0, 2000]);
    expect(proxy.layer).toBe("near");
  });

  it("simplifies to the layer's error in metres", async () => {
    const proxy = await buildMergedProxy(request([{ ...plane(16), matrix: translate(0, 0, 0) }]));
    expect(proxy.sourceTriangles).toBe(512);
    expect(proxy.triangles).toBeLessThan(50);
    expect(proxy.triangles).toBeGreaterThan(0);
    const p = proxy.meshes[0].streams.positions;
    for (let i = 1; i < p.length; i += 3) expect(p[i]).toBeCloseTo(0, 6);
    // Only used vertices are kept.
    expect(p.length / 3).toBeLessThanOrEqual(proxy.triangles * 3);
  });

  it("transforms normals and keeps faces front-facing under a mirror", async () => {
    // A 90° rotation about z: up normals turn to -x. And a mirror in x.
    const rotate = new Float64Array([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const rotated = await buildMergedProxy(request([{ ...plane(1), matrix: rotate }], { ...layer, error: 0 }));
    const n = rotated.meshes[0].streams.normals!;
    expect([n[0], n[1], n[2]].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-1, 0, 0]);

    const original = await buildMergedProxy(request([{ ...plane(1), matrix: translate(0, 0, 0) }], { ...layer, error: 0 }));
    const mirrored = await buildMergedProxy(request([{ ...plane(1), matrix: translate(0, 0, 0, -1) }], { ...layer, error: 0 }));
    for (const proxy of [original, mirrored]) {
      const m = proxy.meshes[0];
      const f = faceNormal(m.streams.positions, m.indices, 0);
      expect(f[1] * m.streams.normals![m.indices[0] * 3 + 1]).toBeGreaterThan(0);
    }
  });

  it("refuses a layer of another builder", async () => {
    await expect(buildMergedProxy(request([], { ...layer, builder: "impostor" }))).rejects.toThrow(/not merged/);
  });

  it("builds through the import worker's protocol", async () => {
    const channel = new MessageChannel();
    serveImportGeneration(channel.port2 as unknown as LodPort);
    const generators = importGeneratorsOver(channel.port1 as unknown as LodPort);
    channel.port1.start();
    channel.port2.start();
    try {
      const { proxy, atlases } = await generators.hlod(request([{ ...plane(4), matrix: translate(1, 2, 3) }]));
      expect(atlases).toBeNull();
      expect(proxy.sourceTriangles).toBe(32);
      expect(proxy.meshes[0].indices).toBeInstanceOf(Uint32Array);
      expect(proxy.bounds[0]).toBeCloseTo(1, 5);
    } finally {
      channel.port1.close();
    }
  });
});
