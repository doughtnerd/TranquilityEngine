// Task K55: a World of mesh renderers, built again in the rows its first build held (every table's rows a generation
// or more on), draws what it drew the first time; and made in another order, so that each row holds what another row
// held, it draws the same but for where a draw's instances and bytes are. How a row is taken again and what is
// compared: `coreReuse.testSupport.ts`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject } from "../../../index";
import { modelImpostor } from "../../../models/impostor";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { BATCH, BATCH_FLAGS, HIDDEN_OCCLUDED, STATUS_OK, TABLE_BATCH, TABLE_DRAWABLE,TABLE_LIGHT, TABLE_LOD_GROUP, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH } from "../abi";
import { image, material, quad, renderer, waves } from "./coreReach.testSupport";
import { builtAgain, CoreReuse, expectSame, inOrder } from "./coreReuse.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

// (a tier's kernels are made one or two a frame, and every case waits for all of them, several times)
vi.setConfig({ testTimeout: 30_000 });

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
  for (const tier of ["High", "Plain", "Direct"]) {
    it(`plain meshes, a textured cutout and a shader graph's material, under three lights that cast (${tier})`, async () => {
      const r = (reuse.now = await new CoreReuse().start(tier, await files()));
      const built = await builtAgain(r, async (order) => {
        await Promise.all([loadModel("leaf.gltf"), loadModel("opaque.gltf")]);
        await inOrder(order * 2, [
          () => void renderer("builtin:cube", {}, -1.5),
          () => void renderer("builtin:cube", { material: "red.material.json" }, 1.5),
          () => void renderer("builtin:sphere", { material: "red.material.json" }, 0),
          () => void renderer("leaf.gltf", {}, -0.6),
          () => void renderer("opaque.gltf", { material: "leaf.material.json" }, 0.6),
          () => void renderer("leaf.gltf", { material: "graph.material.json" }, 2.4),
        ]);
      });
      // what the case is for: every table a mesh renderer and a light have rows in was held, and is drawn from
      for (const table of [TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_SUBMESH, TABLE_MATERIAL, TABLE_LIGHT]) expect(built.held.get(table)?.length ?? 0, `table ${table}`).toBeGreaterThan(0);
      expect(built.first.rows[TABLE_DRAWABLE]).toBe(6);
      for (const pass of ["geometry", "colour", ...SHADOWS]) expect(built.first.draws[pass]?.length ?? 0, pass).toBeGreaterThan(0);
      // (with no view culled on the GPU a batch's draw says its indices: the sphere's and the quads' are among them)
      if (tier === "Direct") expect(built.first.draws.geometry!.filter((draw) => / 6@/.test(draw)).length).toBeGreaterThan(0);
      expectSame(built);
    });
  }

  it("a mesh or a texture whose free never reaches the core is one the core still holds after the unload (K63)", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    const build = async (): Promise<void> => {
      r.camera();
      await loadModel("leaf.gltf");
      renderer("builtin:cube", {}, -1.5);
      renderer("leaf.gltf", { material: "leaf.material.json" }, 0.6);
      // (a shader graph's material has values of its own, in a block of a host buffer: `materialBlocks.ts`)
      renderer("leaf.gltf", { material: "graph.material.json" }, 2.4);
      await r.settle();
    };
    await build();
    const drawn = r.holds();
    expect([drawn.meshes, drawn.textures > 0, drawn.buffers]).toEqual([2, true, 1]);
    await r.unload();
    // (the materials' blocks stay in their buffer for the next World: a buffer is the writer's until the surface goes)
    expect(r.holds()).toEqual({ meshes: 0, textures: 0, buffers: 1 });
    // The same World again, the first free of a mesh and the first of a texture lost on their way to the core.
    await build();
    expect(r.holds()).toEqual(drawn);
    const calls = r.host.memory.call as unknown as Record<"mesh_free" | "texture_free", (handle: number) => number>;
    const lost = [vi.spyOn(calls, "mesh_free").mockImplementationOnce(() => 1), vi.spyOn(calls, "texture_free").mockImplementationOnce(() => STATUS_OK)];
    await r.unload();
    expect(lost.map((free) => free.mock.calls.length)).toEqual([drawn.meshes, drawn.textures]);
    expect(r.holds()).toEqual({ meshes: 1, textures: 1, buffers: 1 });
  });

  it("occluders: a wall that hides what is behind it, and what is beside and in front of it drawn", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    /** A node at (x, 0.5, z) with an `LODGroup` of one level drawn at any size, holding one renderer of `mesh` (`coreOcclusion.test.ts`). */
    const group = (name: string, mesh: string, x: number, z: number, props: Record<string, unknown> = {}) => (): void => {
      const node = GameObject.create(name);
      node.transform!.position.set(x, 0.5, z);
      node.addBehavior(LODGroup, { levels: [0.0001], size: 1 } as never);
      GameObject.create(`${name} mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh, castShadows: false, ...props } as never);
    };
    const wall = (): void => {
      const node = GameObject.create("wall");
      node.transform!.position.set(0, 0.5, 0);
      node.transform!.scale.set(10, 9, 0.5);
      node.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
    };
    const built = await builtAgain(
      r,
      // (the camera stands at z = -5: the wall at z = 0 hides what is at z = 5 behind it, not the two in front of it)
      (order) => inOrder(order * 2, [wall, group("behind -2", "builtin:sphere", -2, 5), group("behind 0", "builtin:sphere", 0, 5, { material: "red.material.json" }), group("behind 2", "builtin:cylinder", 2, 5), group("beside", "builtin:capsule", 2.5, -1.5), group("front", "builtin:cylinder", 0, -2, { occlusion: "occludee" })]),
      () => {},
      async () => {},
      () => r.drew("geometry", "colour"), // (nothing here casts)
    );
    expectSame(built, false); // (the batches' rows come back in another order than they were made in)
    // what the case is for: the wall occludes, so three of the five groups are hidden as occluded, in every build
    const hidden = (groups: readonly string[]): number => groups.filter((line) => line.endsWith(` hidden ${HIDDEN_OCCLUDED}`)).length;
    expect([built.first.groups.length, hidden(built.first.groups), hidden(built.second.groups), hidden(built.between.groups)]).toEqual([5, 3, 3, 3]);
  });

  it("an LOD group's levels, steady and while they crossfade", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    let group: LODGroup | null = null;
    const fades: Record<string, readonly string[]>[] = [];
    const built = await builtAgain(
      r,
      async (order) => {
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
        await inOrder(order, [() => void renderer("levels.glb", {}, 0, node), () => void renderer("levels.glb", { material: "red.material.json" }, 1, node), () => void renderer("builtin:cube", {}, -1.5)]);
      },
      () => {},
      async () => {
        // The change of level: both levels drawn while it fades, each frame's draws kept. Once there and back first,
        // so the fade's pipelines are made in the first build as they are in the later ones (a draw whose pipeline
        // is not ready yet is made with another's: `pipelineFallbackDraws`).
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
    expect(built.held.get(TABLE_LOD_GROUP)?.length ?? 0).toBeGreaterThan(0);
    expectSame(built);
    // the fade's own pipelines were drawn with (keys the steady frames did not use), in the views' passes and the lights'
    for (const pass of ["geometry", "colour", ...SHADOWS]) {
      const steady = new Set(built.first.draws[pass]!.map((draw) => draw.split(" ")[0]));
      expect(fades[0]![pass]!.some((draw) => !steady.has(draw.split(" ")[0]!)), pass).toBe(true);
    }
    expect(fades[1]).toEqual(fades[0]);
  });

  it("two models' impostor levels: each one's card with its own atlases, and its last mesh level cast", async () => {
    const png = await image();
    // Two bakes, each with its own two atlases (`impostorRows.test.ts`' tree, twice).
    const bakes = [
      { ref: "tree.glb", bake: { layout: "hemisphere", frames: 4, resolution: 10, center: [0, 0.25, 0], radius: 0.75, roughness: 0.7, metallic: 0.1, key: "k" } },
      { ref: "bush.glb", bake: { layout: "hemisphere", frames: 2, resolution: 6, center: [0, 0.1, 0], radius: 0.5, roughness: 0.4, metallic: 0, key: "b" } },
    ] as const;
    const atlases = Object.fromEntries(bakes.flatMap(({ ref }) => [[`${ref}.impostor.color.png`, png], [`${ref}.impostor.normal.png`, png]]));
    const r = (reuse.now = await new CoreReuse().start("High", { ...(await files()), ...atlases }));
    const cards = (): number => {
      const b = r.host.table(BATCH);
      let n = 0;
      for (let row = 1; row < b.flags.length; row++) if ((b.flags[row]! & (BATCH_FLAGS.LIVE | BATCH_FLAGS.IMPOSTOR)) === (BATCH_FLAGS.LIVE | BATCH_FLAGS.IMPOSTOR)) n++;
      return n;
    };
    const counted: number[] = [];
    const built = await builtAgain(
      r,
      async (order) => {
        await loadModel("opaque.gltf");
        const whole = meshesIfLoaded("opaque.gltf")![0]!;
        const makers = bakes.map(({ ref, bake }, i) => (): void => {
          const impostor = modelImpostor(ref, bake as never, 2);
          const part = (name: string, indices: Uint32Array | Uint16Array): ModelMesh => {
            const fine = { ...whole, name, data: { ...whole.data, indices, groups: [] } } as ModelMesh & { lods?: unknown };
            const coarse = { ...whole, name: `${name}, coarse`, data: { ...whole.data, indices: whole.data.indices.slice(0, 3), groups: [] } };
            fine.lods = {
              levels: [{ mesh: fine, error: 0, drawError: 0, triangles: indices.length / 3 }, { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 1 }],
              occluder: null,
              bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
              pixelError: 1,
              impostor,
            };
            return fine;
          };
          injected.set(ref, [part("trunk", whole.data.indices as Uint32Array), part("leaves", whole.data.indices.slice(3) as Uint32Array)]);
          const node = GameObject.create(ref);
          node.transform!.position.set(i * 2 - 1, 0, 0);
          const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.01], size: 1, fade: "none" } as never) as LODGroup;
          group.forceLevel = 2;
          renderer(ref, {}, 0, node);
        });
        await inOrder(order, [...makers, () => void renderer("builtin:cube", {}, 3)]);
      },
      () => {},
      async () => void counted.push(cards()),
      // (a card stands once its two atlases are whole; until then the last mesh level stands in)
      () => cards() === 2 && r.drew("geometry", "colour", ...SHADOWS),
    );
    expect(counted).toEqual([2, 2, 2]);
    expect(built.first.drawables).toHaveLength(5);
    // a card is a draw of its own six vertices in the views; the lights' maps draw each tree's two coarser meshes (3 indices)
    expect(built.first.draws.colour!.filter((draw) => / 6@/.test(draw)).length).toBeGreaterThanOrEqual(2);
    expect(built.first.draws.shadow0!.filter((draw) => / 3@/.test(draw)).length).toBeGreaterThanOrEqual(2);
    expectSame(built, false); // (a card's batch is made when its atlases are whole: the batches' rows come back in another order)
  });
});
