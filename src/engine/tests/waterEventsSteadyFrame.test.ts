// W2-A's open list: a steady frame of the water's splash and impact events (ADR 0663 §3) allocates next to nothing. Storm waves
// against a baked wall and a boat's hull (impacts every few frames), and a buoy dropped into the water again and again
// (a splash every 48 frames); scripts on the surface, the boat and the buoy hear them. Each frame is what the renderer
// runs: a step (the Water plugin's `water.Events` delivers the frame before's events in late update and lays the
// bursts), the bursts taken as `WaterBursts.sync` takes them, then `updateWakes` finds the next frame's.
//
// Before, 70 to 90 KB a frame (two runs): every sample of the water made its result, two vectors and the wave
// sampler's result, boxed each number handed between the wave sum's helpers, and packed the waves from a fresh copy;
// the detectors made a sampler closure, a hull-laying closure, Map iterators and arrays emptied and pushed again, and a
// body record per footprint per frame. Left, bounded below: about 6.5 KB a frame in the surface sampler (`sampleSurfaceInto`, `_packAt`), about 70
// bytes a sample, not found; and on a frame with events, the water time `waterTime` returns and the events' vectors
// set. The World's message delivery (`behaviourLifecycle.sendMessage`: a Set, a copy of the node's components) is
// core's, outside this test.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameBehavior, GameObject, SceneManager, WaterDisturber, WaterSurface, WaterWake, type WaterImpactEvent, type WaterSplashEvent } from "../../myco";
import { WATER_QUALITY } from "../core/graphics";
import { buildWaterDepthMap, setSurfaceDepthMap } from "../render/water/depthMap";
import { takeWaterBursts } from "../render/water/waterEvents";
import { updateWakes } from "../render/water/wakes";
import { allocationsIn } from "./allocationProfile";

/** Sampled bytes a frame the sampler's and the events' residue may come to: about 6.5 KB measured, 70 to 90 KB before. */
const RESIDUE_BYTES = 8192;

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

/** Counts what it hears, keeping nothing. */
class Ears extends GameBehavior {
  impacts = 0;
  splashes = 0;
  size = 0;
  onWaterImpact(e: WaterImpactEvent): void {
    this.impacts++;
    this.size += e.size;
  }
  onWaterSplash(e: WaterSplashEvent): void {
    this.splashes++;
    this.size += e.size;
  }
}

describe("a steady frame of the water's splash and impact events (W2-A)", () => {
  it("allocates next to nothing finding, delivering and laying the bursts of splashes and wall and hull impacts", async () => {
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    await SceneManager.load("s.json");
    const world = engine.world;
    const surface = GameObject.create("sea").addBehavior(WaterSurface, { size: 64, waves: [{ direction: 0, wavelength: 20, steepness: 0.9, speed: 0 }], waveScale: 1.5 });
    setSurfaceDepthMap(surface, buildWaterDepthMap({ size: 64, resolution: 128, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" }));
    const wallEars = surface.node.addBehavior(Ears);
    const boat = GameObject.create("boat");
    boat.transform!.position.set(-10, 0, 0);
    boat.addBehavior(WaterWake, { bow: 3, stern: -3, width: 4 });
    const boatEars = boat.addBehavior(Ears);
    const buoy = GameObject.create("buoy");
    buoy.addBehavior(WaterDisturber, { radius: 0.5 });
    const buoyEars = buoy.addBehavior(Ears);

    let f = 0;
    let bursts = 0;
    const frame = (): void => {
      // The buoy falls through the water at 6 m/s from 2 m up, then goes back up: a splash every 48 frames.
      buoy.transform!.position.set(-20, 2 - (f++ % 48) * 0.1, 10);
      engine.step(1 / 60);
      const laid = takeWaterBursts(world);
      for (let i = 0; i < laid.length; i++) if (laid[i]!.size > 0) bursts++;
      updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    };
    for (let i = 0; i < 20000; i++) frame();
    expect(wallEars.impacts).toBeGreaterThan(0);
    expect(boatEars.impacts).toBeGreaterThan(0);
    expect(buoyEars.splashes).toBeGreaterThan(0);

    const heard = (): number => wallEars.impacts + boatEars.impacts + buoyEars.splashes;
    const before = heard();
    const burstsBefore = bursts;
    const measure = () => allocationsIn(/render\/water\/(splashes|impacts|waterImpacts|waterEvents|WaterSurface|gerstner)\.ts/, () => {
      for (let i = 0; i < 480; i++) frame();
    });
    const residue = (e: [string, number]) => /^(WaterSurface\.ts:(sampleSurfaceInto|_packAt|waterTime)|waterEvents\.ts:deliverWaterEvents|waterImpacts\.ts:(detectWaterImpacts|add)):/.test(e[0]);
    const residueBytes = (all: [string, number][]) => all.filter(residue).reduce((n, e) => n + e[1], 0);
    const excess = (all: [string, number][]) => all.some((e) => !residue(e)) || residueBytes(all) > 480 * RESIDUE_BYTES;
    let found = await measure();
    for (let i = 0; i < 4 && excess(found); i++) {
      await new Promise((r) => setTimeout(r, 50)); // a busy machine optimises later
      for (let j = 0; j < 2000; j++) frame();
      found = await measure();
    }
    expect(found.filter((e) => !residue(e))).toEqual([]);
    expect(residueBytes(found)).toBeLessThanOrEqual(480 * RESIDUE_BYTES);
    // The measured frames did hear events and lay bursts (each event lays one).
    expect(heard()).toBeGreaterThan(before);
    expect(bursts).toBeGreaterThan(burstsBefore);
  }, 120_000);
});
