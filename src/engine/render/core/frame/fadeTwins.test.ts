// The first fade of an LOD group on the core frame's path (the register's K60), from a real World on the null device
// (`coreReach.testSupport.ts`): what a level change draws in its first frame. A pipeline is made after the frame that
// first asks for it, so a fading twin nobody asked for before the fade leaves its side undrawn in that frame (longer on
// a GPU). `fadeTwins.ts` asks for them when the batches are made.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject } from "../../../index";
import { modelImpostor } from "../../../models/impostor";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { LODGroup } from "../../meshRenderer";
import { DRAWABLE, DRAWABLE_FLAGS, STATIC_BLOCK, STATIC_BLOCK_FLAGS } from "../abi";
import type { CoreDraw } from "../DrawLog";
import { CASTER, CoreReach, image, material, quad, renderer, VIEWS } from "./coreReach.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const reach = { now: null as CoreReach | null };
afterEach(() => {
  reach.now?.end();
  reach.now = null;
  injected.clear();
});

const TREE = "tree.glb";
const COLOUR = `${TREE}.impostor.color.png`, NORMAL = `${TREE}.impostor.normal.png`;
const BAKE = { layout: "hemisphere", frames: 4, resolution: 10, center: [0, 0.25, 0], radius: 0.75, roughness: 0.7, metallic: 0.1, key: "k" } as const;
const CASTERS = ["sun", "spot", "point"] as const;

/** A model of two mesh levels (two triangles, one), with an impostor at group level 2 when `card`; crossfading, held at `level`. */
async function tree(level: number, card: boolean, props: Record<string, unknown> = {}): Promise<LODGroup> {
  await loadModel("opaque.gltf");
  const whole = meshesIfLoaded("opaque.gltf")![0]!;
  const fine = { ...whole } as ModelMesh & { lods?: unknown };
  const coarse = { ...whole, name: "coarse", data: { ...whole.data, indices: whole.data.indices.slice(0, 3), groups: [] } };
  fine.lods = {
    levels: [{ mesh: fine, error: 0, drawError: 0, triangles: 2 }, { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 1 }],
    occluder: null,
    bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
    pixelError: 1,
    ...(card ? { impostor: modelImpostor(TREE, BAKE, 2) } : {}),
  };
  injected.set(TREE, [fine]);
  const node = GameObject.create("group");
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.01], size: 1, fade: "crossfade", fadeDuration: 0.5 } as never) as LODGroup;
  group.forceLevel = level;
  renderer(TREE, props, 0, node);
  return group;
}

/** The draws of the next frame, in which `group` starts to fade to `level`, and those of the one ten frames on. */
async function fade(r: CoreReach, group: LODGroup, level: number): Promise<{ first: Record<string, string[]>; later: Record<string, string[]> }> {
  const told = (draws: readonly CoreDraw[]): string[] => draws.map((d) => `${d.pipelineKey}/${d.count}`).sort();
  const now = (): Record<string, string[]> => Object.fromEntries([...VIEWS, ...CASTERS].map((pass) => [pass, told(r.drawn(pass))]));
  r.forget();
  group.forceLevel = level;
  await r.frames(1);
  const first = now();
  await r.frames(9);
  r.forget();
  await r.frames(1);
  return { first, later: now() };
}

/** The rows that only ask for pipelines: the live drawables of a block that is no proxy (no static cell is in these Worlds). */
function asking(r: CoreReach): number {
  const d = r.host.table(DRAWABLE), b = r.host.table(STATIC_BLOCK);
  let count = 0;
  for (let row = 1; row < d.flags.length; row++) if (d.flags[row]! & DRAWABLE_FLAGS.LIVE && d.block[row] !== 0 && !(b.flags[d.block[row]!]! & STATIC_BLOCK_FLAGS.PROXY)) count++;
  return count;
}

describe("an LOD group's first fade (K60)", () => {
  it("draws both mesh levels in its first frame, in the views and in the shadow maps", async () => {
    const r = (reach.now = new CoreReach());
    let group!: LODGroup;
    await r.start("High", { "opaque.gltf": quad() }, async () => void (group = await tree(0, false)));
    expect(asking(r), "nothing asks once the pipelines are made").toBe(0);
    const { first, later } = await fade(r, group, 1);
    for (const pass of VIEWS) {
      expect(later[pass], pass).toHaveLength(2);
      expect(first[pass], pass).toEqual(later[pass]);
    }
    // each shadow map of the frame draws both casters, dithered
    for (const pass of CASTERS) {
      expect(new Set(first[pass]!.map((d) => d.split("/")[1])), pass).toEqual(new Set(["3", "6"]));
      expect(first[pass]!.every((d) => (Number(d.split("/")[0]) & CASTER.FADE) !== 0), pass).toBe(true);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("draws the impostor's card in the first frame of its first use", async () => {
    const r = (reach.now = new CoreReach());
    const png = await image();
    let group!: LODGroup;
    await r.start("High", { "opaque.gltf": quad(), [COLOUR]: png, [NORMAL]: png }, async () => void (group = await tree(1, true)));
    const { first, later } = await fade(r, group, 2);
    for (const pass of VIEWS) {
      expect(later[pass], pass).toHaveLength(2);
      expect(later[pass]!.filter((d) => d.endsWith("/6")), pass).toHaveLength(1);
      expect(first[pass], pass).toEqual(later[pass]);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("asks again when the material's texture arrives after the batch was made", async () => {
    const r = (reach.now = new CoreReach());
    const png = await image();
    let group!: LODGroup;
    let arrive!: () => void;
    const late = new Promise<void>((done) => (arrive = done));
    const load = globalThis.fetch;
    // (the image's bytes come when the test says)
    const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
      if (String(args[0]).startsWith("data:image/png")) await late;
      return load(...args);
    });
    await r.start("High", { "opaque.gltf": quad(), "a.png": png, "map.material.json": material({ texture: "a.png" }) }, async () => void (group = await tree(0, false, { material: "map.material.json" })));
    expect(fetching.mock.calls.some((call) => String(call[0]).startsWith("data:image/png"))).toBe(true);
    const before = r.pipelines("geometry");
    arrive();
    for (let i = 0; i < 200 && r.pipelines("geometry").length === before.length; i++) await r.frames(1);
    await r.settle();
    const { first, later } = await fade(r, group, 1);
    for (const pass of VIEWS) {
      expect(later[pass], pass).toHaveLength(2);
      expect(first[pass], pass).toEqual(later[pass]);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("asks again on another device", async () => {
    const r = (reach.now = new CoreReach());
    let group!: LODGroup;
    await r.start("High", { "opaque.gltf": quad() }, async () => void (group = await tree(0, false)));
    r.host.attachNullDevice();
    await r.redraw();
    const { first, later } = await fade(r, group, 1);
    for (const pass of VIEWS) {
      expect(later[pass], pass).toHaveLength(2);
      expect(first[pass], pass).toEqual(later[pass]);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);
});
