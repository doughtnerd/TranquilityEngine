// ADR 0616 §1: a scene load reports its phases (assets, shaders, lighting, frame) in order with progress rising to 1,
// counts models as assets, and is ready only once the World's surface says so; activation waits for the surface's
// readiness after its start() calls. Through SceneManager and the World handle; the surface is a stand-in for the
// renderer's (`RenderSurface`), since headless Worlds draw nothing.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoadPhase, LoadProgress } from "../core/loadProgress";
import { World, type WorldSurface } from "../core/World";
import { Assets, Engine, SceneManager } from "../index";
import type { ReadinessReport } from "../render/RenderSurface";
import { meshesIfLoaded } from "../scene/models";

const obj = `data:text/plain;base64,${Buffer.from("o Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n").toString("base64")}`;
const renderer = (mesh: string) => ({ type: "engine.MeshRenderer", data: { mesh } });

let engine: Engine;
beforeEach(async () => {
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "models/tri.obj": obj,
      "scenes/model.scene.json": { format: "myco.scene@1", nodes: [{ id: "a", name: "A", components: [renderer("asset:models/tri.obj")] }] },
      "scenes/cube.scene.json": { format: "myco.scene@1", nodes: [{ id: "a", name: "A", components: [renderer("builtin:cube")] }] },
    }),
  );
  engine = await Engine.create({ headless: true });
});
afterEach(() => {
  engine.dispose();
  Assets.clearSources();
});

