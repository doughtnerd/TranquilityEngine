// CPU pass 3: a steady frame of the shadow maps' per-frame update allocates nothing in `shadowPasses.ts` (before: a
// closure per frame from `forEach`, the cascade caches' settings text, the caster lists' size and view closures and a view
// object, the changed-places list). Measured with V8's sampling heap profiler on Babylon's NullEngine: a cascaded
// directional light followed by the camera (one view), a plain directional light that culls by caster size, and a point light.
// CPU pass 4: the cascaded light's normal bias, handed to `biasCascadesByTexel` as a number, was boxed (16 bytes a frame)
// whenever V8 didn't inline that call, which varies run to run; `node --max-inlined-bytecode-size=76` forces it.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../../index";
import { allocationsIn } from "../../tests/allocationProfile";
import { framesUntil, halfFloatCubeMaps, inEveryFace, mapDraws } from "../../tests/splitShadowMaps";
import { CoreHost } from "../core/CoreHost";
import { coreCascadeSeamsOf, coreFeedsOf, offerCascadeFeed } from "./coreFeeds";
import { MeshBatches } from "./meshBatches";
import { addShadowTask, prepareCascades, updateShadowTasks, type ShadowRequest } from "./shadowPasses";
import type { FrameGraphCascadedShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/csmShadowGeneratorTask.js";
import { markWarmDraw } from "./warmDraws";

describe("the shadow maps' per-frame update (CPU pass 3, zero allocation)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    // Babylon's cascades on the null engine, as `cascadeCache.test.ts` makes them (the cache itself stays off there).
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    // The null engine has no depth textures (a WebGL call).
    Object.assign(engine, { createDepthStencilTexture: () => ({ dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => engine.dispose());

  const request = (light: ShadowRequest["light"], cascaded: boolean, casterThreshold: number): ShadowRequest => ({
    light, drawn: true, cascaded, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
    bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold,
  });

  it("allocates nothing in shadowPasses.ts on a steady frame, and keeps each map's caster list", async () => {
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const meshes = Array.from({ length: 8 }, (_, i) => {
      const m = CreateBox(`b${i}`, { size: 1 }, scene);
      m.position.x = i * 2;
      return m;
    });
    const casters = { meshes, particleSystems: [] } as unknown as FrameGraphObjectList;
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const moon = new DirectionalLight("moon", new Vector3(1, -2, 1), scene);
    const lamp = new PointLight("lamp", new Vector3(0, 3, 0), scene);
    const shadows = [request(sun, true, 0), request(moon, false, 0.01), request(lamp, false, 0)];
    const graph = new FrameGraph(scene);
    const tasks = shadows.map((s, i) => addShadowTask(graph, s, i, camera, casters));
    const expander = () => null;
    const frame = (): void => updateShadowTasks(tasks, shadows, expander, false, true);
    // The first frames make the lists and caches, and bring the code to its steady (optimised) state. A helper called once
    // a frame that V8 stops inlining into `updateShadowTasks` runs unoptimised (Sparkplug) until its own calls tier it up,
    // a few thousand frames later (seen as late as frame 8300), and unoptimised code boxes every fractional number it
    // reads: 5000 frames measured `sizeFor` mid-tier-up in about one run in ten (CPU pass 4).
    for (let i = 0; i < 20000; i++) frame();
    const lists = tasks.map((t) => t.shadowGenerator?.getShadowMap()?.getCustomRenderList);
    expect(lists[0]).toBeTypeOf("function");
    expect(lists[1]).toBeTypeOf("function");

    // Measured twice when the first shows something: V8 optimising the code mid-run allocates once (a busy machine
    // optimises later), while code that allocates every frame shows both times.
    const measure = () =>
      allocationsIn(/render\/babylon\/(shadowPasses|cascadeBias)\.ts/, () => {
        for (let i = 0; i < 400; i++) frame();
      });
    let found = await measure();
    if (found.length) found = await measure();
    expect(found).toEqual([]);
    expect(tasks.map((t) => t.shadowGenerator?.getShadowMap()?.getCustomRenderList)).toEqual(lists);
  });
});

// ADR 0816 §3: a warm-up draw is drawn by every pass that could draw its renderer; no visibility rule applies to it.
describe("the shadow maps while the warm-up draws (ADR 0699 §3, 0816 §3)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    Object.assign(engine, { createDepthStencilTexture: () => ({ dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => engine.dispose());

  it("list a warm-up draw in every light's map, on or off: too small for the sun's (ADR 0710), out of a point or spot light's reach", () => {
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    // As the warmer places its meshes: scaled to nothing, just in front of the camera. A scene's caster as small beside it.
    const tiny = (name: string) => {
      const m = CreateBox(name, { size: 1e-5 }, scene);
      m.position.set(0, 5, -9.6);
      m.computeWorldMatrix(true);
      return m;
    };
    const warm = tiny("warm"), speck = tiny("speck");
    markWarmDraw(warm);
    const meshes = [speck, warm];
    const casters = { meshes, particleSystems: [] } as unknown as FrameGraphObjectList;
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const moon = new DirectionalLight("moon", new Vector3(1, -2, 1), scene);
    const lamp = new PointLight("lamp", new Vector3(900, 3, 0), scene);
    lamp.range = 5;
    const beam = new SpotLight("beam", new Vector3(0, 3, 900), new Vector3(0, -1, 0), 0.5, 2, scene);
    beam.range = 5;
    const request = (light: ShadowRequest["light"], cascaded: boolean, drawn: boolean): ShadowRequest => ({
      light, drawn, cascaded, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
      bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold: 0.01,
    });
    const shadows = [request(sun, true, true), request(moon, false, true), request(lamp, false, true), request(beam, false, false)];
    const graph = new FrameGraph(scene);
    const tasks = shadows.map((s, i) => addShadowTask(graph, s, i, camera, casters));
    updateShadowTasks(tasks, shadows, () => null, true, true);
    const listed = (task: number, layer: number) =>
      tasks[task]!.shadowGenerator!.getShadowMap()!.getCustomRenderList!(layer, meshes, meshes.length)!.map((m) => m.name);
    expect(tasks.map((t) => t.disabled)).toEqual([false, false, false, false]);
    for (const layer of [0, 1]) expect(listed(0, layer)).toEqual(["warm"]); // each cascade
    expect(listed(1, 0)).toEqual(["warm"]); // the plain directional map
    for (let face = 0; face < 6; face++) expect(listed(2, face)).toEqual(["warm"]);
    expect(listed(3, 0)).toEqual(["warm"]); // a Light that's off
  });

  // ADR 0711 §2: a point light's map that keeps its static casters draws a mover with another pipeline (blended by the
  // minimum), which no caster needs until one first moves within reach of the light.
  it("draw a warm-up draw as a mover too in every face of a point light's map, the light on or off", async () => {
    halfFloatCubeMaps(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const warm = CreateBox("warm", { size: 1e-5 }, scene);
    warm.position.set(0, 5, -9.6);
    warm.material = new StandardMaterial("solid", scene);
    warm.computeWorldMatrix(true);
    markWarmDraw(warm);
    const casters = { meshes: [warm], particleSystems: [] } as unknown as FrameGraphObjectList;
    const lamp = new PointLight("lamp", new Vector3(900, 3, 0), scene);
    lamp.range = 5;
    const dark = new PointLight("dark", new Vector3(0, 3, 900), scene);
    dark.range = 5;
    const request = (light: ShadowRequest["light"], drawn: boolean): ShadowRequest => ({
      light, drawn, cascaded: false, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
      bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold: 0,
    });
    const shadows = [request(lamp, true), request(dark, false)];
    const graph = new FrameGraph(scene);
    const tasks = shadows.map((s, i) => addShadowTask(graph, s, i, camera, casters));
    const renders = tasks.map((t) => mapDraws(engine, t.shadowGenerator as ShadowGenerator));
    // A frame as the graph runs it: the tasks decided, then each map whose task is on drawn.
    let drawn: string[][] = [];
    const frame = (warming: boolean): void => {
      scene.incrementRenderId();
      updateShadowTasks(tasks, shadows, () => null, warming, true);
      drawn = tasks.map((t, i) => (t.disabled ? [] : renders[i]!()));
    };
    const both = [...inEveryFace("warm"), ...inEveryFace("warm", " min")];
    // While the load's warm-up draws (ADR 0699 §3): the map of the Light that's off too.
    await framesUntil(() => frame(true), () => (drawn[0]?.length ?? 0) > 0);
    expect(drawn).toEqual([both, both]);
    // A background batch's draw (ADR 0698 §4): over the map the lit light keeps.
    frame(false);
    expect(drawn[0]).toEqual(both);
  });
});

// Task P7f: with `Graphics.renderCore.cascades` on, the core's frame reads the cascaded map's frame ahead
// (`prepareCascades`), the batches' news with it, and the maps' own update reads that news again late in the frame.
// The late read counted a second frame, so every point and spot light's map took each frame as one it missed and drew
// every face again (Night City Low: about 120 draws a frame).
describe("a point or spot light's map in a frame the render core's cascades read ahead (task P7f)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    const texture = { format: "depth32float", usage: 0x01, sampleCount: 1, createView: () => ({}), destroy: () => {} };
    Object.assign(engine, { createDepthStencilTexture: () => ({ _hardwareTexture: { underlyingResource: texture }, dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => engine.dispose());

  it("is not drawn again on a frame where nothing in its reach changed", async () => {
    halfFloatCubeMaps(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const box = CreateBox("box", { size: 1 }, scene);
    box.material = new StandardMaterial("solid", scene);
    box.computeWorldMatrix(true);
    const casters = { meshes: [box], particleSystems: [] } as unknown as FrameGraphObjectList;
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const lamp = new PointLight("lamp", new Vector3(0, 3, 0), scene);
    lamp.range = 10;
    const request = (light: ShadowRequest["light"], cascaded: boolean): ShadowRequest => ({
      light, drawn: true, cascaded, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
      bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold: 0,
    });
    const shadows = [request(sun, true), request(lamp, false)];
    const graph = new FrameGraph(scene);
    const tasks = shadows.map((s, i) => addShadowTask(graph, s, i, camera, casters));
    const lampDraws = mapDraws(engine, tasks[1]!.shadowGenerator as ShadowGenerator);
    // The parts of a WebGPU engine the cascade cache asks for, so the sun's map keeps its cascades (ADR 0741).
    const pass = { setPipeline: () => {}, setBindGroup: () => {}, draw: () => {}, end: () => {} };
    Object.defineProperty(engine, "isWebGPU", { get: () => true });
    Object.assign(engine, {
      _device: {
        createShaderModule: () => ({}),
        createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
        createTexture: () => ({ format: "depth32float", createView: () => ({}), destroy: () => {} }),
        createBuffer: () => ({ destroy: () => {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      },
      _renderEncoder: { copyTextureToTexture: () => {}, beginRenderPass: () => pass },
      _endCurrentRenderPass: () => {},
    });
    const batches = new MeshBatches(scene);
    const expander = () => batches;
    /**
     * A frame as the renderer runs it, with the core's cascades (`ahead`: the map's frame read ahead, then the maps' own
     * update) or without: whether the lamp's map is drawn (its task on), and drawn if so.
     */
    const frame = (ahead: boolean): boolean => {
      engine.endFrame();
      scene.incrementRenderId();
      if (ahead) expect(prepareCascades(tasks[0] as FrameGraphCascadedShadowGeneratorTask, shadows[0]!, expander, false, true)).not.toBeNull();
      updateShadowTasks(tasks, shadows, expander, false, true);
      if (!tasks[1]!.disabled) lampDraws();
      return !tasks[1]!.disabled;
    };
    expect(frame(false)).toBe(true); // its first frame: every face
    // Nothing in its reach changes: not drawn again, read ahead or not.
    for (let f = 0; f < 3; f++) expect(frame(false)).toBe(false);
    for (let f = 0; f < 5; f++) expect(frame(true)).toBe(false);
    // A frame its map is not asked (its light off) is one it missed: then it draws every face again.
    shadows[1]!.drawn = false;
    frame(true);
    shadows[1]!.drawn = true;
    expect(frame(true)).toBe(true);
    expect(frame(true)).toBe(false);
    batches.dispose();
  });
});

// Task P7d: a seam's flush makes Babylon record the GPU culling it held (`gpuDraws.ts`); inside the seam task's debug
// group the pass timer (ADR 0825) named that work for the seam (`shadow0_core0 / mycoCull`, a shadow pass by name).
describe("the render core's cascade seams in the frame graph (task P7d)", () => {
  let engine: NullEngine, scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    (engine as unknown as { _features: { supportCSM: boolean } })._features.supportCSM = true;
    Object.assign(engine, { createDepthStencilTexture: () => ({ dispose: () => {}, incrementReferences: () => {} }) });
  });
  afterEach(() => {
    Graphics.renderCore.cascades = false;
    engine.dispose();
  });

  it("run in their place before Babylon opens the seam task's debug group, so each pass of theirs is named by its own label", async () => {
    Graphics.renderCore.cascades = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const batches = new MeshBatches(scene);
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: () => null });
    const host = await CoreHost.create(coreFeedsOf(scene));
    const seams = coreCascadeSeamsOf(scene)!;
    // The debug groups open when each seam runs (the pass timer names a pass by the outermost open group).
    let open = 0;
    Object.assign(engine, { _debugPushGroup: () => void open++, _debugPopGroup: () => void open-- });
    const ran: string[] = [];
    vi.spyOn(seams, "before").mockImplementation(() => (ran.push(`before, ${open} open`), false));
    vi.spyOn(seams, "after").mockImplementation(() => void ran.push(`after, ${open} open`));
    const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
    const sun = new DirectionalLight("sun", new Vector3(-1, -2, 1), scene);
    const casters = { meshes: [CreateBox("b", { size: 1 }, scene)], particleSystems: [] } as unknown as FrameGraphObjectList;
    const graph = new FrameGraph(scene);
    addShadowTask(graph, request(sun), 0, camera, casters, true);
    await graph.buildAsync(false); // seam 0 asks for the generator the shadow task makes as it records
    for (const name of ["shadow0_core0", "shadow0_core1"]) (graph.getTaskByName(name) as unknown as { _execute(): void })._execute();
    expect(ran).toEqual(["before, 0 open", "after, 0 open"]);
    host.dispose();
    drop();
    batches.dispose();
  });

  const request = (light: ShadowRequest["light"]): ShadowRequest => ({
    light, drawn: true, cascaded: true, mapSize: 256, numCascades: 2, shadowMaxZ: 100, filter: "pcf", kernel: "medium",
    bias: 0.001, normalBias: 0.02, lightSizeUV: 0, casterThreshold: 0,
  });
});
