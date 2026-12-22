// ADR 0784 §1: each static mesh's distance field, built at import, stored beside the model as `<model>.sdf`, baked into
// `.mycomesh` by the export, and read by a game from either.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../index";
import { decodeBakedModel } from "../models/bakedModel";
import { defaultImportSettings } from "../scene/importSettings";
import { loadMeshes, type ModelMesh, type SurfaceInfo } from "../scene/models";
import { bakeModelFile } from "../models";
import { memoryDistanceFieldCache, setDistanceFieldHost } from "../models/distanceField/cache";
import { buildMeshField } from "../models/distanceField/build";
import { fieldIneligibility, fieldSourceOf } from "../models/distanceField/meshFields";
import { DISTANCE_FIELD_SUFFIX } from "../scene/distanceField/types";
import { DEFAULT_LOD_SETTINGS } from "../scene/lod/types";
import { memoryLodCache, setLodHost } from "../models/lod/cache";
import { generateLods } from "../models/lod/generate";

const dataUrl = (bytes: Uint8Array | Buffer) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
const CUBE = "o Cube\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\nf 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 4 8 7 3\nf 1 5 8 4\nf 2 3 7 6\n";
const PATH = "models/cube.obj";

function use(files: Record<string, unknown>) {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

/** The field's byte at voxel (x, y, z) of level 0. */
const at = (mesh: ModelMesh, x: number, y: number, z: number): number => {
  const f = mesh.distanceField!.field;
  return f.voxels[x + f.dims[0] * (y + f.dims[1] * z)];
};

describe("mesh distance fields at import (ADR 0784 §1)", () => {
  afterEach(() => {
    setDistanceFieldHost(null);
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("the export bakes each mesh's field into the baked model, which is refused under another setting", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ [PATH]: dataUrl(Buffer.from(CUBE)) });
    // The editor's host (installed since BUILD_MESH_FIELDS is on, D47).
    setDistanceFieldHost({ generate: buildMeshField, cache: memoryDistanceFieldCache() });
    const { bytes, carriesFields } = await bakeModelFile(PATH);
    // Every mesh's field is in the baked file: the game never reads the model's `.sdf`, so the export leaves it out.
    expect(carriesFields).toBe(true);
    const baked = decodeBakedModel(bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => p)!;
    const [cube] = baked.meshes;
    const f = cube.distanceField!.field;
    expect(f.dims[0]).toBe(24); // 1 m at the 5 cm least voxel, padding included (not 64)
    expect(f.voxels.length).toBe(f.dims[0] * f.dims[1] * f.dims[2]);
    expect(f.mip.length).toBe(f.mipDims[0] * f.mipDims[1] * f.mipDims[2]);
    // Outside at the box's corner, inside at its middle: the right way out.
    expect(at(cube, 0, 0, 0)).toBeGreaterThan(128);
    expect(at(cube, f.dims[0] >> 1, f.dims[1] >> 1, f.dims[2] >> 1)).toBe(0);
    // The same field the builder makes from the baked mesh's own triangles.
    const again = await buildMeshField(fieldSourceOf(cube), { resolution: 64, twoSided: false });
    expect(Array.from(f.voxels)).toEqual(Array.from(again.voxels));
    expect(decodeBakedModel(bytes.buffer as ArrayBuffer, { ...defaultImportSettings(), distanceField: { resolution: 32, twoSided: false } }, (p) => p)).toBeNull();
    expect(decodeBakedModel(bytes.buffer as ArrayBuffer, { ...defaultImportSettings(), distanceField: "off" }, (p) => p)).toBeNull();
    // A version 7 file (before fields) loads as it is, whatever the setting; its fields come from the model's `.sdf`.
    const old = bytes.slice();
    new DataView(old.buffer).setUint32(8, 7, true);
    expect(decodeBakedModel(old.buffer as ArrayBuffer, { ...defaultImportSettings(), distanceField: { resolution: 32, twoSided: false } }, (p) => p)).not.toBeNull();
  });

  it("bakes none when the sidecar turns them off", async () => {
    use({ [PATH]: dataUrl(Buffer.from(CUBE)), [`${PATH}.meta.json`]: { format: "myco.import@1", distanceField: "off" } });
    const { bytes, carriesFields } = await bakeModelFile(PATH);
    const baked = decodeBakedModel(bytes.buffer as ArrayBuffer, { ...defaultImportSettings(), distanceField: "off" }, (p) => p)!;
    expect(baked.meshes[0].distanceField).toBeUndefined();
    expect(carriesFields).toBe(true); // off: no field is ever read
  });

  it("builds the fields in the export with no host installed, since GI reads them (D47)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ [PATH]: dataUrl(Buffer.from(CUBE)) });
    const { bytes, carriesFields } = await bakeModelFile(PATH);
    expect(decodeBakedModel(bytes.buffer as ArrayBuffer, defaultImportSettings(), (p) => p)!.meshes[0].distanceField).toBeDefined();
    expect(carriesFields).toBe(true);
  });

  it("the editor stores <model>.sdf through its host, and a game reads it, or says once that it's stale", async () => {
    const stores: [string, Uint8Array | null][] = [];
    setDistanceFieldHost({ generate: buildMeshField, cache: memoryDistanceFieldCache(), store: async (p, b) => void stores.push([p, b]) });
    use({ [PATH]: dataUrl(Buffer.from(CUBE)) });
    const [built] = await loadMeshes(`asset:${PATH}`);
    expect(built.distanceField).toBeDefined();
    expect(stores.map(([p]) => p)).toEqual([PATH + DISTANCE_FIELD_SUFFIX]);
    const sdf = stores[0][1]!;

    // A game: no host, the stored file beside the model.
    setDistanceFieldHost(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ [PATH]: dataUrl(Buffer.from(CUBE)), [PATH + DISTANCE_FIELD_SUFFIX]: dataUrl(sdf) });
    const [read] = await loadMeshes(`asset:${PATH}`);
    expect(read.distanceField!.key).toBe(built.distanceField!.key);
    expect(Array.from(read.distanceField!.field.voxels)).toEqual(Array.from(built.distanceField!.field.voxels));
    expect(warn).not.toHaveBeenCalled();

    // Another setting: the stored entry is stale, so the mesh is left out of the field, with a warning.
    use({ [PATH]: dataUrl(Buffer.from(CUBE)), [PATH + DISTANCE_FIELD_SUFFIX]: dataUrl(sdf), [`${PATH}.meta.json`]: { format: "myco.import@1", distanceField: { resolution: 32 } } });
    const [stale] = await loadMeshes(`asset:${PATH}`);
    expect(stale.distanceField).toBeUndefined();
    expect(warn.mock.calls.flat().join("\n")).toMatch(/cube\.obj\.sdf is out of date for Cube/);
  });

  it("a load without the LOD levels the sidecar asks for leaves the stored fields unread, since they were built from LOD0", async () => {
    // The editor: levels first, then each field from LOD0 (the welded mesh), stored beside the model.
    const path = "models/lod-cube.obj";
    const sidecar = () => ({ format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS });
    const stores: [string, Uint8Array | null][] = [];
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    setDistanceFieldHost({ generate: buildMeshField, cache: memoryDistanceFieldCache(), store: async (p, b) => void stores.push([p, b]) });
    use({ [path]: dataUrl(Buffer.from(CUBE)), [`${path}.meta.json`]: sidecar() });
    const [built] = await loadMeshes(`asset:${path}`);
    expect(built.distanceField).toBeDefined();
    const sdf = stores[0][1]!;

    // The same editor on a later start finds the stored entry: nothing is built or written.
    let builds = 0;
    setDistanceFieldHost({ generate: (s, setting) => (builds++, buildMeshField(s, setting)), cache: memoryDistanceFieldCache(), store: async (p, b) => void stores.push([p, b]) });
    use({ [path]: dataUrl(Buffer.from(CUBE)), [`${path}.meta.json`]: sidecar(), [path + DISTANCE_FIELD_SUFFIX]: dataUrl(sdf) });
    const [again] = await loadMeshes(`asset:${path}`);
    expect(again.distanceField!.key).toBe(built.distanceField!.key);
    expect(builds).toBe(0);
    expect(stores).toHaveLength(1);

    // A headless world or a game run from the project's files: no hosts, so no levels, so not the mesh the fields were
    // built from. It says the levels are missing, and doesn't call the stored file out of date.
    setLodHost(null);
    setDistanceFieldHost(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ [path]: dataUrl(Buffer.from(CUBE)), [`${path}.meta.json`]: sidecar(), [path + DISTANCE_FIELD_SUFFIX]: dataUrl(sdf) });
    const [game] = await loadMeshes(`asset:${path}`);
    expect(game.lods).toBeUndefined();
    expect(game.distanceField).toBeUndefined();
    const said = warn.mock.calls.map((c) => c.join(" "));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/lod-cube\.obj asks for LOD levels/);
  });

  it("leaves out deforming meshes, and builds only from what is drawn opaque", () => {
    const surface = (alphaMode: SurfaceInfo["alphaMode"]) => ({ name: alphaMode ?? "", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 0.5, doubleSided: false, map: null, alphaMode }) as SurfaceInfo;
    const positions = new Float32Array(12);
    const indices = Uint32Array.from([0, 1, 2, 0, 2, 3]);
    const mesh = (groups: ModelMesh["data"]["groups"], surfaces: SurfaceInfo[], extra: Partial<ModelMesh> = {}): ModelMesh => ({ name: "M", data: { positions, normals: null, uvs: null, indices, groups }, surfaces, ...extra });
    const two = [{ start: 0, count: 3, materialIndex: 0 }, { start: 3, count: 3, materialIndex: 1 }];
    expect(fieldIneligibility(mesh([], [surface("opaque")]))).toBeNull();
    expect(fieldIneligibility(mesh(two, [surface("blend"), surface("blend")]))).toBe("blended");
    expect(fieldIneligibility(mesh(two, [surface("blend"), surface("cutout")]))).toBeNull();
    expect(fieldIneligibility(mesh([], [surface("opaque")], { morphTargets: [{ name: "a", positions: null, normals: null }] }))).toBe("morphs");
    expect(Array.from(fieldSourceOf(mesh(two, [surface("blend"), surface("cutout")])).indices)).toEqual([0, 2, 3]);
    expect(fieldSourceOf(mesh(two, [surface("opaque"), surface("cutout")])).indices).toBe(indices); // all of it: no copy
  });
});
