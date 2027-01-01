// The core frame's draws (ADR 0834, task F10; ADR 0128's `RenderDiagnostics.draws`), through the surface over the core's
// null-device build: `diagnostics().draws` is the last frame's draws in call order, as the null device logged them,
// with the pass's and the pipeline's labels and the batch's counts. The draws part is the engine's registration
// (`parts.ts`, imported below as the engine imports it); this file registers none.
//
// What the core frame draws in a World with no meshes: the colour pass fills the first camera's rectangle with the
// frame's background (a triangle: its rectangle is not the whole surface, so the pass's clear cannot stand for it; a
// later camera with no background of its own fills nothing), the tone map draws a fullscreen triangle a canvas camera
// into the finish, present one a camera over the canvas. The scene passes' mesh draws are `coreAnswers.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { draws } from "./draws";
import type { CoreFrameContext } from "./hooks";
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
});

afterEach(() => {
  surface?.dispose();
  surface = null;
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

/** `n` frames of `world`, each a frame number of its own (the World's clock steps, as a played World's does). */
async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60);
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/** Two cameras side by side: "left" on the canvas's left half, "right" on its right half. */
function cameras(): { left: Camera; right: Camera } {
  const camera = (name: string, x: number): Camera => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, -10);
    return node.addBehavior(Camera, { viewportPosition: { x, y: 0 }, viewportSize: { x: 0.5, y: 1 }, depth: x } as never) as Camera;
  };
  return { left: camera("left", 0), right: camera("right", 0.5) };
}

/** The draws as the diagnostics give them, with the log's own fields (`DrawLog.ts`'s `CoreDraw`). */
const drawn = (s: CoreSurface): CoreDraw[] => [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];

/**
 * The tone map's triangles in a frame of `cameras` canvas cameras: one a camera (layout revision 9 fixed the room check
 * that passed over the second view's triangle, which this log found).
 */
const tonemapDraws = (cameras: number): number => cameras;

/** The colour pass's fills in a frame of these cameras: the first camera's background, in its half of the canvas. */
const FILLS = 1;

/**
 * What a frame of `cameras` canvas cameras draws: the colour pass's fill, the tone map's triangles, then present's, one
 * a camera. The pipeline is the pass's own key (the manager answers a pipeline's key since revision 9): the range's
 * name and the key's local bits.
 */
function oneFrame(cameras: number): Record<string, unknown>[] {
  const triangle = { count: 3, first: 0, firstInstance: 0, instances: 1, indexed: false };
  return [
    ...Array.from({ length: FILLS }, () => ({ pass: "colour", pipeline: expect.stringMatching(/^colour\/[0-9a-f]+$/), ...triangle })),
    ...Array.from({ length: tonemapDraws(cameras) }, () => ({ pass: "tonemap", pipeline: expect.stringMatching(/^tonemap\/[0-9a-f]+$/), ...triangle })),
    ...Array.from({ length: cameras }, () => ({ pass: "present", pipeline: expect.stringMatching(/^present\/[0-9a-f]+$/), ...triangle })),
  ];
}

describe("the core frame's draws (F10)", () => {
  it("shows a World with two cameras: the first one's background fill, then the tone map's and present's draws, a camera each, with their labels and counts", async () => {
    const world = World.require();
    cameras();
    const s = await start(world);
    // the pipelines are asked in the first frame and ready from the next (the null device's rule): drawn after that
    await frames(s, world, 3);
    const got = drawn(s);
    expect(got).toMatchObject(oneFrame(2));
    expect(got).toHaveLength(oneFrame(2).length);
    // one frame's, the third the surface drew; each pass's draws share its place: the colour pass's fill
    // (the third pass: after the geometry pass, which draws nothing in a World with no meshes, and the one that lays
    // the light from everywhere, which has none of it yet), the tone map's,
    // then present's
    expect(new Set(got.map((d) => d.frame))).toEqual(new Set([3]));
    const tonemaps = tonemapDraws(2);
    expect(got.map((d) => d.passIndex)).toEqual([...Array<number>(FILLS).fill(2), ...Array<number>(tonemaps).fill(3), 4, 4]);
    // the cameras of one pass share its pipeline
    expect(new Set(got.map((d) => d.pipeline)).size).toBe(3);
    // the fill is the left camera's (the first by depth), in its rectangle
    const fill = got.find((d) => d.pass === "colour");
    expect(fill?.scissor && [fill.scissor.x, fill.scissor.width, fill.scissor.height]).toEqual([0, 400, 450]);
    // each camera's present draw in its own rectangle: side by side, the scissor the viewport's rectangle
    const present = got.filter((d) => d.pass === "present");
    const [a, b] = present.map((d) => d.viewport);
    expect(a && b && [a.x, b.x, a.width === b.width, a.width > 0, a.y === b.y, a.height === b.height]).toEqual([
      0,
      a?.width,
      true,
      true,
      true,
      true,
    ]);
    expect(present.map((d) => d.scissor && [d.scissor.x, d.scissor.width])).toEqual([
      [0, a?.width],
      [a?.width, a?.width],
    ]);
  });

  it("follows the cameras: one disabled draws one triangle in each pass after the fill", async () => {
    const world = World.require();
    const { right } = cameras();
    const s = await start(world);
    await frames(s, world, 3);
    expect(drawn(s)).toHaveLength(oneFrame(2).length);
    right.enabled = false;
    await frames(s, world, 1);
    expect(drawn(s)).toMatchObject(oneFrame(1));
    expect(drawn(s)).toHaveLength(oneFrame(1).length);
  });

  it("answers the last frame's draws however many frames went unread, and the same again until another frame", async () => {
    const world = World.require();
    cameras();
    const s = await start(world);
    await frames(s, world, 30);
    expect(drawn(s)).toMatchObject(oneFrame(2));
    expect(drawn(s)).toHaveLength(oneFrame(2).length);
    expect(drawn(s)).toEqual(drawn(s)); // read again: the same frame's
    const before = drawn(s)[0]!.frame;
    await frames(s, world, 1);
    const after = drawn(s);
    expect(after).toHaveLength(oneFrame(2).length);
    expect(after[0]!.frame).toBe(before + 1);
  });

  it("allocates nothing in frames nobody reads the draws of", async () => {
    const world = World.require();
    cameras();
    const s = await start(world);
    await frames(s, world, 3);
    const steady = (): void => {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
    };
    expect(await steadyAllocations(/DrawLog|frame[\\/]draws/, steady, { tries: 40 })).toEqual([]);
    expect(drawn(s)).toMatchObject(oneFrame(2)); // the log was kept for whoever reads it
  }, 120_000);

  it("answers an empty list for a frame that drew nothing", async () => {
    const world = World.require();
    const { left, right } = cameras();
    const s = await start(world);
    await frames(s, world, 3);
    expect(drawn(s)).toHaveLength(oneFrame(2).length);
    left.enabled = right.enabled = false;
    await frames(s, world, 1);
    expect(s.diagnostics().draws).toEqual([]);
  });
});

describe("the draws part on the browser's build", () => {
  it("answers undefined: a GPU keeps no draw log", async () => {
    const host = await CoreHost.create([], { device: "gpu", wholeFrame: true });
    try {
      expect(draws({ host } as unknown as CoreFrameContext).draws()).toBeUndefined();
    } finally {
      host.dispose();
    }
  });
});
