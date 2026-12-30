// K74: a World the core frame draws has its levels selected by the core, so its visibility service (which an `LODGroup`
// starts, `visibility/service.ts`) selects only while the core has no answer for the World (before the first planned
// frame, after the surface or the core is gone), and when something reads the service itself. A World drawn by Babylon
// has it select every frame, as before.
//
// **How a selection is seen**: by a member type of the test's own, as a plugin registers one (`registerLodMemberType`).
// The service asks such a member for its meshes each time it brings the World's members up to date, which is the start
// of every selection. The core's own row writer asks too, but only as the surface syncs, so a step of the engine with
// no frame drawn (`selectedIn`) counts the service's alone.
//
// The device is a stand-in for `navigator.gpu`'s whose `destroy()` loses it, under the core's null-device build (as
// `coreOcclusionDeviceLoss.test.ts`); a core that dies is made as `coreRestart.test.ts` makes one: the clock the
// module reads in `plan` throws once.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component } from "../core/Component";
import { component } from "../core/registry";
import { World } from "../core/World";
import { _startWorldService } from "../core/worldServices";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import type { ModelMesh } from "../scene/models";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { Camera } from "../render/camera";
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import { Graphics } from "../render/Graphics";
import { LODGroup, MeshRenderer } from "../render/meshRenderer";
import { registerLodMemberType } from "../render/visibility/lodMember";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../render/visibility/service";
import type { LodMember, OcclusionRole } from "../render/visibility/types";
import { CoreHost, type CoreHostOptions } from "../render/core/CoreHost";
import { CoreSurface } from "../render/core/frame/CoreSurface";
import { registerRowWriter } from "../render/core/frame/hooks";
import { coreVisibility } from "../render/core/frame/visibilityAnswer";
import "../render/core/frame/parts";

const babylonEngines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => babylonEngines[babylonEngines.push(new NullEngine()) - 1] };
});

const data = { positions: new Float32Array([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), normals: null, uvs: null, indices: new Uint32Array(0), groups: [] };
const MESHES = [{ name: "counted", materials: [], surfaces: [], data } as ModelMesh];
/** How often a member of the test's own type was asked for its meshes. */
let asked = 0;

/** A member type a plugin would register: no drawer has rows for it (nor does a group's answer look for a skinned mesh's). */
@component("test.CoreSelectionProbe")
class CountedMember extends Component implements LodMember {
  readonly occlusion: OcclusionRole = "auto";
  readonly castShadows = false;
  lodMeshes(): readonly ModelMesh[] | null {
    asked++;
    return MESHES;
  }
}
registerLodMemberType(CountedMember);

/** Just enough DOM for a surface in Node (as `deviceLoss.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas, removeEventListener() {} }); // (Babylon's engine asks for the last as it goes)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

/** A device as the owner sees one (`gpu/webgpu.ts`); `destroy()` loses it, as `GPUDevice.destroy()` does. */
function standInDevice() {
  let settle!: (info: { reason: string; message?: string }) => void;
  const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
  return { label: "MycoSharedDevice", queue: {}, lost, destroy: () => settle({ reason: "destroyed" }), addEventListener: () => {} };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let engine: Engine;
let devices: ReturnType<typeof standInDevice>[];
let surface: CoreSurface | null = null;
let unregister: (() => void) | null = null;
let tier = "";
/** The coming frame's plan throws, which kills the core; and whether the clock's next read is the one that does. */
let dying = false;
let armed = false;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  devices = [];
  const adapter = {
    features: new Set<string>(),
    limits: Object.create({ maxTextureDimension2D: 8192, maxBindGroups: 4 }) as object,
    requestDevice: async () => devices[devices.push(standInDevice()) - 1],
  };
  vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => adapter } });
  // The core's null build stands in for the browser's: each device the owner hands over is a new null device.
  const create = CoreHost.create.bind(CoreHost);
  vi.spyOn(CoreHost, "create").mockImplementation((feeds, options?: CoreHostOptions) => create(feeds, { ...options, device: "null" }));
  vi.spyOn(CoreHost.prototype, "attachDevice").mockImplementation(async function (this: CoreHost) {
    return this.attachNullDevice();
  });
  dying = armed = false;
  unregister = registerRowWriter(() => () => ({
    sync: () => {},
    write: () => {
      armed = dying;
      dying = false;
    },
  }));
  const real = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => {
    if (!armed) return real();
    armed = false;
    throw new TypeError("thrown by a browser call inside the core");
  });
});

