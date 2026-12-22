// ADR 0240: pipeline readiness holds ADR 0080's warm-up rules (warm, re-warm on a tier change or new
// probe captures, the variant report) and ADR 0120's held first frames behind the calls the renderer
// makes around each frame. Driven through its own interface on Babylon's NullEngine, as the renderer
// makes it. NullEngine has no WebGPU pipeline cache, so the async-pipeline hold (`FirstFrames`, tested in
// asyncPipelines.test.ts) is the WebGL2 path here: nothing is held. The WebGPU hold runs in e2e.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, Graphics, SceneManager } from "../index";
import { AsyncPipelines } from "../render/babylon/asyncPipelines";
import { PipelineReadiness } from "../render/babylon/pipelineReadiness";
import { WARM_PREFIX, type DescribedDraw, type WarmMaterials } from "../render/babylon/warmUp";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { WarmMesh } from "../scene/warmUp";

const CUBE: WarmMesh = { mesh: "builtin:cube", material: "", castShadows: false, receiveShadows: true, blended: false };

describe("pipeline readiness (ADR 0080, 0120, 0240)", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  let readiness: PipelineReadiness;
  const createEffect = () => babylon.createEffect;
  let original: NullEngine["createEffect"];
  /** What the variant report is told a drawn mesh is; null (not content) unless a test says. */
  let describeDraw: (name: string) => DescribedDraw | null = () => null;
  const warmMeshes = () => scene.meshes.filter((m) => m.name.startsWith(WARM_PREFIX));

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    Graphics.quality = "Low";
    babylon = new NullEngine();
    original = babylon.createEffect;
    scene = new Scene(babylon);
    camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    const fallback = new PBRMaterial("fallback", scene);
    const materials: WarmMaterials = {
      material: () => null,
      slotMaterials: () => () => fallback,
      isGraph: () => false,
      fogless: () => false,
      loading: () => false,
      instancing: () => "off",
      warmVariants: () => [],
    };
    readiness = new PipelineReadiness(babylon, scene, { materials, probeVariants: () => [], describe: (m) => describeDraw(m.name) });
  });
  afterEach(() => {
    describeDraw = () => null;
    vi.restoreAllMocks();
    readiness.dispose();
    Graphics.quality = Graphics.defaultQuality;
    scene.dispose();
    babylon.dispose();
  });

  /** Frames as the renderer draws them, until the warm meshes are gone (at most `max`). */
  async function drawUntilWarmed(max = 300): Promise<number> {
    // Until nothing is left to draw: the meshes as the scene draws them, then their variants (ADR 0698 §4).
    let frames = 0;
    for (;;) {
      readiness.beforeFrame(camera, []);
      if ((frames > 0 && !warmMeshes().length) || frames >= max) return frames;
      expect(readiness.drawFrame(true, () => (scene.render(), true), () => true)).toBe(false); // WebGL2: never held
      readiness.afterFrame();
      frames++;
      await new Promise((r) => setTimeout(r, 2)); // Babylon finishes a compile on a timer
    }
  }

  it("resolves a warm-up at once before frames are drawn, and draws it over the first frames", async () => {
    let resolved = false;
    void readiness.warm([CUBE]).then(() => (resolved = true));
    await Promise.resolve();
    expect(resolved).toBe(true); // a World's first scene loads before the engine starts drawing
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1); // still drawn, hidden, over the first frames
    expect(await drawUntilWarmed()).toBeLessThan(100);
    expect(warmMeshes()).toHaveLength(0);
  });

  it("waits for a warm-up's draws while frames are being drawn, items given later included", async () => {
    await drawUntilWarmed(1); // a frame was drawn
    let resolved = false;
    let give!: (items: WarmMesh[]) => void;
    const later = new Promise<WarmMesh[]>((r) => (give = r));
    const done = readiness.warm([], [later]).then(() => (resolved = true));
    give([CUBE]); // a lazy feature's items, once it loaded
    await later;
    await new Promise((r) => setTimeout(r, 0)); // queued once every feature has loaded
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1);
    expect(resolved).toBe(false);
    await drawUntilWarmed();
    await done;
    expect(resolved).toBe(true);
  });

  it("warms everything again when the tier changes what draws need (which settings do: pipelineTierKey, warmUpVariants.test.ts)", async () => {
    void readiness.warm([CUBE]);
    await drawUntilWarmed();
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0); // same tier: nothing again
    Graphics.quality = "High"; // shadows, passes and probes change
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1); // drawn again in the new passes
    await drawUntilWarmed();
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0); // once per change
  });

  it("warms everything again when the passes that draw meshes change, once, and not for the first ones (ADR 0816 §6)", async () => {
    readiness.meshPasses("geometry(depth) render"); // the first frame's: nothing was drawn under others
    void readiness.warm([CUBE]);
    await drawUntilWarmed();
    readiness.meshPasses("geometry(depth) render");
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0);
    readiness.meshPasses("geometry(depth,normals) dbuffer render"); // the scene's first decal: the geometry pass gains a target
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1);
    await drawUntilWarmed();
    readiness.meshPasses("geometry(depth,normals) dbuffer render");
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0);
    // A tier change warms everything again by itself: its passes aren't a second reason.
    Graphics.quality = "High";
    readiness.beforeFrame(camera, []);
    await drawUntilWarmed();
    readiness.meshPasses("geometry(depth,normals,velocity) render");
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0);
  });

  it("holds a warm-up's draws until its lazy features have loaded, and stays busy meanwhile: the passes are settled before the first draw (ADR 0817)", async () => {
    await drawUntilWarmed(1); // a frame was drawn
    let give!: (items: WarmMesh[] | null) => void;
    const later = new Promise<WarmMesh[] | null>((r) => (give = r));
    void readiness.warm([CUBE], [later]);
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0); // nothing drawn under passes a feature may still change
    let ready = false;
    void readiness.ready({ what: "the load", deadlineAt: Date.now() + 60_000, lighting: false }).then(() => (ready = true));
    readiness.drawFrame(true, () => (scene.render(), true), () => true);
    readiness.afterFrame();
    await new Promise((r) => setTimeout(r, 5));
    expect(ready).toBe(false); // the shaders phase isn't over before its draws were queued
    give(null); // the feature loaded with nothing to warm
    await later;
    await new Promise((r) => setTimeout(r, 0));
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1);
    await drawUntilWarmed();
    for (let i = 0; i < 20 && !ready; i++) {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(ready).toBe(true);
  });

  it("builds features' items before meshes: what can change the passes is in the first batch (ADR 0817)", async () => {
    await drawUntilWarmed(1);
    const built: string[] = [];
    const custom = { key: "feature-item", build: () => (built.push("feature"), { meshes: [], ready: () => true, dispose: () => {} }) };
    const many = Array.from({ length: 40 }, (_, i): WarmMesh => ({ ...CUBE, material: `m${i}.material.json` }));
    void readiness.warm([...many, custom]);
    readiness.beforeFrame(camera, []);
    expect(built).toEqual(["feature"]); // in the first batch, though queued after more meshes than a batch takes
  });

  it("doesn't draw a batch twice when the passes change before it first drew (ADR 0817)", async () => {
    let builds = 0;
    const item = { key: "item", build: () => (builds++, { meshes: [], ready: () => true, dispose: () => {} }) };
    const frame = () => {
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
    };
    readiness.meshPasses("geometry(depth) render");
    void readiness.warm([item]);
    readiness.beforeFrame(camera, []); // the batch is placed; this frame rebuilds the graph instead of drawing it
    readiness.meshPasses("geometry(depth,normals) dbuffer render");
    for (let i = 0; i < 6; i++) {
      readiness.beforeFrame(camera, []);
      frame();
    }
    expect(builds).toBe(1); // drawn once, under the new passes
    readiness.meshPasses("geometry(depth) render"); // after it drew: again
    for (let i = 0; i < 6; i++) {
      readiness.beforeFrame(camera, []);
      frame();
    }
    expect(builds).toBe(2);
  });

  it("doesn't run the graph before the first drawn frame while a feature the World needs is loading (ADR 0818)", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let drew = 0;
    let loading = true;
    const frame = () => {
      readiness.beforeFrame(camera, []);
      const held = readiness.drawFrame(true, () => (drew++, scene.render(), true), () => true, () => loading);
      if (drew) readiness.afterFrame();
      return held;
    };
    expect(frame()).toBe(true); // covered: nothing is drawn under passes the feature may change
    expect(drew).toBe(0);
    loading = false;
    expect(frame()).toBe(false);
    expect(drew).toBe(1);
    loading = true; // a feature first needed mid-play: there's a picture on screen to keep
    expect(frame()).toBe(false);
    expect(drew).toBe(2);
  });

  it("stops waiting for a feature that doesn't load: the frame is drawn after 3 s (ADR 0818)", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let drew = 0;
    const frame = () => readiness.drawFrame(true, () => (drew++, true), () => true, () => true);
    frame();
    now += 2900;
    frame();
    expect(drew).toBe(0);
    now += 200;
    frame();
    expect(drew).toBe(1);
  });

  it("keeps the variant report quiet while a warm-up waits for its features: their draws aren't misses (ADR 0818)", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    describeDraw = (name) => ({ what: `"${name}"` });
    const frame = () => {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
    };
    const variant = (name: string, change: (m: PBRMaterial) => void) => {
      const box = CreateBox(name, {}, scene);
      const m = new PBRMaterial(`material:${name}`, scene);
      change(m);
      box.material = m;
    };
    readiness.setVariantReport(true);
    frame();
    now = 5000; // past the report's own first moment
    let give!: (items: null) => void;
    const later = new Promise<null>((r) => (give = r));
    void readiness.warm([], [later]); // held: a lazy feature is loading
    variant("early", (m) => (m.unlit = true));
    frame();
    now = 10_000;
    frame();
    expect(warn).not.toHaveBeenCalled();
    give(null);
    await later;
    await new Promise((r) => setTimeout(r, 0));
    now = 20_000;
    frame();
    now = 30_000;
    variant("late", (m) => (m.disableLighting = true));
    frame();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('"late"');
  });

  it("counts what the scene draws late during play while the warm-up still draws, and says it in one line after (ADR 0820)", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    describeDraw = (name) => ({ what: `"${name}"` });
    const frame = () => {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
    };
    readiness.setVariantReport(true);
    frame();
    now = 5000;
    void readiness.warm([CUBE]); // content added in play: no load is getting ready
    await new Promise((r) => setTimeout(r, 0));
    const box = CreateBox("early", {}, scene);
    const m = new PBRMaterial("material:early", scene);
    m.unlit = true;
    box.material = m;
    frame();
    expect(info).not.toHaveBeenCalled();
    for (let i = 0; i < 60; i++) {
      now += 1000;
      frame();
    }
    expect(warn).not.toHaveBeenCalled();
    const said = info.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("hadn't reached"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/drew 1 shader variant\(s\) the warm-up hadn't reached yet during play \(the first: "early"/);
  });

  it("says which passes changed when the mesh passes change during play, not during a load (ADR 0820)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frame = () => {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => (scene.render(), true), () => true);
      readiness.afterFrame();
    };
    readiness.meshPasses("geometry(depth) render");
    frame();
    readiness.meshPasses("geometry(depth,normals) dbuffer render");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/mesh passes changed after its first frames.*was: geometry\(depth\) render; now: geometry\(depth,normals\) dbuffer render/);
    // The same change again says nothing more.
    readiness.meshPasses("geometry(depth) render");
    readiness.meshPasses("geometry(depth,normals) dbuffer render");
    expect(warn).toHaveBeenCalledTimes(2);
    // Behind a loading screen a feature arriving changes the passes as a matter of course.
    void readiness.ready({ what: "test load", deadlineAt: Date.now() + 15_000, lighting: false });
    readiness.meshPasses("geometry(depth,normals,velocity) render");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("says what the shaders phase got done when the load's deadline ends it: where the time went", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const frame = () => {
        readiness.beforeFrame(camera, []);
        readiness.drawFrame(true, () => (scene.render(), true), () => true);
        readiness.afterFrame();
      };
      frame(); // frames are being drawn
      void readiness.warm([CUBE], [], () => {}); // a load's warm-up: the phase is measured from here
      frame();
      await readiness.ready({ what: "the load", deadlineAt: Date.now() - 1, lighting: true });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/still waiting on 1 warm-up draw\(s\) \(in [\d.]+ s so far: 1 frame\(s\) drawn, \d+ shader\(s\) made in \d+ ms \(0 from code kept by an earlier run\), 0 pipeline\(s\) compiled\)/);
    } finally {
      warn.mockRestore();
    }
  });

  it("warms again when more probes have captured, not for the same count", async () => {
    void readiness.warm([CUBE]);
    await drawUntilWarmed();
    readiness.probesCaptured(1);
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(1);
    await drawUntilWarmed();
    readiness.probesCaptured(1);
    readiness.beforeFrame(camera, []);
    expect(warmMeshes()).toHaveLength(0);
  });

  it("runs the frame graph's draw and covers nothing where pipelines can't compile asynchronously", () => {
    let drew = 0;
    expect(readiness.drawFrame(true, () => (drew++, true), () => false)).toBe(false); // content still loading: not held on WebGL2
    expect(readiness.drawFrame(false, () => (drew++, false), () => true)).toBe(false);
    expect(drew).toBe(2);
  });

  it("hooks the engine's effect creation (the warm-up's batch sizing, the variant report) and unhooks it when disposed", () => {
    expect(createEffect()).not.toBe(original); // the effect clock
    const clocked = createEffect();
    readiness.setVariantReport(true);
    expect(createEffect()).not.toBe(clocked); // the report watches compiles too
    readiness.setVariantReport(false);
    expect(createEffect()).toBe(clocked);
    readiness.setVariantReport(true);
    readiness.dispose(); // with the report still on
    expect(createEffect()).toBe(original);
    readiness.setVariantReport(true); // a disposed readiness hooks nothing again
    expect(createEffect()).toBe(original);
  });
});

