// ADR 0075 stage 3: the finish pass, and the frame graph each camera's pass plan builds (ADR 0274) on the Babylon backend, without a GPU.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { describe, expect, it, vi } from "vitest";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphSSAO2RenderingPipelineTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssao2RenderingPipelineTask.js";
import type { FrameGraphCopyToTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/copyToTextureTask.js";
import type { FrameGraphMotionBlurTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/motionBlurTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphMycoUpscaleTask } from "../render/babylon/upscaler";
import { sceneJitter } from "../render/babylon/taaJitter";
import type { FrameGraphSSRRenderingPipelineTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask.js";
import type { FrameGraphSSGITask } from "../render/babylon/ssgiPasses";
import type { FrameGraphSubsurfaceTask } from "../render/babylon/subsurfacePasses";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { _ObserveArray } from "@babylonjs/core/Misc/arrayTools.js";
import { matrixChanged, refillIfChanged } from "../render/changeDetection";
import { FINISH_SAMPLERS, FINISH_SHADER, FINISH_UNIFORMS } from "../render/babylon/finishShader";
import { AO_SETTINGS, type PostEffects } from "../render/postEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { planCameraPasses } from "../render/passPlan";

describe("the finish pass (ADR 0075)", () => {
  it("is registered in WGSL and GLSL, each declaring every uniform", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${FINISH_SHADER}PixelShader`];
    const glsl = ShaderStore.ShadersStore[`${FINISH_SHADER}PixelShader`];
    expect(wgsl).toBeTruthy();
    expect(glsl).toBeTruthy();
    for (const u of FINISH_UNIFORMS) {
      expect(wgsl).toContain(`uniform ${u}: vec4f;`);
      expect(glsl).toContain(`uniform vec4 ${u};`);
    }
  });

  it("declares the colour lookup table's sampler in both languages (ADR 0111)", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${FINISH_SHADER}PixelShader`];
    const glsl = ShaderStore.ShadersStore[`${FINISH_SHADER}PixelShader`];
    for (const s of FINISH_SAMPLERS) {
      expect(wgsl).toContain(`var ${s}: texture_2d<f32>;`);
      expect(glsl).toContain(`uniform sampler2D ${s};`);
    }
  });

  it("runs ambient occlusion at half resolution on low and medium, full on high and ultra (ADR 0111)", () => {
    expect([AO_SETTINGS.low.ratio, AO_SETTINGS.medium.ratio, AO_SETTINGS.high.ratio, AO_SETTINGS.ultra.ratio]).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(AO_SETTINGS.ultra.samples).toBeGreaterThan(AO_SETTINGS.high.samples); // ultra used to fall back to 16
  });

  it("keeps its uniform list read-only (Babylon appends the vertex stage's 'scale' to the list it's given)", () => {
    expect(Object.isFrozen(FINISH_UNIFORMS)).toBe(true);
    expect(FINISH_UNIFORMS).not.toContain("scale");
  });
});

