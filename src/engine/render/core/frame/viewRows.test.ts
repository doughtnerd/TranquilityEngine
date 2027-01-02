// The cameras' view rows on the core frame (`viewRows.ts`), through what the engine runs: a `CoreSurface` over the
// core's null-device build with the engine's parts. The correctness review's P7: the size in pixels the host gives a
// camera's view is the planner's, whose edges are rounded once (`viewPixels.ts`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { PASS, VIEW, VIEW_PARAMS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

/** Just enough DOM for a surface of `width` × `height` in Node (as `worldRows.test.ts`). */
function fakeDom(width: number, height: number): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width, height, clientWidth: width, clientHeight: height, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: width, clientHeight: height, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let host: CoreHost | null = null;
let surface: CoreSurface | null = null;
let off: (() => void) | null = null;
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
  off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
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

describe("a camera's view in pixels (P7)", () => {
  it("gives a pixel-perfect camera the size of the rows the planner draws it in, one above another on an odd height", async () => {
    const world = World.require();
    world.settings.display.width = 800;
    world.settings.display.height = 451;
    // Two pixel-perfect cameras, the canvas's bottom half and its top half. Their orthographic size is counted from
    // the view's height in pixels: wanting more than the view shows at zoom 1, each shows height / pixelsPerUnit units.
    const unitsPerPixel = 1 / world.settings.render.pixelsPerUnit;
    for (const [name, y] of [["bottom", 0], ["top", 0.5]] as const) {
      GameObject.create(name).addBehavior(Camera, { projection: "orthographic", orthographicSize: 50, pixelPerfect: true, viewportPosition: { x: 0, y }, viewportSize: { x: 1, y: 0.5 } } as never);
    }
    const s = (surface = new CoreSurface(fakeDom(800, 451), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    for (let i = 0; i < 3; i++) {
      s.sync(world);
      s.render(world);
      await tick();
    }
    const views = host!.table(VIEW), params = host!.table(VIEW_PARAMS);
    // the planner: 225.5 rounds up, so the bottom view has 226 rows and the top view the 225 above them
    const heights = [views.height[0]!, views.height[1]!].sort();
    expect(heights).toEqual([225, 226]);
    expect(views.height[0]! + views.height[1]!).toBe(451);
    // and each camera's half height is half its own rows, in units: a height rounded alone gave both 226
    for (let row = 0; row < 2; row++) expect(params.orthoHalfHeight[row]! / unitsPerPixel).toBeCloseTo(views.height[row]! / 2, 9);
  });
});

// A view's key is what the planner keeps a camera's history under: the matrices it drew with last (V4).
describe("a camera's view key", () => {
  /** Frames of `world`, then each view's key by its camera's culling mask. */
  async function keys(world: World): Promise<Record<number, number>> {
    for (let i = 0; i < 2; i++) {
      World._runIn(world, () => world._flushDestroyed());
      surface!.sync(world);
      surface!.render(world);
      await tick();
    }
    const views = host!.table(VIEW), masks = host!.table(PASS).layerMaskLo, n = GameObject.findObjectsOfType(Camera).length;
    return Object.fromEntries(Array.from({ length: n }, (_, row) => [masks[row]!, views.keyHash[row]!]));
  }
  async function start(world: World): Promise<void> {
    surface = new CoreSurface(fakeDom(800, 450), world.settings, "runtime", { device: "null" });
    expect(await surface.started).toBe(true);
  }
  const camera = (node: GameObject, n: number): Camera => node.addBehavior(Camera, { cullingMask: n, depth: n } as never) as Camera;

  it("is its own for its life: its node's other cameras can be destroyed, added again and put in another order", async () => {
    const world = World.require(), node = GameObject.create("eyes");
    const first = camera(node, 1);
    camera(node, 2);
    await start(world);
    const before = await keys(world);
    expect(new Set(Object.values(before)).size).toBe(2);
    node.removeBehavior(first);
    expect(await keys(world)).toEqual({ 2: before[2] });
    // another where the first was: a view no history is under, and the second's stays
    const again = camera(node, 3);
    const after = await keys(world);
    expect(after[2]).toBe(before[2]);
    expect(Object.values(before)).not.toContain(after[3]);
    world._reorderComponents(node.entity, [again, ...world._componentsOf(node.entity).filter((c) => c !== again)]);
    expect(await keys(world)).toEqual(after);
  });

  it("is not a destroyed node's, whose place in the World the next node takes", async () => {
    const world = World.require(), node = GameObject.create("eye");
    camera(node, 1);
    await start(world);
    const before = await keys(world), entity = node.entity;
    GameObject.destroy(node);
    World._runIn(world, () => world._flushDestroyed());
    const next = GameObject.create("next");
    expect(next.entity).toBe(entity);
    camera(next, 2);
    expect((await keys(world))[2]).not.toBe(before[1]);
  });
});

describe("a camera's moved picture (temporal anti-aliasing, task D10′)", () => {
  it("is asked for where the tier has TAA and the camera is a perspective one, another place each frame", async () => {
    const world = World.require(), node = GameObject.create("eyes");
    node.addBehavior(Camera, { cullingMask: 1, depth: 1, projection: "perspective" } as never);
    node.addBehavior(Camera, { cullingMask: 2, depth: 2, projection: "orthographic" } as never);
    surface = new CoreSurface(fakeDom(800, 450), world.settings, "runtime", { device: "null" });
    expect(await surface.started).toBe(true);
    const frame = async (): Promise<Record<number, number[]>> => {
      surface!.sync(world);
      surface!.render(world);
      await tick();
      const masks = host!.table(PASS).layerMaskLo, { jitter } = host!.table(VIEW);
      return Object.fromEntries([0, 1].map((row) => [masks[row]!, [jitter[2 * row]!, jitter[2 * row + 1]!]]));
    };
    const named = (taa: boolean): string => Graphics.tiers.find((name) => (Graphics._apply(name), (Graphics.tier.antialias === "taa") === taa))!;
    Graphics._apply(named(false));
    await frame();
    expect(await frame()).toEqual({ 1: [0, 0], 2: [0, 0] });
    Graphics._apply(named(true));
    await frame();
    const places: Record<number, number[]>[] = [];
    for (let i = 0; i < 8; i++) places.push(await frame());
    expect(new Set(places.map((at) => String(at[1]))).size).toBe(8);
    for (const at of places) {
      expect(at[2]).toEqual([0, 0]);
      // within the pixel: a pixel is 2 parts of the side
      expect(Math.abs(at[1]![0]!)).toBeLessThanOrEqual(1 / 800);
      expect(Math.abs(at[1]![1]!)).toBeLessThanOrEqual(1 / 450);
    }
  });

  it("is drawn smaller where the tier upscales it, and the stats say by how much; whole beside a camera that cannot be", async () => {
    const world = World.require(), node = GameObject.create("eyes");
    node.addBehavior(Camera, { cullingMask: 1, depth: 1, projection: "perspective" } as never);
    surface = new CoreSurface(fakeDom(800, 450), world.settings, "runtime", { device: "null" });
    expect(await surface.started).toBe(true);
    const sizes = async (upscaling: string): Promise<number[]> => {
      Graphics.upscaling = upscaling as typeof Graphics.upscaling;
      surface!.sync(world);
      surface!.render(world);
      await tick();
      const s = Graphics.frameStats;
      return [s.internalWidth, s.internalHeight, s.outputWidth, s.outputHeight, s.scale];
    };
    const before = Graphics.upscaling;
    try {
      expect(await sizes("performance")).toEqual([400, 226, 800, 450, 0.5]);
      expect(await sizes("nativeAA")).toEqual([800, 450, 800, 450, 1]);
      node.addBehavior(Camera, { cullingMask: 2, depth: 2, projection: "orthographic" } as never);
      expect(await sizes("performance")).toEqual([800, 450, 800, 450, 1]);
    } finally {
      Graphics.upscaling = before;
    }
  });
});
