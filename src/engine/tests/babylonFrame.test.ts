// ADR 0075 stage 3: the finish pass, and the frame graph each camera's pass plan builds (ADR 0274) on the Babylon backend, without a GPU.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { describe, expect, it, vi } from "vitest";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { _ObserveArray } from "@babylonjs/core/Misc/arrayTools.js";
import { matrixChanged, refillIfChanged } from "../render/changeDetection";
import { FINISH_SAMPLERS, FINISH_SHADER, FINISH_UNIFORMS } from "../render/babylon/finishShader";
import { AO_SETTINGS, type PostEffects } from "../render/postEffects";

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
    expect([AO_SETTINGS.low.ratio, AO_SETTINGS.medium.ratio, AO_SETTINGS.high.ratio, AO_SETTINGS.ultra.ratio]).toEqual([0.5, 0.5, 1, 1]);
    expect(AO_SETTINGS.ultra.samples).toBeGreaterThan(AO_SETTINGS.high.samples); // ultra used to fall back to 16
  });

  it("keeps its uniform list read-only (Babylon appends the vertex stage's 'scale' to the list it's given)", () => {
    expect(Object.isFrozen(FINISH_UNIFORMS)).toBe(true);
    expect(FINISH_UNIFORMS).not.toContain("scale");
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

  // ADR 0657: water reading the depth behind it for contact foam would find only itself there.
  it("leaves out meshes kept out of the scene depth, before the render pass, and takes them back", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { Scene } = await import("@babylonjs/core/scene.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const { BabylonFrame, keepOutOfSceneDepth, requestSceneDepth } = await import("../render/babylon/frameGraph");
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

describe("rebuilding the frame graph (ADR 0274)", () => {
  // A rebuilding frame shows the clear colour, so a change the finish pass's uniforms carry must not rebuild.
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
    const fx = (over: Partial<PostEffects>): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "off", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, ...over });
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
      expect(await builds(fx({ bloom, colorGrading: { brightness: 0.1, contrast: 0, saturation: 0, hue: 0 }, lut: { path: "a.cube", intensity: 1 } }))).toBe(false);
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
      expect(frame.ready).toBe(true);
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
