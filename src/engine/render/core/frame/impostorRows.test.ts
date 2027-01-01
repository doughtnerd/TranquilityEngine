// A model's baked impostor on the core frame's path (ADR 0770; task D14 part 2 of CM3), from a real World on the null
// device (`coreReach.testSupport.ts`): a model of two meshes, two mesh levels each, and an impostor at group level 2,
// in an `LODGroup`. What is read back is the core's own tables (each row's batch a level and its caster's, the card's
// batch and material row), the bytes the core was given for the material's block, and the draw log.
//
// The rules stated here are `worldRows.ts`' ("Impostors") and `impostorRows.ts`': from the impostor's level on the
// first mesh that carries it draws the card and the others nothing; the card's batch is flagged `IMPOSTOR`, is its
// own fading twin and is never GPU-culled; the casters stay the last mesh level's; until the atlases are whole, and
// after a replaced device until they are back, the last mesh level stands in.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject } from "../../../index";
import { modelImpostor } from "../../../models/impostor";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MATERIAL_FLAGS, MATERIAL_SAMPLER, MATERIAL_SURFACE_OPAQUE, MESH, SHADING_MODEL_IMPOSTOR, SURFACE_FLAGS, TABLE_BATCH, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH } from "../abi";
import type { CoreDraw } from "../DrawLog";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { CASTER, CoreReach, everyOf, image, quad, renderer } from "./coreReach.testSupport";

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
/** The bake: a hemisphere of 4 × 4 frames in a 10-pixel atlas (two whole pixels a frame), about a sphere off the origin. */
const BAKE = { layout: "hemisphere", frames: 4, resolution: 10, center: [0, 0.25, 0], radius: 0.75, roughness: 0.7, metallic: 0.1, key: "k" } as const;
const CASTERS = ["sun", "spot", "point"] as const;
const LEVELS = 8;

async function files(atlases: readonly string[] = [COLOUR, NORMAL]): Promise<Record<string, unknown>> {
  const png = await image();
  return { "opaque.gltf": quad(), ...Object.fromEntries(atlases.map((path) => [path, png])) };
}

/**
 * The tree: a trunk (the quad's two triangles; its coarser level one) and its leaves (one triangle; its coarser level
 * another mesh of one), and the model's impostor at group level 2, on both. In an `LODGroup` of three levels held at
 * `level`, crossfading when `fade`.
 */
async function tree(level: number, fade = false): Promise<{ node: GameObject; group: LODGroup; renderer: MeshRenderer }> {
  await loadModel("opaque.gltf");
  const whole = meshesIfLoaded("opaque.gltf")![0]!;
  const impostor = modelImpostor(TREE, BAKE, 2);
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
  injected.set(TREE, [part("trunk", whole.data.indices as Uint32Array), part("leaves", whole.data.indices.slice(3) as Uint32Array)]);
  const node = GameObject.create("group");
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.01], size: 1, fade: fade ? "crossfade" : "none", fadeDuration: 0.5 } as never) as LODGroup;
  group.forceLevel = level;
  return { node, group, renderer: renderer(TREE, {}, 0, node) };
}

/** What the core's tables hold of `renderer`'s rows and of the card. */
function rows(r: CoreReach, renderer: MeshRenderer) {
  const host = r.host;
  const d = host.table(DRAWABLE), b = host.table(BATCH), m = host.table(MESH);
  const flagsOf = (batch: number): number => b.flags[batch]!;
  const indicesOf = (batch: number): number => m.indexCount[b.mesh[batch]! & HANDLE_INDEX_MASK]!;
  const own: { level: number[]; caster: number[] }[] = [];
  for (let row = 1; row < d.owner.length; row++) {
    if (d.owner[row] !== renderer.node.entity || (d.flags[row]! & DRAWABLE_FLAGS.LIVE) === 0) continue;
    own.push({ level: Array.from(d.levelBatch.subarray(row * LEVELS, row * LEVELS + LEVELS)), caster: Array.from(d.casterBatch.subarray(row * LEVELS, row * LEVELS + LEVELS)) });
  }
  // the trunk's row is the one whose level 0 draws two triangles
  own.sort((x, y) => indicesOf(y.level[0]!) - indicesOf(x.level[0]!));
  const cards: number[] = [];
  for (let batch = 1; batch < b.flags.length; batch++) if ((b.flags[batch]! & (BATCH_FLAGS.LIVE | BATCH_FLAGS.IMPOSTOR)) === (BATCH_FLAGS.LIVE | BATCH_FLAGS.IMPOSTOR)) cards.push(batch);
  return { trunk: own[0]!, leaves: own[1]!, count: own.length, cards, flagsOf, indicesOf };
}

