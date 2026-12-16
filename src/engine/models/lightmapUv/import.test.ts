// ADR 0690 §2, 0695: the sidecar's `lightmapUVs`, lightmap UVs stored for a lightmapped model and loaded with and without a host,
// LOD levels on top of generated UVs, and `.mycomesh` version 6 (version 5 still read), driven through the sidecar
// parser, `loadMeshes`, `bakeModelFile` and `decodeBakedModel`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../../scene/Assets";
import { decodeBakedModel } from "../bakedModel";
import { defaultImportSettings, formatImportSettings, parseImportSettings } from "../../scene/importSettings";
import { loadMeshes, storeLightmapUvs } from "../../scene/models";
import { bakeModelFile } from "../parse";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { memoryLodCache, setLodHost } from "../lod/cache";
import { generateLods } from "../lod/generate";
import { memoryLightmapUvCache, setLightmapUvHost } from "./cache";
import { isLightmapLayout, lightmapUvsFor } from "./generate";
import { LIGHTMAP_UV_OPTIONS } from "./layout";

describe("the sidecar's lightmapUVs", () => {
  it("defaults to auto, written only when not auto, and reports a bad value", () => {
    expect(defaultImportSettings().lightmapUVs).toBe("auto");
    for (const lightmapUVs of ["auto", "keep", "off"] as const) {
      const raw = { format: "myco.import@1", ...(lightmapUVs !== "auto" ? { lightmapUVs } : {}) };
      const { settings, problems } = parseImportSettings(raw, "crate.glb.meta.json");
      expect(problems).toEqual([]);
      expect(settings.lightmapUVs).toBe(lightmapUVs);
      expect(JSON.parse(formatImportSettings(settings))).toEqual(raw);
    }
    const bad = parseImportSettings({ format: "myco.import@1", lightmapUVs: "generate" }, "c.meta.json");
    expect(bad.settings.lightmapUVs).toBe("auto");
    expect(bad.problems).toEqual(['c.meta.json: "lightmapUVs" should be "auto", "keep" or "off"; using the default.']);
  });
});

/** A box as an OBJ with texture UVs every face fills (the loader de-indexes it): its UVs overlap, and it has no second set. */
function boxObj(): string {
  const lines = ["o Crate"];
  const corners = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
  for (const [x, y, z] of corners) lines.push(`v ${x} ${y} ${z}`);
  lines.push("vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1");
  for (const f of [[1, 2, 3, 4], [6, 5, 8, 7], [5, 1, 4, 8], [2, 6, 7, 3], [4, 3, 7, 8], [5, 6, 2, 1]]) lines.push(`f ${f.map((v, i) => `${v}/${i + 1}`).join(" ")}`);
  return `${lines.join("\n")}\n`;
}

const OBJ_URL = `data:text/plain;base64,${Buffer.from(boxObj()).toString("base64")}`;
/** xatlas inline, storing `<model>.lightmapuv` by serving it (as the editor's project does, ADR 0695). */
const inlineHost = () => ({
  generate: (s: Parameters<typeof lightmapUvsFor>[0]) => lightmapUvsFor(s),
  cache: memoryLightmapUvCache(),
  store: async (path: string, bytes: Uint8Array | null) => void (bytes && Assets.addSource(Assets.fromObject({ [path]: `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}` }))),
});

