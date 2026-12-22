// ADR 0785 §8: the feature slots in the Babylon frame graph (`framePasses.ts`), without a GPU: an empty slot changes no
// camera's graph; a provider is asked each frame and its tasks are added where the plan puts them; the DBuffer's patched
// targets reach the passes after it; and ADR 0780 §1.4's composition channel reads the geometry pass's linear motion.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphAmbientOcclusionTask } from "../render/babylon/ambientOcclusionPass";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { InternalTexture, InternalTextureSource } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { CameraView } from "../render/babylon/cameraView";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { provideFramePasses, type DBufferFramePasses, type PlanarFramePasses, type PostFramePasses } from "../render/babylon/framePasses";
import type { FrameGraphReactiveMaskTask } from "../render/babylon/reactiveMask";
import { ambientOcclusionMask } from "../render/babylon/sceneDepthRegistry";
import { sceneJitter } from "../render/babylon/taaJitter";
import "../render/babylon/viewValues";
import { Graphics } from "../render/Graphics";
import type { DBufferRequest, PlanarRequest } from "../render/passPlan";
import { noPlannedPasses, type PostEffects } from "../render/postEffects";
import type { FrameGraphSSGITask } from "../render/babylon/ssgiPasses";
import type { FrameGraphMycoTAATask } from "../render/babylon/temporalAA";
import type { FrameGraphMycoUpscaleTask } from "../render/babylon/upscaler";

const effects = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });
const ssr = { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "medium" as const };
const ao = { intensity: 1, radius: 1, quality: "medium" as const };

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

/** A frame on a NullEngine with one camera; the graph's tasks are seen as they are added (its GPU build fails there). */
function setup(e: PostEffects, tier = "Ultra", upscaling: typeof Graphics.upscaling = null) {
  const engine = new NullEngine({ renderWidth: 640, renderHeight: 360, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
  const scene = new Scene(engine);
  const camera = new TargetCamera("c", Vector3.Zero(), scene);
  const frame = new BabylonFrame(scene);
  const view: CameraView = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: e, toneMapping: "agx", exposure: 1 };
  const before = { tier: Graphics.quality, mode: Graphics.upscaling };
  Graphics._apply(tier);
  Graphics.upscaling = upscaling;
  const added = vi.spyOn(FrameGraph.prototype, "addTask");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const names = () => added.mock.calls.map(([t]) => t.name);
  const named = <T = FrameGraphTask>(name: string): T => added.mock.calls.map(([t]) => t).find((t) => t.name === name) as T;
  const graph = () => added.mock.contexts.at(-1) as FrameGraph;
  // A NullEngine can't build the graph's textures or run its passes: the graph goes live without them.
  const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
  const run = vi.spyOn(scene, "render").mockImplementation(() => {});
  const draw = async () => {
    frame.render([view], [], [], 1);
    await vi.waitFor(() => expect(frame.ready).toBe(true));
  };
  /** The jitter and viewport the camera's passes draw with while `task`'s pass draws. */
  const during = (task: FrameGraphObjectRendererTask) => {
    const r = task.objectRenderer;
    r.onInitRenderingObservable.notifyObservers(r);
    const seen = { jitter: sceneJitter(scene).asArray(), viewport: { width: camera.viewport.width, height: camera.viewport.height } };
    r.onFinishRenderingObservable.notifyObservers(r);
    return seen;
  };
  cleanup = () => {
    build.mockRestore();
    run.mockRestore();
    added.mockRestore();
    logged.mockRestore();
    frame.dispose();
    scene.dispose();
    engine.dispose();
    Graphics._apply(before.tier);
    Graphics.upscaling = before.mode;
  };
  return { engine, scene, camera, view, added, names, named, graph, draw, during };
}

/** A texture of the graph being built, standing in for one a feature's task writes. */
const target = (graph: FrameGraph, name: string): FrameGraphTextureHandle =>
  graph.textureManager.createRenderTargetTexture(name, { size: { width: 4, height: 4 }, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] } });

describe("an empty feature slot", () => {
  it("changes no camera's graph: the same tasks, and no rebuild once a provider asks for nothing", async () => {
    const plain = setup(effects({ ssr, ambientOcclusion: ao }));
    await plain.draw();
    const expected = plain.names();
    cleanup!();
    const s = setup(effects({ ssr, ambientOcclusion: ao }));
    const none: DBufferFramePasses = { request: vi.fn(() => null), add: vi.fn() };
    const remove = provideFramePasses(s.scene, "dbuffer", none);
    await s.draw();
    expect(s.names()).toEqual(expected);
    expect(none.request).toHaveBeenCalledTimes(1);
    expect(none.add).not.toHaveBeenCalled();
    const built = s.added.mock.calls.length;
    await s.draw();
    remove();
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built); // the same plan's key both times: no task added again
  });
});

