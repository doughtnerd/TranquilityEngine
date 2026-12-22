// ADR 0785 §4: Panini, data-driven lens flares, the screen-space lens flare and film grain on the Babylon backend,
// headless: which settings turn each on (`resolvePostEffects`), the feature that gathers the World's flares and answers
// the `post` slot (`postFeatures.ts`), and the passes the frame graph builds from them (`postChain.ts`), down to the
// finish pass's values.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { defaultGraphics } from "../core/graphics";
import { World } from "../core/World";
import { Assets, Engine, GameObject, Graphics, Light, SceneManager } from "../index";
import type { FrameGraphExposedPostProcessTask } from "../render/babylon/autoExposure";
import type { CameraView } from "../render/babylon/cameraView";
import { FINISH_SHADER } from "../render/babylon/finishShader";
import { BabylonFrame } from "../render/babylon/frameGraph";
import type { FrameGraphLensFlareTask } from "../render/babylon/lensFlarePass";
import { BabylonPostFeatures, POST_FEATURES_SPEC } from "../render/babylon/postFeatures";
import "../render/babylon/viewValues";
import { LensFlare } from "../render/components";
import { grainSeed, grainSize, grainTextureOffset } from "../render/filmGrain";
import { noPlannedPasses, resolvePostEffects, SSLF_DEFAULTS, type PostEffects, type PostSettings } from "../render/postEffects";
import type { FeatureSyncContext } from "../render/babylon/feature";

const [low, , high, ultra] = defaultGraphics().tiers;

const settings = (over: Partial<PostSettings> = {}): PostSettings => ({
  enabled: true,
  toneMapping: "agx",
  exposure: 1,
  bloom: false,
  bloomIntensity: 1,
  bloomThreshold: 0.9,
  bloomRadius: 0.85,
  ambientOcclusion: false,
  aoIntensity: 2,
  aoRadius: 1,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  hue: 0,
  lut: "",
  lutIntensity: 1,
  vignette: false,
  vignetteDarkness: 0.5,
  vignetteOffset: 0.5,
  depthOfField: false,
  focusDistance: 10,
  focusRange: 5,
  bokehScale: 2,
  chromaticAberration: false,
  chromaticAberrationAmount: 0.002,
  motionBlur: false,
  motionBlurIntensity: 0.5,
  motionBlurSamples: 16,
  screenSpaceReflections: false,
  ssrIntensity: 1,
  ssrMaxDistance: 50,
  ssrThickness: 0.5,
  screenSpaceGI: false,
  ssgiIntensity: 1,
  ssgiRadius: 5,
  ...over,
});
const composer = (over: Partial<PostSettings>, tier = ultra!) => resolvePostEffects(settings(over), tier).composer;

describe("which settings turn the §4 effects on (resolvePostEffects)", () => {
  it("Panini: on with a distance above 0, with its distance and crop; off when unticked, at 0, or without post-processing", () => {
    expect(composer({ panini: true, paniniDistance: 0.6, paniniCropToFit: 0.25 })!.panini).toEqual({ distance: 0.6, cropToFit: 0.25 });
    expect(composer({ panini: true })!.panini).toEqual({ distance: 1, cropToFit: 1 });
    expect(composer({ panini: true, paniniDistance: 2, paniniCropToFit: -1 })!.panini).toEqual({ distance: 1, cropToFit: 0 });
    expect(composer({ panini: false, paniniDistance: 1 })?.panini ?? null).toBeNull();
    expect(composer({ panini: true, paniniDistance: 0 })?.panini ?? null).toBeNull();
    expect(composer({ panini: true }, low!)?.panini ?? null).toBeNull();
    expect(composer({ panini: true, enabled: false })?.panini ?? null).toBeNull();
  });

  it("film grain: each preset and custom with its texture; off, custom without a texture, or at intensity 0 give none", () => {
    for (const type of ["fine", "medium", "large"] as const) {
      expect(composer({ filmGrain: type, filmGrainIntensity: 0.5, filmGrainResponse: 0.25, filmGrainTexture: "ignored.png" })!.filmGrain).toEqual({ type, texture: "", intensity: 0.5, response: 0.25 });
    }
    expect(composer({ filmGrain: "custom", filmGrainTexture: "grain/tile.png" })!.filmGrain).toEqual({ type: "custom", texture: "grain/tile.png", intensity: 0.3, response: 0.8 });
    expect(composer({ filmGrain: "custom", filmGrainTexture: "" })?.filmGrain ?? null).toBeNull();
    expect(composer({ filmGrain: "off" })?.filmGrain ?? null).toBeNull();
    expect(composer({ filmGrain: "medium", filmGrainIntensity: 0 })?.filmGrain ?? null).toBeNull();
    expect(composer({ filmGrain: "medium" }, low!)?.filmGrain ?? null).toBeNull();
  });

  it("the screen-space lens flare: only with bloom, on a tier that allows it, with its settings in linear colour and degrees", () => {
    const sslf = composer({ bloom: true, screenSpaceLensFlare: true, sslfIntensity: 2, sslfTint: { r: 0.5, g: 1, b: 0 } as never, sslfStreakAngle: 45, sslfChromaticAberration: 0.5 })!.sslf!;
    expect(sslf.intensity).toBe(2);
    expect(sslf.tint[0]).toBeCloseTo(Math.pow(0.5, 2.2), 12);
    expect(sslf.tint.slice(1)).toEqual([1, 0]);
    expect(sslf).toMatchObject({ regular: 1, reversed: 1, warped: 1, streaks: 1, streakLength: 0.5, streakAngle: 45, streakThreshold: 0.25, chromaticAberration: 0.5 });
    expect(composer({ bloom: false, screenSpaceLensFlare: true })?.sslf ?? null).toBeNull();
    expect(composer({ bloom: true, screenSpaceLensFlare: false })?.sslf ?? null).toBeNull();
    expect(composer({ bloom: true, screenSpaceLensFlare: true, sslfIntensity: 0 })?.sslf ?? null).toBeNull();
    expect(composer({ bloom: true, screenSpaceLensFlare: true }, { ...high!, screenSpaceLensFlare: false })?.sslf ?? null).toBeNull();
    expect(SSLF_DEFAULTS.bloomMipBias).toBe(1);
  });
});

