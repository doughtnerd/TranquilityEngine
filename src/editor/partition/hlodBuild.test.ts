// ADR 0786 §2.2–2.3 (T20 follow-up): the World Partition panel's Build makes HLOD proxies when the scene names an HLOD
// description: `merged` and `approximate` layers through the import worker's protocol (run in-thread on a
// MessageChannel), each proxy written into `hlod.mycocells` by the proxy writer (an approximate proxy's baked material
// and its four textures named, its atlases inside), the manifest listing each entry's byte range. Tiny synthetic scenes.
import { afterEach, describe, expect, it } from "vitest";
import { decodeBakedModel } from "../../engine/models/bakedModel";
import type { StoredMeshField } from "../../engine/models/distanceField/format";
import { HLOD_PROXY_BAKE_SETTINGS, readHlodProxyEntry } from "../../engine/models/hlod/proxyFile";
import { HLOD_STAND_IN_TRIANGLES } from "../../engine/models/hlod/standIn";
import { occluderGeometry } from "../../engine/render/visibility/occlusion/occluders";
import { importGeneratorsOver, serveImportGeneration, type LodPort } from "../../engine/models/lod/workerGenerator";
import { Assets } from "../../engine/scene/Assets";
import { readArchiveToc } from "../../engine/scene/partition/cellFile";
import { scene } from "../../engine/scene/sceneBuilder";
import { HlodSelection } from "../../engine/render/hlod/selection";
import type { HlodBuildPorts } from "./hlodBuild";
import { buildScenePartition, currentPartitionHash, forgetPartitionBuilds, type PartitionProject } from "./partitionBuilds";

const SCENE = "scenes/city.scene.json";
const channels: MessageChannel[] = [];

/** The import worker's protocol, in this thread. */
function inThread(): HlodBuildPorts {
  const channel = new MessageChannel();
  channels.push(channel);
  serveImportGeneration(channel.port2 as unknown as LodPort);
  const generators = importGeneratorsOver(channel.port1 as unknown as LodPort);
  channel.port1.start();
  channel.port2.start();
  return { generate: (request, materials) => generators.hlod(request, materials) };
}

function project(files: Map<string, Uint8Array>): PartitionProject {
  const file = scene("city")
    .node("lamp", (n) => n.component("engine.Transform", { position: [130, 1, 10] }).component("engine.MeshRenderer", { mesh: "builtin:cube", material: "asset:materials/red.material.json" }))
    .node("hut", (n) => n.component("engine.Transform", { position: [10, 1, 300], scale: [4, 2, 4] }).component("engine.MeshRenderer", { mesh: "builtin:cube" }))
    .toJSON();
  const assets = Assets.fromObject({
    [SCENE]: { ...file, settings: { partition: { enabled: true, levels: 1, hlod: "asset:scenes/city.hlod.json" } } },
    "scenes/city.hlod.json": {
      layers: [
        { name: "near", builder: "merged", cells: 1, loadRange: 1024, error: 0.05 },
        { name: "far", builder: "approximate", cells: 4, loadRange: "always", texel: 0.5 },
        { name: "card", builder: "impostor", cells: 16, loadRange: "always" },
      ],
    },
    "materials/red.material.json": { format: "myco.material@1", color: "#ff0000", emission: "#ffffff", emissionIntensity: 2 },
  });
  Assets.clearSources();
  Assets.addSource(assets);
  const fs: NonNullable<PartitionProject["fileSystem"]> = {
    exists: async (p) => files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
    mkdir: async () => {},
    writeBinary: async (p, d) => void files.set(p, d.slice()),
    readBinary: async (p) => files.get(p)!,
  };
  return { root: "/proj", fileSystem: fs, assets, scripts: new Map() };
}

afterEach(() => {
  for (const c of channels.splice(0)) c.port1.close();
  forgetPartitionBuilds();
  Assets.clearSources();
});

