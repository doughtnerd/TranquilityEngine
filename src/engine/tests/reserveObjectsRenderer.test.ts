// ADR 0827 (task B15, seam T12): `BabylonRenderer.reserveObjects` reserves the render core's rows for the objects a loader
// is about to make. A game renderer made by `BabylonRenderer.create`, its engine a NullEngine from the engine factory, on the
// committed module; the host is reached as a feed of the renderer's scene reaches it. What was reserved shows in what the
// host's tables can then hand out and in what the core counted as refused.
import type { SurfaceHandle } from "../render/feature/surfaceHandle";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Camera, GameObject, LODGroup, MeshRenderer } from "../../myco";
import { _startWorldService } from "../core/worldServices";
import { VISIBILITY_SERVICE_ID } from "../render/visibility/service";
import { Assets, Engine, Graphics, SceneManager } from "../../myco";
import { BabylonRenderer } from "../render/babylon/BabylonRenderer";
import { offerCoreFeed } from "../render/babylon/coreFeeds";
import { DRAWABLE, MESH, SUBMESH } from "../render/core/abi";
import type { MutableFrameStats } from "../render/frameStats";
import type { CoreHost, PlanResult } from "../render/core/CoreHost";

const engines = vi.hoisted(() => [] as NullEngine[]);
vi.mock("../render/babylon/createEngine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  return { createEngine: async () => engines[engines.push(new NullEngine()) - 1] };
});
vi.mock("../render/babylon/studioCube", () => ({ createStudioTexture: () => ({ isReady: () => false, dispose() {} }) }));

describe("BabylonRenderer.reserveObjects with the render core on (ADR 0827)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  let host: CoreHost | null = null;
  let stop = (): void => undefined;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    Graphics.renderCore.extraction = true;
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
    host = null;
    stop = offerCoreFeed(renderer.scene, { part: null, prepare: (h) => void (host = h), write: () => undefined, apply: () => undefined, detach: () => void (host = null) });
    for (let i = 0; i < 2; i++) {
      engine.step(1 / 60);
      renderer.sync(World.require());
      renderer.render(World.require());
    }
  });
  afterEach(() => {
    stop();
    Graphics.renderCore.extraction = false;
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  it("a table the loader did not reserve for refuses the creates past its pool (the control)", () => {
    expect(host).not.toBeNull();
    expect(host!.allocRun(DRAWABLE.id, 3000)).toHaveLength(0);
    expect(host!.diagnostics().createRefused).toBeGreaterThan(0);
  });

  it("reserves the drawables, meshes and submeshes a loader names, so the creates after it are all made", () => {
    expect(host).not.toBeNull();
    renderer.reserveObjects((c) => c, { drawables: 3000, meshes: 400, submeshes: 900 });
    expect(host!.allocRun(DRAWABLE.id, 3000)).toHaveLength(3000);
    expect(host!.allocRun(MESH.id, 400)).toHaveLength(400);
    expect(host!.allocRun(SUBMESH.id, 900)).toHaveLength(900);
    expect(host!.diagnostics().createRefused).toBe(0);
  });

  it("a count left out reserves nothing for that table", () => {
    renderer.reserveObjects((c) => c, { drawables: 3000 });
    expect(host!.allocRun(DRAWABLE.id, 3000)).toHaveLength(3000);
    expect(host!.allocRun(MESH.id, 3000)).toHaveLength(0);
  });
});

describe("Graphics.frameStats with the render core on (ADR 0827)", () => {
  let engine: Engine;
  let renderer: BabylonRenderer;
  let summary: PlanResult | null = null;
  let stop = (): void => undefined;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    Graphics.renderCore.extraction = true;
    renderer = await BabylonRenderer.create({} as SurfaceHandle, World.require().settings);
    stop = offerCoreFeed(renderer.scene, { part: null, prepare: () => undefined, write: () => undefined, apply: (_h, s) => void (summary = { ...s, stageUs: s.stageUs.slice() }), detach: () => undefined });
  });
  afterEach(() => {
    stop();
    Graphics.renderCore.extraction = false;
    renderer.dispose();
    for (const e of engines.splice(0)) e.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  // A drawn frame (`drew`: a camera's view, the frame graph built) is what the core's stats are asked for. NullEngine
  // cannot build the frame graph, so no frame here is drawn: that a drawn frame carries the core's counts is the browser
  // run's to look at (the core's own answers are tested in `render/core/Results.test.ts`).
  it("leaves the stats of a frame the renderer did not draw to the page: the core is not asked, though it planned the frame", async () => {
    GameObject.create("eye").addBehavior(Camera, { projection: "perspective" });
    const group = GameObject.create("group");
    group.transform!.position.set(0, 0, 5);
    group.addComponent(LODGroup);
    for (let i = 0; i < 3; i++) GameObject.create(`cube${i}`, { parent: group }).addComponent(MeshRenderer, { mesh: "builtin:cube" });
    await _startWorldService(World.require(), VISIBILITY_SERVICE_ID);
    const stats = Graphics.frameStats as MutableFrameStats;
    const stored: number[] = [];
    let held = 0;
    // the stats object's own stores of `triangles`: the page's one a frame, and the core's a second one in a frame it answered
    Object.defineProperty(stats, "triangles", { configurable: true, enumerable: true, get: () => held, set: (v: number) => void stored.push((held = v)) });
    for (let i = 0; i < 4; i++) {
      engine.step(1 / 60);
      renderer.sync(World.require());
      renderer.render(World.require());
    }
    expect(summary).not.toBeNull();
    expect(summary!.refused).toBe(false);
    expect(summary!.viewCount).toBe(1); // the core planned the frames
    expect(stored).toHaveLength(4); // one store a frame: the page's
  });
});

