// A World's crowds on the core frame (task D8c′): from the port the crowds plugin writes, and from an `engine.Crowd` of a
// scene, to the core's rows, its bake buffer and its draws, over the null-device build. The model and its bakes are the
// crowds3d fixture's. The null device runs no compute, so a draw's instances are not known here (they are the cull's,
// `render-core/tests/crowds_twin.rs`): a tier's draw is told by the pipeline it has of its own.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { decodeCrowdClips, encodeCrowdClips } from "../../../models/crowd/clipsFile";
import { decodeImpostor, encodeImpostor } from "../../../models/crowd/impostor";
import { decodeVat, encodeVat } from "../../../models/crowd/vat";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { bakeCrowd } from "../../../../plugins/crowds/editor/bakeCrowd";
import { readBakeModel } from "../../../../plugins/crowds/editor/bakePorts";
import { addArchetype } from "../../../../plugins/crowds/editor/crowdSetEdits";
import { emptyCrowdSet } from "../../../../plugins/crowds/runtime/format";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { CrowdFrame, crowdFramesOf, type CrowdFrameArchetype } from "../../crowds/frames";
import { AGENT_FLAGS, writeAgentRow } from "../../crowds/layout";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { CROWD_AGENT, CROWD_ARCHETYPE, CROWD_ARCHETYPE_FLAGS, CROWD_LOD_IMPOSTOR, CROWD_LOD_LOD0, CROWD_LOD_VAT, MATERIAL, STATUS_OK, TABLE_CROWD_ARCHETYPE, TABLE_MATERIAL } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { BUFFER_USAGE } from "../HostBuffers";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { registerMaterialFeatures } from "./materialResolvers";
import "./parts";

const FIXTURE = new URL("../../../../../tools/render-core-frame/fixtures/crowds3d/", import.meta.url);
const data = (path: string): string => `data:application/octet-stream;base64,${readFileSync(new URL(path, FIXTURE)).toString("base64")}`;
const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, FIXTURE), "utf8"));
const WALKER = "models/walker.glb", WALK = "asset:models/walker.glb#Walk";

/** Just enough DOM for a surface in Node (as `worldRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let host: CoreHost | null = null;
let unregister: () => void = () => {};
let surface: CoreSurface | null = null;
let tier = "";
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

let project: Record<string, unknown> = {};
/** What the project holds: the walker, its bakes under two models' names, and an empty scene. */
function assets(more: Record<string, unknown> = {}): void {
  const files: Record<string, unknown> = { "s.json": { format: "myco.scene@1", nodes: [] }, "other.glb": data(WALKER) };
  for (const kind of ["", ".crowdclips", ".crowdvat", ".crowdimpostor"]) files[`${WALKER}${kind}`] = data(`${WALKER}${kind}`);
  Assets.clearSources();
  Assets.addSource(Assets.fromObject((project = { ...files, ...more })));
}

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Graphics.virtualShadows = false; // the cascades: the virtual maps have tests of their own
  assets();
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  unregister = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
  });
});

afterEach(() => {
  surface?.dispose();
  surface = host = null;
  unregister();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

async function frame(s: CoreSurface, world: World): Promise<void> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
}

/** Frames until the crowds' agents are in the core's list (their model and bakes load over a few turns). */
async function until(s: CoreSurface, world: World, ready = (): boolean => drawnAgents().length > 0): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await frame(s, world);
    if (ready()) return;
  }
  throw new Error("the crowd was not drawn");
}

const archetype = (over: Partial<CrowdFrameArchetype> = {}): CrowdFrameArchetype => ({
  model: WALKER,
  tints: Float32Array.of(1, 1, 1),
  variants: 1,
  slots: 1,
  clips: [WALK],
  palettes: `${WALKER}.crowdclips`,
  vat: `${WALKER}.crowdvat`,
  impostor: `${WALKER}.crowdimpostor`,
  radius: 0.4,
  ...over,
});

