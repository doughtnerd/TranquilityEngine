// Task S1: `Graphics.frameStats.drawCalls` and `.triangles` on the core frame (ADR 0834) mean what they mean on Babylon's
// frame (`FrameStats`: in every pass this frame): the device draws every pass of the frame issued, one a draw command
// whatever its instances, and their triangles, every instance counted. Through what the engine runs: a `CoreSurface` over
// the core's null-device build with the engine's parts (`parts.ts`), a World with a camera, a sun and a few cubes. What
// the core drew is read where the engine's own diagnostics read it (`diagnostics().draws`, the null device's draw log),
// and the stats are compared with it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_COLOUR } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

/** Just enough DOM for a surface in Node (as `draws.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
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
  Graphics._apply("Low");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  Graphics._apply(tier);
  Graphics.globalIllumination = true;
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

/** The draws and triangles of `draws` (every pipeline of the core draws triangle lists). */
function counted(draws: readonly CoreDraw[]): [number, number] {
  return [draws.length, draws.reduce((sum, d) => sum + Math.floor(d.count / 3) * d.instances, 0)];
}

/**
 * A camera looking along +Z at three cubes of one mesh and material (instanced together), lit by a sun that casts
 * nothing. `occlusionCulling` is the camera's: without it (the default here) no view is culled on the GPU, so every
 * draw is a direct one the null device logs with its count; with it, on a tier that keeps an occlusion buffer, the
 * cubes' draws are the GPU cull's indirect ones (task F25).
 */
function scene(occlusionCulling = false): void {
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0, -8);
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, occlusionCulling } as never);
  const sun = GameObject.create("sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", castShadows: false } as never);
  for (const x of [-2, 0, 2]) {
    const cube = GameObject.create(`cube ${x}`);
    cube.transform!.position.set(x, 0, 0);
    cube.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
  }
}

describe("the core frame's draw calls and triangles (task S1)", () => {
  it("are the draws every pass issued and their triangles, as the draw log has them", async () => {
    const world = World.require();
    scene();
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    // the layouts, then the keys, then the draws: until the scene passes draw
    let draws: CoreDraw[] = [];
    for (let i = 0; i < 8 && !draws.some((d) => d.passName === PASS_NAME_COLOUR); i++) draws = await frame(s, world);
    const stats = Graphics.frameStats;
    expect([stats.drawCalls, stats.triangles]).toEqual(counted(draws));
    // `builtin:cube` is six submeshes, a face each (6 indices, 2 triangles): the three cubes are six instanced draws of
    // three (6 triangles each) in the geometry pass and six again in the colour pass, and the tone map and present each
    // draw one fullscreen triangle for the camera: 6 + 6 + 1 + 1 = 14 draws, 2 × 36 + 2 = 74 triangles
    expect([stats.drawCalls, stats.triangles]).toEqual([14, 74]);
    // a steady frame draws the same
    draws = await frame(s, world);
    expect([stats.drawCalls, stats.triangles]).toEqual(counted(draws));
    expect([stats.drawCalls, stats.triangles]).toEqual([14, 74]);
  });

  it("count a draw the GPU culls as one call: a camera that occludes draws its meshes indirect, as many draws (task F25b)", async () => {
    const world = World.require();
    expect(Graphics.tier.occlusionBuffer).not.toBe("off");
    scene(true);
    // the surface's host, as a row writer is given it: its diagnostics record
    let host: CoreHost | null = null;
    const off = registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    });
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    const started = await s.started;
    off();
    expect(started).toBe(true);
    // until the colour pass draws
    let draws: CoreDraw[] = [];
    for (let i = 0; i < 8 && !draws.some((d) => d.passName === PASS_NAME_COLOUR); i++) draws = await frame(s, world);
    const stats = Graphics.frameStats;
    // the same 14 draws; the twelve of the cubes are indirect, which the null device logs without a count (their
    // triangles are what the passes state of the kernel's count, and the null device runs no kernel)
    expect(stats.drawCalls).toBe(14);
    expect(draws.length).toBe(14);
    expect(draws.filter((d) => d.count === 0).length).toBe(12);
    // and the diagnostics record says how many of the frame's draws were indirect
    expect((host as CoreHost | null)?.diagnostics().indirectDraws).toBe(12);
    draws = await frame(s, world);
    expect([stats.drawCalls, draws.length]).toEqual([14, 14]);
  });

  it("draw the colour pass in the frame it is drawn in without the GPU's cull, whose kernels are made after the picture's pipelines; the cull begins once its kernels are made (task F25c)", async () => {
    const world = World.require();
    expect(Graphics.tier.occlusionBuffer).not.toBe("off");
    Graphics.globalIllumination = false; // (its kernels are made with the cull's, and would be counted with them)
    scene(false);
    const stats = Graphics.frameStats;
    interface Frame {
      /** Pipelines made up to this frame (`FrameStats.pipelinesMade`, the core's `PipelineDone` records, summed). */
      readonly made: number;
      readonly triangles: number;
      readonly draws: number;
    }
    /** A surface of its own over the World, for 30 frames: the frame (from 1) its colour pass first drew in, and each frame. */
    const run = async (): Promise<{ colour: number; frames: Frame[] }> => {
      const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
      expect(await s.started).toBe(true);
      const frames: Frame[] = [];
      let colour = 0, made = 0;
      for (let i = 1; i <= 30; i++) {
        const draws = await frame(s, world);
        if (colour === 0 && draws.some((d) => d.passName === PASS_NAME_COLOUR)) colour = i;
        made += stats.pipelinesMade;
        frames.push({ made, triangles: stats.triangles, draws: draws.length });
      }
      s.dispose();
      surface = null;
      return { colour, frames };
    };
    // no view culled on the GPU, then the same World with a camera that occludes: its meshes are the GPU's to cull
    const plain = await run();
    GameObject.findObjectsOfType(Camera)[0]!.occlusionCulling = true;
    const culled = await run();
    expect(plain.colour).toBeGreaterThan(0);
    // the colour pass draws in the frame it drew in without the cull
    expect(culled.colour).toBe(plain.colour);
    // the picture's pipelines are made as they were: at each frame up to that one, as many made
    const upTo = (frames: Frame[]): number[] => frames.slice(0, plain.colour).map((f) => f.made);
    expect(upTo(culled.frames)).toEqual(upTo(plain.frames));
    // then the kernels: the cull's two and the pyramid's twelve, made after every pipeline of the picture
    // (both runs make the distance field's five kernels after the picture's too: the tier has one)
    const picture = plain.frames[plain.colour - 1]!.made, field = 5;
    expect(picture).toBeGreaterThan(0);
    expect(plain.frames.at(-1)!.made).toBe(picture + field);
    expect(culled.frames.at(-1)!.made).toBe(picture + field + 14);
    // The cull begins once its two kernels are made. Until then every instance is drawn and each indirect draw states
    // its triangles whole (the 74 of the frame without the cull); from the kernel's first count read back the draws
    // state what it counted, which on the null device (no kernel runs) is none: the two fullscreen triangles are left.
    const began = culled.frames.findIndex((f, i) => i >= culled.colour - 1 && f.triangles !== 74);
    expect(began).toBeGreaterThanOrEqual(culled.colour);
    expect(culled.frames[began]!.made).toBeGreaterThanOrEqual(picture + 2);
    for (const f of culled.frames.slice(culled.colour - 1, began)) expect([f.draws, f.triangles]).toEqual([14, 74]);
    for (const f of culled.frames.slice(began)) expect([f.draws, f.triangles]).toEqual([14, 2]);
  });
});