/** A deferred promise. */
function later(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** A surface that warms in two steps and is ready when the test says. */
function standInSurface() {
  const s = {
    warmed: [] as unknown[],
    readinessReport: null as ReadinessReport | null,
    loadReady: later(),
    activations: 0,
    activationReady: later(),
    surface: {
      sync() {},
      render() {},
      release() {},
      releaseWorld() {},
      dispose() {},
      preloadTextures: async () => {},
      warmUp: async (set: unknown, onProgress?: (done: number, total: number) => void) => {
        s.warmed.push(set);
        onProgress?.(0, 2);
        await Promise.resolve();
        onProgress?.(1, 2);
        await Promise.resolve();
        onProgress?.(2, 2);
      },
      loadReadiness: (_world: World, report: ReadinessReport) => {
        s.readinessReport = report;
        report("shaders", 0, 0);
        report("lighting", 0, 2);
        return s.loadReady.promise;
      },
      activationReadiness: () => {
        s.activations++;
        return s.activationReady.promise;
      },
    } as unknown as WorldSurface,
  };
  return s;
}

const order: readonly LoadPhase[] = ["assets", "shaders", "lighting", "frame"];
/** The details are in phase order and their progress never falls, ending at 1 in the frame phase. */
function expectInOrder(details: LoadProgress[]): void {
  for (let i = 1; i < details.length; i++) {
    expect(order.indexOf(details[i].phase)).toBeGreaterThanOrEqual(order.indexOf(details[i - 1].phase));
    expect(details[i].progress).toBeGreaterThanOrEqual(details[i - 1].progress);
  }
  expect(details.at(-1)).toMatchObject({ phase: "frame", progress: 1 });
}

describe("scene load progress (ADR 0616 §1)", () => {
  it("counts models as assets, and a World without a renderer is ready at the swap", async () => {
    const details: LoadProgress[] = [];
    const fractions: number[] = [];
    await SceneManager.load("scenes/model.scene.json", { onProgress: (p, d) => (fractions.push(p), details.push(d)) });
    await SceneManager.whenReady();
    expect(details[0]).toMatchObject({ phase: "assets", done: 0, total: 1 }); // the model is a unit
    expect(details).toContainEqual(expect.objectContaining({ phase: "assets", done: 1, total: 1 }));
    expectInOrder(details);
    expect(fractions).toEqual(details.map((d) => d.progress)); // one-argument callbacks get the same fraction
  });

  it("reports the warm-up as the shaders phase, then the surface's readiness phases, and is ready only when the surface says", async () => {
    const world = World.require();
    const stand = standInSurface();
    world.render = stand.surface;
    const handle = engine.findWorld(world.name)!;
    const details: LoadProgress[] = [];
    await SceneManager.load("scenes/cube.scene.json", { onProgress: (_p, d) => details.push(d) });
    expect(stand.warmed).toHaveLength(1);
    expect(details.filter((d) => d.phase === "shaders").map((d) => `${d.done}/${d.total}`)).toEqual(["0/2", "1/2", "2/2", "0/0"]);
    let ready = false;
    void SceneManager.whenReady().then(() => (ready = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(ready).toBe(false); // the lighting phase is still going
    expect(handle.ready).toBe(false);
    expect(handle.loadProgress).toMatchObject({ phase: "lighting", done: 0, total: 2 });
    stand.readinessReport!("lighting", 2, 2);
    stand.readinessReport!("frame", 0, 1);
    stand.readinessReport!("assets", 5, 5); // a phase already over: ignored
    stand.loadReady.resolve();
    await SceneManager.whenReady();
    expect(handle.ready).toBe(true);
    expect(details.some((d) => d.phase === "assets" && d.done === 5)).toBe(false);
    expect(details.map((d) => d.phase).filter((p, i, all) => p !== all[i - 1])).toEqual(["assets", "shaders", "lighting", "frame"]);
    expectInOrder(details);
  });

  it("loads the models of the warm set's skinned meshes before the warm-up draws them (ADR 0816 §4)", async () => {
    // A skinned mesh the scene file doesn't name (a script made it; play recorded it in the scene's warm file).
    Assets.addSource(
      Assets.fromObject({
        "models/body.obj": obj,
        "scenes/cube.warm.json": { format: "myco.warm@1", meshes: [], effects: [], worldUI: false, skinned: [{ mesh: "asset:models/body.obj", material: "", castShadows: true, receiveShadows: true }] },
      }),
    );
    const world = World.require();
    const stand = standInSurface();
    const loadedAtWarmUp: boolean[] = [];
    const warmUp = stand.surface.warmUp!.bind(stand.surface);
    stand.surface.warmUp = (set, onProgress) => {
      loadedAtWarmUp.push(meshesIfLoaded("asset:models/body.obj") !== null);
      return warmUp(set, onProgress);
    };
    world.render = stand.surface;
    const details: LoadProgress[] = [];
    await SceneManager.load("scenes/cube.scene.json", { onProgress: (_p, d) => details.push(d) });
    expect(stand.warmed).toEqual([expect.objectContaining({ skinned: [expect.objectContaining({ mesh: "asset:models/body.obj" })] })]);
    expect(loadedAtWarmUp).toEqual([true]);
    expect(details).toContainEqual(expect.objectContaining({ phase: "assets", done: 1, total: 1 })); // the model is a unit of the assets phase
    stand.loadReady.resolve();
    await SceneManager.whenReady();
  });

  it("an additive load beside a replacing one doesn't take over the World's progress: it never goes back or ends early", async () => {
    const world = World.require();
    const stand = standInSurface();
    world.render = stand.surface;
    const handle = engine.findWorld(world.name)!;
    await SceneManager.load("scenes/cube.scene.json");
    const replacing = stand.readinessReport!;
    expect(handle.loadProgress).toMatchObject({ phase: "lighting", done: 0, total: 2 });
    const before = handle.loadProgress!.progress;
    const additive = SceneManager.load("scenes/model.scene.json", { additive: true });
    expect(handle.loadProgress).toMatchObject({ phase: "lighting" }); // still the replacing load's, not reset
    await additive;
    expect(handle.loadProgress!.progress).toBeGreaterThanOrEqual(before);
    replacing("lighting", 1, 2);
    expect(handle.loadProgress).toMatchObject({ phase: "lighting", done: 1, total: 2 }); // the replacing load's reports still count
    stand.loadReady.resolve();
    await SceneManager.whenReady();
    expect(handle.loadProgress).toBeNull();
  });

  it("weighs the phases 0.35, 0.45, 0.15 and 0.05", async () => {
    const world = World.require();
    const stand = standInSurface();
    world.render = stand.surface;
    const details: LoadProgress[] = [];
    await SceneManager.load("scenes/cube.scene.json", { onProgress: (_p, d) => details.push(d) });
    const at = (phase: LoadPhase, done: number) => details.find((d) => d.phase === phase && d.done === done)!.progress;
    expect(at("shaders", 1)).toBeCloseTo(0.35 + 0.45 / 2);
    expect(at("lighting", 0)).toBeCloseTo(0.8);
    stand.readinessReport!("lighting", 1, 2);
    expect(details.at(-1)!.progress).toBeCloseTo(0.8 + 0.15 / 2);
    stand.readinessReport!("frame", 0, 1);
    expect(details.at(-1)!.progress).toBeCloseTo(0.95);
    stand.loadReady.resolve();
    await SceneManager.whenReady();
  });

  it("waits for the surface's readiness after activation's start() calls before the World plays", async () => {
    const world = World.require();
    const stand = standInSurface();
    world.render = stand.surface;
    const handle = engine.findWorld(world.name)!;
    await handle.load("scenes/cube.scene.json", { hold: true });
    stand.loadReady.resolve();
    await handle.whenReady();
    expect(handle.state).toBe("held");
    let playing = false;
    void handle.activate().then(() => (playing = true));
    for (let i = 0; i < 3; i++) engine.step(1 / 60);
    await new Promise((r) => setTimeout(r, 0));
    expect(stand.activations).toBe(1);
    expect(playing).toBe(false);
    expect(handle.state).toBe("activating");
    stand.activationReady.resolve();
    await new Promise((r) => setTimeout(r, 0));
    engine.step(1 / 60);
    await new Promise((r) => setTimeout(r, 0));
    expect(playing).toBe(true);
    expect(handle.state).toBe("playing");
  });
});