describe("draws waiting for their pipelines on WebGPU (ADR 0697 §5, ADR 0698 §5)", () => {
  // No WebGPU in Node: a NullEngine given stand-ins for the members of Babylon's WebGPU pipeline cache and engine the
  // async-pipeline hook reads (as asyncPipelines.test.ts does). A draw asks the cache for the current state's pipeline.
  it("compiles a frame's missing pipelines asynchronously, skipping those draws until made, but not a capture's or a draw outside a frame", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    Graphics.quality = "Low";
    const babylon = new NullEngine();
    const stored = new Map<string, object>();
    let state = "low";
    const compiles: ((p: object) => void)[] = [];
    const blocking: string[] = [];
    const drew: string[] = [];
    const cache = {
      disabled: false,
      _parameter: { token: null as unknown, pipeline: null as object | null },
      _lookupRenderPipeline() {
        this._parameter.token = state;
        return stored.get(state) ?? null;
      },
      _buildRenderPipelineDescriptor: () => ({ state }),
      _setRenderPipeline(param: { token: unknown; pipeline: object | null }) {
        stored.set(param.token as string, param.pipeline!);
      },
      getRenderPipeline() {
        const cached = stored.get(state);
        if (cached) return cached;
        blocking.push(state); // made as Babylon makes it: the frame waits for the GPU process
        const p = { state };
        stored.set(state, p);
        return p;
      },
      constructor: { _GetTopology: () => "triangle-list" },
    };
    Object.defineProperty(babylon, "isWebGPU", { value: true });
    Object.assign(babylon, {
      _cacheRenderPipeline: cache,
      _device: { createRenderPipelineAsync: () => new Promise<object>((r) => compiles.push(r)) },
      _draw: () => {
        (cache.getRenderPipeline as (...args: unknown[]) => object)(0, {}, 1, 0);
        drew.push(state);
      },
    });
    const scene = new Scene(babylon);
    const camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    scene.activeCamera = camera;
    const fallback = new PBRMaterial("fallback", scene);
    const materials: WarmMaterials = { material: () => null, slotMaterials: () => () => fallback, isGraph: () => false, fogless: () => false, loading: () => false, instancing: () => "off", warmVariants: () => [] };
    const readiness = new PipelineReadiness(babylon, scene, { materials, probeVariants: () => [], describe: () => null });
    const frame = () => {
      readiness.beforeFrame(camera, []);
      readiness.drawFrame(true, () => ((babylon as unknown as { _draw(): void })._draw(), true), () => true);
      readiness.afterFrame();
    };
    const settle = async () => {
      for (const done of compiles.splice(0)) done({ compiled: true });
      await new Promise((r) => setTimeout(r, 0));
    };
    try {
      // The World's first frames compile asynchronously too, held until one draws complete (ADR 0120): past them.
      for (let i = 0; i < 10 && !drew.length; i++) {
        frame();
        await settle();
      }
      frame();
      blocking.length = 0;
      // A mesh drawn for the first time: skipped while its pipeline compiles, then drawn; the frame never waits.
      state = "low, a new mesh";
      drew.length = 0;
      frame();
      expect(drew).toEqual([]);
      await settle();
      frame();
      expect(drew).toEqual(["low, a new mesh"]);
      // A tier change's new pipelines alike (ADR 0697 §5).
      Graphics.quality = "High";
      state = "high";
      drew.length = 0;
      frame();
      frame();
      expect(drew).toEqual([]);
      await settle();
      frame();
      expect(drew).toEqual(["high"]);
      expect(blocking).toEqual([]);
      // A capture in the frame that must be complete makes its pipelines before drawing.
      state = "high, a capture";
      readiness.drawFrame(true, () => (AsyncPipelines.blocking(babylon, () => (babylon as unknown as { _draw(): void })._draw()), true), () => true);
      expect(blocking).toEqual(["high, a capture"]);
      expect(drew.at(-1)).toBe("high, a capture");
      // A draw made once outside a frame (an environment's lookup texture) is never skipped: nothing would draw it again.
      state = "high, once";
      (babylon as unknown as { _draw(): void })._draw();
      expect(blocking).toEqual(["high, a capture", "high, once"]);
      expect(drew.at(-1)).toBe("high, once");
    } finally {
      readiness.dispose();
      Graphics.quality = Graphics.defaultQuality;
      scene.dispose();
      babylon.dispose();
    }
  });
});