/** A running crowd, as the plugin adds one: an agent a tier of `tiers`, 1 m apart from x `x`. */
function crowd(world: World, tiers: readonly number[], x = 0, a = archetype()): CrowdFrame {
  const f = new CrowdFrame(tiers.length, [a]);
  tiers.forEach((t, i) => writeAgentRow(f.f32, f.u32, i, x + i, 0, 5, 0.25, 0, 0, 0.5, 0, 0, 0, t, 1, 0, AGENT_FLAGS.CASTS));
  f.count = tiers.length;
  f.version++;
  crowdFramesOf(world).add(f);
  return f;
}

/** A camera at (0, 1, -5) looking along +Z, drawing in `rect` (x, y, width, height of the canvas). */
function camera(rect: readonly [number, number, number, number] = [0, 0, 1, 1]): void {
  const node = GameObject.create("camera");
  node.transform!.position.set(0, 1, -5);
  node.addBehavior(Camera, { projection: "perspective", viewportPosition: { x: rect[0], y: rect[1] }, viewportSize: { x: rect[2], y: rect[3] } } as never);
}

interface AgentRow {
  readonly x: number;
  readonly tier: number;
  readonly archetype: number;
  readonly flags: number;
}

/** This frame's agents that are not hidden. */
function drawnAgents(): AgentRow[] {
  const t = host!.table(CROWD_AGENT), out: AgentRow[] = [];
  for (let i = 0; i < (host!.settings.crowdAgentCount ?? 0); i++) {
    if (!(t.flags[i]! & AGENT_FLAGS.HIDDEN)) out.push({ x: t.position[i * 3]!, tier: (t.look[i]! >>> 16) & 0xff, archetype: t.archetype[i]!, flags: t.flags[i]! });
  }
  return out;
}

/** The live archetype rows. */
function archetypes(): number[] {
  const t = host!.table(CROWD_ARCHETYPE), out: number[] = [];
  for (let row = 1; row < t.flags.length; row++) if (t.flags[row]! & CROWD_ARCHETYPE_FLAGS.LIVE) out.push(row);
  return out;
}

/** The pipelines of the draws of `pass` in the last frame. */
const pipelines = (s: CoreSurface, pass: string): string[] => s.diagnostics().draws!.filter((d) => d.pass === pass).map((d) => d.pipeline);
const live = (table: number): number => (table < 16 ? host!.diagnostics().rowsLive[table]! : host!.diagnostics().rowsLiveHigh[table - 16]!);
/** Frames in which every pipeline a new draw needs is made (a few a frame). */
const PIPELINES = 12;
const said = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("crowds:"));

