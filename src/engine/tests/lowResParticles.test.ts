// ADR 0673: particle outputs drawn at half resolution. The depth rules are checked by running their shader source
// (`render/lowResDepth.ts`, KSL, which the passes compile to WGSL and GLSL) as JavaScript; the passes through the frame
// graph each camera's plan builds (on NullEngine, as `babylonFrame.test.ts`); the draws through the effect player,
// which the World and the editor play effects through.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/postProcessTask.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffectPlayer, EffectResources, type EffectHost } from "../render/babylon/effectPlayer";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { emptyFogGraphValues, setVolumetricFog } from "../render/babylon/volumetricFog";
import { FogMediaBuilder } from "../render/babylon/fogMedia";
import { LOW_RES_LINGER_FRAMES, addLowResTasks, drawAtHalfResolution, drawsAtHalfResolution, wantsLowResPass } from "../render/babylon/lowResTransparency";
import { ViewportScale } from "../render/babylon/viewportScale";
import { LOW_RES_DEPTH } from "../render/lowResDepth";
import type { PostEffects } from "../render/postEffects";
import { defaultBlock } from "../scene/particleBlocks";
import { compileParticleGraph } from "../scene/particleCompile";
import { outputHalfRes, type OutputSettings, type OutputType, type ParticleGraph } from "../scene/particleGraph";
import { newGraphId, systemTemplate } from "../scene/particleGraphFormat";

