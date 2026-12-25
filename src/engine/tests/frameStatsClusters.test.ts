// ADR 0788: `Graphics.frameStats` carries the cluster pipeline's counters (`clusterInstances`, `clusters`,
// `clusterTriangles`), written by the game's renderer after each frame from the totals the scene's cluster draws gather
// (`render/clusters/counters.ts`, the same readback the editor's `RenderStats` shows), and 0 while `Graphics.clusters`
// is off. A game renderer made by `BabylonRenderer.create`, its engine a NullEngine from the engine factory.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, Graphics, SceneManager } from "../index";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { clusterStatsOf } from "../render/clusters/counters";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});

describe("Graphics.frameStats' cluster counters (ADR 0788)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
  });
  afterEach(() => {
    Graphics.clusters = true;
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
  });

  it("starts at 0, as every count before anything has drawn", () => {
    renderer.render(World.require());
    expect([Graphics.frameStats.clusterInstances, Graphics.frameStats.clusters, Graphics.frameStats.clusterTriangles]).toEqual([0, 0, 0]);
  });

  it("copies the frame's cluster totals after each frame, in place, and 0 while the clusters switch is off", () => {
    const stats = Graphics.frameStats;
    const totals = clusterStatsOf(renderer.scene);
    totals.visibleInstances = 12;
    totals.visibleClusters = 4096;
    totals.triangles = 480_000;
    renderer.render(World.require());
    expect(Graphics.frameStats).toBe(stats);
    expect([stats.clusterInstances, stats.clusters, stats.clusterTriangles]).toEqual([12, 4096, 480_000]);

    totals.triangles = 470_000;
    renderer.render(World.require());
    expect(stats.clusterTriangles).toBe(470_000);

    // Off: the cluster draws stop gathering, so their last totals stay; the stats don't carry them over.
    Graphics.clusters = false;
    renderer.render(World.require());
    expect([stats.clusterInstances, stats.clusters, stats.clusterTriangles]).toEqual([0, 0, 0]);

    Graphics.clusters = true;
    renderer.render(World.require());
    expect(stats.clusterTriangles).toBe(470_000);
  });
});
