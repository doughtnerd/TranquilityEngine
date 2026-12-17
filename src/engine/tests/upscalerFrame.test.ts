// ADR 0780 §1.1–1.4, §2.1: the temporal upscaler in the Babylon frame graph, without a GPU: the passes a TAA camera's
// plan builds in TAA's place, the sizes before and after the upscaler, the jitter, mip bias and sub-rectangle its
// camera's passes draw with, and that dynamic resolution moves the scale without rebuilding the graph.
import { describe, expect, it, vi } from "vitest";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { WebGPUShaderProcessor } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessor.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { BabylonFrame } from "../render/babylon/frameGraph";
import type { CameraView } from "../render/babylon/cameraView";
import { mipBiasOf } from "../render/babylon/mipBias";
import type { FrameGraphReactiveMaskTask } from "../render/babylon/reactiveMask";
import { cameraJitter, sceneJitter } from "../render/babylon/taaJitter";
import type { FrameGraphMycoUpscaleTask } from "../render/babylon/upscaler";
import type { ViewportScale } from "../render/babylon/viewportScale";
import "../render/babylon/viewValues";
import { Graphics } from "../render/Graphics";
import type { PostEffects } from "../render/postEffects";
import { haltonOffset, internalSize, mipBias } from "../render/upscaling";

const OUTPUT = { width: 1280, height: 720 };

const effects = (over: Partial<PostEffects> = {}): PostEffects => ({ toneMapping: "agx", exposure: 1, antialias: "taa", bloom: null, ambientOcclusion: null, colorGrading: null, lut: null, vignette: null, depthOfField: null, chromaticAberration: null, motionBlur: null, ssr: null, ssgi: null, ...over });

