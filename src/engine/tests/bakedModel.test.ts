// ADR 0090: models baked for game builds load without a model loader, as the same meshes.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../index";
import { BAKED_SUFFIX, decodeBakedModel } from "../models/bakedModel";
import { defaultImportSettings } from "../scene/importSettings";
import { loadMeshes } from "../scene/models";
import { bakeModelFile } from "../models";
import { memoryLightmapUvCache, setLightmapUvHost } from "../models/lightmapUv/cache";
import { lightmapUvsFor } from "../models/lightmapUv/generate";

const sample = (p: string) => readFileSync(new URL(`../../../samples/playground3d/${p}`, import.meta.url));
const dataUrl = (bytes: Uint8Array | Buffer) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

function use(files: Record<string, unknown>) {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

const OBJ = "mtllib quad.mtl\no Quad\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl Painted\nf 1/1 2/2 3/3 4/4\n";
const MTL = "newmtl Painted\nKd 1 0.5 0\nmap_Kd textures/paint.png\n";

describe("baked models (ADR 0090)", () => {
  afterEach(() => {
    setLightmapUvHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("round-trips a glTF's meshes, node paths, groups and surfaces", async () => {
    use({ "models/lamp.glb": dataUrl(sample("models/lamp.glb")) });
    const { bytes, dropped } = await bakeModelFile("models/lamp.glb");
    expect(dropped).toEqual([]);
    expect(() => decodeBakedModel(new ArrayBuffer(32), defaultImportSettings(), (p) => p)).toThrow(/not a baked model/);
    // Loaded as the editor loads it: no lightmap UVs are generated for a model that isn't lightmapped (no stored file,
    // ADR 0695 as amended), in the editor or the bake.
    setLightmapUvHost({ generate: (s) => lightmapUvsFor(s), cache: memoryLightmapUvCache() });
    const original = await loadMeshes("asset:models/lamp.glb");
    const baked = decodeBakedModel(bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => p)!;
    expect(baked.meshes.map((m) => m.name)).toEqual(original.map((m) => m.name));
    for (const [i, m] of baked.meshes.entries()) {
      const o = original[i];
      expect(m.path).toEqual(o.path);
      expect(Array.from(m.data.positions)).toEqual(Array.from(o.data.positions));
      expect(Array.from(m.data.indices)).toEqual(Array.from(o.data.indices));
      expect(m.data.groups).toEqual(o.data.groups);
      expect(m.data.uvs2 ? Array.from(m.data.uvs2) : null).toEqual(o.data.uvs2 ? Array.from(o.data.uvs2) : null);
      expect(m.surfaces.map((s) => s.name)).toEqual(o.surfaces.map((s) => s.name));
      expect(m.geometry).toBeUndefined(); // no three.js geometry: a baked game never loads three.js
    }
    expect(baked.meshes[2].surfaces[0].emissive).toEqual(original[2].surfaces[0].emissive);
    // The shared Metal material stays one surface (one slot, ADR 0089).
    expect(baked.meshes[0].surfaces[1]).toBe(baked.meshes[1].surfaces[0]);
  });

  it("keeps project textures by path, even headless", async () => {
    use({ "models/quad.obj": dataUrl(Buffer.from(OBJ)), "models/quad.mtl": dataUrl(Buffer.from(MTL)), "models/textures/paint.png": `data:image/png;base64,${PNG}` });
    const { bytes, dropped } = await bakeModelFile("models/quad.obj");
    expect(dropped).toEqual([]);
    const baked = decodeBakedModel(bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => `url:${p}`)!;
    expect(baked.meshes[0].surfaces[0].map).toMatchObject({ path: "models/textures/paint.png", src: "url:models/textures/paint.png" });
  });

  it("keeps the mean of each colour image it stores when the bake is given one, and names the colour images kept by path (ADR 0821 gap 15)", async () => {
    // One triangle whose material takes its colour from an image inside the file, its normals from another, and its
    // emission from a project file.
    const bin = new Uint8Array(36 + 24 + 8);
    bin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), 0);
    bin.set(new Uint8Array(new Float32Array([0, 0, 1, 0, 0, 1]).buffer), 36);
    bin.set(new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), 60);
    const NORMALS = Buffer.from([9, 8, 7, 6]).toString("base64");
    const gltf = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Tri", mesh: 0 }],
      meshes: [{ name: "Tri", primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      materials: [{ name: "Painted", pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 1 }, emissiveTexture: { index: 2 }, emissiveFactor: [1, 1, 1] }],
      textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
      images: [{ uri: `data:image/png;base64,${PNG}` }, { uri: `data:image/png;base64,${NORMALS}` }, { uri: "textures/glow.png" }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
        { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }, { buffer: 0, byteOffset: 60, byteLength: 6 }],
      buffers: [{ uri: dataUrl(bin), byteLength: bin.length }],
    };
    use({ "models/tri.gltf": dataUrl(Buffer.from(JSON.stringify(gltf))), "models/textures/glow.png": `data:image/png;base64,${PNG}` });
    const asked: string[] = [];
    const baked = await bakeModelFile("models/tri.gltf", async (image) => {
      asked.push(Buffer.from(image).toString("base64"));
      return Float32Array.of(0.25, 0.5, 0.75, 1);
    });
    expect(asked).toEqual([PNG]); // the stored colour image, once; not the normal map, not the project file
    expect(baked.colourTextures).toEqual(["models/textures/glow.png"]);
    const surface = decodeBakedModel(baked.bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => `url:${p}`)!.meshes[0].surfaces[0];
    expect(Array.from(surface.map!.mean!)).toEqual([0.25, 0.5, 0.75, 1]);
    expect(Buffer.from(surface.map!.bytes!).toString("base64")).toBe(PNG);
    expect(surface.normalMap!.bytes).toBeDefined();
    expect(surface.normalMap!.mean).toBeUndefined();
    expect(surface.emissiveMap).toMatchObject({ path: "models/textures/glow.png" });
    expect(surface.emissiveMap!.mean).toBeUndefined();
    // Without a mean (or one that fails), the file is as before: the game works the image's mean out itself.
    for (const mean of [undefined, async () => null, async () => Promise.reject(new Error("can't decode"))]) {
      const plain = await bakeModelFile("models/tri.gltf", mean);
      expect(decodeBakedModel(plain.bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => p)!.meshes[0].surfaces[0].map!.mean).toBeUndefined();
    }
  });

  it("is what loading uses when it's beside the model, unless it was baked with other import settings", async () => {
    use({ "models/lamp.glb": dataUrl(sample("models/lamp.glb")) });
    const { bytes } = await bakeModelFile("models/lamp.glb");
    // The baked file alone (the model file is garbage): loading must not touch the loader.
    use({ "models/lamp.glb": dataUrl(Buffer.from("not a model")), [`models/lamp.glb${BAKED_SUFFIX}`]: dataUrl(bytes) });
    expect((await loadMeshes("asset:models/lamp.glb")).map((m) => m.name)).toEqual(["Base", "Pole", "Bulb", "Shade"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/lamp.glb": dataUrl(sample("models/lamp.glb")), [`models/lamp.glb${BAKED_SUFFIX}`]: dataUrl(bytes), "models/lamp.glb.meta.json": { format: "myco.import@1", scale: 2 } });
    const [base] = await loadMeshes("asset:models/lamp.glb#Base#model");
    expect(Math.max(...Array.from(base.data.positions).filter((_, i) => i % 3 === 1))).toBeCloseTo(0.6); // 0.3 × 2: loaded from the .glb with the new scale
    expect(warn.mock.calls.flat().join("\n")).toMatch(/baked with other import settings/);
  });
});
