// Room for every draw and every instance of a World on the core frame (ADR 0834; the correctness review's P1, C5 and
// C3), through what the engine runs: a `CoreSurface` over the core's null-device build with the engine's parts, and the
// null device's draw log (`diagnostics().draws`).
//  - A list of a pass draws a range once for each submesh of its batch. Batches that share a mesh of several submeshes
//    need a draw for each of them: the room is counted from the batches' submeshes, by the lists that draw them.
//  - A renderer of a crossfading LOD group is listed twice while it fades (the two levels' copies): the room for
//    instances counts the rows that can fade twice.
//  - No list of such a frame is cut short: the core's error ring holds no record of one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel } from "../../../scene/models";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_COLOUR, PASS_NAME_GEOMETRY, PASS_NAME_SHADOW_FIRST, PASS_NAME_SHADOW_MOST } from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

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

/** The parts of the mesh every test draws: one triangle each, each with a material of its own. */
const PARTS = 300;

/** A glTF of one mesh of `parts` primitives, a triangle each with its own material: one mesh row of `parts` submeshes. */
function manyParts(parts: number): string {
  const position = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const normal = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer);
  const uv = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1]).buffer);
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);
  const buffers = [position, normal, uv, indices];
  const bin = Buffer.concat(buffers);
  let offset = 0;
  const bufferViews = buffers.map((p) => ({ buffer: 0, byteOffset: (offset += p.length) - p.length, byteLength: p.length }));
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Parts", mesh: 0 }],
    materials: Array.from({ length: parts }, (_, i) => ({ name: `part${i}`, pbrMetallicRoughness: { baseColorFactor: [1, (i + 1) / parts, 0, 1] } })),
    meshes: [{ name: "Parts", primitives: Array.from({ length: parts }, (_, i) => ({ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: i })) }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ uri: `data:application/octet-stream;base64,${bin.toString("base64")}`, byteLength: bin.length }],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
}

let host: CoreHost | null = null;
let surface: CoreSurface | null = null;
let off: (() => void) | null = null;
let tier = "";
let warned: string[] = [];
/** A feed that counts wrong, for the tests of a list cut short: changes the capacities the engine's feeds counted. */
let miscount: ((capacities: FrameCapacities) => void) | null = null;

beforeEach(async () => {
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((...words: unknown[]) => void warned.push(words.join(" ")));
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "parts.gltf": manyParts(PARTS) }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  await loadModel("parts.gltf");
  miscount = null;
  // (registered after the engine's parts, so its `prepare` runs after theirs)
  off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return {
      sync() {},
      prepare(capacities) {
        miscount?.(capacities);
      },
    };
  });
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  off?.();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * A camera looking down +Z from `z` behind the origin, drawing in `rect` (x, y, width, height of the canvas).
 * `occlusionCulling` is its own, off unless a case asks: then no view is culled on the GPU (task F25) and the draws
 * are the mesh kinds' (whose room these cases are about). (A culled view draws in the frame it would without the cull:
 * its kernels are started after the picture's pipelines, task F25c.)
 */
function camera(name: string, rect: readonly [number, number, number, number] = [0, 0, 1, 1], occlusionCulling = false): void {
  const node = GameObject.create(name);
  node.transform!.position.set(0.3, 0.3, -5);
  node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.05, far: 100, viewportPosition: { x: rect[0], y: rect[1] }, viewportSize: { x: rect[2], y: rect[3] }, occlusionCulling } as never);
}

/** `n` frames of `world` on `s`; the last frame's draws. */
async function frames(s: CoreSurface, world: World, n: number): Promise<CoreDraw[]> {
  let draws: CoreDraw[] = [];
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60);
    s.sync(world);
    s.render(world);
    await tick();
    draws = [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
  }
  return draws;
}

/** The last of `world`'s frames on `s` once it is drawn: 14, and on a busy machine as many more as its pipelines take. */
async function settled(s: CoreSurface, world: World): Promise<CoreDraw[]> {
  let draws = await frames(s, world, 14);
  for (let i = 0; i < 300 && !(host!.diagnostics().pipelinesSettled && of(draws, PASS_NAME_GEOMETRY).length > 0); i++) draws = await frames(s, world, 1);
  return draws;
}

/** The draws of a frame of the World once its pipelines are ready. */
async function drawn(): Promise<CoreDraw[]> {
  const world = World.require();
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return settled(s, world);
}

/**
 * Four renderers of the mesh, each in a batch of its own: a batch is a mesh, its materials and the renderer's two
 * shadow switches, so the four ways to set the switches are four batches over one mesh row.
 */
