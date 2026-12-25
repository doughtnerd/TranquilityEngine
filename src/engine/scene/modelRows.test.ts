// ADR 0827 (task B15): the rows a model's meshes take, the rule the loaders reserve by and the Babylon backend's row
// writer makes them by. What the writer makes for a real model with levels is held equal to it in
// `render/babylon/coreRows.test.ts`; here, the parts that need no renderer.
import { describe, expect, it } from "vitest";
import { DRAWABLE_LEVELS } from "../render/core/MeshWriter";
import { countModelRows, drawableRows, ROW_LEVELS, submeshRows } from "./modelRows";
import type { ModelMesh } from "./models";

/** A model mesh with `groups` geometry groups and, optionally, levels and the model's impostor. */
function mesh(groups: number, lods?: { levels: number; impostor?: { level: number; card: ModelMesh } }): ModelMesh {
  const data = { groups: Array.from({ length: groups }, (_, i) => ({ start: i * 3, count: 3, materialIndex: i })) };
  const self = { name: "m", data, surfaces: [] } as unknown as ModelMesh;
  if (!lods) return self;
  const levels = [{ mesh: self }, ...Array.from({ length: lods.levels - 1 }, () => ({ mesh: mesh(groups) }))];
  return { ...self, lods: { levels, impostor: lods.impostor } } as unknown as ModelMesh;
}

describe("the rows a model's meshes take (ADR 0827)", () => {
  it("reaches as many levels as a drawable row names: the core's layout", () => {
    expect(ROW_LEVELS).toBe(DRAWABLE_LEVELS);
  });

  it("gives a mesh without geometry groups one submesh row, and one a group otherwise", () => {
    expect(submeshRows(mesh(0))).toBe(1);
    expect(submeshRows(mesh(3))).toBe(3);
  });

  it("gives a renderer one drawable a model mesh, none while its model loads", () => {
    expect(drawableRows([mesh(0), mesh(2)])).toBe(2);
    expect(drawableRows(null)).toBe(0);
  });

  it("counts each mesh, its levels after the first up to the row's last, and the model's impostor card once", () => {
    const card = mesh(0);
    const impostor = { level: 3, card };
    const counts = countModelRows([mesh(2, { levels: 3, impostor }), mesh(0, { levels: 2, impostor })], { meshes: 0, submeshes: 0 });
    expect(counts).toEqual({ meshes: 3 + 2 + 1, submeshes: 3 * 2 + 2 * 1 + 1 });
    // levels past what a row names, and an impostor drawn from there on, are never made
    expect(countModelRows([mesh(1, { levels: 12, impostor: { level: 12, card } })], { meshes: 0, submeshes: 0 })).toEqual({ meshes: ROW_LEVELS, submeshes: ROW_LEVELS });
  });
});