const FLARE = { format: "myco.lensflare@1", elements: [{ type: "circle", position: 0, scale: 0.2 }] };

/** A headless World (`Engine`) beside a NullEngine scene that holds the feature. */
function world() {
  const files: Record<string, unknown> = { "s.json": { format: "myco.scene@1", nodes: [] }, "flares/sun.lensflare.json": FLARE, "flares/bad.lensflare.json": { format: "other@1" } };
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  return files;
}

const ctx = { view: null, viewCamera: null, ready: true, probeMeshes: () => [] } as FeatureSyncContext;

describe("the post features' render feature (postFeatures.ts)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let feature: BabylonPostFeatures;
  const warnOnce = vi.fn();
  const texture = vi.fn((_path: string, _use?: string): BaseTexture | null => null);

  beforeEach(async () => {
    world();
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    warnOnce.mockClear();
    texture.mockClear();
    feature = new BabylonPostFeatures({ scene, materials: { texture } as never, warnOnce });
  });

  afterEach(() => {
    feature.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const flare = (path = "flares/sun.lensflare.json", light?: Record<string, unknown>) => {
    const node = GameObject.create("flare");
    node.transform!.position.set(0, 0, 10);
    if (light) node.addBehavior(Light, light);
    return node.addBehavior(LensFlare, { flare: path });
  };
  const sync = () => {
    engine.step(1 / 60);
    feature.sync(World.require(), ctx);
  };
  const view = (e: Partial<PostEffects> | null): CameraView => ({ effects: e as PostEffects, overdraw: false }) as CameraView;

  it("is an eager built-in for LensFlare in the effects phase", () => {
    expect(POST_FEATURES_SPEC).toMatchObject({ phase: "effects", types: [LensFlare], lazy: false });
  });

  it("asks for lens flares only while a flare with a readable asset is active, and for Panini and SSLF from the camera", () => {
    sync();
    expect(feature.request(view(null), 0)).toBeNull();
    expect(feature.request(view({ panini: { distance: 1, cropToFit: 1 } }), 0)).toEqual({ lensFlares: false, sslf: false, panini: true });
    const sslf = { intensity: 1 } as PostEffects["sslf"];
    expect(feature.request(view({ sslf, bloom: { intensity: 1, threshold: 1, radius: 1 } }), 0)).toEqual({ lensFlares: false, sslf: true, panini: false });
    expect(feature.request(view({ sslf, bloom: null }), 0)).toBeNull(); // SSLF reads bloom's mips
    const f = flare();
    sync();
    const asked = feature.request(view(null), 0);
    expect(asked).toEqual({ lensFlares: true, sslf: false, panini: false });
    expect(feature.request(view(null), 1)).toBe(asked); // kept: no allocation per frame
    f.enabled = false;
    sync();
    expect(feature.request(view(null), 0)).toBeNull();
  });

  it("skips a flare whose asset is missing or bad (warned once), on a disabled light, or with no asset", () => {
    flare("flares/missing.lensflare.json");
    flare("");
    sync();
    sync();
    expect(feature.request(view(null), 0)).toBeNull();
    expect(warnOnce).toHaveBeenCalledTimes(1);
    flare("flares/bad.lensflare.json");
    sync();
    expect(feature.request(view(null), 0)).toBeNull();
    const lit = flare("flares/sun.lensflare.json", { type: "point" });
    lit.node.getComponent(Light)!.enabled = false;
    sync();
    expect(feature.request(view(null), 0)).toBeNull();
    lit.node.getComponent(Light)!.enabled = true;
    sync();
    expect(feature.request(view(null), 0)?.lensFlares).toBe(true);
  });

  it("reads the asset again once the editor saves it", () => {
    const files = world();
    const f = flare();
    sync();
    expect(feature.request(view(null), 0)?.lensFlares).toBe(true);
    files["flares/sun.lensflare.json"] = { format: "myco.lensflare@1", elements: [] };
    Assets.clearSources();
    Assets.addSource(Assets.fromObject(files));
    sync();
    expect(feature.request(view(null), 0)?.lensFlares).toBe(true); // cached until told
    Assets.notifyChanged("flares/sun.lensflare.json");
    sync();
    expect(feature.request(view(null), 0)).toBeNull(); // no elements: nothing to draw
    void f;
  });

  it("gives custom grain's texture through the material library as data, and keeps the World's frame count", () => {
    expect(feature.texture("")).toBeNull();
    feature.texture("grain/tile.png");
    expect(texture).toHaveBeenCalledWith("grain/tile.png", "graphData");
    sync();
    const a = feature.frame;
    sync();
    expect(feature.frame).toBe(a + 1);
    expect(feature.frame).toBe(World.require().time.frameCount);
  });
});

/** A frame on a NullEngine with one camera (as framePasses.test.ts), the graph's tasks seen as they are added. */
function frameSetup(e: PostEffects, feature: (scene: Scene) => BabylonPostFeatures | null, tier = "Ultra", upscaling: typeof Graphics.upscaling = null) {
  const engine = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
  const scene = new Scene(engine);
  const camera = new TargetCamera("c", Vector3.Zero(), scene);
  camera.setTarget(new Vector3(0, 0, 1));
  camera.fov = 1.6; // wide enough for Panini (above 60° horizontally)
  const post = feature(scene);
  const frame = new BabylonFrame(scene);
  const view: CameraView = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: e, toneMapping: "agx", exposure: 1 };
  const before = { tier: Graphics.quality, mode: Graphics.upscaling };
  Graphics._apply(tier);
  Graphics.upscaling = upscaling;
  const added = vi.spyOn(FrameGraph.prototype, "addTask");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const names = () => added.mock.calls.map(([t]) => t.name);
  const named = <T = FrameGraphTask>(name: string): T => added.mock.calls.map(([t]) => t).find((t) => t.name === name) as T;
  const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
  const run = vi.spyOn(scene, "render").mockImplementation(() => {});
  const draw = async () => {
    frame.render([view], [], [], 1);
    await vi.waitFor(() => expect(frame.ready).toBe(true));
  };
  /** The finish pass's float4 values, as its effect is given them. */
  const finish = () => {
    const values: Record<string, number[]> = {};
    const textures: Record<string, unknown> = {};
    const effect = { setFloat4: (n: string, x: number, y: number, z: number, w: number) => (values[n] = [x, y, z, w]), setTexture: (n: string, t: unknown) => (textures[n] = t) } as unknown as Effect;
    named<FrameGraphExposedPostProcessTask>("finish0").onApplyObservable.notifyObservers(effect);
    return { values, textures };
  };
  cleanups.push(() => {
    build.mockRestore();
    run.mockRestore();
    added.mockRestore();
    logged.mockRestore();
    frame.dispose();
    post?.dispose();
    scene.dispose();
    engine.dispose();
    Graphics._apply(before.tier);
    Graphics.upscaling = before.mode;
  });
  return { scene, camera, view, names, named, draw, finish, post };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const effects = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });
