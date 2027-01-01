// Task O1: occlusion in the whole core frame (ADR 0834; `Graphics.renderCore.frame`), as Babylon's frame has it through
// the core's occlusion stage (`render_core::occlusion`, `Occluders.ts`): the same occluders (what each renderer occludes
// with, `rendererOccluder`; each HLOD proxy's stand-in), the same tier rule (`occlusionBuffer`, `occluderBudget`,
// `occlusionViews`), asked for by the views whose camera asks (`occlusionCulling` on a perspective camera). Through what
// the engine runs: a `CoreSurface` over the core's null-device build with the engine's parts, the frame stats'
// `drawCalls` and `triangles`, the null device's draw log (`diagnostics().draws`) and the scripts' `LODGroup.visibility`.
// Each case compares the tier that occludes with the same tier whose occlusion buffer is off.
// Since task F25b a view that occludes is also culled on the GPU (`frame/viewRows.ts`' `GPU_CULL`): its opaque meshes'
// draws are indirect, which the null device logs without a count, and what the kernel leaves out no null device shows
// (`render-core`'s `tests/instance_cull_*.rs` test it). What the CPU's occlusion hides is listed in no view, culled
// on the GPU or not (task F25c, ruling R147: the GPU tests what the CPU left), so a view that occludes has fewer draws
// for it. Of what is hidden a case reads the scripts' `visibility` and how many draws the frame has.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Color, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel, meshesIfLoaded } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_COLOUR, PASS_NAME_GEOMETRY, PASS_NAME_SHADOW_FIRST } from "../abi";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import "./parts";

/** Just enough DOM for a surface in Node (as `frameDrawStats.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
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
const defaults = parseGraphics(undefined).graphics;

let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // High (a low occlusion buffer, a budget of 10 000 triangles, one view) and the same with its buffer off
  const high = defaults.tiers.find((t) => t.name === "High")!;
  // (and both with one cascade and no virtual shadow maps: the sun's plain map, which the core frame draws every frame,
  // where cascades keep still casters' between frames)
  Graphics._configure({
    ...defaults,
    tiers: [
      ...defaults.tiers,
      { ...high, name: "Occluding" },
      { ...high, name: "Open", occlusionBuffer: "off" },
      { ...high, name: "Occluding1", shadowCascades: 1, virtualShadows: false },
      { ...high, name: "Open1", occlusionBuffer: "off", shadowCascades: 1, virtualShadows: false },
    ],
  });
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  Graphics._configure(defaults);
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** One frame of `world`, a frame number of its own; its draws, as the diagnostics give them. */
async function frame(s: CoreSurface, world: World): Promise<CoreDraw[]> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
  return [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
}

/**
 * Frames of `world` until the colour pass draws, then `more` frames; the last frame's draws. (A view the GPU culls
 * draws when it would without the cull: the pyramid's and the cull's kernels are started after the picture's
 * pipelines, task F25c.)
 */
async function settle(s: CoreSurface, world: World, more = 3): Promise<CoreDraw[]> {
  let draws: CoreDraw[] = [];
  for (let i = 0; i < 12 && !draws.some((d) => d.passName === PASS_NAME_COLOUR); i++) draws = await frame(s, world);
  for (let i = 0; i < more; i++) draws = await frame(s, world);
  return draws;
}

/** A frame's `drawCalls` and `triangles`. */
const stats = (): [number, number] => [Graphics.frameStats.drawCalls, Graphics.frameStats.triangles];

/** The triangles `draws` draw in passes named `pass`, every instance counted. */
const triangles = (draws: readonly CoreDraw[], pass: number): number => draws.filter((d) => d.passName === pass).reduce((sum, d) => sum + Math.floor(d.count / 3) * d.instances, 0);

function at(node: GameObject, x: number, y: number, z: number): GameObject {
  node.transform!.position.set(x, y, z);
  return node;
}