function fourBatches(): void {
  let i = 0;
  for (const castShadows of [true, false]) {
    for (const receiveShadows of [true, false]) {
      const node = GameObject.create(`r${i}`);
      node.transform!.position.set(0, 0, i++ * 0.1);
      node.addBehavior(MeshRenderer, { mesh: "parts.gltf", castShadows, receiveShadows } as never);
    }
  }
}

/** The mesh draws of pass `pass` (indexed: a view's background fill in the colour pass is not). */
const of = (draws: readonly CoreDraw[], pass: number): CoreDraw[] => draws.filter((d) => d.passName === pass && d.indexed);
const shadows = (draws: readonly CoreDraw[]): CoreDraw[] => draws.filter((d) => d.passName >= PASS_NAME_SHADOW_FIRST && d.passName < PASS_NAME_SHADOW_FIRST + PASS_NAME_SHADOW_MOST);

/** What the core's error ring was said to hold (`Results.ts` warns each kind once). */
const reported = (): string[] => warned.filter((w) => w.includes("the render core reported") || w.includes("cut short"));

describe("room for the draws of batches that share a mesh of several submeshes", () => {
  it("draws every submesh of every batch in one camera's passes", async () => {
    camera("camera");
    fourBatches();
    const draws = await drawn();
    expect(host!.sent.batches).toBeGreaterThanOrEqual(4);
    expect([of(draws, PASS_NAME_GEOMETRY).length, of(draws, PASS_NAME_COLOUR).length]).toEqual([4 * PARTS, 4 * PARTS]);
    expect(reported()).toEqual([]);
  });

  it("draws them all, indirect, in the passes of a camera whose meshes the GPU culls: a region a draw (task F25b)", async () => {
    expect(Graphics.tier.occlusionBuffer).not.toBe("off");
    camera("camera", [0, 0, 1, 1], true);
    fourBatches();
    const world = World.require();
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    // until the colour pass draws its meshes (as soon as without the cull: its kernels wait for the picture's pipelines)
    let draws: CoreDraw[] = [];
    for (let i = 0; i < 300 && of(draws, PASS_NAME_COLOUR).length === 0; i++) draws = await frames(s, world, 1);
    draws = await frames(s, world, 2);
    // each submesh of each batch is a range of its own: a region of the cull's records each, bound by its own group,
    // and a draw in each pass whose count the null device does not log (the arguments are the GPU's)
    expect([of(draws, PASS_NAME_GEOMETRY).length, of(draws, PASS_NAME_COLOUR).length]).toEqual([4 * PARTS, 4 * PARTS]);
    expect(of(draws, PASS_NAME_COLOUR).filter((d) => d.count !== 0)).toEqual([]);
    expect(reported()).toEqual([]);
  });

  it("draws them in each of two cameras side by side", async () => {
    camera("left", [0, 0, 0.5, 1]);
    camera("right", [0.5, 0, 0.5, 1]);
    fourBatches();
    const draws = await drawn();
    expect([of(draws, PASS_NAME_GEOMETRY).length, of(draws, PASS_NAME_COLOUR).length]).toEqual([2 * 4 * PARTS, 2 * 4 * PARTS]);
    expect(reported()).toEqual([]);
  });

  it("casts every submesh of every casting batch into each cascade of a sun", async () => {
    camera("camera");
    fourBatches();
    const sun = GameObject.create("sun");
    sun.addBehavior(Light, { type: "directional", castShadows: true, intensity: 1 } as never);
    const world = World.require();
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    // the first frames draw every cascade (nothing is kept yet): the two casting batches, a draw a submesh, a cascade
    let most = 0;
    for (let i = 0; i < 300 && (i < 14 || most === 0); i++) most = Math.max(most, shadows(await frames(s, world, 1)).length);
    const cascades = Graphics.tier.shadowCascades;
    expect(cascades).toBeGreaterThan(1);
    expect(most).toBe(cascades * 2 * PARTS);
    expect(reported()).toEqual([]);
  });
});

describe("room in the caster list, whose rows the virtual shadow maps draw", () => {
  /** A frame's casters on `s` once its World is drawn. */
  async function casters(): Promise<number> {
    camera("camera");
    fourBatches();
    GameObject.create("sun").addBehavior(Light, { type: "directional", castShadows: true, intensity: 1 } as never);
    await drawn();
    return host!.casterRows().count;
  }

  it("has a row for every submesh of every caster", async () => {
    expect(await casters()).toBe(2 * PARTS);
    expect(reported()).toEqual([]);
  });

  it("says by name how many it had no row for, when casters count two an instance", async () => {
    miscount = (capacities) => (capacities.casters = 2 * 4);
    const listed = await casters();
    expect(reported()).toEqual([expect.stringContaining(`the virtual shadow maps' caster list was cut short: ${2 * PARTS - listed} casters`)]);
  });
});