describe("a World's crowds on the core frame (task D8c′)", () => {
  it("draws a crowd by its tiers: its agents, its archetype, its bake and its materials, in the geometry and lit passes", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    await frame(s, world);
    const materials = live(TABLE_MATERIAL);
    expect([pipelines(s, "geometry"), pipelines(s, "colour")]).toEqual([[], []]);
    crowd(world, [1, 2, 3, 4]);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);

    expect(drawnAgents().map((a) => [a.x, a.tier])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]]);
    const [row] = archetypes(), t = host!.table(CROWD_ARCHETYPE), m = host!.table(MATERIAL);
    expect(drawnAgents().map((a) => a.archetype)).toEqual([row, row, row, row]);
    const slots = Array.from(t.meshes.subarray(row! * 5, row! * 5 + 5));
    expect([0, 1, 2, 3, 4].filter((slot) => slots[slot] !== 0)).toEqual([CROWD_LOD_LOD0, CROWD_LOD_VAT, CROWD_LOD_IMPOSTOR]);
    expect([t.size[row! * 2], t.lod1[row!], t.maxDistance[row!]]).toEqual([Math.fround(0.4), 15, 0]);
    expect(t.clips[row!]).not.toBe(0);
    expect(live(TABLE_MATERIAL)).toBe(materials + 2);
    expect(m.baseColor[t.material[row!]! * 4]).toBeCloseTo(0.8, 5); // the walker's own colour
    expect(m.alphaCutoff[t.impostorMaterial[row!]!]).toBe(0.5); // the card's cut-out

    // tiers 1 and 2 share the one skinned mesh; the vertex-animated and the cards have a pipeline each
    for (const pass of ["geometry", "colour"]) {
      expect(pipelines(s, pass), pass).toHaveLength(3);
      expect(new Set(pipelines(s, pass)).size, pass).toBe(3);
    }
    expect(said()).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("is full"))).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect(s.diagnostics().features.coreFrame!.cannotDraw).not.toContain("crowds");
  });

  it("counts a draw for each level of detail of each archetype in each camera's list: none is left out", async () => {
    const world = World.require();
    // the most archetypes a frame draws, in three cameras side by side, and no mesh renderer whose draws leave room
    for (let i = 0; i < 3; i++) camera([i / 3, 0, 1 / 3, 1]);
    const s = await start(world);
    for (let i = 0; i < 64; i++) crowd(world, [1, 3, 4], i * 0.01);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("the render core reported"))).toEqual([]);
    expect(pipelines(s, "geometry")).toHaveLength(3 * 64 * 3); // (the lit pass draws the same list, over the background)
  });

  it("casts a crowd's shadow in the sun's cascades", async () => {
    const world = World.require();
    camera();
    const sun = GameObject.create("sun");
    sun.transform!.eulerAngles = [0.9, -0.5, 0];
    sun.addBehavior(Light, { type: "directional", castShadows: true, sun: true } as never);
    GameObject.create("floor").addBehavior(MeshRenderer, { mesh: "builtin:plane", castShadows: false } as never);
    const s = await start(world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    const shadows = (): string[] => s.diagnostics().draws!.filter((d) => d.pass.startsWith("shadow")).map((d) => d.pipeline);
    expect(shadows()).toEqual([]);
    crowd(world, [1, 3, 4]);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect(new Set(shadows()).size).toBe(3); // a pipeline a tier, in each cascade the crowd reaches
  });

  it("keeps the running crowd drawn in every frame while another starts, and says every row is new once", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 4]);
    await until(s, world);
    expect(drawnAgents().every((a) => a.flags & AGENT_FLAGS.NEW)).toBe(true); // the first frame of a layout
    await frame(s, world);
    expect(drawnAgents().some((a) => a.flags & AGENT_FLAGS.NEW)).toBe(false);
    const was = host!.table(CROWD_ARCHETYPE).clips[archetypes()[0]!]!;

    crowd(world, [3], 10);
    const counts: number[] = [], fresh: number[] = [];
    for (let i = 0; i < 6; i++) {
      await frame(s, world);
      counts.push(drawnAgents().length);
      fresh.push(drawnAgents().filter((a) => a.flags & AGENT_FLAGS.NEW).length);
    }
    expect(counts).toEqual([2, 3, 3, 3, 3, 3]); // the frame the new bake is given in draws the frame before's rows
    expect(fresh).toEqual([0, 3, 0, 0, 0, 0]);
    expect(archetypes()).toHaveLength(2);
    const clips = archetypes().map((row) => host!.table(CROWD_ARCHETYPE).clips[row]!);
    expect(clips[0]).toBe(clips[1]); // one bake for both
    expect(clips[0]).not.toBe(was);
  });

  it("gives everything back when the last crowd stops: its rows, its materials and its bake", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    await frame(s, world);
    const materials = live(TABLE_MATERIAL), rows = live(TABLE_CROWD_ARCHETYPE);
    const f = crowd(world, [1, 3, 4]);
    await until(s, world);
    const buffer = host!.table(CROWD_ARCHETYPE).clips[archetypes()[0]!]!;
    expect(live(TABLE_CROWD_ARCHETYPE)).toBe(rows + 1);
    crowdFramesOf(world).remove(f);
    for (let i = 0; i < 3; i++) await frame(s, world);
    expect([live(TABLE_CROWD_ARCHETYPE), live(TABLE_MATERIAL)]).toEqual([rows, materials]);
    expect(host!.settings.crowdAgentCount ?? 0).toBe(0);
    expect(coreBuffers(host!).write(buffer, 0, new Uint8Array(4))).not.toBe(0); // the handle is dead
    // and it comes back
    crowdFramesOf(world).add(f);
    await until(s, world);
    expect(drawnAgents()).toHaveLength(3);
  });

  it("gives the bake again to a device that replaced the first", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 3, 4]);
    await until(s, world);
    const was = host!.table(CROWD_ARCHETYPE).clips[archetypes()[0]!]!;
    host!.deviceReplacedElsewhere(); // as the worker's page half says it
    await frame(s, world);
    expect(drawnAgents()).toEqual([]); // no row names the buffer that went
    await frame(s, world);
    expect(drawnAgents()).toHaveLength(3);
    expect(drawnAgents().every((a) => a.flags & AGENT_FLAGS.NEW)).toBe(true);
    expect(host!.table(CROWD_ARCHETYPE).clips[archetypes()[0]!]).not.toBe(was);
  });

  it("says once, by name, a model with no baked clips, and draws the other crowds", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1], 0, archetype({ model: "other.glb", palettes: "other.glb.crowdclips", vat: "other.glb.crowdvat", impostor: "other.glb.crowdimpostor" }));
    crowd(world, [1], 10);
    await until(s, world);
    for (let i = 0; i < 3; i++) await frame(s, world);
    expect(said()).toEqual([expect.stringMatching(/other\.glb has no baked clips .*; run Bake crowd on its crowd set\.$/)]);
    expect(drawnAgents().map((a) => a.x)).toEqual([10]);
  });

  it("draws the model's own surface while the material its import settings name gives none, and that material once it does (H6)", async () => {
    const files: Record<string, unknown> = { [`${WALKER}.meta.json`]: { format: "myco.import@1", materials: { Walker: "gone.material.json" } } };
    Assets.addSource(Assets.fromObject(files));
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1]);
    await until(s, world);
    const colour = (): number[] => {
      const m = host!.table(CROWD_ARCHETYPE).material[archetypes()[0]!]! & 0x3fffff, t = host!.table(MATERIAL);
      return [...Array.from(t.baseColor.subarray(m * 4, m * 4 + 3)), t.roughness[m]!];
    };
    // the walker's own "Walker": its colour and roughness in the glTF
    expect(colour()).toEqual([0.8, 0.8, 0.8, 0.7].map(Math.fround));
    files["gone.material.json"] = { format: "myco.material@1", color: "#00ff00", roughness: 0.25 };
    Assets.notifyChanged("gone.material.json");
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect(colour()).toEqual([0, 1, 0, 0.25]);
  });

  /** The walker with `to` in the place of `from` in its JSON (as long as it). */
  function edited(from: string, to: string): string {
    const bytes = readFileSync(new URL(WALKER, FIXTURE)), at = bytes.indexOf(from);
    expect([at > 0, to.length]).toEqual([true, from.length]);
    bytes.write(to, at, "utf8");
    return `data:application/octet-stream;base64,${bytes.toString("base64")}`;
  }

  /** What the crowd's one archetype row draws: its mesh's corners, its material's roughness, its bake, and whether it has cards. */
  function drawnWith(): { corners: number; roughness: number; bake: number; cards: boolean } {
    const row = archetypes()[0]!, t = host!.table(CROWD_ARCHETYPE), material = t.material[row]! & 0x3fffff;
    return { corners: t.meshes[row * 5]! & 0x3fffff, roughness: host!.table(MATERIAL).roughness[material]!, bake: t.clips[row]!, cards: t.impostorMaterial[row] !== 0 };
  }

  it("follows a reloaded model: its new mesh and material, the old ones drawn whole until those are in (H7)", async () => {
    const files: Record<string, unknown> = {};
    Assets.addSource(Assets.fromObject(files));
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 3, 4]);
    await until(s, world);
    for (let i = 0; i < 3; i++) await frame(s, world);
    const was = drawnWith(), rows = [live(TABLE_CROWD_ARCHETYPE), live(TABLE_MATERIAL)];
    expect(was).toMatchObject({ corners: 216, roughness: Math.fround(0.7), cards: true });

    // the model alone, imported again with fewer triangles
    files[WALKER] = edited('"count":216', '"count":108');
    Assets.notifyChanged(WALKER);
    let turned = false;
    for (let i = 0; i < 400 && !turned; i++) {
      await frame(s, world);
      expect(drawnAgents(), `drawn whole in frame ${i}`).toHaveLength(3);
      const now = drawnWith();
      turned = now.bake !== was.bake;
      expect(now.corners, "the mesh is its bake's").toBe(turned ? 108 : 216);
    }
    expect(turned).toBe(true);
    expect([live(TABLE_CROWD_ARCHETYPE), live(TABLE_MATERIAL)], "the old rows went").toEqual(rows);

    files[WALKER] = edited('"roughnessFactor":0.7', '"roughnessFactor":0.3');
    Assets.notifyChanged(WALKER);
    const half = drawnWith();
    for (let i = 0; i < 400 && drawnWith().bake === half.bake; i++) {
      expect(drawnWith(), "the old surface on the old mesh").toEqual(half);
      await frame(s, world);
    }
    expect(drawnWith()).toMatchObject({ corners: 216, roughness: Math.fround(0.3), cards: true });
    expect([live(TABLE_CROWD_ARCHETYPE), live(TABLE_MATERIAL)]).toEqual(rows);
    // and it settles
    const { bake } = drawnWith();
    for (let i = 0; i < 5; i++) await frame(s, world);
    expect(drawnWith().bake).toBe(bake);
    expect(error).not.toHaveBeenCalled();
  });

  it("follows its model's bakes: one made while it runs is drawn, and one made again takes the old one's place (H7)", async () => {
    const files: Record<string, unknown> = {}, BAKE = "late.glb.crowdclips", CARDS = "late.glb.crowdimpostor";
    Assets.addSource(Assets.fromObject(files));
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 3, 4], 0, archetype({ palettes: BAKE, vat: "late.glb.crowdvat", impostor: CARDS }));
    for (let i = 0; i < 20; i++) await frame(s, world);
    expect(drawnAgents()).toEqual([]);
    expect(said()).toEqual([expect.stringContaining("run Bake crowd on its crowd set")]);

    files[BAKE] = data(`${WALKER}.crowdclips`);
    Assets.notifyChanged(BAKE);
    await until(s, world);
    const was = drawnWith();
    expect(was.cards).toBe(false);
    files[CARDS] = data(`${WALKER}.crowdimpostor`);
    Assets.notifyChanged(CARDS);
    for (let i = 0; i < 400 && !drawnWith().cards; i++) {
      await frame(s, world);
      expect(drawnAgents()).toHaveLength(3);
    }
    expect(drawnWith()).toMatchObject({ corners: was.corners, cards: true });
    // a bake that cannot be read leaves the one it has
    files[BAKE] = "data:application/octet-stream;base64,AAAA";
    Assets.notifyChanged(BAKE);
    for (let i = 0; i < 60; i++) await frame(s, world);
    expect(drawnAgents()).toHaveLength(3);
    expect(said()).toHaveLength(2);
  });

  const CLIPS = `${WALKER}.crowdclips`, VAT = `${WALKER}.crowdvat`, IMPOSTOR = `${WALKER}.crowdimpostor`;

  /** The walker's three bake files as another bake writes them: taller by `by`, and its cards of another colour. */
  function rebaked(by: number): readonly (readonly [path: string, file: string])[] {
    const file = (path: string): Uint8Array => new Uint8Array(readFileSync(new URL(path, FIXTURE)));
    const taller = <T extends { readonly rows: Float32Array }>(p: T): T => ({ ...p, rows: p.rows.map((v) => v * by) });
    const clips = decodeCrowdClips(file(CLIPS))!, vat = decodeVat(file(VAT))!, impostor = decodeImpostor(file(IMPOSTOR))!;
    const { reduced } = clips;
    const url = (bytes: Uint8Array): string => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
    return [
      [CLIPS, url(encodeCrowdClips({ palettes: taller(clips.palettes), reduced: reduced && { ...reduced, palettes: taller(reduced.palettes) } }))],
      [VAT, url(encodeVat({ ...vat, positions: vat.positions.map((v) => v * by) }))],
      [IMPOSTOR, url(encodeImpostor({ ...impostor, color: impostor.color.map((v) => v ^ 1) }))],
    ];
  }

  /** A running crowd of the walker, its files to change, and what each frame draws it with. */
  async function running(): Promise<{ files: Record<string, unknown>; s: CoreSurface; world: World; bakes: number[]; step: (frames: number) => Promise<void> }> {
    const files: Record<string, unknown> = {};
    Assets.addSource(Assets.fromObject(files));
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 3, 4]);
    await until(s, world);
    const bakes = [drawnWith().bake];
    const step = async (frames: number): Promise<void> => {
      for (let i = 0; i < frames; i++) {
        await frame(s, world);
        expect(drawnAgents(), "the crowd stays drawn").toHaveLength(3);
        const { bake } = drawnWith();
        if (bake !== bakes[bakes.length - 1]) bakes.push(bake);
      }
    };
    await step(3);
    return { files, s, world, bakes, step };
  }

  it("takes the editor's Bake crowd up when all of it is written, once, however slow its writes, and what there is when one throws (H8)", async () => {
    const { files, bakes, step } = await running();
    const added = addArchetype(emptyCrowdSet(), WALKER), set = { ...added, archetypes: added.archetypes.map((a) => ({ ...a, clips: [{ name: "walk", clip: WALK, speed: 1 }] })) };
    const full = { throws: "" };
    const ports = {
      loadModel: readBakeModel,
      loadClip: async () => null,
      writeBinary: async (path: string, bytes: Uint8Array): Promise<void> => {
        if (path === full.throws) throw new Error("the disk is full");
        files[path] = `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
        Assets.notifyChanged(path);
        await step(60);
        expect(bakes, `after ${path}`).toHaveLength(full.throws === "" ? 1 : 2);
      },
    };
    expect((await bakeCrowd(set, ports)).files).toEqual([CLIPS, VAT, IMPOSTOR]);
    await step(10); // its end: no quiet time is waited out
    expect(bakes).toHaveLength(2);
    full.throws = IMPOSTOR;
    await expect(bakeCrowd(set, ports)).rejects.toThrow("the disk is full");
    await step(10);
    expect(bakes).toHaveLength(3);
    await step(60);
    expect(bakes).toHaveLength(3);
    expect(said()).toEqual([]);
  }, 60_000);

  it("takes a bake written by another tool up whole, once, though it writes over some frames (H8)", async () => {
    const { files, bakes, step } = await running();
    for (const [path, file] of rebaked(1.5)) {
      files[path] = file;
      Assets.notifyChanged(path);
      if (path !== IMPOSTOR) await step(6);
      expect(bakes, `after ${path}`).toHaveLength(1);
    }
    await step(60);
    expect(bakes).toHaveLength(2);
    expect(said()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("reads the files as they stand each time they are quiet: another tool slower than that shows a mix, which its last file sets right", async () => {
    const { files, bakes, step } = await running();
    let read = 1;
    for (const [path, file] of rebaked(1.5)) {
      files[path] = file;
      Assets.notifyChanged(path);
      await step(20);
      expect(bakes, `soon after ${path}`).toHaveLength(read);
      await step(40);
      expect(bakes, `after ${path}`).toHaveLength(++read);
    }
    expect(said()).toEqual([]);
  });

  it("takes a bake written by another tool of which only the changed files are announced, the impostor the same (H11)", async () => {
    const { files, bakes, step } = await running();
    for (const [path, file] of rebaked(1.5).slice(0, 2)) {
      files[path] = file;
      Assets.notifyChanged(path);
      await step(3);
    }
    expect(bakes).toHaveLength(1);
    await step(60);
    expect(bakes).toHaveLength(2);
    expect(said()).toEqual([]);
  });

  it("keeps the bake it draws while a file of it cannot be read, said once; a tier whose file is gone goes (H8)", async () => {
    const { files, bakes, step } = await running();
    for (let i = 0; i < 2; i++) {
      files[IMPOSTOR] = "data:application/octet-stream;base64,AAAA";
      Assets.notifyChanged(IMPOSTOR);
      await step(40);
    }
    expect([bakes.length, drawnWith().cards]).toEqual([1, true]);
    expect(said()).toEqual([expect.stringContaining(IMPOSTOR)]);
    delete files[IMPOSTOR];
    delete project[IMPOSTOR];
    Assets.notifyChanged(IMPOSTOR);
    await step(40);
    expect([bakes.length, drawnWith().cards]).toEqual([2, false]);
  });

  it("draws the crowd again soon though there is no room for its new bake beside the old one, and says when there is none at all (H10)", async () => {
    const { files, s, world, bakes } = await running();
    const buffers = coreBuffers(host!), others: number[] = [];
    for (let b = buffers.alloc(16, BUFFER_USAGE.COPY_DST); b !== 0; b = buffers.alloc(16, BUFFER_USAGE.COPY_DST)) others.push(b);
    const again = async (by: number, frames: number): Promise<number[]> => {
      for (const [path, file] of rebaked(by)) {
        files[path] = file;
        Assets.notifyChanged(path);
      }
      const counts: number[] = [];
      for (let i = 0; i < frames; i++) {
        await frame(s, world);
        counts.push(drawnAgents().length);
      }
      return counts;
    };
    const counts = await again(1.5, 60);
    expect(counts.filter((n) => n === 0).length, "frames hidden").toBeLessThanOrEqual(2);
    expect(counts[59]).toBe(3);
    expect(drawnWith().bake).not.toBe(bakes[0]);
    expect(said()).toEqual([]);

    // none at all: the slot the old bake leaves is taken by another
    const free = vi.spyOn(buffers, "free").mockImplementationOnce((buffer) => {
      const status = buffers.free(buffer);
      others.push(buffers.alloc(16, BUFFER_USAGE.COPY_DST));
      return status;
    });
    expect((await again(2, 60))[59]).toBe(0);
    expect(free).toHaveBeenCalled();
    expect(said()).toEqual([expect.stringContaining("no room for the crowds' bakes")]);
    buffers.free(others.pop()!);
    for (let i = 0; i < 4; i++) await frame(s, world);
    expect(drawnAgents()).toHaveLength(3);
  });

  it("draws a model with no vertex animation or impostor on every tier with its skinned mesh, with no card material", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 3, 4], 0, archetype({ vat: "none.crowdvat", impostor: "none.crowdimpostor" }));
    await until(s, world);
    const row = archetypes()[0]!, t = host!.table(CROWD_ARCHETYPE);
    expect(Array.from(t.meshes.subarray(row * 5 + 1, row * 5 + 5))).toEqual([0, 0, 0, 0]);
    expect(t.impostorMaterial[row]).toBe(0);
    expect(drawnAgents()).toHaveLength(3);
    expect(said()).toEqual([]);
  });

  it("says once a material, by name, that a displacement is not applied on a crowd, and nothing of fragment code", async () => {
    const layer = (owner: string, slot: "vertex.position" | "albedoBlock", wgsl: string): (() => void) =>
      registerMaterialFeatures({ name: owner, plugin: { owner, slots: [{ slot, wgsl }] }, claims: (source) => source.kind === "surface" });
    const removers = [layer("tinted", "albedoBlock", "surface.albedo *= 0.5;")];
    try {
      const world = World.require();
      camera();
      const s = await start(world);
      crowd(world, [1, 3, 4]);
      await until(s, world);
      for (let i = 0; i < 3; i++) await frame(s, world);
      expect(said()).toEqual([]);
      removers.push(layer("swaying", "vertex.position", "vertex.pos_local.x += 0.125;"));
      for (let i = 0; i < 5; i++) await frame(s, world);
      // the agents' material and the cards'
      expect(said()).toHaveLength(2);
      for (const line of said()) expect(line).toMatch(/crowds: the material "[^"]*" of models\/walker\.glb has vertex code: a displacement by it is not applied on a crowd, in view or in shadow/);
      expect(new Set(said()).size).toBe(2);
    } finally {
      for (const remove of removers) remove();
    }
  });

  it("released after the device was replaced, frees no buffer another owner was given since", async () => {
    const world = World.require();
    camera();
    const s = await start(world);
    const f = crowd(world, [1]);
    await until(s, world);
    const buffers = coreBuffers(host!), usage = BUFFER_USAGE.COPY_DST;
    expect(host!.attachNullDevice()).toBe(STATUS_OK);
    // every slot is taken again, the bake's among them, before the crowd's rows see a frame
    const others: number[] = [];
    for (let b = buffers.alloc(16, usage); b !== 0; b = buffers.alloc(16, usage)) others.push(b);
    expect(others).toHaveLength(64);
    const rows = live(TABLE_CROWD_ARCHETYPE);
    crowdFramesOf(world).remove(f);
    s.sync(world);
    expect(live(TABLE_CROWD_ARCHETYPE)).toBe(rows - 1); // its row was given back, and with it the bake's handle
    for (const b of others) expect(buffers.write(b, 0, new Uint8Array(4))).toBe(STATUS_OK);
  });

  it("tells the crowds the render origin and what the main view sees", async () => {
    const world = World.require();
    camera(); // at (0, 1, -5), looking along +z
    const s = await start(world);
    const frames = crowdFramesOf(world);
    const f = crowd(world, [1]);
    await until(s, world);
    expect(Array.from(frames.origin)).toEqual([0, 0, 0]);
    expect([frames.view!.inView(0, 1, 5), frames.view!.inView(0, 1, -20), frames.view!.inView(100, 1, 5)]).toEqual([true, false, false]);
    frames.remove(f);
    await frame(s, world);
    expect(frames.view).toBeNull();
  });

  it.each([WALKER, `${WALKER}#Walker`])("allocates nothing in a steady frame (%s: H9)", async (model) => {
    const world = World.require();
    camera();
    const s = await start(world);
    crowd(world, [1, 2, 3, 4], 0, archetype({ model }));
    await until(s, world);
    const steady = (): void => {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
    };
    for (let i = 0; i < 200; i++) steady();
    expect(await steadyAllocations(/crowdRows|crowds[\\/]agents|scene[\\/]models/, steady, { tries: 40 })).toEqual([]);
    expect(drawnAgents()).toHaveLength(4);
  }, 120_000);

  it("draws the crowd of a scene: the crowds3d fixture's Crowd component, through the plugin", async () => {
    const files: Record<string, unknown> = {};
    for (const path of ["scenes/main.scene.json", "crowd/walkers.crowdset.json", "crowd/lanes.crowdlanes.json", "materials/floor.material.json"]) files[path] = json(path);
    assets(files);
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/main.scene.json");
    const world = engine.world, s = await start(world);
    engine.step(1 / 60);
    const agents = 42; // the fixture's
    for (let i = 0; i < 400 && drawnAgents().length < agents; i++) {
      engine.step(0);
      s.sync(world);
      s.render(world);
      await tick();
    }
    expect(drawnAgents()).toHaveLength(agents);
    expect([1, 2, 3, 4].map((t) => drawnAgents().filter((a) => a.tier === t).length)).toEqual([8, 8, 10, 16]);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect([pipelines(s, "geometry").length, pipelines(s, "colour").length]).toEqual([4, 4]); // its three meshes, and the floor
    expect(said()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});
