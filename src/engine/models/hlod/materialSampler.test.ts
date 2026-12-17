// ADR 0786 §2.2 step 3: the HLOD bake samples source materials in the import worker from what the editor sent (colours,
// decoded textures), and the worker's `hlod` request routes `approximate` layers to the bake. Tiny synthetic inputs only.
import { describe, expect, it } from "vitest";
import { srgbToLinear } from "../../core/colorSpace";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "../lod/workerGenerator";
import type { HlodMaterialSample } from "./bake";
import { materialTableSampler, type HlodMaterialData, type HlodTexture } from "./materialSampler";
import type { HlodBuildRequest, HlodSourceMesh } from "./types";

const sample = (): HlodMaterialSample => ({ r: 0, g: 0, b: 0, a: 0, roughness: 0, metallic: 0, occlusion: 0, er: 0, eg: 0, eb: 0 });
/** A 2 × 1 image: `left` then `right` (RGBA bytes). */
const twoTexels = (left: number[], right: number[]): HlodTexture => ({ width: 2, height: 1, data: Uint8Array.from([...left, ...right]) });
const plain: HlodMaterialData = { color: [1, 1, 1, 1], roughness: 1, metalness: 1, emissive: [0, 0, 0] };

describe("the HLOD bake's material sampler", () => {
  it("multiplies the colour factor by the albedo texture, decoded from sRGB, bilinear and repeating", () => {
    const s = materialTableSampler({ m: { ...plain, color: [0.5, 1, 1, 0.5], albedo: twoTexels([255, 128, 0, 255], [0, 0, 255, 0]) } });
    const out = sample();
    s.sample("m", 0.25, 0.5, out); // the left texel's centre
    expect(out.r).toBeCloseTo(0.5);
    expect(out.g).toBeCloseTo(srgbToLinear(128 / 255));
    expect([out.b, out.a]).toEqual([0, 0.5]);
    s.sample("m", 1.25, 0.5, out); // repeats
    expect(out.r).toBeCloseTo(0.5);
    s.sample("m", 0.5, 0.5, out); // between the two: half each
    expect(out.r).toBeCloseTo(0.25);
    expect(out.b).toBeCloseTo(0.5);
    expect(out.a).toBeCloseTo(0.25);
  });

  it("tiles the UV, and reads roughness, metalness, occlusion and emission as the lit shader does", () => {
    const s = materialTableSampler({
      m: {
        color: [1, 1, 1, 1],
        roughness: 0.8,
        metalness: 0.5,
        emissive: [4, 2, 0],
        occlusionStrength: 0.5,
        tiling: [2, 1],
        metalRough: twoTexels([0, 255, 255, 255], [0, 0, 0, 255]),
        occlusion: twoTexels([0, 0, 0, 255], [255, 0, 0, 255]),
        emission: twoTexels([255, 255, 255, 255], [0, 0, 0, 255]),
      },
    });
    const out = sample();
    s.sample("m", 0.125, 0.5, out); // × 2: the left texel
    expect([out.roughness, out.metallic, out.occlusion]).toEqual([0.8, 0.5, 0.5]);
    expect([out.er, out.eg, out.eb]).toEqual([4, 2, 0]);
    s.sample("m", 0.375, 0.5, out); // × 2: the right texel
    expect([out.roughness, out.metallic, out.occlusion, out.er]).toEqual([0, 0, 1, 0]);
  });

  it("samples a material it wasn't given as mid grey, rough and dull", () => {
    const out = sample();
    materialTableSampler({}).sample("asset:missing.material.json", 0, 0, out);
    expect(out).toEqual({ r: 0.5, g: 0.5, b: 0.5, a: 1, roughness: 1, metallic: 0, occlusion: 1, er: 0, eg: 0, eb: 0 });
  });
});

/** A 2 m box on the ground (6 quads of two triangles), its top in material "top" and its sides in "side". */
function box(): HlodSourceMesh {
  const p: number[] = [], n: number[] = [], uv: number[] = [], idx: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [[0, 2, 0], [0, 0, 1], [1, 0, 0]],
    [[1, 1, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 1, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 1, -1], [0, 1, 0], [1, 0, 0]],
    [[0, 0, 0], [1, 0, 0], [0, 0, 1]],
  ];
  for (const [c, u, v] of faces) {
    const base = p.length / 3;
    const out = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    for (const [s, t] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) {
      p.push(...[0, 1, 2].map((k) => c[k]! + u[k]! * s! + v[k]! * t!));
      n.push(...out);
      uv.push((s! + 1) / 2, (t! + 1) / 2);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    streams: { positions: Float32Array.from(p), normals: Float32Array.from(n), uvs: Float32Array.from(uv), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
    indices: Uint32Array.from(idx),
    groups: [{ start: 0, count: 6, materialIndex: 0 }, { start: 6, count: 30, materialIndex: 1 }],
    materials: ["top", "side"],
    matrix: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  };
}

describe("the import worker's hlod request (ADR 0786 §2.2)", () => {
  it("bakes an approximate layer with the materials sent, and builds a merged one without atlases", async () => {
    const channel = new MessageChannel();
    serveImportGeneration(channel.port2 as unknown as LodPort);
    const generators = importGeneratorsOver(channel.port1 as unknown as LodPort);
    channel.port1.start();
    channel.port2.start();
    try {
      const request: HlodBuildRequest = { layer: { name: "mid", builder: "approximate", cells: 4, loadRange: 3072, texel: 0.25 }, cell: "0,0,0", origin: [0, 0, 0], meshes: [box()] };
      const red: HlodMaterialData = { ...plain, color: [1, 0, 0, 1], emissive: [2, 0, 0] };
      const { proxy, atlases } = await generators.hlod(request, { top: red, side: { ...plain, color: [0, 1, 0, 1] } });
      expect(proxy.meshes).toHaveLength(1);
      expect(atlases).not.toBeNull();
      let red255 = 0, green255 = 0;
      for (let i = 0; i < atlases!.albedo.length; i += 4) {
        if (atlases!.albedo[i] === 255 && atlases!.albedo[i + 1] === 0) red255++;
        if (atlases!.albedo[i] === 0 && atlases!.albedo[i + 1] === 255) green255++;
      }
      expect(red255).toBeGreaterThan(0);
      expect(green255).toBeGreaterThan(0);
      expect(atlases!.emissiveScale).toBe(2);
      const merged = await generators.hlod({ ...request, layer: { name: "near", builder: "merged", cells: 1, loadRange: 1024, error: 0.05 } });
      expect(merged.atlases).toBeNull();
      expect(merged.proxy.meshes.map((m) => m.material).sort()).toEqual(["side", "top"]);
    } finally {
      channel.port1.close();
    }
  });
});
