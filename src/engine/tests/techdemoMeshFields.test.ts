// The tech demo ships each model's mesh distance fields beside it (`<model>.sdf`, ADR 0784 §1), built by
// `tools/build-mesh-fields.mjs`: the editor opens a sample read-only, so it can't store them itself, and without the
// files it builds every mesh's field again on each start while the scene loads. Two models stand for the rest here (the
// tool's `--check` reads them all): loaded as the editor loads them, with a builder that refuses, each finds its stored
// entries current. A change to a model, its import settings, the LOD pipeline or the field builder that leaves a stored
// file out of date fails this; `npm run mesh-fields -- samples/techdemo` stores them again.
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "../index";
import "../models";
import { memoryDistanceFieldCache, setDistanceFieldHost } from "../models/distanceField/cache";
import { fieldIneligibility } from "../models/distanceField/meshFields";
import { memoryLightmapUvCache, setLightmapUvHost } from "../models/lightmapUv/cache";
import { memoryLodCache, setLodHost } from "../models/lod/cache";
import { generateLods } from "../models/lod/generate";
import { loadMeshes } from "../scene/models";
import { readProject } from "../../node/projectFolder";

const SAMPLE = fileURLToPath(new URL("../../../samples/techdemo", import.meta.url));

describe("the tech demo's stored mesh distance fields (ADR 0784 §1)", () => {
  afterEach(() => {
    setLodHost(null);
    setLightmapUvHost(null);
    setDistanceFieldHost(null);
    Assets.clearSources();
  });

  // One with LOD levels (its field is keyed to the welded LOD0), one with stored lightmap UVs and several meshes.
  it.each(["models/street_lamp_01.glb", "models/wooden_crate_01.glb"])("%s loads in the editor with every field read from its .sdf and none built", async (model) => {
    const project = await readProject(SAMPLE);
    Assets.clearSources();
    Assets.addSource(project.assets);
    // The editor's hosts (`src/editor/main.tsx`), with generators that count: stored data that is current calls neither.
    const calls = { fields: 0, uvs: 0, stored: [] as string[] };
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    setLightmapUvHost({ generate: async () => (calls.uvs++, { kind: "kept" }), cache: memoryLightmapUvCache(), store: async (path) => void calls.stored.push(path) });
    setDistanceFieldHost({
      generate: async () => {
        calls.fields++;
        throw new Error("the stored field is missing or out of date");
      },
      cache: memoryDistanceFieldCache(),
      store: async (path) => void calls.stored.push(path),
    });
    const meshes = await loadMeshes(`asset:${model}`);
    expect(calls).toEqual({ fields: 0, uvs: 0, stored: [] });
    const taking = meshes.filter((m) => fieldIneligibility(m) === null);
    expect(taking.length).toBeGreaterThan(0);
    expect(taking.every((m) => m.distanceField !== undefined)).toBe(true);
  });
});