describe("the partition Build's HLOD proxies (ADR 0786 §2.2, §2.3)", () => {
  it("builds merged and approximate proxies into hlod.mycocells, listed in the manifest by byte range", async () => {
    const files = new Map<string, Uint8Array>();
    const built = await buildScenePartition(project(files), SCENE, inThread());
    const { hlodCells, cells } = built.manifest;
    // near: one proxy per partition cell with content; far: one 512 m square holding both.
    expect(hlodCells.map((h) => [h.layer, h.key])).toEqual([
      [0, "0,0,2"],
      [0, "0,1,0"],
      [1, "1,0,0"],
    ]);
    expect(built.hlod!.map((l) => [l.layer, l.proxies, l.skipped ?? ""])).toEqual([
      ["near", 2, ""],
      ["far", 1, ""],
      ["card", 0, "the impostor builder isn't built yet"],
    ]);
    expect(built.hlod![1]!.textureBytes).toBeGreaterThan(0);
    // Bounds are world space: the lamp's proxy is its cube at (130, 1, 10).
    const lamp = hlodCells[1]!.bounds;
    expect(lamp.map((v) => Math.round(v * 100) / 100)).toEqual([129.5, 0.5, 9.5, 130.5, 1.5, 10.5]);

    const dir = `/proj/.myco/partition/${built.hash}`;
    const archive = files.get(`${dir}/hlod.mycocells`)!;
    expect(archive).toBeDefined();
    expect(readArchiveToc(archive).entries).toHaveLength(3);
    const entry = (k: number) => readHlodProxyEntry(archive.subarray(hlodCells[k]!.offset, hlodCells[k]!.offset + hlodCells[k]!.length));

    // A merged proxy keeps its sources' materials: the lamp's asset; the hut draws the model's own.
    expect(entry(1).header.materials).toEqual(["materials/red.material.json"]);
    expect(entry(0).header.materials[0]).toMatch(/^model:0:0:builtin:cube$/);
    expect(entry(1).header.baked).toBeUndefined();

    // The approximate proxy: one mesh drawing the baked material, its four textures named and held inside.
    const far = entry(2);
    expect(far.header.baked).toEqual({
      name: "hlod/far/0_0",
      textures: { albedo: "hlod/far/0_0.albedo.png", normal: "hlod/far/0_0.normal.png", orm: "hlod/far/0_0.orm.png", emissive: "hlod/far/0_0.emissive.png" },
      emissiveScale: 2,
      normalSpace: "object",
    });
    expect(far.header.materials).toEqual(["hlod/far/0_0"]);
    expect(far.header.origin).toEqual([0, 0, 0]);
    const [mesh] = decodeBakedModel(far.model.slice().buffer, HLOD_PROXY_BAKE_SETTINGS, (p) => p)!.meshes;
    const surface = mesh!.surfaces[0]!;
    expect(surface.name).toBe("hlod/far/0_0");
    for (const t of [surface.map, surface.normalMap, surface.metalRoughMap, surface.occlusionMap, surface.emissiveMap]) expect(t?.mimeType).toBe("image/png");
    expect(surface.emissive).toEqual([2, 2, 2]);
    expect(mesh!.data.uvs).not.toBeNull();

    // The renderer's selection reads the same squares: each near proxy stands for its cell, the far one for both.
    const selection = new HlodSelection({ settings: built.manifest.settings, cells, hlodCells, layers: [{ cells: 1 }, { cells: 4 }, { cells: 16 }] });
    selection.select({ cellShown: () => false, proxyReady: () => true }, 0);
    expect(selection.drawn).toBe(2); // the near proxies, the far one replaced by its ready children
  });

  it("writes each proxy mesh's occluder stand-in and distance field, and its caster texel, into its entry (§2.4)", async () => {
    const files = new Map<string, Uint8Array>();
    const built = await buildScenePartition(project(files), SCENE, inThread());
    const archive = files.get(`/proj/.myco/partition/${built.hash}/hlod.mycocells`)!;
    for (const h of built.manifest.hlodCells) {
      const { header, model } = readHlodProxyEntry(archive.subarray(h.offset, h.offset + h.length));
      // Shadows: the coarse levels only, by the layer's error (merged) or texel (approximate).
      expect(header.casterTexel).toBe(h.layer === 0 ? 0.05 : 0.5);
      const meshes = decodeBakedModel(model.slice().buffer, HLOD_PROXY_BAKE_SETTINGS, (p) => p)!.meshes;
      for (const mesh of meshes) {
        // The stand-in: trimmed (its per-triangle errors and neighbours), at most 512 triangles, into the mesh's positions.
        const stand = mesh.lods!.occluder!;
        expect(stand.indices.length).toBeGreaterThan(0);
        expect(stand.indices.length / 3).toBeLessThanOrEqual(HLOD_STAND_IN_TRIANGLES);
        expect(stand.triangleErrors.length * 3).toBe(stand.indices.length);
        expect(Math.max(...stand.indices)).toBeLessThan(mesh.data.positions.length / 3);
        expect(mesh.lods!.levels).toHaveLength(1);
        expect(occluderGeometry(mesh)!.indices).toBe(stand.indices);
        // The field: 0784's, over the proxy's box.
        const field = (mesh as { distanceField?: StoredMeshField }).distanceField!.field;
        expect(field.voxels.length).toBe(field.dims[0] * field.dims[1] * field.dims[2]);
        expect(field.triangles).toBe(mesh.data.indices.length / 3);
      }
    }
  });

  it("counts the HLOD description in the build's hash: editing it makes the build stale", async () => {
    const p = project(new Map());
    const before = currentPartitionHash(p, SCENE);
    const raw = Assets.json<{ layers: object[] }>("scenes/city.hlod.json")!;
    Assets.addSource(Assets.fromObject({ "scenes/city.hlod.json": { layers: raw.layers.slice(0, 1) } }));
    expect(currentPartitionHash(p, SCENE)).not.toBe(before);
  });

  it("builds no HLODs for a scene whose settings name no description", async () => {
    const files = new Map<string, Uint8Array>();
    const p = project(files);
    const raw = Assets.json<{ settings: { partition: Record<string, unknown> } }>(SCENE)!;
    Assets.addSource(Assets.fromObject({ [SCENE]: { ...raw, settings: { partition: { enabled: true, levels: 1 } } } }));
    const built = await buildScenePartition(p, SCENE, inThread());
    expect(built.manifest.hlodCells).toEqual([]);
    expect(built.hlod).toBeNull();
    expect([...files.keys()].some((k) => k.endsWith("hlod.mycocells"))).toBe(false);
  });
});