/**
 * The draws of a pass by the frame they were made in, oldest first: each frame's index counts, sorted, as text. In a
 * view a mesh's batch is drawn by the GPU's cull, an indirect draw whose count is the GPU's (0 in the log), and the
 * card by a draw of its own six indices: "0,0" is the two meshes, "6" the card, "0,0,6" all three. A shadow map's
 * draws are direct: 3 for each coarser mesh.
 */
function byFrame(draws: readonly CoreDraw[]): string[] {
  const frames = new Map<number, number[]>();
  for (const d of draws) frames.set(d.frame, [...(frames.get(d.frame) ?? []), d.count]);
  return [...frames.keys()].sort((x, y) => x - y).map((frame) => frames.get(frame)!.sort((x, y) => x - y).join());
}

/** The different frames among `draws` (as {@link byFrame} writes one), sorted. */
const shapes = (draws: readonly CoreDraw[]): string[] => [...new Set(byFrame(draws))].sort();

/** The different index counts among `draws`, sorted. */
const counts = (draws: readonly CoreDraw[]): number[] => [...new Set(draws.map((d) => d.count))].sort((x, y) => x - y);

describe("a model's impostor level, drawn by the core", () => {
  it("draws the card for the first mesh that carries it and nothing for the others, with the impostor's own material row; the casters stay the last mesh level's", async () => {
    const written = vi.spyOn(HostBuffers.prototype, "write");
    const r = (reach.now = new CoreReach());
    let made!: Awaited<ReturnType<typeof tree>>;
    await r.start("High", await files(), async () => void (made = await tree(2)));
    expect(r.refused()).toEqual([]);
    const t = rows(r, made.renderer);
    expect(t.count).toBe(2);
    expect(t.cards).toHaveLength(1);
    const card = t.cards[0]!;

    // the levels: each mesh's own two, then the card for the trunk and nothing for the leaves
    for (const part of [t.trunk, t.leaves]) {
      expect(part.level[0]).not.toBe(0);
      expect(part.level[1]).not.toBe(0);
      expect(part.level[1]).not.toBe(part.level[0]);
      expect((t.flagsOf(part.level[0]!) | t.flagsOf(part.level[1]!)) & BATCH_FLAGS.IMPOSTOR).toBe(0);
      // its casters: each mesh level its own, and from the impostor's level on the last mesh level's
      expect(part.caster).toEqual([part.level[0], ...new Array(LEVELS - 1).fill(part.level[1])]);
    }
    expect(t.trunk.level.slice(2)).toEqual(new Array(LEVELS - 2).fill(card));
    expect(t.leaves.level.slice(2)).toEqual(new Array(LEVELS - 2).fill(0));
    expect([t.indicesOf(t.trunk.level[0]!), t.indicesOf(t.leaves.level[0]!)]).toEqual([6, 3]);

    // the card's batch: instanced, an impostor, its own fading twin; no caster, not GPU-culled, not lightmapped
    const host = r.host, b = host.table(BATCH), m = host.table(MESH);
    expect(t.flagsOf(card)).toBe(BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.IMPOSTOR | BATCH_FLAGS.FADE | BATCH_FLAGS.RECEIVE_SHADOW);
    expect(b.fadeBatch[card]).toBe(card);
    const mesh = b.mesh[card]! & HANDLE_INDEX_MASK;
    expect(b.mesh[card]! >>> 22).toBe(m.gen[mesh]);
    expect([m.vertexCount[mesh], m.indexCount[mesh], b.submeshCount[card], b.materialCount[card]]).toEqual([6, 6, 1, 1]);

    // its material row: an opaque two-sided surface the core composes, the bake's numbers, the impostor's shading
    // model and parameters, the two atlases in the row's own slots 4 and 5, clamped, and the block
    const row = b.material[card]!, mt = host.table(MATERIAL);
    expect([mt.surface[row], mt.flags[row], mt.surfaceFlags[row]! & SURFACE_FLAGS.CORE_COMPOSES]).toEqual([MATERIAL_SURFACE_OPAQUE, MATERIAL_FLAGS.DOUBLE_SIDED, SURFACE_FLAGS.CORE_COMPOSES]);
    expect(Array.from(mt.baseColor.subarray(row * 4, row * 4 + 4))).toEqual([1, 1, 1, 1]);
    expect([mt.metallic[row], mt.roughness[row]]).toEqual([Math.fround(0.1), Math.fround(0.7)]);
    expect([mt.baseColorTexture[row], mt.normalTexture[row], mt.metalRoughTexture[row], mt.emissiveTexture[row], mt.shader[row]]).toEqual([0, 0, 0, 0, 0]);
    expect(mt.shadingModel[row]).toBe(SHADING_MODEL_IMPOSTOR);
    expect(Array.from(mt.shadingParams.subarray(row * 8, row * 8 + 8))).toEqual([4, 2, 1, 0, 0, 0, 0, 0]);
    const textures = Array.from(mt.textures.subarray(row * 8, row * 8 + 8));
    expect(textures.slice(2)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(textures[0]).not.toBe(0);
    expect(textures[1]).not.toBe(0);
    expect(textures[1]).not.toBe(textures[0]);
    const clamped = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
    expect(mt.textureSamplers[row]).toBe(clamped | (clamped << 4));
    const values = Array.from(mt.values.subarray(row * 4, row * 4 + 4));
    expect([values[0] !== 0, values[1]! % 256, values[2], values[3]]).toEqual([true, 0, 32, 0]);
    // the block's bytes, as the core was given them at the place the row names: the sphere, then the atlas's shape
    const block = written.mock.calls.filter((call) => call[0] === values[0] && call[1] === values[1]).at(-1)!;
    expect(Array.from(new Float32Array(block[2].buffer.slice(block[2].byteOffset, block[2].byteOffset + 32)))).toEqual([0, 0.25, 0, 0.75, 4, 2, 1, 0]);

    // the views draw the card alone, with one pipeline; every shadow map draws the two coarser meshes, whole
    for (const pass of ["geometry", "colour"] as const) {
      expect(shapes(r.drawn(pass)), pass).toEqual(["6"]);
      expect(r.pipelines(pass), pass).toHaveLength(1);
    }
    expect(r.reached()).toEqual(everyOf("High"));
    for (const pass of CASTERS) {
      expect(counts(r.drawn(pass)), pass).toEqual([3]);
      expect(r.drewWith(pass, CASTER.FADE), pass).toBe(false);
    }

    // at a mesh level the meshes draw, with other pipelines than the card's (the card's are the impostor kind's)
    const cards = Object.fromEntries((["geometry", "colour"] as const).map((pass) => [pass, r.pipelines(pass)[0]!]));
    made.group.forceLevel = 0;
    await r.redraw();
    for (const pass of ["geometry", "colour"] as const) {
      expect(shapes(r.drawn(pass)), pass).toEqual(["0,0"]);
      expect(r.pipelines(pass), pass).not.toContain(cards[pass]);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("draws the last mesh level in the card's place while an atlas is not there, and says which", async () => {
    const r = (reach.now = new CoreReach());
    let made!: Awaited<ReturnType<typeof tree>>;
    await r.start("High", await files([COLOUR]), async () => void (made = await tree(2)));
    const t = rows(r, made.renderer);
    expect(t.cards).toEqual([]);
    for (const part of [t.trunk, t.leaves]) {
      expect(part.level).toEqual([part.level[0], ...new Array(LEVELS - 1).fill(part.level[1])]);
      expect(part.caster).toEqual(part.level);
    }
    for (const pass of everyOf("High")) expect(counts(r.drawn(pass)), pass).toEqual([pass === "geometry" || pass === "colour" ? 0 : 3]);
    const d = r.host.diagnostics();
    expect([d.errorsReported, d.hostRefusals, d.dispatchesRefused]).toEqual([0, 0, 0]);
    expect(vi.mocked(console.warn).mock.calls.filter((call) => String(call[0]).includes(NORMAL))).toHaveLength(1);
  }, 120_000);

  it("crossfades between the last mesh level and the card in the views, each in its fading batch, while the casters stay whole", async () => {
    const r = (reach.now = new CoreReach());
    let made!: Awaited<ReturnType<typeof tree>>;
    await r.start("High", await files(), async () => void (made = await tree(1, true)));
    expect(r.refused()).toEqual([]);
    expect(shapes(r.drawn("geometry"))).toEqual(["0,0"]);
    r.forget();
    made.group.forceLevel = 2;
    await r.frames(60);
    for (const pass of ["geometry", "colour"] as const) {
      const frames = byFrame(r.drawn(pass));
      // both levels while it fades (the two coarser meshes going, the card coming), then the card alone; never neither
      expect(frames.filter((frame) => frame === "0,0,6").length, pass).toBeGreaterThan(10);
      expect(frames.at(-1), pass).toBe("6");
      expect([...new Set(frames)], pass).toEqual(["0,0,6", "6"]);
      // the card is one batch fading or whole: one pipeline of its own throughout
      expect(new Set(r.drawn(pass).filter((d) => d.count === 6).map((d) => d.pipelineKey)).size, pass).toBe(1);
    }
    // the casters' batch is the same on both sides of the change, so nothing of a shadow fades or moves: the sun's
    // maps draw the coarser meshes whole, and the spot's and the point's, kept while nothing changes, are not drawn
    // again (R136: a kept layer stays true)
    expect(counts(r.drawn("sun"))).toEqual([3]);
    expect([r.drawn("spot").length, r.drawn("point").length]).toEqual([0, 0]);
    for (const pass of CASTERS) expect(r.drewWith(pass, CASTER.FADE), pass).toBe(false);
    const t = rows(r, made.renderer);
    expect(t.trunk.level[2]).toBe(t.cards[0]);
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("after a replaced device draws the last mesh level until the atlases are back, then the card with its block written again", async () => {
    const written = vi.spyOn(HostBuffers.prototype, "write");
    const r = (reach.now = new CoreReach());
    let made!: Awaited<ReturnType<typeof tree>>;
    await r.start("High", await files(), async () => void (made = await tree(1)));
    made.group.forceLevel = 2;
    await r.redraw();
    expect(rows(r, made.renderer).cards).toHaveLength(1);
    r.forget();
    const before = written.mock.calls.filter((call) => call[2].length === 32).length;
    r.host.attachNullDevice();
    await r.frames(2);
    // the frame after the one that found the device gone: no row names the card
    expect(rows(r, made.renderer).trunk.level[2]).toBe(rows(r, made.renderer).trunk.level[1]);
    await r.redraw();
    const t = rows(r, made.renderer);
    expect(t.cards).toHaveLength(1);
    expect(t.trunk.level[2]).toBe(t.cards[0]);
    expect(shapes(r.drawn("geometry"))).toEqual(["6"]);
    expect(written.mock.calls.filter((call) => call[2].length === 32).length).toBeGreaterThan(before);
    const row = r.host.table(BATCH).material[t.cards[0]!]!, mt = r.host.table(MATERIAL);
    expect([mt.values[row * 4] !== 0, mt.textures[row * 8] !== 0, mt.textures[row * 8 + 1] !== 0]).toEqual([true, true, true]);
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("gives the card's rows back with the last renderer of the model, and holds one of each however many draw it", async () => {
    const r = (reach.now = new CoreReach());
    let made!: Awaited<ReturnType<typeof tree>>;
    await r.start("High", await files(), async () => void (made = await tree(2)));
    const live = (): number[] => [TABLE_BATCH, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH].map((table) => r.host.diagnostics().rowsLive[table]!);
    const one = live();
    // a second renderer of the model, in the same group: no batch, material, mesh or submesh row more
    const second = renderer(TREE, {}, 1, made.node);
    await r.redraw();
    expect(live()).toEqual(one);
    expect(rows(r, second).trunk.level[2]).toBe(rows(r, made.renderer).cards[0]);
    // neither draws it any more: the card's batch is gone, and everything of the tree with it
    second.mesh = made.renderer.mesh = "builtin:cube";
    await r.redraw();
    expect(rows(r, made.renderer).cards).toEqual([]);
    const cube = live();
    // ... and back, twice: the same rows each way
    for (let i = 0; i < 2; i++) {
      second.mesh = made.renderer.mesh = TREE;
      await r.redraw();
      expect(live()).toEqual(one);
      second.mesh = made.renderer.mesh = "builtin:cube";
      await r.redraw();
      expect(live()).toEqual(cube);
    }
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("allocates nothing in a steady frame that draws the card", async () => {
    const r = (reach.now = new CoreReach());
    await r.start("High", await files(), async () => void (await tree(2)));
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await r.frames(5);
    expect(await steadyAllocations(/render\/core\/frame\/(impostorRows|worldRows|materialTextures|materialBlocks)\.ts/, () => void r.frames(1), { tries: 40 })).toEqual([]);
    await r.frames(1);
  }, 120_000);
});
