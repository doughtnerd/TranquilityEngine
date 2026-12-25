// ADR 0830: `Graphics.frameStats.drawListsMs` is the time the game's renderer spent building the frame's draw lists
// (each view's and each shadow pass's instance lists, and the virtual shadow maps' caster table), counted inside
// `prepareMs` and `passesMs`. A game renderer made by `BabylonRenderer.create`, its engine a NullEngine from the
// engine factory. Lists are chosen per view only in a World that runs the visibility stage, which a World with an
// `LODGroup` does. The clock is the product's own (`performance.now`), stepped 1 ms a read so the times are exact.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, LODGroup, MeshRenderer, SceneManager } from "../../myco";
import { _startWorldService } from "../core/worldServices";
import { VISIBILITY_SERVICE_ID } from "../render/visibility/service";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});

describe("Graphics.frameStats.drawListsMs (ADR 0830)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  let reads = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
    reads = 0;
    vi.spyOn(performance, "now").mockImplementation(() => ++reads);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
  });

  /** A camera and a cube in an LOD group, with the visibility stage running: a frame then chooses each view's drawables. */
  const scene = async () => {
    GameObject.create("eye").addBehavior(Camera, { projection: "perspective" });
    const group = GameObject.create("group");
    group.transform!.position.set(0, 0, 5);
    group.addComponent(LODGroup);
    GameObject.create("box", { parent: group }).addComponent(MeshRenderer, { mesh: "builtin:cube" });
    await _startWorldService(World.require(), VISIBILITY_SERVICE_ID);
    engine.step(1 / 60);
  };

  it("is 0 on a frame that built no lists", () => {
    renderer.render(World.require());
    expect(Graphics.frameStats.drawListsMs).toBe(0);
  });

  it("times the lists of a frame that draws a mesh through a camera, inside the frame's prepare and passes time", async () => {
    await scene();
    const stats = Graphics.frameStats;
    renderer.render(World.require());
    renderer.render(World.require());
    expect(stats.drawListsMs).toBeGreaterThan(0);
    expect(stats.drawListsMs).toBeLessThanOrEqual(stats.prepareMs + stats.passesMs);
  });

  it("is one frame's time, not a running total: a steady scene reads the same every frame", async () => {
    await scene();
    const stats = Graphics.frameStats;
    for (let i = 0; i < 3; i++) renderer.render(World.require());
    const steady = stats.drawListsMs;
    expect(steady).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      renderer.render(World.require());
      expect(stats.drawListsMs).toBe(steady);
    }
  });
});