/** A node at (x, y, z) with an `LODGroup` of one level drawn at any size, holding one renderer of `mesh`. */
function groupAt(name: string, mesh: string, x: number, y: number, z: number, values: Record<string, unknown> = {}): LODGroup {
  const node = at(GameObject.create(name), x, y, z);
  const group = node.addBehavior(LODGroup, { levels: [0.0001], size: 1 } as never) as LODGroup;
  GameObject.create(`${name} mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh, castShadows: false, ...values } as never);
  return group;
}

/** A glTF of a unit square facing both ways (four triangles), its one opaque surface named "Pane". */
function quads(): string {
  const square = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
  const positions = new Float32Array([...square, ...square]), indices = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]);
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Wall", mesh: 0 }],
    meshes: [{ name: "Wall", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: "Pane" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
      { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96 },
      { buffer: 0, byteOffset: 96, byteLength: 24 },
    ],
    buffers: [{ uri: `data:application/octet-stream;base64,${bin.toString("base64")}`, byteLength: bin.length }],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
}

interface Walled {
  readonly wall: GameObject;
  readonly behind: LODGroup[];
  readonly beside: LODGroup;
  readonly front: LODGroup;
  readonly camera: Camera;
}

/**
 * A camera at z = -8 looking along +Z; a wall (a cube 10 × 9 × 0.5, 12 triangles: it occludes with itself) at z = 0,
 * x from -5 to 5; three spheres behind it (z = 5, x from -2 to 2: seen through x = ±1.2 on the wall's plane), a
 * capsule beside it (x = 10, z = 5: seen through x = 6.2, past the wall's edge, in view) and a cylinder in front of it
 * (z = -4). Each but the wall is an `LODGroup` of its own.
 */
function walled(projection: "perspective" | "orthographic" = "perspective"): Walled {
  const camera = at(GameObject.create("camera"), 0, 0, -8).addBehavior(Camera, { projection, fieldOfView: 60, orthographicSize: 6, near: 0.1, far: 100 } as never) as Camera;
  const wall = at(GameObject.create("wall"), 0, 0, 0);
  wall.transform!.scale.set(10, 9, 0.5);
  wall.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
  const behind = [-2, 0, 2].map((x) => groupAt(`behind ${x}`, "builtin:sphere", x, 0, 5));
  const beside = groupAt("beside", "builtin:capsule", 10, 0, 5);
  const front = groupAt("front", "builtin:cylinder", 0, 0, -4, { occlusion: "occludee" });
  return { wall, behind, beside, front, camera };
}

describe("occlusion in the whole core frame (task O1)", () => {
  it("draws fewer draws behind a wall than with the tier's occlusion off; the hidden read occluded, nothing in front or beside is hidden", async () => {
    const world = World.require();
    const { behind, beside, front } = walled();
    expect(Graphics._apply("Open")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    const open = await settle(s, world);
    const openStats = stats();
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
    expect([beside.visibility, front.visibility]).toEqual(["drawn", "drawn"]);

    expect(Graphics._apply("Occluding")).toBe(true);
    const occluding = await settle(s, world);
    const occludingStats = stats();
    // the spheres behind the wall: hidden, and answered so
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    // what is beside the wall and in front of it is drawn
    expect([beside.visibility, front.visibility]).toEqual(["drawn", "drawn"]);
    // the spheres' one instanced draw goes from the geometry and colour passes: two draws fewer, and their triangles.
    // What the CPU's occlusion hides is listed in no view (ruling R147), the ones the GPU culls too: the GPU's kernel
    // tests what is left (task F25), no instance that moved and nothing in a view's first frame.
    expect(occludingStats[0]).toBe(openStats[0] - 2);
    expect(occludingStats[1]).toBeLessThan(openStats[1]);
    for (const pass of [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR]) {
      // What is left of the view's opaque meshes is the GPU's to cull: each range is one indirect draw, which the null
      // device logs without a count (it runs no kernel: what the GPU leaves out is `render-core`'s to test,
      // `tests/instance_cull_frame.rs`).
      const drawn = occluding.filter((d) => d.passName === pass);
      expect(drawn.length).toBe(open.filter((d) => d.passName === pass).length - 1);
      expect(drawn.map((d) => d.count)).toEqual(drawn.map(() => 0));
      expect(triangles(open, pass)).toBeGreaterThan(0);
    }

    // the tier's occlusion off again: drawn again
    expect(Graphics._apply("Open")).toBe(true);
    await settle(s, world, 2);
    expect(stats()).toEqual(openStats);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
  });

  it("follows a camera that stops asking (`occlusionCulling` off), and a renderer whose occlusion is `none`", async () => {
    const world = World.require();
    const { behind, camera } = walled();
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    camera.occlusionCulling = false;
    await settle(s, world, 2);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
    camera.occlusionCulling = true;
    behind[0]!.node.children[0]!.getComponent(MeshRenderer)!.occlusion = "none";
    await settle(s, world, 2);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "occluded", "occluded"]);
  });

  it("hides nothing behind a wall that is not drawn (disabled, or on a layer the camera does not draw)", async () => {
    const world = World.require();
    const { behind, wall, camera } = walled();
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    wall.getComponent(MeshRenderer)!.enabled = false;
    await settle(s, world, 2);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
    wall.getComponent(MeshRenderer)!.enabled = true;
    await settle(s, world, 2);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    wall.layer = 3;
    camera.cullingMask = ~(1 << 3) >>> 0;
    await settle(s, world, 2);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
  });

  it("occludes with a wall only while it is drawn opaque: an override, a script Material and its own file count (C12)", async () => {
    const files: Record<string, unknown> = { "stone.material.json": { format: "myco.material@1", color: "#808080" } };
    Assets.addSource(Assets.fromObject(files));
    const world = World.require();
    const { behind, wall } = walled();
    const r = wall.getComponent(MeshRenderer)!;
    r.material = "stone.material.json";
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    const seen = async (): Promise<string[]> => {
      await settle(s, world);
      return behind.map((g) => g.visibility);
    };
    const hidden = ["occluded", "occluded", "occluded"], drawn = ["drawn", "drawn", "drawn"];
    expect(await seen()).toEqual(hidden);
    r.setMaterialProperty("color", Color.from("#80808040"));
    expect(await seen(), "faded by an override").toEqual(drawn);
    r.clearMaterialProperties();
    expect(await seen()).toEqual(hidden);
    const own = r.getMaterialInstance(0);
    expect(await seen(), "a script Material still opaque").toEqual(hidden);
    own.setColor("color", Color.from("#80808040"));
    expect(await seen(), "faded by its script Material").toEqual(drawn);
    own.clearAll();
    expect(await seen()).toEqual(hidden);
    files["stone.material.json"] = { format: "myco.material@1", color: "#808080", alphaMode: "cutout" };
    Assets.notifyChanged("stone.material.json");
    expect(await seen(), "its file cut out").toEqual(drawn);
  });

  it("does not occlude with a wall whose material is a shader graph named directly: its vertices may move", async () => {
    Assets.addSource(Assets.fromObject({ "plain.shadergraph.json": { format: "myco.shadergraph@1", nodes: [{ id: "output", type: "output", position: [0, 0], inputs: {} }], edges: [] } }));
    const world = World.require();
    const { behind, wall } = walled();
    const r = wall.getComponent(MeshRenderer)!;
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world);
    expect(behind.map((g) => g.visibility), "its model's own opaque surface").toEqual(["occluded", "occluded", "occluded"]);
    r.material = "plain.shadergraph.json";
    await settle(s, world);
    expect(behind.map((g) => g.visibility), "an opaque graph").toEqual(["drawn", "drawn", "drawn"]);
  });

  it("does not occlude with a wall its model's import settings make glass (C8)", async () => {
    const files: Record<string, unknown> = { "wall.gltf": quads(), "wall.gltf.meta.json": { format: "myco.import@1", materials: { Pane: "glass.material.json" } } };
    Assets.addSource(Assets.fromObject(files));
    await loadModel("wall.gltf");
    const world = World.require();
    const { behind, wall } = walled();
    const r = wall.getComponent(MeshRenderer)!;
    r.mesh = "wall.gltf";
    r.occlusion = "occluder"; // (a flat wall has no width for `auto` to go by)
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world);
    expect(behind.map((g) => g.visibility), "no such file: the model's own opaque surface").toEqual(["occluded", "occluded", "occluded"]);
    files["glass.material.json"] = { format: "myco.material@1", shader: "physical", transmission: 1 };
    Assets.notifyChanged("glass.material.json");
    await settle(s, world);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
  });

  it("does not occlude an orthographic camera's view", async () => {
    const world = World.require();
    const { behind } = walled("orthographic");
    expect(Graphics._apply("Open")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world, 20); // (the groups' first level has faded in)
    const open = stats();
    expect(Graphics._apply("Occluding")).toBe(true);
    await settle(s, world, 20);
    expect(stats()).toEqual(open);
    expect(behind.map((g) => g.visibility)).toEqual(["drawn", "drawn", "drawn"]);
  });

  it("leaves the shadow maps' casters to the shadow passes: the camera's buffer hides nothing from them", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0, 0, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    const wall = at(GameObject.create("wall"), 0, 0, 0);
    wall.transform!.scale.set(10, 9, 0.5);
    wall.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
    // casters behind the wall
    for (const x of [-1, 1]) at(GameObject.create(`caster ${x}`), x, 0, 5).addBehavior(MeshRenderer, { mesh: "builtin:sphere" } as never);
    const sun = GameObject.create("sun");
    sun.transform!.eulerAngles = [0.9, -0.5, 0];
    sun.addBehavior(Light, { type: "directional", intensity: 1.4, castShadows: true, sun: true } as never);
    // a floor the spheres' shadows fall on, and the ground block deep under it that bounds the sun's map in depth (as
    // `coreShadows.test.ts` lays its World out)
    const floor = at(GameObject.create("floor"), 0, -1.5, 0);
    floor.transform!.scale.set(40, 1, 40);
    floor.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
    const ground = at(GameObject.create("ground"), 0, -202, 0);
    ground.transform!.scale.set(400, 400, 400);
    ground.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    expect(Graphics._apply("Open1")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    const open = await settle(s, world);
    // what the sun's map draws: each draw's count and instances
    const sunMap = (draws: CoreDraw[]): string[] => draws.filter((d) => d.passName === PASS_NAME_SHADOW_FIRST).map((d) => `${d.first}+${d.count}x${d.instances}`);
    expect(sunMap(open).length).toBeGreaterThan(0);
    expect(Graphics._apply("Occluding1")).toBe(true);
    const occluding = await settle(s, world);
    // the camera's passes leave the two spheres out (one draw fewer; the draws left are the GPU's to cull, indirect:
    // no count in the log); the sun's map draws what it drew (the camera's buffer hides no caster, and the GPU culls
    // none, ruling R135)
    const colour = (draws: CoreDraw[]): CoreDraw[] => draws.filter((d) => d.passName === PASS_NAME_COLOUR);
    expect(colour(occluding).length).toBe(colour(open).length - 1);
    expect(triangles(occluding, PASS_NAME_COLOUR)).toBe(0);
    expect(triangles(open, PASS_NAME_COLOUR)).toBeGreaterThan(0);
    expect(sunMap(occluding)).toEqual(sunMap(open));
  });

  it("takes an HLOD proxy drawn whole as an occluder of what is behind it, and never while it dissolves and its cell's objects fade in", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0, 0, -1.5).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.05, far: 100 } as never);
    // the proxy: a unit cube at the origin, 12 triangles (its own stand-in), opaque (approximate: its baked surface)
    const proxies = hlodProxiesOf(world);
    const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 0], bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], triangles: 12, sourceTriangles: 48, materials: [], baked: { normalSpace: "tangent" }, casterTexel: 0 };
    proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("builtin:cube")! });
    proxies.opacity = new Float32Array([0.5]);
    proxies.version++;
    // a sphere well behind it, and its cell's own object inside it
    const behind = groupAt("behind", "builtin:sphere", 0, 0, 4, {});
    behind.node.transform!.scale.set(0.3, 0.3, 0.3);
    const own = groupAt("own", "builtin:capsule", 0, 0, 0, {});
    own.node.transform!.scale.set(0.2, 0.2, 0.2);
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world);
    // dissolving: no occluder, and the cell's objects are drawn
    expect([behind.visibility, own.visibility]).toEqual(["drawn", "drawn"]);
    proxies.opacity[0] = 1; // whole
    await settle(s, world, 2);
    expect(behind.visibility).toBe("occluded");
    proxies.opacity[0] = 0.75; // dissolving again
    await settle(s, world, 2);
    expect([behind.visibility, own.visibility]).toEqual(["drawn", "drawn"]);
  });

  it("allocates nothing in a steady occluding frame", async () => {
    const world = World.require();
    const { behind } = walled();
    expect(Graphics._apply("Occluding")).toBe(true);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    await settle(s, world, 5);
    const steady = (): void => {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
    };
    expect(await steadyAllocations(/Occluders|frame[\\/](worldRows|viewRows|hlodRows)/, steady, { tries: 40 })).toEqual([]);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
  }, 120_000);
});