describe("the DBuffer's slot (§6)", () => {
  it("adds its tasks after the geometry pass with the unpatched targets, and every later reader takes the patched ones", async () => {
    const s = setup(effects({ ssr, ambientOcclusion: ao }));
    const request: DBufferRequest = { tint: true };
    let seen: Record<string, FrameGraphTextureHandle> | null = null;
    let names: string[] = [];
    const patched: { normal?: FrameGraphTextureHandle; reflectivity?: FrameGraphTextureHandle; albedo?: FrameGraphTextureHandle } = {};
    const update = vi.fn();
    provideFramePasses(s.scene, "dbuffer", {
      request: () => request,
      add: (graph, _scene, o) => {
        names = s.names();
        seen = { ...o.geometry };
        expect(Object.isFrozen(o.geometry)).toBe(true);
        expect(o.plan.dbuffer).toEqual({ tint: true });
        patched.normal = target(graph, "dbNormal");
        patched.reflectivity = target(graph, "dbReflectivity");
        return { reads: [patched.normal], patched, update };
      },
    });
    await s.draw();
    const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
    expect(names.at(-1)).toBe("geometry0");
    expect(seen!.geometryViewNormalTexture).toBe(geometry.geometryViewNormalTexture);
    expect(seen!.geometryViewDepthTexture).toBe(geometry.geometryViewDepthTexture);
    expect(s.named<FrameGraphAmbientOcclusionTask>("ao0").normalTexture).toBe(patched.normal);
    const reflections = s.named<{ normalTexture: FrameGraphTextureHandle; reflectivityTexture: FrameGraphTextureHandle; depthTexture: FrameGraphTextureHandle }>("ssr0");
    expect(reflections.normalTexture).toBe(patched.normal);
    expect(reflections.reflectivityTexture).toBe(patched.reflectivity);
    expect(reflections.depthTexture).toBe(geometry.geometryViewDepthTexture);
    expect(s.named<{ reads: FrameGraphTextureHandle[] }>("render0").reads).toContain(patched.normal);
    expect(update).not.toHaveBeenCalled(); // the frame that built the graph draws nothing
    await s.draw();
    expect(update).toHaveBeenCalledWith(s.view);
    await s.draw();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("jitters its decal draw with the render pass, and fits it to the upscaler's sub-rectangle (ADR 0780)", async () => {
    const s = setup(effects({ antialias: "taa" }), "Ultra", "performance");
    let draw: FrameGraphObjectRendererTask | null = null;
    provideFramePasses(s.scene, "dbuffer", {
      request: () => ({ tint: false }),
      add: (graph, scene) => {
        draw = new FrameGraphObjectRendererTask("dbuffer0", graph, scene);
        return { reads: [], patched: {}, jittered: [draw] };
      },
    });
    await s.draw();
    await s.draw();
    const decals = s.during(draw!);
    const render = s.during(s.named<FrameGraphObjectRendererTask>("render0"));
    expect(render.jitter.some((x) => x !== 0)).toBe(true);
    expect(decals).toEqual(render);
  });
});

describe("the planar and post slots (§1, §4)", () => {
  it("adds the planar views with their plan, and the flares' occlusion from the view depth before the upscaler", async () => {
    const s = setup(effects({ antialias: "taa", bloom: { intensity: 1, threshold: 0.9, radius: 0.85 } }), "Ultra", "quality");
    const planar: PlanarRequest = { views: 2, scale: 0.5, msaa: true };
    const views: PlanarFramePasses = { request: () => planar, views: () => [], add: vi.fn(() => ({ reads: [] })), debug: () => false };
    const occlusion = vi.fn((graph: FrameGraph) => ({ reads: [target(graph, "flareOcclusion")] }));
    const flares = { lensFlares: true, sslf: true, panini: false };
    const post: PostFramePasses = { request: () => flares, addOcclusion: (graph, _scene, o) => {
      expect(o.depth).toBe(s.named<FrameGraphGeometryRendererTask>("geometry0").geometryViewDepthTexture);
      expect(s.names()).not.toContain("upscale0");
      return occlusion(graph);
    } };
    provideFramePasses(s.scene, "planar", views);
    provideFramePasses(s.scene, "post", post);
    await s.draw();
    expect(views.add).toHaveBeenCalledTimes(1);
    const o = (views.add as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(o.planar).toMatchObject({ views: 2, scale: 0.5 });
    expect(o.planar.view.passes).toEqual(["clear", "render"]);
    expect(occlusion).toHaveBeenCalledTimes(1);
    expect(s.names()).toContain("upscale0");
  });
});

describe("the many-lights slot (ADR 0783 §1)", () => {
  it("is empty off WebGPU: no task, even on Ultra with TAA", async () => {
    const s = setup(effects({ antialias: "taa" }));
    await s.draw();
    expect(s.names()).toContain("render0");
    expect(s.names().some((n) => n.startsWith("manyLights"))).toBe(false);
  });

  it("adds the pass after the geometry pass and the DBuffer, with the patched targets, before the render pass that keeps them", async () => {
    const s = setup(effects({ antialias: "taa" }));
    const patched: { normal?: FrameGraphTextureHandle } = {};
    provideFramePasses(s.scene, "dbuffer", {
      request: () => ({ tint: false }),
      add: (graph) => {
        patched.normal = target(graph, "dbNormal");
        return { reads: [], patched };
      },
    });
    const plan = Object.freeze({ quality: "high" as const, rg11b10: false });
    let names: string[] = [];
    let seen: { geometry: Record<string, FrameGraphTextureHandle>; manyLights: unknown } | null = null;
    const update = vi.fn();
    const add = vi.fn((graph: FrameGraph, _scene: Scene, o: { geometry: Readonly<Record<string, FrameGraphTextureHandle>>; manyLights: unknown }) => {
      names = s.names();
      seen = { geometry: { ...o.geometry }, manyLights: o.manyLights };
      return { reads: [o.geometry.geometryViewNormalTexture!, o.geometry.geometryReflectivityTexture!], update };
    });
    provideFramePasses(s.scene, "manyLights", { request: () => plan, add });
    await s.draw();
    expect(add).toHaveBeenCalledTimes(1);
    expect(names).toContain("geometry0");
    expect(names).not.toContain("render0");
    const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
    expect(seen!.manyLights).toEqual(plan);
    expect(seen!.geometry.geometryViewNormalTexture).toBe(patched.normal);
    expect(seen!.geometry.geometryViewDepthTexture).toBe(geometry.geometryViewDepthTexture);
    expect(seen!.geometry.geometryLinearVelocityTexture).toBe(geometry.geometryLinearVelocityTexture);
    // The plan gives the pass its surface: normals, reflectivity and motion.
    const types = geometry.textureDescriptions.map((d) => d.type);
    for (const t of [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE, Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE]) expect(types).toContain(t);
    const reads = s.named<{ reads: FrameGraphTextureHandle[] }>("render0").reads;
    expect(reads).toContain(patched.normal);
    expect(reads).toContain(geometry.geometryReflectivityTexture);
    await s.draw();
    expect(update).toHaveBeenCalledWith(s.view);
  });

  it("isn't added without TAA (the pass's noise needs it)", async () => {
    const s = setup(effects());
    const add = vi.fn();
    provideFramePasses(s.scene, "manyLights", { request: () => ({ quality: "medium", rg11b10: false }), add });
    await s.draw();
    expect(add).not.toHaveBeenCalled();
  });
});

describe("dynamic GI's slot (ADR 0784 §6–§8)", () => {
  it("is empty off WebGPU: no task, even on Ultra with TAA", async () => {
    const s = setup(effects({ antialias: "taa" }));
    await s.draw();
    expect(s.names().some((n) => /^gi\d|^giColorHistory/.test(n))).toBe(false);
  });

  it("adds the gather after the many-lights pass and before the render pass, and the colour history after the opaque copy, before the blended queues", async () => {
    const s = setup(effects({ antialias: "taa", ssgi: { intensity: 1, radius: 5, quality: "low" } }));
    const order: string[] = [];
    provideFramePasses(s.scene, "manyLights", { request: () => ({ quality: "medium", rg11b10: false }), add: () => (order.push("manyLights"), { reads: [] }) });
    const plan = Object.freeze({ gather: "adaptiveProbes" as const, reflections: "quarter" as const });
    let gatherNames: string[] = [];
    let historyNames: string[] = [];
    let opaque: FrameGraphTextureHandle | null = null;
    const update = vi.fn();
    const add = vi.fn((_graph: FrameGraph, _scene: Scene, o: { gi: unknown; geometry: Readonly<Record<string, FrameGraphTextureHandle>> }) => {
      gatherNames = s.names();
      order.push("gi");
      expect(o.gi).toEqual(plan);
      return { reads: [o.geometry.geometryViewNormalTexture!], update };
    });
    const addHistory = vi.fn((_graph: FrameGraph, _scene: Scene, o: { opaque: FrameGraphTextureHandle }) => {
      historyNames = s.names();
      opaque = o.opaque;
      return { reads: [] };
    });
    provideFramePasses(s.scene, "gi", { request: () => plan, add, addHistory });
    await s.draw();
    expect(add).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["manyLights", "gi"]);
    expect(gatherNames).toContain("geometry0");
    expect(gatherNames).not.toContain("render0");
    // SSGI gives way to the gather; the opaque image is copied every frame, and the history added after the copy.
    expect(s.names().some((n) => n.startsWith("ssgi"))).toBe(false);
    expect(historyNames).toContain("sceneColor0");
    expect(historyNames).not.toContain("renderTransparent0");
    expect(opaque).toBe(s.named<{ outputTexture: FrameGraphTextureHandle }>("sceneColor0").outputTexture);
    const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
    expect(s.named<{ reads: FrameGraphTextureHandle[] }>("render0").reads).toContain(geometry.geometryViewNormalTexture);
    await s.draw();
    expect(update).toHaveBeenCalledWith(s.view);
  });

  it("isn't added without TAA", async () => {
    const s = setup(effects());
    const add = vi.fn();
    provideFramePasses(s.scene, "gi", { request: () => ({ gather: "screenProbes", reflections: "off" }), add, addHistory: vi.fn() });
    await s.draw();
    expect(add).not.toHaveBeenCalled();
  });
});

describe("the reactive mask's composition channel (ADR 0780 §1.4)", () => {
  it("reads the materials' reactive from an RGBA linear motion target on an upscaling camera", async () => {
    const s = setup(effects({ antialias: "taa" }), "Ultra", "quality");
    await s.draw();
    const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
    expect(s.named<FrameGraphReactiveMaskTask>("reactive0").compositionTexture).toBe(geometry.geometryLinearVelocityTexture);
    const linear = geometry.textureDescriptions.find((d) => d.type === Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
    expect(linear?.textureFormat).toBe(Constants.TEXTUREFORMAT_RGBA);
  });

  it("leaves the linear motion target two channels on a camera that doesn't upscale (TAA alone)", async () => {
    const s = setup(effects({ antialias: "taa" }));
    s.view.backdrop = new Color4(0, 0, 0, 0); // composited over a backdrop: TAA, never the upscaler (ADR 0780 §1.7)
    await s.draw();
    expect(s.names()).toContain("taa0");
    const linear = s.named<FrameGraphGeometryRendererTask>("geometry0").textureDescriptions.find((d) => d.type === Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
    expect(linear?.textureFormat).toBe(Constants.TEXTUREFORMAT_RG);
  });
});

/** The vec4s a post-process task sets when it binds (its `onApplyObservable`). */
const applied = (task: FrameGraphTask): Record<string, number[]> => {
  const values: Record<string, number[]> = {};
  const effect = { setTexture: () => {}, setFloat4: (name: string, x: number, y: number, z: number, w: number) => void (values[name] = [x, y, z, w]) };
  (task as unknown as { onApplyObservable: { notifyObservers(e: unknown): void } }).onApplyObservable.notifyObservers(effect);
  return values;
};

describe("a camera cut in a canvas view (ADR 0821)", () => {
  const dof = { focusDistance: 10, focusRange: 5, bokehScale: 2 };
  const bloom = { intensity: 1, threshold: 0.9, radius: 0.85 };
  const blur = { intensity: 0.5, samples: 16 };
  const auto = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };
  const IMAGE_TASKS = ["dof0", "motionBlur0", "ca0", "bloomPrefilter0", "bloomDown0_1", "bloomUp0_0", "exposureLuminance0", "exposureAdapt0"];

  it("keeps the graph between cameras whose image-only passes differ: the passes the drawing camera lacks are switched off", async () => {
    const close = effects({ depthOfField: dof, motionBlur: blur, bloom, chromaticAberration: { amount: 0.002 }, autoExposure: auto, exposure: 2 });
    const wide = effects({ exposure: 0.5 });
    const s = setup(close);
    s.view.planned = { ...noPlannedPasses(), depthOfField: true, motionBlur: true, bloom: true, chromaticAberration: true, autoExposure: true };
    await s.draw();
    await s.draw();
    const built = s.added.mock.calls.length;
    for (const name of IMAGE_TASKS) expect(s.named(name).disabled, name).toBe(false);
    const finish = () => applied(s.named("finish0"));
    expect(finish().autoExposure![0]).toBe(1);
    expect(finish().bloomMix![2]).toBe(1);

    // The cut to the camera without them: nothing is built, each pass is off, and the finish pass is the camera's own.
    s.view.effects = wide;
    s.view.exposure = 0.5;
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    for (const name of IMAGE_TASKS) expect(s.named(name).disabled, name).toBe(true);
    expect(finish().autoExposure![0]).toBe(0); // the camera's fixed exposure, not the metered one
    expect(finish().tone![0]).toBe(0.5);
    expect(finish().bloomMix).toEqual([0, 0, 0, 0]);

    // And back.
    s.view.effects = close;
    s.view.exposure = 2;
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    for (const name of IMAGE_TASKS) expect(s.named(name).disabled, name).toBe(false);
    expect(finish().autoExposure![0]).toBe(1);
  });

  it("builds a camera's passes for its slot's set from the start, also for a camera without effects", async () => {
    const s = setup(effects());
    s.view.planned = { ...noPlannedPasses(), depthOfField: true, bloom: true, sslf: true };
    await s.draw();
    expect(s.names()).toEqual(expect.arrayContaining(["geometry0", "dof0", "bloomPrefilter0", "sslf0"]));
    await s.draw();
    for (const name of ["dof0", "bloomPrefilter0", "sslf0"]) expect(s.named(name).disabled, name).toBe(true);
    expect(applied(s.named("finish0")).sslfMix![0]).toBe(0);
  });

  it("meters from the new shot at once when automatic exposure comes back on", async () => {
    const s = setup(effects({ autoExposure: auto }));
    s.view.planned = { ...noPlannedPasses(), autoExposure: true };
    await s.draw();
    const fresh = () => applied(s.named("exposureAdapt0")).exposureAdapt![3];
    await s.draw();
    expect(fresh()).toBe(1); // the graph's first frame
    await s.draw();
    expect(fresh()).toBe(0);
    s.view.effects = effects();
    await s.draw();
    s.view.effects = effects({ autoExposure: auto });
    await s.draw();
    expect(fresh()).toBe(1);
    await s.draw();
    expect(fresh()).toBe(0);
  });
});

describe("a camera cut between cameras whose lighting passes differ (ADR 0821)", () => {
  const gi = { intensity: 1, radius: 5, quality: "low" as const };

  it("keeps ambient occlusion's pass and switches it off for the camera without it, which then reads no occlusion", async () => {
    const s = setup(effects({ ambientOcclusion: ao }));
    s.view.planned = { ...noPlannedPasses(), ambientOcclusion: "medium" };
    await s.draw();
    const task = s.named<FrameGraphAmbientOcclusionTask>("ao0");
    // The occlusion's texture, which a NullEngine's graph never allocates.
    const texture = new InternalTexture(s.engine, InternalTextureSource.Unknown);
    vi.spyOn(s.graph().textureManager, "getTextureFromHandle").mockReturnValue(texture);
    await s.draw();
    const built = s.added.mock.calls.length;
    expect(task.disabled).toBe(false);
    expect(ambientOcclusionMask(s.scene, s.camera)).not.toBeNull();

    s.view.effects = effects(); // the cut to the camera without it
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    expect(task.disabled).toBe(true);
    expect(ambientOcclusionMask(s.scene, s.camera)).toBeNull(); // lit materials bind their white texel

    s.view.effects = effects({ ambientOcclusion: ao });
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    expect(task.disabled).toBe(false);
    expect(ambientOcclusionMask(s.scene, s.camera)).not.toBeNull();
  });

  it("builds the slot's ambient occlusion for a camera without it, off from its first frame", async () => {
    const s = setup(effects());
    s.view.planned = { ...noPlannedPasses(), ambientOcclusion: "medium" };
    await s.draw();
    expect(s.names()).toEqual(expect.arrayContaining(["geometry0", "ao0"]));
    await s.draw();
    expect(s.named("ao0").disabled).toBe(true);
  });

  it("keeps screen-space GI and reflections and switches each off for the camera without it; with both off nothing is written back", async () => {
    const lit = effects({ ssr, ssgi: gi });
    const s = setup(lit);
    s.view.planned = { ...noPlannedPasses(), ssr: "medium", ssgi: "low" };
    await s.draw();
    await s.draw();
    const built = s.added.mock.calls.length;
    const tasks = { ssgi: s.named<FrameGraphSSGITask>("ssgi0"), ssr: s.named("ssr0") };
    const back = s.named("litOpaque0"); // the copy back into the opaque image
    expect([tasks.ssgi.disabled, tasks.ssr.disabled, back.disabled]).toEqual([false, false, false]);

    s.view.effects = effects(); // the cut to a camera with neither
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    expect([tasks.ssgi.disabled, tasks.ssr.disabled, back.disabled]).toEqual([true, true, true]); // the opaque image stays as the render pass drew it

    s.view.effects = effects({ ssr }); // reflections only: GI's pass copies, the reflections are written back
    await s.draw();
    expect(s.added.mock.calls.length).toBe(built);
    expect([tasks.ssgi.disabled, tasks.ssr.disabled, back.disabled]).toEqual([true, false, false]);
  });

  it("starts screen-space GI's history again when it comes back on, cut or not", async () => {
    const s = setup(effects({ ssgi: gi }));
    s.view.planned = { ...noPlannedPasses(), ssgi: "low" };
    await s.draw();
    const prepare = vi.spyOn(s.named<FrameGraphSSGITask>("ssgi0"), "prepare");
    await s.draw(); // the graph's first frame is a cut
    await s.draw();
    s.view.effects = effects();
    await s.draw();
    await s.draw();
    s.view.effects = effects({ ssgi: gi }); // the same camera turned it back on: no cut
    await s.draw();
    await s.draw();
    expect(prepare.mock.calls.map(([, cut]) => cut)).toEqual([true, false, true, false]);
  });
});

describe("a camera cut's signal (ADR 0821: `CameraView.cut`)", () => {
  const auto = { minEv: -4, maxEv: 16, lowPercent: 50, highPercent: 95, speedUp: 3, speedDown: 1, metering: "centerWeighted" as const };

  it("resets TAA's and SSGI's histories on the frame of the cut, though the camera didn't move", async () => {
    const s = setup(effects({ antialias: "taa", ssgi: { intensity: 1, radius: 5, quality: "low" } }));
    s.view.backdrop = new Color4(0, 0, 0, 0); // composited over a backdrop: TAA, never the upscaler
    await s.draw();
    const taa = vi.spyOn(s.named<FrameGraphMycoTAATask>("taa0"), "prepare");
    const ssgi = vi.spyOn(s.named<FrameGraphSSGITask>("ssgi0"), "prepare");
    await s.draw(); // the graph's first frame is a cut
    await s.draw();
    s.view.cut = true;
    await s.draw();
    s.view.cut = false;
    await s.draw();
    expect(taa.mock.calls.map(([cut]) => cut)).toEqual([true, false, true, false]);
    expect(ssgi.mock.calls.map(([, cut]) => cut)).toEqual([true, false, true, false]);
  });

  it("resets the upscaler's history on the frame of the cut", async () => {
    const s = setup(effects({ antialias: "taa" }), "Ultra", "quality");
    await s.draw();
    const upscale = vi.spyOn(s.named<FrameGraphMycoUpscaleTask>("upscale0"), "prepare");
    await s.draw();
    await s.draw();
    s.view.cut = true;
    await s.draw();
    s.view.cut = false;
    await s.draw();
    expect(upscale.mock.calls.map(([cut]) => cut)).toEqual([true, false, true, false]);
  });

  it("jumps automatic exposure to the new shot's metered value, and skips motion blur for the frame (its motion is the cut's)", async () => {
    const s = setup(effects({ autoExposure: auto, motionBlur: { intensity: 0.5, samples: 16 } }));
    await s.draw();
    const fresh = () => applied(s.named("exposureAdapt0")).exposureAdapt![3];
    await s.draw();
    expect(fresh()).toBe(1); // the graph's first frame
    await s.draw();
    expect(fresh()).toBe(0);
    expect(s.named("motionBlur0").disabled).toBe(false);
    s.view.cut = true;
    await s.draw();
    expect(fresh()).toBe(1);
    expect(s.named("motionBlur0").disabled).toBe(true);
    s.view.cut = false;
    await s.draw();
    expect(fresh()).toBe(0);
    expect(s.named("motionBlur0").disabled).toBe(false);
  });
});
