// ADR 0786 §2.2 step 3: the editor's side of the HLOD bake's material sampler: built-in materials with their textures
// decoded, shader graphs by their GI colour (0784's `materialColors`), unlit ones emitting their colour, a model's own
// surfaces, and the default decoder (PNGs anywhere, shrunk for the request). Tiny synthetic inputs only.
import { afterEach, describe, expect, it } from "vitest";
import { encodePng } from "../../engine/core/png";
import { srgbToLinear } from "../../engine/core/colorSpace";
import { Assets } from "../../engine/scene/Assets";
import type { ModelMesh, SurfaceInfo } from "../../engine/scene/models";
import type { HlodTexture } from "../../engine/models/hlod/materialSampler";
import { decodeHlodImage, HLOD_TEXTURE_MAX, hlodMaterialTable, modelSurfaceRef, type HlodImageSource } from "./hlodMaterials";

const tex = (r: number): HlodTexture => ({ width: 1, height: 1, data: Uint8Array.from([r, 0, 0, 255]) });
const decoded: HlodImageSource[] = [];
const decoder = async (s: HlodImageSource): Promise<HlodTexture | null> => {
  decoded.push(s);
  return s.path === "textures/broken.png" ? null : tex(s.path ? s.path.length : 7);
};

afterEach(() => {
  Assets.clearSources();
  decoded.length = 0;
});

describe("the HLOD bake's material table (editor)", () => {
  it("reads a built-in material's colours as GI does, and decodes its textures once each", async () => {
    Assets.addSource(
      Assets.fromObject({
        "materials/brick.material.json": { format: "myco.material@1", color: "#ff8000", roughness: 0.4, metalness: 0.2, emission: "#ffffff", emissionIntensity: 3, tiling: [2, 3], texture: "asset:textures/brick.png", metalRoughMap: "asset:textures/brick_mr.png", occlusionMap: "asset:textures/broken.png", occlusionStrength: 0.5 },
        "materials/brick2.material.json": { format: "myco.material@1", texture: "asset:textures/brick.png" },
      }),
    );
    const table = await hlodMaterialTable(["materials/brick.material.json", "materials/brick2.material.json", "materials/missing.material.json"], decoder);
    const m = table["materials/brick.material.json"]!;
    expect(m.color[0]).toBeCloseTo(1);
    expect(m.color[1]).toBeCloseTo(srgbToLinear(128 / 255));
    expect([m.roughness, m.metalness, m.occlusionStrength, m.tiling]).toEqual([0.4, 0.2, 0.5, [2, 3]]);
    expect(m.emissive).toEqual([3, 3, 3]);
    expect(m.albedo).toEqual(tex("textures/brick.png".length));
    expect(m.metalRough).toEqual(tex("textures/brick_mr.png".length));
    expect(m.occlusion).toBeNull(); // couldn't be decoded: the constant colour stands
    expect(table["materials/missing.material.json"]).toBeUndefined();
    expect(decoded.map((d) => d.path).sort()).toEqual(["textures/brick.png", "textures/brick_mr.png", "textures/broken.png"]);
  });

  it("gives a shader graph its GI colour only, and an unlit material its colour as emission", async () => {
    Assets.addSource(
      Assets.fromObject({
        "materials/neon.material.json": { format: "myco.material@1", shader: "asset:shaders/neon.shadergraph.json", color: "#00ff00", emission: "#ff0000", emissionIntensity: 2, texture: "asset:textures/x.png" },
        "materials/sign.material.json": { format: "myco.material@1", shader: "unlit", color: "#0000ff" },
      }),
    );
    const table = await hlodMaterialTable(["materials/neon.material.json", "materials/sign.material.json"], decoder);
    expect(table["materials/neon.material.json"]).toEqual({ color: [0, 1, 0, 1], roughness: 1, metalness: 0, emissive: [2, 0, 0] });
    const sign = table["materials/sign.material.json"]!;
    expect([sign.color, sign.emissive]).toEqual([[0, 0, 0, 1], [0, 0, 1]]);
    expect(decoded).toEqual([]);
  });

  it("reads a model's own surface, linear as the model gives it, with its embedded textures", async () => {
    const bytes = Uint8Array.from([1, 2, 3]);
    const surface: SurfaceInfo = { name: "Paint", color: [0.2, 0.3, 0.4], opacity: 0.5, transparent: true, metalness: 0.9, roughness: 0.1, doubleSided: false, map: { image: null, src: null, bytes }, emissive: [1, 0, 0] };
    const mesh = { name: "Body", data: { positions: new Float32Array(9), normals: null, uvs: null, indices: Uint32Array.from([0, 1, 2]), groups: [] }, surfaces: [surface] } as ModelMesh;
    const ref = modelSurfaceRef("asset:models/car.glb#Body", 0, 0);
    const table = await hlodMaterialTable([ref, modelSurfaceRef("asset:models/car.glb#Body", 0, 5)], decoder, async () => [mesh]);
    expect(table[ref]).toMatchObject({ color: [0.2, 0.3, 0.4, 0.5], roughness: 0.1, metalness: 0.9, emissive: [1, 0, 0], albedo: tex(7) });
    expect(Object.keys(table)).toEqual([ref]);
    expect(decoded[0]!.bytes).toBe(bytes);
  });

  it("decodes PNGs of any kind to RGBA8, shrunk to at most HLOD_TEXTURE_MAX a side", async () => {
    const grey = await encodePng({ width: 2, height: 1, channels: 1, depth: 8, data: Uint8Array.from([10, 200]) });
    expect(await decodeHlodImage({ bytes: grey })).toEqual({ width: 2, height: 1, data: Uint8Array.from([10, 10, 10, 255, 200, 200, 200, 255]) });
    const wide = HLOD_TEXTURE_MAX * 2 + 2;
    const rgba = new Uint8Array(wide * 2 * 4).fill(100);
    const big = await decodeHlodImage({ bytes: await encodePng({ width: wide, height: 2, channels: 4, depth: 8, data: rgba }) });
    expect([big!.width, big!.height]).toEqual([(wide >> 2), 1]);
    expect(big!.data[0]).toBe(100);
    expect(await decodeHlodImage({ bytes: Uint8Array.from([1, 2, 3, 4]) })).toBeNull(); // not a PNG, and no browser decoder here
  });
});