describe("the render pass's depth (ADR 0743)", () => {
  it("is the geometry pass's where it can be: not multisampled, in the overdraw view or without a geometry pass", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const graph = new FrameGraph(scene);
    try {
      const targets = (o: { geometry?: boolean; samples?: number; overdraw?: boolean; depth?: boolean }) =>
        addViewTargets(graph, { index: 0, size: { width: 4, height: 4 }, plan: planCameraPasses(null, o.geometry ?? true, null, false, null, 0, 0), samples: o.samples ?? 1, depth: o.depth ?? true, overdraw: o.overdraw ?? false });
      const own = (t: ReturnType<typeof targets>) => t.clear.depthTexture !== undefined;
      const shared = targets({});
      expect([shared.sharesDepth, own(shared)]).toEqual([true, false]);
      for (const o of [{ geometry: false }, { samples: 4 }, { overdraw: true }]) {
        const t = targets(o);
        expect([t.sharesDepth, own(t)]).toEqual([false, true]);
      }
      const none = targets({ depth: false }); // a render texture without depth draws in order
      expect([none.sharesDepth, own(none)]).toEqual([false, false]);
    } finally {
      graph.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("the geometry pass's depth (ADR 0075)", () => {
  // Without a depth buffer Babylon's geometry pass draws with no depth test, so ambient occlusion read
  // meshes behind nearer ones and drew their edges through them (seen on the Playground's crates).
  it("gets its own cleared depth buffer when a camera has ambient occlusion or depth of field", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // used by the object renderer's constructor; NullEngine lacks it
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const view = {
      camera,
      viewport: { x: 0, y: 0, width: 1, height: 1 },
      clear: new Color4(0, 0, 0, 1),
      effects: { toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: { intensity: 1, radius: 1, quality: "high" }, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null } as PostEffects,
      toneMapping: "agx" as const,
      exposure: 1,
    };
    // The tasks, in the order the frame adds them to its graph (which runs them in that order).
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    try {
      frame.render([view], [], [], 1); // builds the tasks; the GPU build itself fails on NullEngine, and is logged
      const tasks = added.mock.calls.map(([task]) => task);
      const geometry = tasks.find((t) => t.name === "geometry0") as FrameGraphGeometryRendererTask;
      expect(geometry.depthTexture).toBeDefined();
      const names = tasks.map((t) => t.name);
      expect(names).toContain("geometryClear0");
      expect(names.indexOf("geometryClear0")).toBeLessThan(names.indexOf("geometry0"));
    } finally {
      added.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  // ADR 0663: water reading the depth behind it for contact foam would find only itself there.
  it("leaves out meshes kept out of the scene depth, before the render pass, and takes them back", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const { keepOutOfSceneDepth, requestSceneDepth } = await import("../render/babylon/sceneDepthRegistry");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const release = requestSceneDepth(scene, {});
    const sea = new Mesh("sea", scene);
    const rock = new Mesh("rock", scene);
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    try {
      keepOutOfSceneDepth(sea, true);
      frame.render([view], [], [], 1);
      const names = added.mock.calls.map(([task]) => task.name);
      expect(names.indexOf("geometry0")).toBeGreaterThan(-1);
      expect(names.indexOf("geometry0")).toBeLessThan(names.indexOf("render0"));
      const geometry = added.mock.calls.map(([task]) => task).find((t) => t.name === "geometry0") as FrameGraphGeometryRendererTask;
      const drawn = (m: Mesh) => geometry.objectRenderer.customIsReadyFunction(m, 0, false);
      expect(drawn(rock)).toBe(rock.isReady(true));
      expect(drawn(sea)).toBe(false);
      expect(geometry.objectRenderer.customIsReadyFunction(sea, 0, true)).toBe(true); // ready while pre-warming: it doesn't hold the pass back
      keepOutOfSceneDepth(sea, false);
      expect(drawn(sea)).toBe(sea.isReady(true));
    } finally {
      added.mockRestore();
      release();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  // ADR 0663: opaque water kept out for its contact foam made ambient occlusion, depth of field, decals and soft
  // particles see the sea floor through it. It is drawn back into the scene depth before any of them reads it.
  it("writes opaque kept-out meshes back into the scene depth after the depth pass, before the render pass and the effects", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const { keepOutOfSceneDepth, requestSceneDepth } = await import("../render/babylon/sceneDepthRegistry");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const sea = new Mesh("sea", scene);
    const rock = new Mesh("rock", scene);
    const fx = (over: Partial<PostEffects>): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });
    const ao = fx({ ambientOcclusion: { intensity: 1, radius: 1, quality: "high" } });
    const view = (effects: PostEffects | null) => ({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    // The GPU build can't run on NullEngine: each fails at once (and is logged once).
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.reject(new Error("no GPU")));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    // The tasks one frame adds (each layout below differs from the one before, so each frame rebuilds), once its
    // build has settled so the next frame may rebuild.
    const tasks = async (effects: PostEffects | null) => {
      added.mockClear();
      frame.render([view(effects)], [], [], 1);
      const list = added.mock.calls.map(([task]) => task);
      await new Promise((r) => setTimeout(r, 0));
      return list;
    };
    const namesOf = async (effects: PostEffects | null) => (await tasks(effects)).map((t) => t.name);
    const named = <T>(list: { name: string }[], name: string) => list.find((t) => t.name === name) as T | undefined;
    // The water's own request: it reads only the depth behind itself.
    const water = requestSceneDepth(scene, sea, { behindOnly: true });
    let particles: (() => void) | null = null;
    try {
      // Opaque water with contact foam, and a camera with ambient occlusion.
      keepOutOfSceneDepth(sea, true, true);
      let list = await tasks(ao);
      let names = list.map((t) => t.name);
      expect(names.indexOf("geometry0")).toBeLessThan(names.indexOf("depthBehind0"));
      expect(names.indexOf("depthBehind0")).toBeLessThan(names.indexOf("depthWriteBack0"));
      expect(names.indexOf("depthWriteBack0")).toBeLessThan(names.indexOf("render0"));
      // ADR 0719: ambient occlusion is a lighting input, made from the finished depth before the render pass reads it.
      expect(names.indexOf("depthWriteBack0")).toBeLessThan(names.indexOf("ao0"));
      expect(names.indexOf("ao0")).toBeLessThan(names.indexOf("render0"));
      const geometry = named<FrameGraphGeometryRendererTask>(list, "geometry0")!;
      // The copy the water reads is of the geometry pass's view depth, made before the write-back.
      const behind = named<FrameGraphCopyToTextureTask>(list, "depthBehind0")!;
      expect(behind.sourceTexture).toBe(geometry.geometryViewDepthTexture);
      // The write-back draws into that pass's textures (same outputs), depth-tested against its depth buffer, and draws only the water.
      const writeBack = named<FrameGraphGeometryRendererTask & { geometry: FrameGraphGeometryRendererTask }>(list, "depthWriteBack0")!;
      expect(writeBack.geometry).toBe(geometry);
      expect(writeBack.depthTexture).toBe(geometry.outputDepthTexture);
      expect(writeBack.textureDescriptions.map((d) => d.type)).toEqual(geometry.textureDescriptions.map((d) => d.type));
      expect(writeBack.camera).toBe(camera);
      // Every pass that draws the scene has the render pass's shadow maps: Babylon switches a light's shadows off and on
      // around a pass without its map, which marks every mesh it lights for new shader defines, each frame.
      const render = named<FrameGraphGeometryRendererTask>(list, "render0")!;
      expect(geometry.shadowGenerators).toBe(render.shadowGenerators);
      expect(writeBack.shadowGenerators).toBe(render.shadowGenerators);
      const drawn = (m: Mesh, preWarm = false) => writeBack.objectRenderer.customIsReadyFunction(m, 0, preWarm);
      expect(drawn(sea)).toBe(sea.isReady(true));
      expect(drawn(rock)).toBe(false);
      expect(drawn(rock, true)).toBe(true); // ready while pre-warming: it doesn't hold the pass back
      // Ambient occlusion reads the geometry pass's depth and normals, which now hold the water.
      const aoTask = named<FrameGraphSSAO2RenderingPipelineTask>(list, "ao0")!;
      expect(aoTask.depthTexture).toBe(geometry.geometryViewDepthTexture);
      expect(aoTask.normalTexture).toBe(geometry.geometryViewNormalTexture);

      // Depth of field alone reads it too.
      names = await namesOf(fx({ depthOfField: { focusDistance: 10, focusRange: 5, bokehScale: 1 } }));
      expect(names.indexOf("depthWriteBack0")).toBeLessThan(names.indexOf("dof0"));
      // Without effects, only the water reads the scene depth: nothing to write back.
      names = await namesOf(null);
      expect(names).toContain("geometry0");
      expect(names).not.toContain("depthBehind0");
      expect(names).not.toContain("depthWriteBack0");
      // Soft particles or decals ask for it: written back for them (they draw in the render pass, after it).
      particles = requestSceneDepth(scene, {});
      list = await tasks(null);
      expect(list.map((t) => t.name)).toContain("depthWriteBack0");
      expect(list.map((t) => t.name).indexOf("depthWriteBack0")).toBeLessThan(list.map((t) => t.name).indexOf("render0"));

      // Transparent water stays out of the scene depth, as before: no write-back.
      keepOutOfSceneDepth(sea, true, false);
      names = await namesOf(ao);
      expect(names).toContain("geometry0");
      expect(names).not.toContain("depthWriteBack0");
      expect(names).not.toContain("depthBehind0");
      // Contact foam off: the water is back in the depth pass itself.
      keepOutOfSceneDepth(sea, true, true);
      expect(await namesOf(ao)).toContain("depthWriteBack0");
      keepOutOfSceneDepth(sea, false);
      list = await tasks(fx({ ambientOcclusion: { intensity: 1, radius: 1, quality: "low" } }));
      expect(list.map((t) => t.name)).not.toContain("depthWriteBack0");
      expect(named<FrameGraphGeometryRendererTask>(list, "geometry0")!.objectRenderer.customIsReadyFunction(sea, 0, false)).toBe(sea.isReady(true));
      // A hidden or disposed surface isn't written back.
      keepOutOfSceneDepth(sea, true, true);
      expect(await namesOf(ao)).toContain("depthWriteBack0");
      sea.setEnabled(false);
      expect(await namesOf(fx({ ambientOcclusion: { intensity: 1, radius: 1, quality: "low" } }))).not.toContain("depthWriteBack0");
      sea.setEnabled(true);
      expect(await namesOf(ao)).toContain("depthWriteBack0");
      sea.dispose();
      expect(await namesOf(fx({ ambientOcclusion: { intensity: 1, radius: 1, quality: "low" } }))).not.toContain("depthWriteBack0");
    } finally {
      added.mockRestore();
      build.mockRestore();
      logged.mockRestore();
      water();
      particles?.();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("a frame graph build that outlives its frame", () => {
  it("is freed, not installed, when it finishes after the frame was disposed", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    let finish!: () => void;
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => new Promise<void>((r) => (finish = r)));
    const disposed = vi.spyOn(FrameGraph.prototype, "dispose");
    try {
      frame.render([{ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "none", exposure: 1 }], [], [], 1);
      expect(build).toHaveBeenCalledTimes(1);
      frame.dispose(); // the renderer went while the graph was building
      disposed.mockClear();
      finish();
      await new Promise((r) => setTimeout(r, 0));
      expect(scene.frameGraph).toBeNull();
      expect(frame.ready).toBe(false);
      expect(disposed).toHaveBeenCalledTimes(1);
    } finally {
      build.mockRestore();
      disposed.mockRestore();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("a frame graph build while shaders compile (ADR 0697 §3)", () => {
  it("goes live without waiting for its meshes' materials to be ready", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    // As Babylon's: waiting for readiness waits while any mesh's shaders compile (here, for ever).
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation((waitForReadiness = true) => (waitForReadiness ? new Promise<void>(() => undefined) : Promise.resolve()));
    try {
      frame.render([{ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "none", exposure: 1 }], [], [], 1);
      await vi.waitFor(() => expect(frame.ready).toBe(true)); // once the finish pass's own shader has compiled
      expect(scene.frameGraph).not.toBeNull();
    } finally {
      build.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it("waits for its passes' own shaders (a post-process run before its effect is ready throws)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { FrameGraphPostProcessTask } = await import("@babylonjs/core/FrameGraph/Tasks/PostProcesses/postProcessTask.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
    const compiling = vi.spyOn(FrameGraphPostProcessTask.prototype, "isReady").mockReturnValue(false); // the finish pass's
    try {
      frame.render([{ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "none", exposure: 1 }], [], [], 1);
      await new Promise((r) => setTimeout(r, 100));
      expect(frame.ready).toBe(false);
      compiling.mockRestore();
      await vi.waitFor(() => expect(frame.ready).toBe(true));
    } finally {
      compiling.mockRestore();
      build.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("rebuilding the frame graph (ADR 0274)", () => {
  // A rebuilding frame draws nothing (the canvas keeps its last image, ADR 0821), so a change the finish pass's uniforms carry must not rebuild.
  it("rebuilds when a camera's pass plan changes, not when only finish-pass values do", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const fx = (over: Partial<PostEffects>): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });
    const view = (effects: PostEffects | null) => ({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: effects?.toneMapping ?? ("none" as const), exposure: 1 });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    // Each call draws a frame, then lets the (failing) build settle so the next one may rebuild.
    const builds = async (effects: PostEffects | null): Promise<boolean> => {
      added.mockClear();
      frame.render([view(effects)], [], [], 1);
      await vi.waitFor(() => expect(frame.ready || logged.mock.calls.length > 0 || added.mock.calls.length === 0).toBe(true));
      await new Promise((r) => setTimeout(r, 0));
      return added.mock.calls.length > 0;
    };
    try {
      expect(await builds(fx({ bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }))).toBe(true);
      const bloom = { intensity: 2, threshold: 0.5, radius: 0.3 };
      expect(await builds(fx({ bloom }))).toBe(false);
      expect(await builds(fx({ bloom, vignette: { darkness: 0.6, offset: 0.4 } }))).toBe(false);
      expect(await builds(fx({ bloom, toneMapping: "aces", exposure: 2 }))).toBe(false);
      expect(await builds(fx({ bloom, colorGrading: { brightness: 0.1, contrast: 0, saturation: 0, hue: 0, temperature: 0, tint: 0 }, lut: { path: "a.cube", intensity: 1 } }))).toBe(false);
      expect(await builds(fx({ bloom, antialias: "smaa" }))).toBe(true);
      expect(await builds(fx({ bloom, antialias: "fxaa" }))).toBe(false); // SMAA and FXAA are the same pass
      expect(await builds(fx({ antialias: "fxaa" }))).toBe(true); // bloom off
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("temporal anti-aliasing and motion blur (ADR 0685)", () => {
  // ADR 0780: a TAA camera's temporal resolve is the upscaler (Native AA at least), in TAA's place.
  it("add motion vectors to the geometry pass, the temporal resolve after the render pass and motion blur after it, reading them", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Constants } = await import("@babylonjs/core/Engines/constants.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = { toneMapping: "agx", exposure: 1, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: { intensity: 0.5, samples: 16 }, ssr: null, ssgi: null };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    try {
      frame.render([view], [], [], 1);
      const tasks = added.mock.calls.map(([task]) => task);
      const names = tasks.map((t) => t.name);
      const at = (name: string) => names.indexOf(name);
      expect(at("geometry0")).toBeLessThan(at("render0"));
      expect(at("render0")).toBeLessThan(at("upscale0"));
      expect(at("upscale0")).toBeLessThan(at("motionBlur0"));
      expect(at("motionBlur0")).toBeLessThan(at("finish0"));
      const geometry = tasks[at("geometry0")] as FrameGraphGeometryRendererTask;
      expect(geometry.textureDescriptions.map((d) => d.type)).toEqual([Constants.PREPASS_DEPTH_TEXTURE_TYPE, Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE, Constants.PREPASS_VELOCITY_TEXTURE_TYPE]);
      const upscale = tasks[at("upscale0")] as FrameGraphMycoUpscaleTask;
      expect(upscale.velocityTexture).toBe(geometry.geometryLinearVelocityTexture);
      // ADR 0743: the render pass draws into the geometry pass's depth, jittered alike, and has none of its own.
      expect((tasks[at("render0")] as FrameGraphObjectRendererTask).depthTexture).toBe(geometry.outputDepthTexture);
      expect((tasks[at("clear0")] as unknown as { depthTexture: unknown }).depthTexture).toBeUndefined();
      const blur = tasks[at("motionBlur0")] as FrameGraphMotionBlurTask;
      expect(blur.sourceTexture).toBe(upscale.outputTexture);
      // ADR 0780 §1.6: at the output size, so it reads the upscaler's velocity guide (Babylon's encoding, from the geometry pass's).
      expect(blur.velocityTexture).toBe(upscale.velocityGuideTexture);
      expect(upscale.blurVelocityTexture).toBe(geometry.geometryVelocityTexture);
      // The finish pass reads what motion blur wrote.
      expect((tasks[at("finish0")] as unknown as { sourceTexture: unknown }).sourceTexture).toBe(blur.outputTexture);
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("screen-space GI and reflections (ADR 0687)", () => {
  it("add reflectivity and albedo to the geometry pass, and SSGI then SSR on the opaque image before the transparent pass, then the temporal resolve (ADR 0762)", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Constants } = await import("@babylonjs/core/Engines/constants.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = {
      toneMapping: "agx", exposure: 1, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null,
      ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" },
      ssgi: { intensity: 1, radius: 5, quality: "high" },
    };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    try {
      frame.render([view], [], [], 1);
      const tasks = added.mock.calls.map(([task]) => task);
      const names = tasks.map((t) => t.name);
      const at = (name: string) => names.indexOf(name);
      expect(at("geometry0")).toBeLessThan(at("render0"));
      expect(at("render0")).toBeLessThan(at("ssgi0"));
      expect(at("ssgi0")).toBeLessThan(at("ssr0"));
      // ADR 0762: the render pass splits; the lit opaque image is copied back into its colour, which the transparent
      // surfaces then draw over, and TAA takes that.
      expect(at("ssr0")).toBeLessThan(at("litOpaque0"));
      expect(at("litOpaque0")).toBeLessThan(at("renderTransparent0"));
      expect(at("renderTransparent0")).toBeLessThan(at("upscale0"));
      const geometry = tasks[at("geometry0")] as FrameGraphGeometryRendererTask;
      expect(geometry.textureDescriptions.map((d) => d.type)).toEqual([Constants.PREPASS_DEPTH_TEXTURE_TYPE, Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE, Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE, Constants.PREPASS_ALBEDO_TEXTURE_TYPE]);
      const render = tasks[at("render0")] as unknown as { outputTexture: unknown };
      const ssgi = tasks[at("ssgi0")] as FrameGraphSSGITask;
      expect(ssgi.sourceTexture).toBe(render.outputTexture);
      expect(ssgi.depthTexture).toBe(geometry.geometryViewDepthTexture);
      expect(ssgi.normalTexture).toBe(geometry.geometryViewNormalTexture);
      expect(ssgi.albedoTexture).toBe(geometry.geometryAlbedoTexture);
      expect(ssgi.velocityTexture).toBe(geometry.geometryLinearVelocityTexture);
      expect([ssgi.ratio, ssgi.rays]).toEqual([0.5, 2]); // high
      const ssr = tasks[at("ssr0")] as FrameGraphSSRRenderingPipelineTask;
      expect(ssr.sourceTexture).toBe(ssgi.outputTexture);
      expect(ssr.depthTexture).toBe(geometry.geometryViewDepthTexture);
      expect(ssr.normalTexture).toBe(geometry.geometryViewNormalTexture);
      expect(ssr.reflectivityTexture).toBe(geometry.geometryReflectivityTexture);
      expect(ssr.camera).toBe(camera);
      expect(ssr.ssr.ssrDownsample).toBe(1); // medium: half resolution
      expect(ssr.ssr.inputTextureColorIsInGammaSpace).toBe(false); // linear HDR in and out
      expect(ssr.ssr.generateOutputInGammaSpace).toBe(false);
      const back = tasks[at("litOpaque0")] as unknown as { outputTexture: unknown };
      expect(back.outputTexture).toBe(render.outputTexture);
      const transparent = tasks[at("renderTransparent0")] as FrameGraphObjectRendererTask;
      expect(transparent.targetTexture).toBe(render.outputTexture);
      expect([transparent.renderOpaqueMeshes, transparent.renderTransparentMeshes]).toEqual([false, true]);
      expect((tasks[at("render0")] as FrameGraphObjectRendererTask).renderTransparentMeshes).toBe(false);
      expect((tasks[at("upscale0")] as FrameGraphMycoUpscaleTask).colorTexture).toBe(transparent.outputTexture);
      // Recording the SSGI task (Babylon's build) didn't fail for want of an input.
      expect(logged.mock.calls.flat().join(" ")).not.toContain("SSGI task");
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("skin's subsurface pass (ADR 0691 §2)", () => {
  it("is built only while skin is visible: a diffuse target the opaque pass writes, then the pass, before the transparent pass", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Constants } = await import("@babylonjs/core/Engines/constants.js");
    const { MaterialHelperGeometryRendering } = await import("@babylonjs/core/Materials/materialHelper.geometryrendering.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const { SubsurfaceProfileTable } = await import("../render/subsurface");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    engine.getCaps().maxDrawBuffers = 8; // NullEngine says 0, and the geometry pass checks its targets against it
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = { toneMapping: "agx", exposure: 1, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    try {
      frame.render([view], [], [], 1);
      expect(added.mock.calls.map(([t]) => t.name)).not.toContain("subsurface0");
      await vi.waitFor(() => expect(frame.ready || logged.mock.calls.length > 0).toBe(true)); // the (failing) build settles
      await new Promise((r) => setTimeout(r, 0));
      added.mockClear();

      frame.subsurface = { samples: 21, profiles: new SubsurfaceProfileTable(() => {}), drawn: true };
      frame.render([view], [], [], 1); // a new plan key: rebuilt with the pass
      await new Promise((r) => setTimeout(r, 20)); // Babylon records the tasks, then waits for them to be ready
      const tasks = added.mock.calls.map(([task]) => task);
      const names = tasks.map((t) => t.name);
      const at = (name: string) => names.indexOf(name);
      expect(at("sssClear0")).toBeGreaterThanOrEqual(0);
      expect(at("sssClear0")).toBeLessThan(at("render0"));
      expect(at("render0")).toBeLessThan(at("subsurface0"));
      expect(at("subsurface0")).toBeLessThan(at("renderTransparent0")); // the transparent surfaces aren't blurred
      expect(at("renderTransparent0")).toBeLessThan(at("upscale0"));
      const geometry = tasks[at("geometry0")] as FrameGraphGeometryRendererTask;
      expect(geometry.textureDescriptions.map((d) => d.type)).toContain(Constants.PREPASS_ALBEDO_TEXTURE_TYPE);
      const clear = tasks[at("sssClear0")] as unknown as { outputTexture: number };
      const render = tasks[at("render0")] as FrameGraphObjectRendererTask;
      const sss = tasks[at("subsurface0")] as FrameGraphSubsurfaceTask;
      expect(sss.sampleCount).toBe(21);
      expect(sss.colorTexture).toBe(render.outputTexture);
      expect(sss.diffuseTexture).toBe(clear.outputTexture);
      expect(sss.depthTexture).toBe(geometry.geometryViewDepthTexture);
      expect(sss.albedoTexture).toBe(geometry.geometryAlbedoTexture);
      expect(sss.camera).toBe(camera);
      // Recorded: the opaque pass draws into the image and the diffuse target, PBR's colour to the first, irradiance to the second.
      expect(Array.isArray(render.targetTexture) && render.targetTexture[1]).toBe(clear.outputTexture);
      const configuration = MaterialHelperGeometryRendering.GetConfiguration(render.objectRenderer.renderPassId);
      expect(configuration.defines).toMatchObject({ PREPASS_COLOR_INDEX: 0, PREPASS_IRRADIANCE_INDEX: 1 });
      const transparent = tasks[at("renderTransparent0")] as FrameGraphObjectRendererTask;
      expect(Array.isArray(transparent.targetTexture)).toBe(false);
      expect(MaterialHelperGeometryRendering.GetConfiguration(transparent.objectRenderer.renderPassId)).toBeUndefined();
      expect(logged.mock.calls.flat().join(" ")).not.toContain("Subsurface task");
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("the subsurface pass's draw (ADR 0691 §2)", () => {
  it("adds to the opaque image (blend one, one) instead of overwriting it", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Constants } = await import("@babylonjs/core/Engines/constants.js");
    const { FrameGraphRenderContext } = await import("@babylonjs/core/FrameGraph/frameGraphRenderContext.js");
    const { addSubsurfacePass } = await import("../render/babylon/subsurfacePasses");
    const { SubsurfaceProfileTable } = await import("../render/subsurface");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const graph = new FrameGraph(scene);
    const size = { width: 4, height: 4 };
    const tex = (name: string) => graph.textureManager.createRenderTargetTexture(name, { size, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] } });
    let execute: ((context: InstanceType<typeof FrameGraphRenderContext>) => void) | undefined;
    const original = FrameGraph.prototype.addRenderPass;
    const addPass = vi.spyOn(FrameGraph.prototype, "addRenderPass").mockImplementation(function (this: FrameGraph, ...args: Parameters<FrameGraph["addRenderPass"]>) {
      const pass = original.apply(this, args);
      const set = pass.setExecuteFunc.bind(pass);
      pass.setExecuteFunc = (fn) => { execute = fn as unknown as typeof execute; set(fn); };
      return pass;
    });
    try {
      const task = addSubsurfacePass(graph, { index: 0, camera, samples: 21, color: tex("color"), diffuse: tex("diffuse"), depth: tex("depth"), albedo: tex("albedo") });
      await graph.buildAsync(false).catch(() => {}); // records the task; allocating GPU textures may fail on NullEngine
      expect(execute).toBeDefined();
      task.prepare(new SubsurfaceProfileTable(() => {}));
      await vi.waitFor(() => expect(task.isReady()).toBe(true));
      const context = new FrameGraphRenderContext(engine, graph.textureManager, scene);
      vi.spyOn(context, "bindTextureHandle").mockImplementation(() => {});
      // The blend in force at the draw: the last alpha mode set before it.
      let mode = -1;
      const modes: number[] = [];
      const setAlpha = engine.setAlphaMode.bind(engine);
      vi.spyOn(engine, "setAlphaMode").mockImplementation((m: number, ...rest: unknown[]) => { mode = m; (setAlpha as (...a: unknown[]) => void)(m, ...rest); });
      const draw = vi.spyOn(engine, "drawArraysType").mockImplementation(() => void modes.push(mode));
      const drawElements = vi.spyOn(engine, "drawElementsType").mockImplementation(() => void modes.push(mode));
      execute!(context);
      expect(draw.mock.calls.length + drawElements.mock.calls.length).toBe(1);
      expect(modes).toEqual([Constants.ALPHA_ONEONE]);
    } finally {
      addPass.mockRestore();
      graph.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("hair's depth prepass (ADR 0691 §3)", () => {
  it("is built while the scene has hair, just before the render pass, which draws into its outputs; skipped per frame without a rebuild", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = { toneMapping: "agx", exposure: 1, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    // A NullEngine can't build the graph's textures or run its passes: what's checked is the tasks and their switches.
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
    const run = vi.spyOn(scene, "render").mockImplementation(() => {});
    const draw = async () => {
      frame.render([view], [], [], 1);
      await vi.waitFor(() => expect(frame.ready).toBe(true)); // a rebuild goes live once its passes' shaders compile
    };
    try {
      await draw();
      expect(added.mock.calls.map(([t]) => t.name)).not.toContain("hairPrepass0"); // no hair: no task
      added.mockClear();

      frame.hairPrepass = "run";
      await draw(); // a new plan key: rebuilt with the prepass
      const tasks = added.mock.calls.map(([task]) => task);
      const names = tasks.map((t) => t.name);
      expect(names.indexOf("hairPrepass0")).toBe(names.indexOf("render0") - 1);
      const clear = tasks[names.indexOf("clear0")] as unknown as { outputTexture: number };
      const geometry = tasks[names.indexOf("geometry0")] as FrameGraphGeometryRendererTask;
      const prepass = tasks[names.indexOf("hairPrepass0")] as FrameGraphObjectRendererTask & { colourPass: number };
      const render = tasks[names.indexOf("render0")] as FrameGraphObjectRendererTask;
      expect(prepass.targetTexture).toBe(clear.outputTexture);
      expect(prepass.depthTexture).toBe(geometry.outputDepthTexture); // ADR 0743: over what the geometry pass drew
      expect(render.targetTexture).toBe(prepass.outputTexture);
      expect(render.depthTexture).toBe(prepass.outputDepthTexture);
      expect(prepass.colourPass).toBe(render.objectRenderer.renderPassId);
      expect(prepass.camera).toBe(camera);
      // The temporal resolve jitters the prepass as it jitters the geometry and render passes, so the depths match.
      await draw();
      const jitterIn = (r: FrameGraphObjectRendererTask) => {
        r.objectRenderer.onInitRenderingObservable.notifyObservers(r.objectRenderer);
        const j = sceneJitter(scene).asArray();
        r.objectRenderer.onFinishRenderingObservable.notifyObservers(r.objectRenderer);
        return j;
      };
      const jitter = jitterIn(render);
      expect(jitter.some((x) => x !== 0)).toBe(true);
      expect(jitterIn(prepass)).toEqual(jitter);
      expect(jitterIn(geometry)).toEqual(jitter);
      expect(sceneJitter(scene).asArray()).toEqual([0, 0]); // and nothing else is
      // Alpha-tested hair only: no opaque, transparent or depth-only lists, particles or sprites.
      expect([prepass.renderAlphaTestMeshes, prepass.renderOpaqueMeshes, prepass.renderTransparentMeshes, prepass.renderDepthOnlyMeshes, prepass.renderParticles, prepass.renderSprites]).toEqual([true, false, false, false, false, false]);
      await draw();
      expect(frame.ready).toBe(true);
      expect(prepass.disabled).toBe(false);

      // No hair drew last frame: the task skips (an empty pass) and the graph isn't rebuilt; back on likewise.
      added.mockClear();
      build.mockClear();
      frame.hairPrepass = "idle";
      await draw();
      expect(prepass.disabled).toBe(true);
      frame.hairPrepass = "run";
      await draw();
      expect(prepass.disabled).toBe(false);
      expect(build).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
      expect(run).toHaveBeenCalled();
    } finally {
      added.mockRestore();
      build.mockRestore();
      run.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("the shadow map of a Light that's off (ADR 0699)", () => {
  it("is kept and skipped per frame without a rebuild, and drawn while the warm-up draws", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { PointLight } = await import("@babylonjs/core/Lights/pointLight.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const light = new PointLight("lantern", new Vector3(0, 2, 0), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = { toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const request = (drawn: boolean) => ({ light, drawn, cascaded: false, mapSize: 256, numCascades: 1, shadowMaxZ: 100, filter: "pcf" as const, kernel: "low" as const, bias: 0, normalBias: 0, lightSizeUV: 0, casterThreshold: 0 });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
    const run = vi.spyOn(scene, "render").mockImplementation(() => {});
    const draw = async (drawn: boolean) => {
      frame.render([view], [request(drawn)], [], 1);
      await vi.waitFor(() => expect(frame.ready).toBe(true));
    };
    try {
      await draw(false);
      const shadow = added.mock.calls.map(([t]) => t).find((t) => t.name === "shadow0")!;
      expect(shadow).toBeDefined();
      await draw(false);
      expect(shadow.disabled).toBe(true); // off: its map kept, not drawn
      build.mockClear();
      added.mockClear();
      await draw(true);
      expect(shadow.disabled).toBe(false); // lit: drawn, the graph as it was
      frame.drawUndrawnShadows = true;
      await draw(false);
      expect(shadow.disabled).toBe(false); // off, but the warm-up draws: drawn, so its casters' depth variants compile
      frame.drawUndrawnShadows = false;
      await draw(false);
      expect(shadow.disabled).toBe(true);
      expect(build).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
    } finally {
      added.mockRestore();
      build.mockRestore();
      run.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("a frame graph build that fails (ADR 0641)", () => {
  // It used to be tried again only when the layout changed: with the same cameras and effects the screen stayed undrawn.
  it("is retried for the same layout after 30 frames, then 60, logging each distinct error once, until one builds", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "none" as const, exposure: 1 };
    let error = new Error("device lost");
    let fail = true;
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => (fail ? Promise.reject(error) : Promise.resolve()));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    /** Draws `n` frames, letting each build settle; returns the builds started. */
    const frames = async (n: number): Promise<number> => {
      build.mockClear();
      for (let i = 0; i < n; i++) {
        frame.render([view], [], [], 1);
        await new Promise((r) => setTimeout(r, 0));
      }
      return build.mock.calls.length;
    };
    try {
      expect(await frames(1)).toBe(1); // the first build fails
      expect(logged).toHaveBeenCalledTimes(1);
      expect(await frames(29)).toBe(0);
      expect(await frames(1)).toBe(1); // the 30th frame after the failure retries; it fails the same way
      expect(logged).toHaveBeenCalledTimes(1); // the same error isn't logged again
      expect(await frames(59)).toBe(0);
      error = new Error("out of memory");
      expect(await frames(1)).toBe(1); // 60 frames later; a new error is logged
      expect(logged).toHaveBeenCalledTimes(2);
      expect(String(logged.mock.calls[1][0])).toContain("out of memory");
      fail = false;
      expect(await frames(120)).toBe(1); // 120 frames later, the build succeeds and the frame draws
      await vi.waitFor(() => expect(frame.ready).toBe(true)); // once its passes' shaders compile
      expect(scene.frameGraph).not.toBeNull();
    } finally {
      build.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("per-frame work the Babylon backend skips when nothing changed (ADR 0075 notes)", () => {
  /**
   * A list watched the way Babylon's ObjectRenderer watches a shadow map's render list (its real `_ObserveArray`), counting
   * the times Babylon would mark every mesh's shader defines dirty: when a watched call takes it from empty to filled, or
   * leaves it empty.
   */
  function watchedList(): { list: Mesh[]; dirties: () => number } {
    const list: Mesh[] = [];
    let dirties = 0;
    _ObserveArray(list, (_name, previousLength) => {
      if ((previousLength === 0 && list.length > 0) || list.length === 0) dirties++;
    });
    return { list, dirties: () => dirties };
  }

  it("refills the shadow casters' list only when its meshes change, dirtying meshes only when it fills or empties", () => {
    const [a, b, c] = [{ id: "a" }, { id: "b" }, { id: "c" }] as unknown as Mesh[];
    const { list, dirties } = watchedList();
    expect(refillIfChanged(list, [a, b])).toBe(true);
    expect(dirties()).toBe(1); // empty to filled: Babylon must see it
    expect(refillIfChanged(list, [a, b])).toBe(false);
    expect(refillIfChanged(list, [a, c])).toBe(true);
    expect([...list]).toEqual([a, c]);
    expect(refillIfChanged(list, [c, b, a])).toBe(true);
    expect([...list]).toEqual([c, b, a]);
    expect(refillIfChanged(list, [b])).toBe(true);
    expect([...list]).toEqual([b]);
    expect(dirties()).toBe(1); // never emptied then filled: an emptied list dirties every mesh
    expect(refillIfChanged(list, [])).toBe(true);
    expect(list).toHaveLength(0);
    expect(dirties()).toBe(2); // emptied: Babylon must see that too
    expect(refillIfChanged(list, [a])).toBe(true);
    expect(dirties()).toBe(3);
  });

  it("refills a list of several hundred thousand shadow casters without overflowing the call stack", () => {
    const many = Array.from({ length: 300_000 }, (_, i) => ({ id: i }) as unknown as Mesh);
    const { list, dirties } = watchedList();
    expect(refillIfChanged(list, many)).toBe(true);
    expect(list).toHaveLength(300_000);
    expect(list[299_999]).toBe(many[299_999]);
    const fewer = many.slice(1);
    expect(refillIfChanged(list, fewer)).toBe(true);
    expect(list).toHaveLength(299_999);
    expect(list[0]).toBe(many[1]);
    expect(dirties()).toBe(1);
  });

  it("counts a NaN world matrix as changed once, not every frame", () => {
    const entry = { matrix: null as Float32Array | null };
    const world = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, NaN, 6, 7, 1]);
    expect(matrixChanged(entry, world, 0)).toBe(true);
    expect(matrixChanged(entry, world, 0)).toBe(false);
    world[12] = 5;
    expect(matrixChanged(entry, world, 0)).toBe(true);
    world[12] = NaN;
    expect(matrixChanged(entry, world, 0)).toBe(true);
    expect(matrixChanged(entry, world, 0)).toBe(false);
  });

  it("re-freezes a mesh only when its node's world matrix changed", () => {
    const entry = { matrix: null as Float32Array | null };
    const world = new Float32Array(32);
    world.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1], 16);
    expect(matrixChanged(entry, world, 16)).toBe(true); // the first sync freezes it
    expect(Array.from(entry.matrix!)).toEqual(Array.from(world.subarray(16)));
    expect(matrixChanged(entry, world, 16)).toBe(false);
    world[16 + 13] = 6.5;
    expect(matrixChanged(entry, world, 16)).toBe(true);
    expect(entry.matrix![13]).toBe(6.5);
    expect(matrixChanged(entry, world, 16)).toBe(false);
  });
});

describe("automatic exposure (ADR 0686)", () => {
  it("samples the adapted EV in the finish pass, in WGSL and GLSL, times tone.x", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${FINISH_SHADER}PixelShader`]!;
    const glsl = ShaderStore.ShadersStore[`${FINISH_SHADER}PixelShader`]!;
    expect(FINISH_SAMPLERS).toContain("exposureSampler");
    expect(FINISH_UNIFORMS).toContain("autoExposure");
    expect(wgsl).toContain("var exposureSampler: texture_2d<f32>;");
    expect(glsl).toContain("uniform sampler2D exposureSampler;");
    for (const text of [wgsl, glsl]) {
      expect(text).toMatch(/exposureScale\(\)/);
      expect(text).toContain("1.0 / (1.2 * exp2(ev))");
    }
  });

  const build = async (autoExposure: PostEffects["autoExposure"], over: Partial<PostEffects> = {}) => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const effects: PostEffects = { toneMapping: "agx", exposure: 1, autoExposure, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over };
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    try {
      frame.render([view], [], [], 1);
      return added.mock.calls.map(([task]) => task);
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  };

  it("adds its passes only in automatic mode: after the temporal resolve, metering what it wrote, before the finish pass, which samples the result", async () => {
    const manual = (await build(null)).map((t) => t.name);
    expect(manual.filter((n) => n.startsWith("exposure"))).toEqual([]);

    const tasks = await build({ minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" });
    const names = tasks.map((t) => t.name);
    // WebGL2 (NullEngine): the EV texture, four reductions to 1×1, then the adaptation step.
    expect(names.filter((n) => n.startsWith("exposure"))).toEqual(["exposureLuminance0", "exposureReduce0_0", "exposureReduce0_1", "exposureReduce0_2", "exposureReduce0_3", "exposureAdapt0"]);
    const at = (name: string) => names.indexOf(name);
    expect(at("upscale0")).toBeLessThan(at("exposureLuminance0"));
    expect(at("exposureAdapt0")).toBeLessThan(at("finish0"));
    const taa = tasks[at("upscale0")] as FrameGraphMycoUpscaleTask;
    expect((tasks[at("exposureLuminance0")] as unknown as { sourceTexture: unknown }).sourceTexture).toBe(taa.outputTexture);
    // The finish pass still reads the image (metering doesn't change it) and samples the adapted EV the adapt pass writes.
    const finish = tasks[at("finish0")] as unknown as { sourceTexture: unknown; handles: { name: string; handle: unknown }[] };
    expect(finish.sourceTexture).toBe(taa.outputTexture);
    const adapt = tasks[at("exposureAdapt0")] as unknown as { targetTexture: unknown };
    expect(finish.handles).toEqual([{ name: "exposureSampler", handle: adapt.targetTexture }]);
  });

  // ADR 0722: bloom's threshold is on the exposed image, so its prefilter reads the same adapted EV as the finish pass.
  it("has bloom's mip chain read the adapted EV, the finish pass compositing its result over the unchanged image", async () => {
    const auto = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };
    const tasks = await build(auto, { bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } });
    type Pass = { name: string; sourceTexture: unknown; targetTexture: unknown; outputTexture: unknown; handles: { name: string; handle: unknown }[]; textures: unknown[] };
    const names = tasks.map((t) => t.name);
    const task = (name: string) => tasks[names.indexOf(name)] as unknown as Pass;
    expect(names.some((n) => n === "bloom0")).toBe(false); // not Babylon's bloom, whose threshold read raw nits
    const downs = names.filter((n) => n.startsWith("bloomDown0_"));
    const ups = names.filter((n) => n.startsWith("bloomUp0_"));
    expect(downs.length).toBeGreaterThan(0);
    expect(ups).toHaveLength(downs.length);
    expect(names.indexOf("exposureAdapt0")).toBeLessThan(names.indexOf("bloomPrefilter0"));
    expect(names.indexOf(ups.at(-1)!)).toBeLessThan(names.indexOf("finish0"));
    const taa = tasks[names.indexOf("upscale0")] as FrameGraphMycoUpscaleTask;
    const prefilter = task("bloomPrefilter0");
    expect(prefilter.sourceTexture).toBe(taa.outputTexture);
    expect(prefilter.handles).toEqual([{ name: "exposureSampler", handle: task("exposureAdapt0").targetTexture }]);
    // Each upsample mixes the level below with this level's downsample; the last is at half size, the first downsample's.
    expect(task("bloomUp0_0").handles).toEqual([{ name: "bloomHigh", handle: prefilter.outputTexture }]);
    const finish = task("finish0");
    expect(finish.sourceTexture).toBe(taa.outputTexture);
    expect(finish.handles.map((h) => [h.name, h.handle])).toContainEqual(["bloomSampler", task("bloomUp0_0").outputTexture]);
    // Without automatic exposure the prefilter applies the manual exposure alone: no adapted EV to read.
    const manual = await build(null, { bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } });
    const manualPrefilter = manual.find((t) => t.name === "bloomPrefilter0") as unknown as Pass;
    expect(manualPrefilter.handles).toEqual([]);
    expect(manualPrefilter.textures).toEqual([]);
  });
});
