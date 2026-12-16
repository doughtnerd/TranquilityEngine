// ADR 0770 §3–4: a model's baked impostor as it loads: its description read from JSON, matched against the import
// settings, its card, and the meshes it attaches to (the impostor the level after the last mesh level).
import { describe, expect, it } from "vitest";
import { impostorCard, impostorMatches, meshWithImpostor, modelImpostor, parseImpostorDescription } from "../models/impostor";
import { formatImportSettings, parseImportSettings } from "../scene/importSettings";
import type { ModelMesh } from "../scene/models";

const description = { layout: "hemisphere", frames: 16, resolution: 2048, center: [0, 2, 0], radius: 3, roughness: 0.7, metallic: 0, key: "" };

function mesh(): ModelMesh {
  return {
    name: "Tree",
    data: { positions: new Float32Array([-1, 0, -1, 1, 0, -1, 0, 4, 1]), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]), groups: [] },
    surfaces: [],
  };
}

describe("model impostors", () => {
  it("reads a description, and refuses one that isn't", () => {
    expect(parseImpostorDescription(description)).toEqual(description);
    expect(parseImpostorDescription({ ...description, layout: "cube" })).toBeNull();
    expect(parseImpostorDescription({ ...description, center: [0, 1] })).toBeNull();
    expect(parseImpostorDescription(null)).toBeNull();
    // Missing material constants take their defaults.
    const { roughness: _r, metallic: _m, ...bare } = description;
    expect(parseImpostorDescription(bare)).toMatchObject({ roughness: 0.8, metallic: 0 });
  });

  it("matches only the settings it was baked with", () => {
    const d = parseImpostorDescription(description)!;
    expect(impostorMatches(d, { layout: "hemisphere", frames: 16, resolution: 2048 })).toBe(true);
    expect(impostorMatches(d, { layout: "sphere", frames: 16, resolution: 2048 })).toBe(false);
    expect(impostorMatches(d, { layout: "hemisphere", frames: 12, resolution: 2048 })).toBe(false);
  });

  it("makes a card whose bounds are the sphere's box", () => {
    const card = impostorCard([1, 2, 3], 2);
    const p = card.data.positions;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[i + k])), (hi[k] = Math.max(hi[k], p[i + k]));
    expect(lo).toEqual([-1, 0, 1]);
    expect(hi).toEqual([3, 4, 5]);
    expect(card.data.indices.length).toBe(6);
  });

  it("puts the impostor after LOD0 on a mesh without levels, the level-0 entry the mesh itself", () => {
    const impostor = modelImpostor("models/tree.glb", parseImpostorDescription(description)!, 1);
    expect(impostor.color).toBe("models/tree.glb.impostor.color.png");
    expect(impostor.normal).toBe("models/tree.glb.impostor.normal.png");
    const out = meshWithImpostor(mesh(), impostor);
    expect(out.lods?.impostor).toBe(impostor);
    expect(out.lods?.levels).toHaveLength(1);
    expect(out.lods?.levels[0].mesh).toBe(out);
    expect(out.lods?.bounds).toEqual([-1, 0, -1, 1, 4, 1]);
  });

  it("keeps import settings' impostor through the sidecar", () => {
    const { settings } = parseImportSettings({ format: "myco.import@1", impostor: { layout: "sphere", frames: 12, resolution: 1024 } }, "tree.glb");
    expect(settings.impostor).toEqual({ layout: "sphere", frames: 12, resolution: 1024 });
    expect(JSON.parse(formatImportSettings(settings)).impostor).toEqual({ layout: "sphere", frames: 12, resolution: 1024 });
    const bad = parseImportSettings({ format: "myco.import@1", impostor: { frames: 99 } }, "tree.glb");
    expect(bad.settings.impostor).toEqual({ layout: "hemisphere", frames: 16, resolution: 2048 });
    expect(bad.problems.length).toBe(1);
  });
});
