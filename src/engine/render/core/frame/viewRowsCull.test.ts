// Which of the core frame's views the GPU culls (task F25; `viewRows.ts`): a `ViewRows` driven as `worldRows.ts`
// drives it (its `prepare` before `frame_begin`, its `write` after), as the one feed of a core-frame host over the
// core's null-device build. A view the GPU culls is a pass without `SEEN_ONLY` in a frame that carries
// `FRAME_FLAGS.GPU_CULLING`; every other view keeps `SEEN_ONLY` and is drawn as before the task.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { FRAME_FLAGS, FRAME_SETTINGS, PASS, PASS_FLAGS } from "../abi";
import { CoreHost } from "../CoreHost";
import { ViewRows } from "./viewRows";

let host: CoreHost | null = null;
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
  host?.dispose();
  host = null;
  Graphics._apply(tier);
  Assets.clearSources();
  vi.restoreAllMocks();
});

/**
 * Three frames of `world`'s cameras through a `ViewRows` made with `gpuCull` (the module's own answer when
 * undefined): the last frame's flags, and each pass's flags by its camera's culling mask.
 */
async function frames(world: World, gpuCull?: boolean): Promise<{ flags: number; passes: Record<number, number> }> {
  let views: ViewRows | null = null;
  const h = (host = await CoreHost.create(
    [{ part: null, prepare: (_host, capacities, settings) => views!.prepare(world, capacities, settings, 0, 0), write: () => views!.write(), apply() {}, detach() {} }],
    { device: "null", wholeFrame: true },
  ));
  const grid = { width: 800, height: 450, pixelRatio: 1 };
  views = gpuCull === undefined ? new ViewRows(h, () => grid) : new ViewRows(h, () => grid, gpuCull);
  // the flags the core is handed, read as `frame_begin` is called (as `hostSurface.test.ts` reads them)
  let flags = 0;
  const frameBegin = h.memory.call.frame_begin;
  vi.spyOn(h.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
    flags = h.memory.data.getUint32(settingsAt + FRAME_SETTINGS.fields.flags.offset, true);
    return frameBegin(at, settingsAt);
  });
  for (let n = 1; n <= 3; n++) expect(h.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).refused).toBe(false);
  // nothing threw (the host says a feed's throw on the console and goes on)
  expect(vi.mocked(console.error).mock.calls).toEqual([]);
  const cameras = GameObject.findObjectsOfType(Camera).length;
  expect(views.planned).toBe(cameras);
  const pass = h.table(PASS);
  return { flags, passes: Object.fromEntries(Array.from({ length: cameras }, (_, row) => [pass.layerMaskLo[row]!, pass.flags[row]!])) };
}

/** A perspective camera known by its culling mask `n` (`occlusionCulling` is on unless `props` says otherwise). */
const camera = (n: number, props: Record<string, unknown> = {}): Camera =>
  GameObject.create(`camera ${n}`).addBehavior(Camera, { cullingMask: n, depth: n, projection: "perspective", ...props } as never) as Camera;

describe("the views the GPU culls (F25)", () => {
  it("are the cameras that ask for occlusion, in a frame that asks the core for the cull", async () => {
    const world = World.require();
    camera(1);
    camera(2, { occlusionCulling: false });
    camera(4, { projection: "orthographic" });
    const { flags, passes } = await frames(world, true);
    expect(flags & FRAME_FLAGS.GPU_CULLING).toBe(FRAME_FLAGS.GPU_CULLING);
    // the camera that asks lists what its view does not see for the GPU's test; one with `occlusionCulling` off and an
    // orthographic one (no occlusion is asked of it) keep `SEEN_ONLY` and draw every instance listed
    expect(passes[1]! & PASS_FLAGS.SEEN_ONLY).toBe(0);
    expect(passes[2]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
    expect(passes[4]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
  });

  it("are none when no camera asks for occlusion: the core is not asked", async () => {
    const world = World.require();
    camera(1, { occlusionCulling: false });
    const { flags, passes } = await frames(world, true);
    expect(flags & FRAME_FLAGS.GPU_CULLING).toBe(0);
    expect(passes[1]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
  });

  it("are none on a tier whose occlusion buffer is off", async () => {
    Graphics._apply("Low");
    expect(Graphics.tier.occlusionBuffer).toBe("off");
    const world = World.require();
    camera(1);
    const { flags, passes } = await frames(world, true);
    expect(flags & FRAME_FLAGS.GPU_CULLING).toBe(0);
    expect(passes[1]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
  });

  it("are none while the writer is told not to cull", async () => {
    const world = World.require();
    camera(1);
    const { flags, passes } = await frames(world, false);
    expect(flags & FRAME_FLAGS.GPU_CULLING).toBe(0);
    expect(passes[1]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
  });

  it("are the cameras that ask by the writer's own answer: the switch is on (F25b)", async () => {
    const world = World.require();
    camera(1);
    camera(2, { occlusionCulling: false });
    const { flags, passes } = await frames(world);
    expect(flags & FRAME_FLAGS.GPU_CULLING).toBe(FRAME_FLAGS.GPU_CULLING);
    expect(passes[1]! & PASS_FLAGS.SEEN_ONLY).toBe(0);
    expect(passes[2]! & PASS_FLAGS.SEEN_ONLY).toBe(PASS_FLAGS.SEEN_ONLY);
  });
});
