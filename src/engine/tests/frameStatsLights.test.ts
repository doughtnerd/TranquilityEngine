// ADR 0783 §10–11: `Graphics.frameStats` carries the many-lights counters (`sampledLights`, `lightGridIndices`,
// `lightPagesRequested`, `lightEnergy`, `lightReferenceFrames`, `lightCountersLate`), written by the game's renderer after
// each frame from the scene's many-lights totals; the lighting's energy is measured only while `lightEnergy` is read; and
// the night-city bench's route (`lights/manyLightsBench.ts`) turns reference mode on for the game's camera. A game
// renderer made by `BabylonRenderer.create`, its engine a NullEngine (no WebGPU, so the pass itself never runs: the
// many-lights task's scene switches are watched where the renderer calls them).
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, Graphics, SceneManager } from "../index";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { setBenchLightsReference } from "../render/lights/manyLightsBench";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});
// NullEngine can't decode the studio room's HDR: a room that never gets ready (the scene goes unlit, which is all here).
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));
const task = vi.hoisted(() => ({ counters: null as null | Record<string, number>, energy: [] as boolean[], reference: [] as boolean[] }));
vi.mock("../render/babylon/manyLightsTask", async (load) => {
  const real = await load<typeof import("../render/babylon/manyLightsTask")>();
  return {
    ...real,
    manyLightsCounters: () => task.counters,
    setManyLightsEnergy: (scene: unknown, on: boolean) => {
      task.energy.push(on);
      real.setManyLightsEnergy(scene as never, on);
    },
    setManyLightsDebug: (scene: unknown, camera: unknown, mode: unknown, reference: boolean) => {
      task.reference.push(reference);
      real.setManyLightsDebug(scene as never, camera as never, mode as never, reference);
    },
  };
});

describe("Graphics.frameStats' many-lights counters (ADR 0783 §10–11)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  /** One of the game's frames: sync, then draw. */
  const frame = () => {
    renderer.sync(World.require());
    renderer.render(World.require());
  };

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [{ id: "cam", components: [{ type: "engine.Transform", data: { position: [0, 2, 10] } }, { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 40, depth: 0 } }] }] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
    task.counters = null;
    task.energy.length = 0;
    task.reference.length = 0;
  });
  afterEach(() => {
    setBenchLightsReference(false);
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
  });

  it("copies the frame's totals after each frame, in place, and zeros where no view ran the pass", () => {
    const stats = Graphics.frameStats;
    frame();
    expect([stats.sampledLights, stats.lightGridIndices, stats.lightPagesRequested, stats.lightReferenceFrames, stats.lightCountersLate]).toEqual([0, 0, 0, 0, 0]);
    task.counters = { lights: 520, gridIndices: 9000, pagesRequested: 40, energy: 0.25, referenceFrames: 12, late: 2, rows: 520, gridCells: 0, rays: 0, raysMissed: 0, overflows: 0 };
    frame();
    expect(Graphics.frameStats).toBe(stats);
    expect([stats.sampledLights, stats.lightGridIndices, stats.lightPagesRequested, stats.lightReferenceFrames, stats.lightCountersLate]).toEqual([520, 9000, 40, 12, 2]);
  });

  it("measures the lighting's energy only while lightEnergy is read, as GPU time is", () => {
    frame();
    frame();
    expect(task.energy).toEqual([false, false]);
    task.counters = { lights: 520, gridIndices: 9000, pagesRequested: 40, energy: 0.25, referenceFrames: 0, late: 2, rows: 520, gridCells: 0, rays: 0, raysMissed: 0, overflows: 0 };
    frame();
    expect(Graphics.frameStats.lightEnergy).toBe(0.25);
    frame();
    frame(); // lingers after the read
    expect(task.energy).toEqual([false, false, false, true, true]);
  });

  it("runs reference mode on the game's camera while the bench's route asks for it", () => {
    frame();
    setBenchLightsReference(true);
    frame();
    setBenchLightsReference(false);
    frame();
    expect(task.reference).toEqual([false, true, false]);
  });
});
