// Task K55: a World of mesh renderers, built again in the rows its first build held (every table's rows a generation
// or two on), draws what it drew the first time. How a row is taken again and what is compared:
// `coreReuse.testSupport.ts`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject } from "../../../index";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { LODGroup } from "../../meshRenderer";
import { TABLE_BATCH, TABLE_DRAWABLE, TABLE_LIGHT, TABLE_LOD_GROUP, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH } from "../abi";
import { image, material, quad, renderer, waves } from "./coreReach.testSupport";
import { builtTwice, CoreReuse } from "./coreReuse.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const reuse = { now: null as CoreReuse | null };
afterEach(() => {
  reuse.now?.end();
  reuse.now = null;
  injected.clear();
});

async function files(): Promise<Record<string, unknown>> {
  const png = await image();
  return {
    "a.png": png,
    "leaf.gltf": quad(["tangents", "uv2", "colours"], png),
    "opaque.gltf": quad(),
    "leaf.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", alphaMode: "cutout", doubleSided: true }),
    "red.material.json": material({ color: "#ff0000", metalness: 0.25 }),
    "clipped.shadergraph.json": waves(true),
    "graph.material.json": material({ shader: "clipped.shadergraph.json" }),
  };
}

const SHADOWS = ["shadow0", "shadow1", "shadow2"];

describe("a World built again in the rows it held draws as it did (K55): mesh renderers", () => {
  it("plain meshes, a textured cutout and a shader graph's material, under three lights that cast", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    const { first, second, held } = await builtTwice(r, async () => {
      await Promise.all([loadModel("leaf.gltf"), loadModel("opaque.gltf")]);
      renderer("builtin:cube", {}, -1.5);
      renderer("builtin:cube", { material: "red.material.json" }, 1.5);
      renderer("builtin:sphere", { material: "red.material.json" }, 0);
      renderer("leaf.gltf", {}, -0.6);
      renderer("opaque.gltf", { material: "leaf.material.json" }, 0.6);
      renderer("leaf.gltf", { material: "graph.material.json" }, 2.4);
    });
    // what the case is for: every table a mesh renderer and a light have rows in was held, and is drawn from
    for (const table of [TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_SUBMESH, TABLE_MATERIAL, TABLE_LIGHT]) expect(held.get(table)?.length ?? 0, `table ${table}`).toBeGreaterThan(0);
    expect(first.refused).toEqual([]);
    expect(first.rows[TABLE_DRAWABLE]).toBe(6);
    for (const pass of ["geometry", "colour", ...SHADOWS]) expect(first.draws[pass]?.length ?? 0, pass).toBeGreaterThan(0);
    expect(second).toEqual(first);
  });

  it("an LOD group's levels, steady and while they crossfade", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    let group: LODGroup | null = null;
    const fades: Record<string, readonly string[]>[] = [];
    const { first, second, held } = await builtTwice(
      r,
      async () => {
        await loadModel("leaf.gltf");
        const whole = meshesIfLoaded("leaf.gltf")![0]!;
        const fine = { ...whole } as ModelMesh & { lods?: unknown };
        const coarse = { ...whole, name: "coarse", data: { ...whole.data, indices: whole.data.indices.slice(0, 3), groups: [] } };
        fine.lods = {
          levels: [{ mesh: fine, error: 0, drawError: 0, triangles: 2 }, { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 1 }],
          occluder: null,
          bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
          pixelError: 1,
        };
        injected.set("levels.glb", [fine]);
        const node = GameObject.create("group");
        group = node.addBehavior(LODGroup, { levels: [0.5, 0.01], size: 1, fade: "crossfade", fadeDuration: 0.5 } as never) as LODGroup;
        group.forceLevel = 0;
        renderer("levels.glb", {}, 0, node);
        renderer("levels.glb", { material: "red.material.json" }, 1, node);
      },
      () => {},
      async () => {
        // The change of level: both levels drawn while it fades, each frame's draws kept. Once there and back first,
        // so the fade's pipelines are made in the first build as they are in the second (a draw whose pipeline is
        // not ready yet is made with another's: `pipelineFallbackDraws`).
        for (const level of [1, 0]) {
          group!.forceLevel = level;
          await r.settle();
        }
        r.forget();
        group!.forceLevel = 1;
        await r.frames(45);
        fades.push(r.draws());
      },
    );
    expect(held.get(TABLE_LOD_GROUP)?.length ?? 0).toBeGreaterThan(0);
    expect(first.refused).toEqual([]);
    expect(second).toEqual(first);
    // the fade's own pipelines were drawn with (keys the steady frames did not use), in the views' passes and the lights'
    for (const pass of ["geometry", "colour", ...SHADOWS]) {
      const steady = new Set(first.draws[pass]!.map((draw) => draw.split(" ")[0]));
      expect(fades[0]![pass]!.some((draw) => !steady.has(draw.split(" ")[0]!)), pass).toBe(true);
    }
    expect(fades[1]).toEqual(fades[0]);
  });
});