afterEach(() => {
  dying = armed = false;
  surface?.dispose();
  surface = null;
  unregister?.();
  unregister = null;
  engine.dispose();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An `LODGroup` at z whose one member is of `type`: levels at half, a fifth and a twentieth of the view's height. */
function groupAt(name: string, z: number, type: "mesh" | "counted"): LODGroup {
  const node = GameObject.create(name);
  node.transform!.position.set(0, 0, z);
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 1, fade: "none" } as never) as LODGroup;
  const member = GameObject.create(`${name} member`, { parent: node });
  if (type === "mesh") member.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
  else member.addComponent(CountedMember);
  return group;
}

const move = (group: LODGroup, z: number): void => {
  group.node.transform!.position.set(0, 0, z);
};

/** A camera at the origin looking along +Z (a group of size 1 at z covers 1 / 2z of its view), a drawn group and a counted one. */
async function scene(world: World): Promise<{ drawn: LODGroup; counted: LODGroup; service: VisibilityService }> {
  GameObject.create("eye").addBehavior(Camera, { projection: "perspective", fieldOfView: 90, near: 0.1, far: 1000 } as never);
  const drawn = groupAt("drawn", 2, "mesh"), counted = groupAt("counted", 2, "counted");
  const service = (await _startWorldService(world, VISIBILITY_SERVICE_ID)) as VisibilityService;
  return { drawn, counted, service };
}

/** Whether the visibility service selected during one step of `on`, with no frame drawn. */
function selectedIn(on: Engine): boolean {
  asked = 0;
  on.step(1 / 60);
  return asked > 0;
}

/** `n` frames as a game's loop makes them: the engine stepped, then its World drawn, a turn of the page's tasks after each. */
async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    engine.step(1 / 60);
    s.sync(world);
    s.render(world);
    await tick();
  }
}

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "gpu" }));
  expect(await s.started).toBe(true);
  return s;
}

/** Draws frames until `done` (bounded). */
async function until(s: CoreSurface, world: World, done: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await frames(s, world);
  }
  throw new Error("the core frame did not come to it within 400 frames");
}