describe("the half-res depth rules (ADR 0673)", () => {
  const js = LOW_RES_DEPTH.js();
  const nearest = js.fn("mycoNearestDepth") as (a: number, b: number, c: number, d: number) => number;
  const weights = js.fn("mycoUpsampleWeights") as (full: number, depths: number[], f: number[]) => number[];

  it("downsamples to the nearest of each 2×2, so a thin near edge hides what's behind it", () => {
    expect(nearest(10, 3, 12, 50)).toBe(3);
    expect(nearest(7, 7, 7, 7)).toBe(7);
    // 0 is "nothing drawn": as far as can be, and 0 again only when nothing was drawn in the whole block.
    expect(nearest(0, 8, 0, 9)).toBe(8);
    expect(nearest(0, 0, 0, 0)).toBe(0);
  });

  it("upsamples bilinearly where the four half-size depths agree with the pixel's within 10%", () => {
    expect(weights(10, [10, 10.5, 9.5, 10.9], [0.25, 0.75])).toEqual([0.75 * 0.25, 0.25 * 0.25, 0.75 * 0.75, 0.25 * 0.75]);
    expect(weights(10, [10, 10, 10, 10], [0, 0])).toEqual([1, 0, 0, 0]);
    // Nothing drawn anywhere: still agreeing.
    expect(weights(0, [0, 0, 0, 0], [0.5, 0.5])).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it("takes the texel nearest in depth to the pixel's across a depth edge, whatever the pixel's place between them", () => {
    // A pixel on a near wall (2 m) beside a far background (40 m): only the wall's texel, even though the pixel sits
    // nearer the background's texels, so particles behind the wall don't halo over its edge.
    expect(weights(2, [40, 40, 2.1, 40], [0.9, 0.1])).toEqual([0, 0, 1, 0]);
    // A background pixel takes a background texel.
    expect(weights(40, [2, 39, 2, 2], [0, 0])).toEqual([0, 1, 0, 0]);
    // Nothing drawn at the pixel: the farthest texel (nothing drawn counts as far).
    expect(weights(0, [5, 0, 6, 7], [0.5, 0.5])).toEqual([0, 1, 0, 0]);
  });
});

/** A NullEngine scene with a camera and its frame graph (as the World's renderer has). */
function frameScene() {
  const engine = new NullEngine();
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the object renderer's constructor uses it; NullEngine lacks it
  const scene = new Scene(engine);
  const camera = new TargetCamera("c", Vector3.Zero(), scene);
  const frame = new BabylonFrame(scene);
  return { engine, scene, camera, frame };
}

describe("a camera's half-res passes (ADR 0673)", () => {
  const fx = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });

  it("registers its two shaders in both languages", () => {
    for (const name of ["mycoLowResDepthPixelShader", "mycoLowResCompositePixelShader"]) {
      expect(ShaderStore.ShadersStore[name]).toContain("uniform vec4 lowResScale;");
      expect(ShaderStore.ShadersStoreWGSL[name]).toContain("uniform lowResScale: vec4f;");
    }
    for (const s of ["lowColor", "lowDepth", "sceneDepth"]) {
      expect(ShaderStore.ShadersStore.mycoLowResCompositePixelShader).toContain(`uniform sampler2D ${s};`);
      expect(ShaderStore.ShadersStoreWGSL.mycoLowResCompositePixelShader).toContain(`var ${s}: texture_2d<f32>;`);
    }
  });

  it("downsample the depth, draw only half-res meshes after the render pass and composite before the effects", async () => {
    const { engine, scene, camera, frame } = frameScene();
    const smoke = new Mesh("smoke", scene);
    const rock = new Mesh("rock", scene);
    const view = (effects: PostEffects | null) => ({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects, toneMapping: "agx" as const, exposure: 1 });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.reject(new Error("no GPU")));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const tasks = async (effects: PostEffects | null) => {
      added.mockClear();
      frame.render([view(effects)], [], [], 1);
      const list = added.mock.calls.map(([task]) => task as FrameGraphTask);
      await new Promise((r) => setTimeout(r, 0));
      return list;
    };
    const named = <T>(list: FrameGraphTask[], name: string) => list.find((t) => t.name === name) as T;
    try {
      // No half-res mesh: no pass, and no geometry pass for it.
      let list = await tasks(fx({ bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }));
      expect(list.map((t) => t.name)).not.toContain("lowresDraw0");
      expect(list.map((t) => t.name)).not.toContain("geometry0");

      drawAtHalfResolution(smoke, true);
      list = await tasks(fx({ bloom: { intensity: 1, threshold: 0.9, radius: 0.85 }, ambientOcclusion: { intensity: 1, radius: 1, quality: "high" } }));
      const names = list.map((t) => t.name);
      const order = ["geometry0", "ao0", "render0", "lowresDepth0", "lowresClear0", "lowresDraw0", "lowresComposite0", "bloomPrefilter0", "finish0"].map((n) => names.indexOf(n));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);

      const geometry = named<FrameGraphGeometryRendererTask>(list, "geometry0");
      const render = named<FrameGraphObjectRendererTask>(list, "render0");
      const down = named<FrameGraphPostProcessTask>(list, "lowresDepth0");
      const draw = named<FrameGraphObjectRendererTask>(list, "lowresDraw0");
      const composite = named<FrameGraphPostProcessTask>(list, "lowresComposite0");
      const bloom = named<{ sourceTexture: unknown }>(list, "bloomPrefilter0");
      // The downsample reads the geometry pass's view depth; the composite the camera's colour after its render pass,
      // and the effects what the composite wrote.
      expect(down.sourceTexture).toBe(geometry.geometryViewDepthTexture);
      expect(composite.sourceTexture).toBe(render.outputTexture);
      expect(bloom.sourceTexture).toBe(composite.outputTexture);
      // The half-res draw renders the camera's culled objects, for the same camera, with the render pass's shadow maps.
      expect(draw.camera).toBe(camera);
      expect(draw.objectList).toBe(render.objectList);
      expect(draw.shadowGenerators).toBe(render.shadowGenerators);
      // The render pass leaves the half-res mesh out; the half-res draw takes only it (both ready while pre-warming).
      const inRender = (m: Mesh, preWarm = false) => render.objectRenderer.customIsReadyFunction(m, 0, preWarm);
      const inDraw = (m: Mesh, preWarm = false) => draw.objectRenderer.customIsReadyFunction(m, 0, preWarm);
      expect(inRender(smoke)).toBe(false);
      expect(inRender(smoke, true)).toBe(true);
      expect(inRender(rock)).toBe(rock.isReady(true));
      expect(inDraw(smoke)).toBe(smoke.isReady(true));
      expect(inDraw(rock)).toBe(false);
      expect(inDraw(rock, true)).toBe(true);

      // Without effects the composite feeds the finish pass.
      list = await tasks(null);
      expect(named<FrameGraphPostProcessTask>(list, "finish0").sourceTexture).toBe(named<FrameGraphPostProcessTask>(list, "lowresComposite0").outputTexture);

      // With volumetric fog (ADR 0675) the transparent meshes draw in a second scene pass: it leaves the half-res mesh
      // out too, and the composite goes over what it drew.
      setVolumetricFog(scene, { froxels: { pixels: 16, slices: 32 }, distance: 60, albedo: [1, 1, 1], anisotropy: 0.2, ambient: 1, temporal: false, sampling: "stable", sunScale: 1, lights: new Float32Array(0), lightCount: 0, media: new FogMediaBuilder(() => {}).build("", [], []), ...emptyFogGraphValues() });
      list = await tasks(null);
      const transparent = named<FrameGraphObjectRendererTask>(list, "renderTransparent0");
      expect(transparent.objectRenderer.customIsReadyFunction(smoke, 0, false)).toBe(false);
      expect(named<FrameGraphObjectRendererTask>(list, "render0").objectRenderer.customIsReadyFunction(smoke, 0, false)).toBe(false);
      expect(named<FrameGraphPostProcessTask>(list, "lowresComposite0").sourceTexture).toBe(transparent.outputTexture);
      // The overdraw view (ADR 0674) counts layers: the fog would tint the count, so its camera has no froxel passes.
      added.mockClear();
      frame.render([{ ...view(null), overdraw: true }], [], [], 1);
      await new Promise((r) => setTimeout(r, 0));
      const overdrawNames = added.mock.calls.map(([t]) => (t as FrameGraphTask).name);
      expect(overdrawNames).toContain("lowresDraw0");
      expect(overdrawNames).not.toContain("volumetric0");
      expect(overdrawNames).not.toContain("renderTransparent0");
      setVolumetricFog(scene, null);
    } finally {
      added.mockRestore();
      build.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it("is wanted while an enabled half-res mesh exists, and for a while after the last goes", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      expect(wantsLowResPass(scene)).toBe(false);
      const smoke = new Mesh("smoke", scene);
      drawAtHalfResolution(smoke, true);
      expect(drawsAtHalfResolution(smoke)).toBe(true);
      expect(wantsLowResPass(scene)).toBe(true);
      // Gone (disposed): still planned for the linger time, so effects that come and go don't rebuild the frame graph.
      smoke.dispose();
      expect(drawsAtHalfResolution(smoke)).toBe(false);
      for (let i = 0; i < LOW_RES_LINGER_FRAMES - 1; i++) expect(wantsLowResPass(scene)).toBe(true);
      expect(wantsLowResPass(scene)).toBe(false);
      expect(wantsLowResPass(scene)).toBe(false);
      // A disabled one doesn't count; taken back, it no longer draws at half resolution.
      const dust = new Mesh("dust", scene);
      drawAtHalfResolution(dust, true);
      dust.setEnabled(false);
      expect(wantsLowResPass(scene)).toBe(false);
      dust.setEnabled(true);
      expect(wantsLowResPass(scene)).toBe(true);
      drawAtHalfResolution(dust, false);
      expect(drawsAtHalfResolution(dust)).toBe(false);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

// ADR 0780 §2.2: below the max scale the downsample and the composite draw the camera's sub-rectangle and tap inside it.
describe("a camera's half-res passes in the internal viewport (ADR 0780 §2.2)", () => {
  const make = (viewport?: ViewportScale) => {
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the half-res draw's depth peeling asks for it
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const graph = new FrameGraph(scene);
    const target = (name: string) => graph.textureManager.createRenderTargetTexture(name, { size: { width: 401, height: 200 }, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] } });
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    let tasks: FrameGraphTask[] = [];
    try {
      addLowResTasks(graph, scene, { index: 0, camera, size: { width: 401, height: 200 }, objects: { meshes: [], particleSystems: [] }, sceneDepth: target("depth"), color: target("color"), shadowGenerators: [], viewport });
      tasks = added.mock.calls.map(([t]) => t);
    } finally {
      added.mockRestore();
    }
    const task = (name: string) => tasks.find((t) => t.name === name) as FrameGraphPostProcessTask & { onApplyObservable: { notifyObservers(e: unknown): void } };
    /** The `lowResScale` a task's apply step sets. */
    const scale = (name: string) => {
      let set: number[] = [];
      task(name).onApplyObservable.notifyObservers({ setFloat4: (_: string, ...v: number[]) => void (set = v) });
      return set;
    };
    return { task, scale, dispose: () => (graph.dispose(), scene.dispose(), engine.dispose()) };
  };

  it("draws and taps the whole of each target without a viewport (full scale)", () => {
    const { task, scale, dispose } = make();
    try {
      for (const name of ["lowresDepth0", "lowresComposite0"]) expect([task(name).viewport?.width, task(name).viewport?.height]).toEqual([1, 1]);
      expect(scale("lowresDepth0")).toEqual([401 / 201, 200 / 100, 400, 199]); // the full-size depth's last texel
      expect(scale("lowresComposite0")).toEqual([201 / 401, 100 / 200, 200, 99]); // the half-size target's
    } finally {
      dispose();
    }
  });

  it("draws this frame's sub-rectangle and taps only texels drawn in it, read live each frame", () => {
    const viewport = new ViewportScale();
    viewport.configure(401, 200, 1);
    const { task, scale, dispose } = make(viewport);
    try {
      viewport.setScale(0.5);
      const [w, h] = [viewport.width, viewport.height];
      for (const name of ["lowresDepth0", "lowresComposite0"]) expect([task(name).viewport?.width, task(name).viewport?.height]).toEqual([w / 401, h / 200]);
      expect(scale("lowresDepth0").slice(2)).toEqual([w - 1, h - 1]);
      expect(scale("lowresComposite0").slice(2)).toEqual([Math.ceil(w / 2) - 1, Math.ceil(h / 2) - 1]);
      viewport.setScale(1);
      expect(scale("lowresDepth0").slice(2)).toEqual([400, 199]);
    } finally {
      dispose();
    }
  });

  it("clamps its taps to them in both languages", () => {
    for (const name of ["mycoLowResDepthPixelShader", "mycoLowResCompositePixelShader"]) {
      expect(ShaderStore.ShadersStore[name]).toMatch(/ivec2 maxc = min\(textureSize\(\w+, 0\) - ivec2\(1\), ivec2\(lowResScale\.zw\)\);/);
      expect(ShaderStore.ShadersStoreWGSL[name]).toMatch(/let maxc = min\(vec2i\(textureDimensions\(\w+\)\) - vec2i\(1\), vec2i\(uniforms\.lowResScale\.zw\)\);/);
    }
  });
});

describe("which outputs draw at half resolution (ADR 0673)", () => {
  it("is half-set quad and stretched outputs without a material asset", () => {
    expect(outputHalfRes("quad", { resolution: "half", material: "" })).toBe(true);
    expect(outputHalfRes("stretched", { resolution: "half", material: "" })).toBe(true);
    expect(outputHalfRes("quad", { material: "" })).toBe(false);
    expect(outputHalfRes("quad", { resolution: "full", material: "" })).toBe(false);
    expect(outputHalfRes("quad", { resolution: "half", material: "smoke.material.json" })).toBe(false);
    for (const t of ["horizontal", "vertical", "mesh", "trail"] as OutputType[]) expect(outputHalfRes(t, { resolution: "half", material: "" })).toBe(false);
  });
});

function graph(type: OutputType, output: Partial<OutputSettings>): ParticleGraph {
  const g: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
  const sys = systemTemplate(g, "empty", [0, 0]);
  g.systems.push(sys);
  Object.assign(sys.settings, { capacity: 32, simulation: "cpu" });
  const add = (c: "spawn" | "initialize", t: string, inputs: Record<string, number>) => {
    const b = defaultBlock(t, newGraphId(g, "b"));
    Object.assign(b.inputs, inputs);
    sys[c].blocks.push(b);
  };
  add("spawn", "spawn.rate", { rate: 60 });
  add("initialize", "init.lifetime", { lifetime: 1 });
  sys.output.type = type;
  Object.assign(sys.output.settings, output);
  return g;
}

describe("a half-res output's draw (ADR 0673)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let frame: BabylonFrame | null;
  let players: EffectPlayer[];
  let resources: EffectResources[];

  const play = (g: ParticleGraph, host: Partial<EffectHost>) => {
    const res = new EffectResources({ scene, texture: () => Promise.reject(new Error("no textures here")), ...host }, () => {});
    resources.push(res);
    const p = new EffectPlayer(res, compileParticleGraph(g), { name: "fx", state: "playing" });
    expect(p.build()).toBe(true);
    players.push(p);
    return p;
  };
  const meshOf = (p: EffectPlayer) => p.draws[0].meshes[0] as Mesh;
  const fragment = (p: EffectPlayer) => ((meshOf(p).material as ShaderMaterial).shaderPath as { fragmentSource: string }).fragmentSource;

  beforeEach(() => {
    engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    scene = new Scene(engine);
    new FreeCamera("cam", new Vector3(0, 0, -10), scene);
    frame = null;
    players = [];
    resources = [];
  });

  afterEach(() => {
    for (const p of players) p.dispose();
    for (const r of resources) r.dispose();
    frame?.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("draws in the half-res pass with the depth test, blending premultiplied (additive adds)", () => {
    frame = new BabylonFrame(scene);
    const alpha = play(graph("quad", { resolution: "half", blending: "alpha" }), { halfResParticles: () => true });
    expect(drawsAtHalfResolution(meshOf(alpha))).toBe(true);
    expect(meshOf(alpha).material!.alphaMode).toBe(Constants.ALPHA_PREMULTIPLIED_PORTERDUFF);
    expect(fragment(alpha)).toContain("discard;");
    expect(wantsLowResPass(scene)).toBe(true);
    const additive = play(graph("stretched", { resolution: "half", blending: "additive" }), { halfResParticles: () => true });
    expect(drawsAtHalfResolution(meshOf(additive))).toBe(true);
    expect(meshOf(additive).material!.alphaMode).toBe(Constants.ALPHA_ONEONE);
  });

  it("draws full where the tier turns half-res particles off, outside a frame graph, and for other outputs", () => {
    frame = new BabylonFrame(scene);
    const tierOff = play(graph("quad", { resolution: "half", blending: "alpha" }), { halfResParticles: () => false });
    expect(drawsAtHalfResolution(meshOf(tierOff))).toBe(false);
    expect(meshOf(tierOff).material!.alphaMode).toBe(Constants.ALPHA_COMBINE);
    expect(fragment(tierOff)).not.toContain("discard;");
    const noHost = play(graph("quad", { resolution: "half" }), {});
    expect(drawsAtHalfResolution(meshOf(noHost))).toBe(false);
    const full = play(graph("quad", {}), { halfResParticles: () => true });
    expect(drawsAtHalfResolution(meshOf(full))).toBe(false);
    const flat = play(graph("horizontal", { resolution: "half" }), { halfResParticles: () => true });
    expect(drawsAtHalfResolution(meshOf(flat))).toBe(false);
  });

  it("draws full in a scene no frame graph draws (the Particle Graph preview, thumbnails)", () => {
    const p = play(graph("quad", { resolution: "half" }), { halfResParticles: () => true });
    expect(drawsAtHalfResolution(meshOf(p))).toBe(false);
  });

  it("is rebuilt when the tier switches half-res particles on or off", () => {
    frame = new BabylonFrame(scene);
    let on = true;
    const res = new EffectResources({ scene, texture: () => Promise.reject(new Error("no textures here")), halfResParticles: () => on }, () => {});
    resources.push(res);
    const program = compileParticleGraph(graph("quad", { resolution: "half" }));
    const p = new EffectPlayer(res, program, { name: "fx", state: "playing" });
    players.push(p);
    expect(p.build()).toBe(true);
    const before = meshOf(p);
    expect(drawsAtHalfResolution(before)).toBe(true);
    const key = res.buildKey(program);
    on = false;
    expect(res.buildKey(program)).not.toBe(key);
    expect(p.build(res.buildKey(program))).toBe(true);
    expect(meshOf(p)).not.toBe(before);
    expect(drawsAtHalfResolution(meshOf(p))).toBe(false);
    // The old mesh left the half-res set when it was disposed.
    expect(drawsAtHalfResolution(before)).toBe(false);
  });
});