describe("a list cut short all the same (a feed that counts less than it asks to be drawn)", () => {
  it("says the cameras' draw list by name with the count, once, when ranges count a batch once (P1's count)", async () => {
    camera("camera");
    fourBatches();
    miscount = (capacities) => (capacities.ranges = 4);
    const draws = await drawn();
    const left = 4 * PARTS - of(draws, PASS_NAME_GEOMETRY).length;
    expect(left).toBeGreaterThan(0);
    expect(reported()).toEqual([expect.stringContaining(`the cameras' draw list was cut short: ${left} draws were left out`)]);
  });

  it("says the passes' range table and instance streams by name with the count, once each", async () => {
    camera("camera");
    fourBatches();
    miscount = (capacities) => (capacities.ranges = 3);
    await drawn();
    // a batch of the four has no range, and its one instance goes with it (the three that are left draw whole)
    expect(reported()).toEqual([
      expect.stringContaining("the passes' range table was cut short: 1 ranges (with their instances) were left out"),
      expect.stringContaining("the passes' instance streams were cut short: 1 instances were left out"),
    ]);
  });

  it("says a list again for the next World the surface draws, however little it is short by then (V5)", async () => {
    camera("camera");
    fourBatches();
    miscount = (capacities) => (capacities.instances = 1);
    await drawn();
    expect(reported()).toHaveLength(1);
    surface!.releaseWorld();
    warned.length = 0;
    miscount = (capacities) => (capacities.instances = 2); // two left out, fewer than the three said of the World before
    await settled(surface!, World.require());
    expect(reported()).toEqual([expect.stringContaining("the passes' instance streams were cut short: 2 instances were left out")]);
  });

  it("says the passes' instance streams alone when instances count less than the drawables", async () => {
    camera("camera");
    fourBatches();
    miscount = (capacities) => (capacities.instances = 1);
    const draws = await drawn();
    expect(of(draws, PASS_NAME_GEOMETRY).length).toBe(PARTS);
    expect(reported()).toEqual([expect.stringContaining("the passes' instance streams were cut short: 3 instances were left out")]);
  });
});

describe("room for the instances of rows that crossfade", () => {
  /** A crossfading LOD group of two renderers, and a renderer in no group: three drawable rows, two that can fade. */
  function fadingGroup(): void {
    const node = GameObject.create("group");
    const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
    group.fade = "crossfade";
    for (const name of ["a", "b"]) GameObject.create(name, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    GameObject.create("lone").addBehavior(MeshRenderer, { mesh: "builtin:cube" });
  }

  it("counts a row of a crossfading group twice in a camera's list (C3)", async () => {
    camera("camera");
    fadingGroup();
    await drawn();
    // one list: the three rows, the second copy of the two that fade, and the row that asks for the fade's pipelines
    // while they are made (`fadeTwins.ts`; what a frame asked for once is kept)
    expect(host!.sent.instances).toBe(3 + 2 + 1);
    expect(reported()).toEqual([]);
  });

  it("counts them twice in the casters' list and in each shadow view's", async () => {
    camera("camera");
    fadingGroup();
    GameObject.create("sun").addBehavior(Light, { type: "directional", castShadows: true, intensity: 1 } as never);
    await drawn();
    // the camera's list, the casters' list and a list a cascade, six instances each
    expect(host!.sent.instances).toBe((1 + 1 + Graphics.tier.shadowCascades) * (3 + 2 + 1));
    // and the caster feed, twice: a row a submesh of each of those, and a cube's six faces are one each
    expect(host!.sent.casters).toBe(2 * 6 * (3 + 2 + 1));
    expect(reported()).toEqual([]);
  });

  it("gives the second copies back when the group stops crossfading", async () => {
    camera("camera");
    fadingGroup();
    const world = World.require();
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await frames(s, world, 3);
    const asked = vi.spyOn(host!, "beginFrame");
    Graphics._apply("Low"); // a tier with no crossfade: no row lists twice
    await frames(s, world, 3);
    expect(asked.mock.lastCall![0].instances).toBe(3);
    Graphics._apply("High");
    // (until the fade's pipelines are made, and the row that asks for them is given back)
    for (let i = 0; i < 100 && asked.mock.lastCall![0].instances !== 3 + 2; i++) await frames(s, world, 1);
    expect(asked.mock.lastCall![0].instances).toBe(3 + 2);
  });
});