describe("the visibility service's selection in a World the core frame draws (K74)", () => {
  it("runs each frame until the core's first answer, then no more, and again once the surface is gone", async () => {
    const world = World.require();
    const { drawn } = await scene(world);
    const s = await start(world);
    // started, and no frame planned: scripts read the service's answer
    expect(coreVisibility(world)).toBeNull();
    expect(selectedIn(engine)).toBe(true);
    expect([drawn.currentLevel, drawn.visibility]).toEqual([1, "drawn"]);

    await frames(s, world, 3);
    expect(coreVisibility(world)).not.toBeNull();
    expect(selectedIn(engine)).toBe(false);
    // the core's answer, read and followed without the service
    move(drawn, 30);
    await frames(s, world, 2);
    asked = 0;
    expect([drawn.currentLevel, drawn.visibility]).toEqual([-1, "lodCulled"]);
    expect(asked).toBe(0);
    expect(selectedIn(engine)).toBe(false);

    s.dispose();
    surface = null;
    move(drawn, 0.5);
    expect(selectedIn(engine)).toBe(true);
    expect([drawn.currentLevel, drawn.visibility]).toEqual([0, "drawn"]);
  }, 120_000);

  it("is made when read for a group the core holds no row for, once a step, as of that step", async () => {
    const world = World.require();
    const { drawn, counted } = await scene(world);
    move(drawn, -50); // out of the way: a cube before the camera occludes
    const s = await start(world);
    await frames(s, world, 3);
    expect(coreVisibility(world)!.groupLevel(counted)).toBeNull();
    for (const [z, level, visibility] of [[30, -1, "lodCulled"], [0.6, 0, "drawn"], [-5, 0, "offScreen"], [4, 2, "drawn"]] as const) {
      move(counted, z);
      expect(selectedIn(engine), `at ${z}`).toBe(false);
      expect(counted.visibility, `at ${z}`).toBe(visibility);
      expect(asked, `at ${z}`).toBeGreaterThan(0);
      if (visibility !== "offScreen") expect(counted.currentLevel, `at ${z}`).toBe(level);
      const once = asked;
      void counted.currentLevel;
      void counted.visibility;
      expect(asked, `at ${z}`).toBe(once);
    }
  }, 120_000);

  it("is made for a caller that brings the service up to date itself, as the animation gather does", async () => {
    const world = World.require();
    const { drawn, service } = await scene(world);
    const s = await start(world);
    await frames(s, world, 3);
    expect(selectedIn(engine)).toBe(false);
    // this frame's level, before the core has planned the frame
    move(drawn, 4);
    service.update();
    expect(service.levelOf(drawn)).toBe(2);
    expect(drawn.currentLevel).toBe(1); // the core's last frame's
  }, 120_000);

  it("stays out through a lost device, whose World keeps the core's last answer until the next", async () => {
    const world = World.require();
    const { drawn } = await scene(world);
    const s = await start(world);
    await frames(s, world, 3);
    expect(drawn.currentLevel).toBe(1);

    devices.at(-1)!.destroy();
    await until(s, world, () => Graphics.deviceState !== "ready" || devices.length > 1);
    expect(selectedIn(engine)).toBe(false);
    expect([drawn.currentLevel, drawn.visibility]).toEqual([1, "drawn"]);

    await until(s, world, () => devices.length > 1 && Graphics.deviceState === "ready");
    move(drawn, 30);
    await until(s, world, () => drawn.currentLevel === -1); // the replacement's frames answer
    expect(selectedIn(engine)).toBe(false);
  }, 120_000);

  it("runs again while a core that died is started again, until the new one's first answer", async () => {
    const world = World.require();
    const { drawn } = await scene(world);
    const s = await start(world);
    await frames(s, world, 3);
    expect(selectedIn(engine)).toBe(false);

    dying = true;
    s.sync(world);
    s.render(world); // its plan throws: the core and its answer are gone
    expect(coreVisibility(world)).toBeNull();
    move(drawn, 30);
    expect(selectedIn(engine)).toBe(true);
    expect([drawn.currentLevel, drawn.visibility]).toEqual([-1, "lodCulled"]);

    await until(s, world, () => coreVisibility(world) !== null);
    expect(devices).toHaveLength(2);
    expect(selectedIn(engine)).toBe(false);
    move(drawn, 2);
    await frames(s, world, 2);
    expect(drawn.currentLevel).toBe(1);
  }, 120_000);

  it("runs every frame, as before, in a World Babylon draws, beside one the core answers for", async () => {
    const cored = World.require();
    await scene(cored);
    const s = await start(cored);
    await frames(s, cored, 3);
    expect(coreVisibility(cored)).not.toBeNull();

    const other = await Engine.create({ headless: true });
    let renderer: BabylonRenderer | null = null;
    try {
      const world = other.world;
      const { drawn } = await scene(world);
      renderer = await BabylonRenderer.create({} as SurfaceHandle, world.settings);
      for (const [z, level] of [[2, 1], [4, 2], [30, -1], [0.6, 0]] as const) {
        move(drawn, z);
        expect(selectedIn(other), `at ${z}`).toBe(true);
        renderer.render(world);
        asked = 0;
        expect(drawn.currentLevel, `at ${z}`).toBe(level);
        expect(asked, `at ${z}`).toBe(0); // read from the step's own selection
      }
    } finally {
      renderer?.dispose();
      for (const e of babylonEngines.splice(0)) e.dispose();
      other.dispose();
    }
  }, 120_000);
});