/** A frame on a NullEngine the output's size, with a TAA camera on `tier` and the player's upscaling `mode`. */
function setup(tier: string, mode: typeof Graphics.upscaling) {
  const engine = new NullEngine({ renderWidth: OUTPUT.width, renderHeight: OUTPUT.height, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
  const scene = new Scene(engine);
  const camera = new TargetCamera("c", Vector3.Zero(), scene);
  const frame = new BabylonFrame(scene);
  const view: CameraView = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: effects(), toneMapping: "agx", exposure: 1 };
  const before = { tier: Graphics.quality, mode: Graphics.upscaling };
  Graphics._apply(tier);
  Graphics.upscaling = mode;
  const added = vi.spyOn(FrameGraph.prototype, "addTask");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
  const tasks = () => added.mock.calls.map(([task]) => task);
  const named = <T = FrameGraphTask>(name: string): T => tasks().find((t) => t.name === name) as T;
  /** The graph the tasks were added to (the last one built). */
  const graph = () => added.mock.contexts.at(-1) as FrameGraph;
  const size = (handle: FrameGraphTextureHandle) => {
    const s = graph().textureManager.getTextureCreationOptions(handle).size as { width: number; height: number };
    return { width: s.width, height: s.height };
  };
  const dispose = () => {
    added.mockRestore();
    logged.mockRestore();
    frame.dispose();
    scene.dispose();
    engine.dispose();
    Graphics._apply(before.tier);
    Graphics.upscaling = before.mode;
  };
  return { engine, scene, camera, frame, view, added, tasks, named, graph, size, dispose };
}

/** A frame whose graph goes live (a NullEngine can't build its textures or run its passes: those are mocked). */
function live(tier: string, mode: typeof Graphics.upscaling) {
  const s = setup(tier, mode);
  const build = vi.spyOn(FrameGraph.prototype, "buildAsync").mockImplementation(() => Promise.resolve());
  const run = vi.spyOn(s.scene, "render").mockImplementation(() => {});
  const draw = async () => {
    s.frame.render([s.view], [], [], 1);
    await vi.waitFor(() => expect(s.frame.ready).toBe(true));
  };
  /** What the camera's passes draw with while `task`'s pass draws: the jitter, the mip bias and the camera's viewport. */
  const during = (task: FrameGraphObjectRendererTask) => {
    const r = task.objectRenderer;
    r.onInitRenderingObservable.notifyObservers(r);
    const seen = { jitter: sceneJitter(s.scene).asArray(), bias: mipBiasOf(s.scene), viewport: { width: s.camera.viewport.width, height: s.camera.viewport.height } };
    r.onFinishRenderingObservable.notifyObservers(r);
    return seen;
  };
  return {
    ...s,
    build,
    draw,
    during,
    dispose: () => {
      build.mockRestore();
      run.mockRestore();
      s.dispose();
    },
  };
}

describe("the temporal upscaler in the frame (ADR 0780)", () => {
  it("takes TAA's place: the opaque copy, the reactive mask on the final internal image, the upscaler, then the effects", () => {
    const s = setup("Ultra", "performance");
    try {
      s.view.effects = effects({ depthOfField: { focusDistance: 10, focusRange: 5, bokehScale: 1 } });
      s.frame.render([s.view], [], [], 1);
      const names = s.tasks().map((t) => t.name);
      const at = (name: string) => names.indexOf(name);
      expect(names).not.toContain("taa0");
      for (const [a, b] of [["geometry0", "render0"], ["render0", "sceneColor0"], ["sceneColor0", "renderTransparent0"], ["renderTransparent0", "reactive0"], ["reactive0", "upscale0"], ["upscale0", "dof0"], ["dof0", "finish0"]]) {
        expect(at(a)).toBeGreaterThanOrEqual(0);
        expect(at(a)).toBeLessThan(at(b));
      }
      const transparent = s.named<FrameGraphObjectRendererTask>("renderTransparent0");
      const copy = s.named<{ outputTexture: FrameGraphTextureHandle }>("sceneColor0");
      const reactive = s.named<FrameGraphReactiveMaskTask>("reactive0");
      const upscale = s.named<FrameGraphMycoUpscaleTask>("upscale0");
      const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
      expect(reactive.colorTexture).toBe(transparent.outputTexture);
      expect(reactive.opaqueTexture).toBe(copy.outputTexture);
      expect(upscale.colorTexture).toBe(transparent.outputTexture);
      expect(upscale.reactiveTexture).toBe(reactive.outputTexture);
      expect(upscale.depthTexture).toBe(geometry.geometryViewDepthTexture);
      expect(upscale.velocityTexture).toBe(geometry.geometryLinearVelocityTexture);
      // §1.6: depth of field reads the output-size depth guide, after the upscaler.
      const dof = s.named<{ sourceTexture: FrameGraphTextureHandle; depthTexture: FrameGraphTextureHandle }>("dof0");
      expect(dof.sourceTexture).toBe(upscale.outputTexture);
      expect(upscale.depthGuideTexture).not.toBeNull();
      expect(dof.depthTexture).toBe(upscale.depthGuideTexture);
    } finally {
      s.dispose();
    }
  });

  it("hands motion blur the output-size velocity guide, a target of its own with the coverage in alpha (§1.6)", () => {
    const s = setup("Ultra", "performance");
    try {
      s.view.effects = effects({ motionBlur: { intensity: 1, samples: 16 } });
      s.frame.render([s.view], [], [], 1);
      const upscale = s.named<FrameGraphMycoUpscaleTask>("upscale0");
      const blur = s.named<{ velocityTexture: FrameGraphTextureHandle; sourceTexture: FrameGraphTextureHandle }>("motionBlur0");
      expect(blur.sourceTexture).toBe(upscale.outputTexture);
      expect(upscale.velocityGuideTexture).not.toBeNull();
      expect(blur.velocityTexture).toBe(upscale.velocityGuideTexture);
      expect(s.size(upscale.velocityGuideTexture!)).toEqual(OUTPUT);
      const options = s.graph().textureManager.getTextureCreationOptions(upscale.velocityGuideTexture!).options;
      expect(options.formats).toEqual([5]); // RGBA: motion blur scales the velocity by its alpha
      expect(upscale.velocityGuideTexture).not.toBe(upscale.depthGuideTexture);
    } finally {
      s.dispose();
    }
  });

  it("allocates everything before the upscaler at the mode's internal size and everything after it at the output's (§2.1)", () => {
    for (const [mode, scale] of [["performance", 0.5], ["quality", 1 / 1.5], ["nativeAA", 1]] as const) {
      const s = setup("Ultra", mode);
      try {
        s.view.effects = effects({ depthOfField: { focusDistance: 10, focusRange: 5, bokehScale: 1 } });
        s.frame.render([s.view], [], [], 1);
        const internal = { width: internalSize(OUTPUT.width, scale), height: internalSize(OUTPUT.height, scale) };
        expect(s.size(s.named<{ targetTexture: FrameGraphTextureHandle }>("clear0").targetTexture)).toEqual(internal);
        expect(s.named<FrameGraphGeometryRendererTask>("geometry0").size).toEqual(internal);
        expect(s.size(s.named<FrameGraphReactiveMaskTask>("reactive0").outputTexture)).toEqual(internal);
        const upscale = s.named<FrameGraphMycoUpscaleTask>("upscale0");
        expect(s.size(upscale.outputTexture)).toEqual(OUTPUT);
        expect(s.size(upscale.depthGuideTexture!)).toEqual(OUTPUT);
      } finally {
        s.dispose();
      }
    }
  });

  it("upscales the editor's scene view and render-texture cameras at Native AA only, and keeps TAA for a camera drawn over others", () => {
    const s = setup("Ultra", "performance");
    try {
      s.view.resetHistoryOnMove = true; // the scene view
      const over: CameraView = { ...s.view, camera: new TargetCamera("over", Vector3.Zero(), s.scene), clear: null, resetHistoryOnMove: false };
      s.frame.render([s.view, over], [], [], 1);
      expect(s.size(s.named<{ targetTexture: FrameGraphTextureHandle }>("clear0").targetTexture)).toEqual(OUTPUT);
      expect(s.size(s.named<FrameGraphMycoUpscaleTask>("upscale0").outputTexture)).toEqual(OUTPUT);
      // Its alpha is composited over the camera before it: the upscaler's output alpha is 1, so TAA's resolve stays.
      const names = s.tasks().map((t) => t.name);
      expect(names).toContain("taa1");
      expect(names).not.toContain("upscale1");
    } finally {
      s.dispose();
    }
  });

  it("steps the jitter through FSR 2's phase count in internal pixels, with the mip bias, only while the camera's passes draw", async () => {
    for (const [mode, scale, phases] of [["performance", 0.5, 32], ["nativeAA", 1, 8]] as const) {
      const s = live("Ultra", mode);
      try {
        await s.draw(); // builds the graph: its first frame draws on the next render
        const render = s.named<FrameGraphObjectRendererTask>("render0");
        const w = internalSize(OUTPUT.width, scale);
        const h = internalSize(OUTPUT.height, scale);
        const seen: number[][] = [];
        for (let k = 0; k < 2 * phases; k++) {
          await s.draw();
          const d = s.during(render);
          seen.push(d.jitter);
          expect(d.jitter[0]).toBeCloseTo((2 * haltonOffset(k, phases, 2)) / w, 9);
          expect(d.jitter[1]).toBeCloseTo((2 * haltonOffset(k, phases, 3)) / h, 9);
          expect(d.bias).toBeCloseTo(mipBias(w, OUTPUT.width), 9); // FSR 2's log2(ratio) − 1 upscaling, 0 at Native AA
          // The same offset in internal pixels for the passes that take it out of the geometry they read (ADR 0783).
          const pixels = cameraJitter(s.camera);
          expect(pixels.x).toBeCloseTo(haltonOffset(k, phases, 2), 9);
          expect(pixels.y).toBeCloseTo(haltonOffset(k, phases, 3), 9);
        }
        expect(seen.slice(phases)).toEqual(seen.slice(0, phases)); // the sequence repeats after its phase count
        expect(new Set(seen.slice(0, phases).map((j) => j.join())).size).toBe(phases);
        // Outside the camera's passes nothing is jittered or biased.
        expect(sceneJitter(s.scene).asArray()).toEqual([0, 0]);
        expect(mipBiasOf(s.scene)).toBe(0);
      } finally {
        s.dispose();
      }
    }
  });

  it("draws every internal pass with the output's projection, whatever target was bound before it", async () => {
    // Babylon computes a pass's projection (initRender) before it binds the pass's target, from the size of whichever
    // target is still bound: the output after an object renderer, the internal one after a full-screen pass. 1280 × 720
    // at Quality draws 854 × 480, a wider aspect: the geometry pass and the render pass got different projections, and
    // the render pass's depth test failed in stripes across the ground against the geometry pass's depth (ADR 0743).
    // [tier, mode, the view's dynamic scale (Ultra has dynamic resolution on)]
    for (const [tier, mode, scale] of [["Ultra", "quality", 0.55], ["Low", "quality", 1], ["Low", "performance", 1], ["Low", "balanced", 1]] as const) {
      const s = live(tier, mode);
      try {
        s.view.upscaleScale = scale;
        await s.draw();
        await s.draw();
        const viewport = s.frame.upscaledViewport!;
        const internal = s.engine.createRenderTargetTexture({ width: viewport.allocatedWidth, height: viewport.allocatedHeight }, { generateMipMaps: false });
        for (const name of ["geometry0", "render0"]) {
          const r = s.named<FrameGraphObjectRendererTask>(name).objectRenderer;
          for (const bound of [null, internal]) {
            if (bound) s.engine.bindFramebuffer(bound);
            else s.engine.restoreDefaultFramebuffer();
            r.onInitRenderingObservable.notifyObservers(r);
            const p = s.camera.getProjectionMatrix(true).m;
            r.onFinishRenderingObservable.notifyObservers(r);
            expect(p[5]! / p[0]!, `${tier} ${mode} ${name}, ${bound ? "internal" : "output"} target bound`).toBeCloseTo(OUTPUT.width / OUTPUT.height, 6); // the matrix is float32
          }
        }
        s.engine.restoreDefaultFramebuffer();
        internal.dispose();
        // Outside the camera's passes the projection is Babylon's own again.
        expect(s.camera.getProjectionMatrix(true).m[5]! / s.camera.getProjectionMatrix(true).m[0]!).toBeCloseTo(OUTPUT.width / OUTPUT.height, 6); // the matrix is float32
      } finally {
        s.dispose();
      }
    }
  });

  it("moves the drawn sub-rectangle with dynamic resolution's scale, within the max, without rebuilding the graph", async () => {
    const s = live("Ultra", "quality"); // Ultra: dynamic resolution on
    try {
      await s.draw();
      const render = s.named<FrameGraphObjectRendererTask>("render0");
      const geometry = s.named<FrameGraphGeometryRendererTask>("geometry0");
      const max = 1 / 1.5;
      const alloc = { width: internalSize(OUTPUT.width, max), height: internalSize(OUTPUT.height, max) };
      const own = s.camera.viewport;
      s.added.mockClear();
      s.build.mockClear();
      for (const scale of [0.5, 0.4, 0.6, 0.9, max]) {
        s.view.upscaleScale = scale;
        await s.draw();
        const drawn = Math.min(scale, max);
        const w = drawn >= max ? alloc.width : internalSize(OUTPUT.width, drawn);
        const h = drawn >= max ? alloc.height : internalSize(OUTPUT.height, drawn);
        for (const task of [geometry, render]) {
          const d = s.during(task);
          expect(d.viewport.width).toBeCloseTo(w / alloc.width, 9);
          expect(d.viewport.height).toBeCloseTo(h / alloc.height, 9);
          expect(d.bias).toBeCloseTo(mipBias(w, OUTPUT.width), 9);
        }
        expect(s.camera.viewport).toBe(own); // given back after the pass
      }
      expect(s.added).not.toHaveBeenCalled();
      expect(s.build).not.toHaveBeenCalled();
    } finally {
      s.dispose();
    }
  });

  it("draws at the mode's scale without dynamic resolution, whatever scale the view asks", async () => {
    const s = live("Ultra", "performance");
    try {
      s.view.resetHistoryOnMove = true; // the scene view: Native AA, never dynamic
      s.view.upscaleScale = 0.5;
      await s.draw();
      expect(s.during(s.named<FrameGraphObjectRendererTask>("render0")).viewport).toEqual({ width: 1, height: 1 });
    } finally {
      s.dispose();
    }
  });

  it("tells the renderer the max scale dynamic resolution may draw at, and the first upscaling camera's viewport (§2.3)", async () => {
    // [tier, scene view, antialias, dynamic resolution's max, the viewport's max (null: no upscaler)]
    const cases = [
      ["Ultra", false, "taa", 1 / 1.5, 1 / 1.5], // Ultra's tier has dynamic resolution on
      ["Ultra", true, "taa", 0, 1], // the scene view: Native AA, never dynamic
      ["Low", false, "taa", 0, 1 / 1.5], // Low's tier has it off: the mode's scale, fixed
      ["Ultra", false, "smaa", 0, null], // no TAA, no upscaler: the stats show the drawing buffer
    ] as const;
    for (const [tier, sceneView, antialias, max, viewportMax] of cases) {
      const s = live(tier, "quality");
      try {
        s.view.resetHistoryOnMove = sceneView;
        s.view.effects = effects({ antialias });
        await s.draw(); // builds the graph
        await s.draw();
        expect(s.frame.dynamicMaxScale).toBeCloseTo(max, 9);
        const v = s.frame.upscaledViewport;
        expect(v && { out: v.outputWidth, max: v.maxScale }).toEqual(viewportMax === null ? null : { out: OUTPUT.width, max: viewportMax });
      } finally {
        s.dispose();
      }
    }
  });

  it("adds the project's texture mip bias to the upscaler's while the camera's passes draw (§1.2)", async () => {
    const s = live("Ultra", "performance");
    try {
      s.frame.textureMipBias = 0.75;
      await s.draw();
      await s.draw();
      const w = internalSize(OUTPUT.width, 0.5);
      expect(s.during(s.named<FrameGraphObjectRendererTask>("render0")).bias).toBeCloseTo(mipBias(w, OUTPUT.width) + 0.75, 9);
    } finally {
      s.dispose();
    }
  });

  it("hands the camera's internal viewport to its ambient occlusion and GI passes (ADR 0780 §2.2)", () => {
    const s = setup("Ultra", "quality");
    try {
      s.view.effects = effects({ ambientOcclusion: { intensity: 1, radius: 1, quality: "high" }, ssgi: { intensity: 1, radius: 5, quality: "high" } });
      s.frame.render([s.view], [], [], 1);
      const ao = s.named<{ viewport: ViewportScale | null }>("ao0").viewport;
      expect(ao).not.toBeNull();
      expect(ao!.maxScale).toBeCloseTo(1 / 1.5, 9);
      expect(ao!.outputWidth).toBe(OUTPUT.width);
      expect(s.named<{ viewport: ViewportScale | null }>("ssgi0").viewport).toBe(ao);
    } finally {
      s.dispose();
    }
  });

  it("moves the sub-rectangle with screen-space reflections on, their passes drawing in it (§2.2)", async () => {
    const s = live("Ultra", "quality");
    try {
      s.view.effects = effects({ ssr: { intensity: 1, maxDistance: 50, thickness: 0.5, quality: "high" } });
      s.view.upscaleScale = 0.4;
      await s.draw();
      await s.draw();
      const max = 1 / 1.5;
      const alloc = { width: internalSize(OUTPUT.width, max), height: internalSize(OUTPUT.height, max) };
      const drawn = { width: internalSize(OUTPUT.width, 0.4) / alloc.width, height: internalSize(OUTPUT.height, 0.4) / alloc.height };
      expect(s.during(s.named<FrameGraphObjectRendererTask>("render0")).viewport).toEqual(drawn);
      // The reflections draw (and read) in the camera's viewport, at this frame's scale (`ssrViewport.test.ts`).
      const ssr = s.named<{ viewport: ViewportScale }>("ssr0").viewport;
      expect({ scale: ssr.scale, width: ssr.viewportWidth, height: ssr.viewportHeight }).toEqual({ scale: 0.4, ...drawn });
    } finally {
      s.dispose();
    }
  });

  it("starts again (a new graph, its history and jitter sequence from the first phase) when the camera is resized", async () => {
    const s = live("Ultra", "performance");
    try {
      for (let k = 0; k < 4; k++) await s.draw(); // a build, then three frames
      const first = s.named<FrameGraphMycoUpscaleTask>("upscale0");
      expect(s.during(s.named<FrameGraphObjectRendererTask>("render0")).jitter[0]).toBeCloseTo((2 * haltonOffset(2, 32, 2)) / 640, 9);
      s.added.mockClear();
      s.view.viewport = { x: 0, y: 0, width: 0.5, height: 1 }; // a resize: the camera's rectangle halves
      await vi.waitFor(async () => {
        s.frame.render([s.view], [], [], 1);
        expect(s.named<FrameGraphMycoUpscaleTask>("upscale0")).toBeDefined();
      });
      await s.draw(); // installs the new graph
      await s.draw(); // its first frame
      const resized = s.named<FrameGraphMycoUpscaleTask>("upscale0");
      expect(resized).not.toBe(first);
      expect(s.size(resized.outputTexture)).toEqual({ width: 640, height: 720 });
      const d = s.during(s.named<FrameGraphObjectRendererTask>("render0"));
      expect(d.jitter[0]).toBeCloseTo((2 * haltonOffset(0, 32, 2)) / 320, 9);
      expect(d.jitter[1]).toBeCloseTo((2 * haltonOffset(0, 32, 3)) / 360, 9);
    } finally {
      s.dispose();
    }
  });

  it("makes the mip bias a value of the view, shared by a pass's draws (ADR 0735)", () => {
    const isViewValue = (WebGPUShaderProcessor as unknown as { MycoIsViewValue: (name: string) => boolean }).MycoIsViewValue;
    expect(isViewValue("mycoMipBias")).toBe(true);
  });
});

describe("Graphics.upscaling (ADR 0780 §1.7)", () => {
  it("takes FSR 2's mode names or null (the tier's), and ignores anything else with a warning", () => {
    const before = Graphics.upscaling;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const mode of ["nativeAA", "quality", "balanced", "performance", "ultraPerformance", null] as const) {
        Graphics.upscaling = mode;
        expect(Graphics.upscaling).toBe(mode);
      }
      Graphics.upscaling = "quality";
      Graphics.upscaling = "fast" as unknown as "quality";
      expect(Graphics.upscaling).toBe("quality");
      expect(warn.mock.calls.flat().join(" ")).toContain('no upscaling mode "fast"');
    } finally {
      Graphics.upscaling = before;
      warn.mockRestore();
    }
  });
});