const bloom = { intensity: 1, threshold: 0.9, radius: 0.85 };
const sslf = { intensity: 1, tint: [1, 1, 1] as [number, number, number], regular: 1, reversed: 1, warped: 1, streaks: 1, streakLength: 0.5, streakAngle: 0, streakThreshold: 0.25, chromaticAberration: 0 };
const panini = { distance: 1, cropToFit: 1 };

describe("the post chain's §4 passes (postChain.ts, through the frame graph)", () => {
  let engine: Engine;
  beforeEach(async () => {
    world();
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
  });
  afterEach(() => engine.dispose());

  /** The feature on `scene`, synced with one flare in the World. */
  const withFlare = (scene: Scene) => {
    const f = new BabylonPostFeatures({ scene, materials: { texture: () => null } as never, warnOnce: () => {} });
    const node = GameObject.create("flare");
    node.transform!.position.set(0, 0, 10);
    node.addBehavior(LensFlare, { flare: "flares/sun.lensflare.json" });
    engine.step(1 / 60);
    f.sync(World.require(), ctx);
    return f;
  };

  it("adds nothing of §4 with every effect off", async () => {
    const s = frameSetup(effects({ bloom }), (scene) => new BabylonPostFeatures({ scene, materials: { texture: () => null } as never, warnOnce: () => {} }));
    await s.draw();
    for (const n of ["lensFlareOcclusion0", "panini0", "lensFlare0", "sslf0"]) expect(s.names()).not.toContain(n);
    const f = s.finish().values;
    expect(f.grain![0]).toBe(0);
    expect(f.sslfMix![0]).toBe(0);
  });

  it("orders occlusion (before the upscaler), Panini, the flares (into Panini's target), bloom with SSLF, then the finish", async () => {
    const s = frameSetup(effects({ antialias: "taa", bloom, sslf, panini }), withFlare, "Ultra", "quality");
    await s.draw();
    const names = s.names();
    const at = (n: string) => names.indexOf(n);
    for (const n of ["lensFlareOcclusion0", "upscale0", "panini0", "lensFlare0", "sslf0", "finish0"]) expect(at(n)).toBeGreaterThanOrEqual(0);
    expect(at("lensFlareOcclusion0")).toBeLessThan(at("upscale0"));
    expect(at("upscale0")).toBeLessThan(at("panini0"));
    expect(at("panini0")).toBeLessThan(at("lensFlare0"));
    expect(at("lensFlare0")).toBeLessThan(at("sslf0"));
    expect(at("sslf0")).toBeLessThan(at("finish0"));
    const p = s.named<FrameGraphExposedPostProcessTask>("panini0");
    expect(s.named<FrameGraphLensFlareTask>("lensFlare0").outputTexture).toBe(p.outputTexture); // in place
    const finish = s.named<FrameGraphExposedPostProcessTask>("finish0");
    expect(finish.handles.map((h) => h.name)).toContain("sslfSampler");
    await s.draw();
    expect(s.finish().values.sslfMix![0]).toBe(1);
    expect(p.disabled).toBe(false);
  });

  it("holds Panini for the view's slot (ADR 0821): a camera without it draws a copy, and the cut to one with it builds nothing", async () => {
    const s = frameSetup(effects(), (scene) => new BabylonPostFeatures({ scene, materials: { texture: () => null } as never, warnOnce: () => {} }));
    s.view.planned = { ...noPlannedPasses(), panini: true };
    await s.draw();
    const p = s.named<FrameGraphExposedPostProcessTask>("panini0");
    const tasks = s.names().length;
    await s.draw();
    expect(p.disabled).toBe(true);
    s.view.effects = effects({ panini });
    await s.draw();
    expect(p.disabled).toBe(false);
    s.view.effects = effects();
    await s.draw();
    expect(p.disabled).toBe(true);
    expect(s.names().length).toBe(tasks);
  });

  it("draws the flares into their own copy without Panini; skips Panini (a copy) when the camera is too narrow", async () => {
    const s = frameSetup(effects({ panini }), withFlare);
    await s.draw();
    const p = s.named<FrameGraphExposedPostProcessTask>("panini0");
    await s.draw();
    expect(p.disabled).toBe(false);
    s.camera.fov = 0.5;
    await s.draw();
    expect(p.disabled).toBe(true);
    cleanups.splice(0).forEach((c) => c());
    const t = frameSetup(effects(), withFlare);
    await t.draw();
    expect(t.names()).not.toContain("panini0");
    const flares = t.named<FrameGraphLensFlareTask>("lensFlare0");
    expect(t.named<FrameGraphExposedPostProcessTask>("finish0").sourceTexture).toBe(flares.outputTexture);
    // Its own target: no task before it wrote that texture.
    const names = t.names();
    for (const n of names.slice(0, names.indexOf("lensFlare0"))) expect((t.named<{ outputTexture?: unknown }>(n).outputTexture)).not.toBe(flares.outputTexture);
    await t.draw();
    // Each flare's circle (two nodes now: one per setup), laid out by the occlusion slot's update from the camera as it is.
    expect(flares.view?.count).toBe(2);
  });

  it("takes a flare's occlusion from this frame alone on a camera cut, not blended with the last shot's (ADR 0821)", async () => {
    const { LensFlareView } = await import("../render/babylon/lensFlarePass");
    const { occlusionBlend } = await import("../render/babylon/lensFlareOcclusion");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
      const camera = new TargetCamera("c", Vector3.Zero(), scene);
      const occlusion = { data: new Float32Array(1024), blend: 0, upload: () => {} }; // the occlusion task as the layout uses it
      const view = new LensFlareView(occlusion as never);
      view.update(camera, [], 0, 1 / 60);
      expect(occlusion.blend).toBeCloseTo(occlusionBlend(1 / 60), 6);
      expect(occlusion.blend).toBeLessThan(1);
      view.update(camera, [], 0, 1 / 60, true);
      expect(occlusion.blend).toBe(1);
    } finally {
      engine.dispose();
    }
  });

  it("plans no SSLF without bloom, and binds a placeholder for its sampler", async () => {
    const s = frameSetup(effects({ sslf }), (scene) => new BabylonPostFeatures({ scene, materials: { texture: () => null } as never, warnOnce: () => {} }));
    await s.draw();
    expect(s.names()).not.toContain("sslf0");
    const f = s.finish();
    expect(f.values.sslfMix![0]).toBe(0);
    expect(f.textures.sslfSampler).toBeTruthy();
  });

  it("sets film grain's values per preset from the output height and the frame count, and custom grain's tile once loaded", async () => {
    let tile: BaseTexture | null = null;
    let feature: BabylonPostFeatures | null = null;
    const s = frameSetup(effects({ filmGrain: { type: "fine", texture: "", intensity: 0.4, response: 0.6 } }), (scene) => (feature = new BabylonPostFeatures({ scene, materials: { texture: () => tile } as never, warnOnce: () => {} })));
    engine.step(1 / 60);
    feature!.sync(World.require(), ctx);
    await s.draw();
    for (const type of ["fine", "medium", "large"] as const) {
      s.view.effects!.filmGrain = { type, texture: "", intensity: 0.4, response: 0.6 };
      await s.draw();
      const g = s.finish().values;
      expect(g.grain![0]).toBeCloseTo(0.4, 6);
      expect(g.grain![1]).toBeCloseTo(0.6, 6);
      expect(g.grain![2]).toBeCloseTo(grainSize(type, 360), 9);
      expect(g.grain![3]).toBe(grainSeed(feature!.frame));
      expect(g.grainTexture![0]).toBe(0);
    }
    // Custom: none until the tile loads, then the tile at this frame's offset.
    s.view.effects!.filmGrain = { type: "custom", texture: "grain/tile.png", intensity: 0.4, response: 0.6 };
    await s.draw();
    expect(s.finish().values.grain![0]).toBe(0);
    tile = { getSize: () => ({ width: 64, height: 64 }) } as unknown as BaseTexture;
    await s.draw();
    const c = s.finish();
    const offset = [0, 0];
    grainTextureOffset(feature!.frame, 64, offset);
    expect(c.values.grain![0]).toBeCloseTo(0.4, 6);
    expect(c.values.grainTexture).toEqual([1, 64, offset[0], offset[1]]);
    expect(c.textures.grainSampler).toBe(tile);
    // The same frame gives the same grain (frozen clock); the next frame moves it.
    const seed = c.values.grain![3];
    await s.draw();
    expect(s.finish().values.grain![3]).toBe(seed);
    engine.step(1 / 60);
    feature!.sync(World.require(), ctx);
    await s.draw();
    expect(s.finish().values.grain![3]).toBe(grainSeed(feature!.frame));
    expect(s.finish().values.grain![3]).not.toBe(seed);
  });
});

describe("the finish pass's film grain (finishShader.ts)", () => {
  it("adds grain after tone mapping and before the sRGB encode, per output pixel, in both languages", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${FINISH_SHADER}PixelShader`]!;
    const glsl = ShaderStore.ShadersStore[`${FINISH_SHADER}PixelShader`]!;
    for (const t of [wgsl, glsl]) {
      const body = t.slice(t.indexOf("displayColor("));
      const tone = body.search(/agx\(c\)/);
      const grain = body.indexOf("mycoFilmGrain(");
      const encode = body.indexOf("srgb(c)");
      expect(tone).toBeGreaterThan(0);
      expect(grain).toBeGreaterThan(tone);
      expect(encode).toBeGreaterThan(grain);
      expect(t).toContain("sslfSampler");
    }
    expect(wgsl).toContain("displayColor(c, floor(input.position.xy))");
    expect(glsl).toContain("displayColor(c, floor(gl_FragCoord.xy))");
  });
});