function use(files: Record<string, unknown>): void {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

const { keepPadding } = LIGHTMAP_UV_OPTIONS;

describe("models with lightmap UVs", () => {
  afterEach(() => {
    setLodHost(null);
    setLightmapUvHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("load as they are where nothing generates them (a game, or a model set to keep or off)", async () => {
    use({ "models/game-crate.obj": OBJ_URL });
    const [plain] = await loadMeshes("asset:models/game-crate.obj");
    expect(plain.data.uvs2 ?? null).toBeNull();
    setLightmapUvHost(inlineHost());
    for (const lightmapUVs of ["keep", "off"]) {
      use({ [`models/${lightmapUVs}-crate.obj`]: OBJ_URL, [`models/${lightmapUVs}-crate.obj.meta.json`]: { format: "myco.import@1", lightmapUVs } });
      const [mesh] = await loadMeshes(`asset:models/${lightmapUVs}-crate.obj`);
      expect(mesh.data.uvs2 ?? null).toBeNull();
      expect(mesh.data.positions.length).toBe(plain.data.positions.length);
    }
  });

  it("get a generated layout through the editor's host, every stream remapped", async () => {
    const generate = vi.fn(inlineHost().generate);
    setLightmapUvHost({ ...inlineHost(), generate });
    use({ "models/editor-crate.obj": OBJ_URL });
    await storeLightmapUvs("models/editor-crate.obj"); // a lightmapped renderer uses it (ADR 0695 as amended)
    const [mesh] = await loadMeshes("asset:models/editor-crate.obj");
    expect(generate).toHaveBeenCalledTimes(1);
    const d = mesh.data;
    expect(d.uvs2).toBeInstanceOf(Float32Array);
    expect(d.uvs2!.length / 2).toBe(d.positions.length / 3);
    expect(d.normals!.length).toBe(d.positions.length);
    expect(d.uvs!.length / 2).toBe(d.positions.length / 3);
    expect(d.indices.length).toBe(36);
    expect(isLightmapLayout(d.uvs2!, d.indices, d.positions, keepPadding)).toBe(true);
    // Storing again with a fresh project hits the cache.
    use({ "models/editor-crate.obj": OBJ_URL });
    await storeLightmapUvs("models/editor-crate.obj");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("generate lightmap UVs before LOD levels, so every level reads LOD0's", async () => {
    setLightmapUvHost(inlineHost());
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    use({ "models/lod-crate.obj": OBJ_URL, "models/lod-crate.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS } });
    await storeLightmapUvs("models/lod-crate.obj");
    const [mesh] = await loadMeshes("asset:models/lod-crate.obj");
    expect(mesh.lods!.levels.length).toBe(4);
    for (const level of mesh.lods!.levels) expect(level.mesh.data.uvs2).toBe(mesh.data.uvs2);
    expect(isLightmapLayout(mesh.data.uvs2!, mesh.data.indices, mesh.data.positions, keepPadding)).toBe(true);
  });

  it("bake into .mycomesh version 8 with what the editor showed, re-baked when the setting changes", async () => {
    use({ "models/baked-crate.obj": OBJ_URL });
    setLightmapUvHost(inlineHost());
    await storeLightmapUvs("models/baked-crate.obj");
    const [loaded] = await loadMeshes("asset:models/baked-crate.obj");
    setLightmapUvHost(null); // the export reads the stored file without the editor's host
    const { bytes } = await bakeModelFile("models/baked-crate.obj");
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true)).toBe(8);
    const [mesh] = decodeBakedModel(bytes.slice().buffer, defaultImportSettings(), (p) => p)!.meshes;
    expect(Array.from(mesh.data.uvs2!)).toEqual(Array.from(loaded.data.uvs2!));
    expect(Array.from(mesh.data.positions)).toEqual(Array.from(loaded.data.positions));
    expect(Array.from(mesh.data.indices)).toEqual(Array.from(loaded.data.indices));
    // Another setting: the caller loads the model file instead.
    expect(decodeBakedModel(bytes.slice().buffer, { ...defaultImportSettings(), lightmapUVs: "off" }, (p) => p)).toBeNull();
    // Off bakes the model as it is.
    use({ "models/off-crate.obj": OBJ_URL, "models/off-crate.obj.meta.json": { format: "myco.import@1", lightmapUVs: "off" } });
    const off = await bakeModelFile("models/off-crate.obj");
    const [offMesh] = decodeBakedModel(off.bytes.slice().buffer, { ...defaultImportSettings(), lightmapUVs: "off" }, (p) => p)!.meshes;
    expect(offMesh.data.uvs2).toBeNull();
  }, 60_000);

  it("load a version 5 file unchanged, whatever the setting", async () => {
    use({ "models/old-crate.obj": OBJ_URL, "models/old-crate.obj.meta.json": { format: "myco.import@1", lightmapUVs: "off" } });
    const { bytes } = await bakeModelFile("models/old-crate.obj");
    const old = bytes.slice();
    new DataView(old.buffer).setUint32(8, 5, true); // a version 5 file has version 8's layout, without the setting
    for (const lightmapUVs of ["auto", "keep", "off"] as const) {
      const [mesh] = decodeBakedModel(old.buffer, { ...defaultImportSettings(), lightmapUVs }, (p) => p)!.meshes;
      expect(mesh.data.uvs2).toBeNull();
      expect(mesh.data.indices.length).toBe(36);
    }
    new DataView(old.buffer).setUint32(8, 4, true);
    expect(() => decodeBakedModel(old.buffer, defaultImportSettings(), (p) => p)).toThrow(/version 4; this engine reads 5, 6, 7 and 8/);
  });
});
