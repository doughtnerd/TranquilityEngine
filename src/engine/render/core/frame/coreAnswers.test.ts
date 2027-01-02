// Layout revision 9 on the core frame's path, through what the engine runs (a `CoreSurface` over the null device, with
// the engine's row writers, as `worldRows.test.ts`): the view writer fills each camera view's tone map from its camera's
// PostProcessing component (`View.tone_curve`, `View.exposure`), and the visibility answer reads the LOD stage's answer
// for a group (table 19's `level` and `hidden`) for `LODGroup.currentLevel` and `LODGroup.visibility`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { _startWorldService } from "../../../core/worldServices";
import { VISIBILITY_SERVICE_ID } from "../../visibility/service";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { PostProcessing } from "../../components";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { TONE_CURVE_ACES, TONE_CURVE_AGX, TONE_CURVE_NONE, VIEW, VIEW_PARAMS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { coreVisibility } from "./visibilityAnswer";
import "./parts";

/** Just enough DOM for a surface in Node (as `worldRows.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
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
let unregister: (() => void)[] = [];
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // keeps the context's host, to read the view table after the engine's writers ran
  unregister = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  for (const off of unregister) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function frames(world: World, n: number): Promise<void> {
  const s = (surface ??= new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

function camera(name: string, depth: number, z: number): Camera {
  const node = GameObject.create(name);
  node.transform!.position.set(0, 0, z);
  return node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, depth, near: 0.1, far: 5000 } as never) as Camera;
}

function post(c: Camera, values: Record<string, unknown>): PostProcessing {
  return c.node.addBehavior(PostProcessing, values as never) as PostProcessing;
}

/** A node at z with an `LODGroup` (three levels, size 2) holding one renderer of the unit cube. */
function groupAt(name: string, z: number): LODGroup {
  const node = GameObject.create(name);
  node.transform!.position.set(0, 0, z);
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
  GameObject.create(`${name}-mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" });
  return group;
}

describe("layout revision 9 on the core frame's path", () => {
  it("writes each camera view's tone curve and exposure from its camera's PostProcessing, as Babylon's finish reads them", async () => {
    const world = World.require();
    // camera order is depth order: rows 0 to 3
    post(camera("aces", 0, -10), { toneMapping: "aces", exposure: 2.5, sharpening: 0.5 });
    post(camera("off", 1, -10), { toneMapping: "aces", exposure: 3 }).enabled = false;
    camera("plain", 2, -10);
    post(camera("dark", 3, -10), { toneMapping: "agx", exposure: 0 });
    await frames(world, 2);
    const v = host!.table(VIEW);
    expect([v.toneCurve[0], v.toneCurve[1], v.toneCurve[2], v.toneCurve[3]]).toEqual([TONE_CURVE_ACES, TONE_CURVE_NONE, TONE_CURVE_NONE, TONE_CURVE_AGX]);
    expect([v.exposure[0], v.exposure[1], v.exposure[2]]).toEqual([2.5, 1, 1]);
    // an exposure of 0 is black, not the column's "unset" (which the tone map reads as 1)
    expect(v.exposure[3]).toBeGreaterThan(0);
    expect(v.exposure[3]).toBeLessThan(1e-37);
    // the default without enabled settings of its own
    expect([...host!.table(VIEW_PARAMS).sharpening.slice(0, 4)]).toEqual([0.5, 0.25, 0.25, 0.25]);
  });

  it("clears a camera with no background of its own to the project's background, and one with its own to that", async () => {
    const world = World.require();
    const was = world.settings.display.backgroundColor;
    world.settings.display.backgroundColor = "#336699";
    try {
      camera("plain", 0, -10);
      camera("own", 1, -10).backgroundColor = { r: 1, g: 0.5, b: 0.25 } as never;
      await frames(world, 2);
      const clear = host!.table(VIEW).clear;
      const row = (i: number): number[] => [0, 1, 2].map((c) => Math.round(clear[i * 4 + c]! * 1000) / 1000);
      expect(row(0)).toEqual([0.2, 0.4, 0.6]);
      expect(row(1)).toEqual([1, 0.5, 0.25]);
      // the project's background changed while the World runs is followed
      world.settings.display.backgroundColor = "#ff0000";
      await frames(world, 1);
      expect(row(0)).toEqual([1, 0, 0]);
    } finally {
      world.settings.display.backgroundColor = was;
    }
  });

  it("answers a group's level and why it is hidden from the LOD stage's answer in the main view", async () => {
    const world = World.require();
    camera("main", 0, -10);
    const near = groupAt("near", -7); // 3 units ahead: fills the view, level 0
    const far = groupAt("far", 3000); // ahead but under the last level's size: LOD-culled
    const behind = groupAt("behind", -30); // behind the camera: off screen
    await frames(world, 3);
    const answer = coreVisibility(world)!;
    expect(answer).not.toBeNull();
    expect([answer.groupLevel(near), answer.groupVisibility(near)]).toEqual([0, "drawn"]);
    expect([answer.groupLevel(far), answer.groupVisibility(far)]).toEqual([-1, "lodCulled"]);
    expect(answer.groupVisibility(behind)).toBe("offScreen");
  });

  it("answers scripts' `LODGroup.currentLevel` and `visibility` from the core on a World it draws", async () => {
    const world = World.require();
    camera("main", 0, -10);
    const near = groupAt("near", -7);
    const far = groupAt("far", 3000);
    const behind = groupAt("behind", -30);
    await frames(world, 3);
    expect([near.currentLevel, near.visibility]).toEqual([0, "drawn"]);
    expect([far.currentLevel, far.visibility]).toEqual([-1, "lodCulled"]);
    expect(behind.visibility).toBe("offScreen");
  });

  it("leaves a World the core frame does not draw to its visibility service", async () => {
    // a core frame has drawn a World, so its answer is registered for scripts
    camera("main", 0, -10);
    groupAt("near", -7);
    await frames(World.require(), 2);
    expect(coreVisibility(World.require())).not.toBeNull();
    // another World, with no core frame: its visibility service answers, as before (`visibility/service.test.ts`)
    const engine = await Engine.create({ headless: true });
    try {
      const eye = GameObject.create("eye").addComponent(Camera); // at the origin, looking along +Z
      eye.projection = "perspective";
      eye.fieldOfView = 90;
      const node = GameObject.create("rock");
      const group = node.addComponent(LODGroup);
      group.levels = [0.5, 0.2, 0.05];
      group.size = 1;
      GameObject.create("lod0", { parent: node }).addComponent(MeshRenderer);
      await _startWorldService(engine.world, VISIBILITY_SERVICE_ID);
      expect(coreVisibility(engine.world)).toBeNull();
      node.transform!.position.set(0, 0, 2); // h = 0.25: level 1
      engine.step(1 / 60);
      expect([group.currentLevel, group.visibility]).toEqual([1, "drawn"]);
      node.transform!.position.set(0, 0, 30); // h ≈ 0.017: LOD-culled
      engine.step(1 / 60);
      expect([group.currentLevel, group.visibility]).toEqual([-1, "lodCulled"]);
    } finally {
      engine.dispose();
    }
  });
});
