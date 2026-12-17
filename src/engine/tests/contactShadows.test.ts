// ADR 0688: screen-space contact shadows on the Babylon backend, without a GPU: the pass's shader in both languages,
// its place in a camera's frame graph, and the lit materials' code that multiplies each light's shadow by its channel.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphCustomPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/customPostProcessTask.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { addContactShadowPass, CONTACT_SHADOW_PASS } from "../render/babylon/contactShadowPass";
import { ViewportScale } from "../render/babylon/viewportScale";
import { setContactShadowLights } from "../render/babylon/contactShadowMaterial";
import { CONTACT_SHADOW_UNIFORMS, contactShadowLights } from "../render/lights/contactShadowMarch";
import { nullEngine, shaderText } from "./pbrShaderSource";

describe("the contact-shadow pass's shader (ADR 0688)", () => {
  it("is registered in WGSL and GLSL, declaring every uniform and the depth texture", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${CONTACT_SHADOW_PASS}PixelShader`];
    const glsl = ShaderStore.ShadersStore[`${CONTACT_SHADOW_PASS}PixelShader`];
    for (const u of CONTACT_SHADOW_UNIFORMS) {
      expect(wgsl).toContain(`uniform ${u}: vec4f;`);
      expect(glsl).toContain(`uniform vec4 ${u};`);
    }
    expect(wgsl).toContain("var textureSampler: texture_2d<f32>;");
    expect(glsl).toContain("uniform sampler2D textureSampler;");
    expect(wgsl).toContain("fragmentOutputs.color = contactShadows(input.vUV);");
    expect(glsl).toContain("gl_FragColor = contactShadows(vUV);");
  });

  it("reads the depth through this frame's sub-rectangle (ADR 0780 §2.2)", () => {
    const wgsl = ShaderStore.ShadersStoreWGSL[`${CONTACT_SHADOW_PASS}PixelShader`]!;
    const glsl = ShaderStore.ShadersStore[`${CONTACT_SHADOW_PASS}PixelShader`]!;
    for (const u of ["mycoViewport", "mycoViewportTexel"]) {
      expect(wgsl).toContain(`uniform ${u}: vec4f;`);
      expect(glsl).toContain(`uniform vec4 ${u};`);
    }
    expect(glsl).toContain("textureLod(textureSampler, mycoViewUv(centre), 0.0)");
    expect(wgsl).toContain("textureSampleLevel(textureSampler, textureSamplerSampler, mycoViewUv(centre), 0.0)");
  });
});

describe("the contact-shadow pass in the internal viewport (ADR 0780 §2.2)", () => {
  /** The pass's task, made on a null engine, and the vec4s its apply step sets. */
  const make = async (viewport?: ViewportScale) => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const graph = new FrameGraph(scene);
    const depth = graph.textureManager.createRenderTargetTexture("depth", { size: { width: 400, height: 200 }, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [0], formats: [5], useSRGBBuffers: [false], labels: ["depth"] } });
    const { task } = addContactShadowPass(graph, scene, { index: 0, camera, size: { width: 400, height: 200 }, depth, lights: () => null, viewport });
    const set: Record<string, number[]> = {};
    const effect = { setFloat4: (name: string, ...v: number[]) => void (set[name] = v) } as unknown as Effect;
    const apply = () => task.onApplyObservable.notifyObservers(effect);
    return { task, set, apply, dispose: () => (graph.dispose(), scene.dispose(), engine.dispose()) };
  };

  it("draws the whole mask, a texel a pixel, without a viewport (full scale)", async () => {
    const { task, set, apply, dispose } = await make();
    try {
      expect([task.viewport?.x, task.viewport?.y, task.viewport?.width, task.viewport?.height]).toEqual([0, 0, 1, 1]);
      apply();
      expect(set.csTexel!.slice(0, 2)).toEqual([Math.fround(1 / 400), Math.fround(1 / 200)]);
      expect(set.mycoViewport).toEqual([1, 1, 1, 1]);
    } finally {
      dispose();
    }
  });

  it("draws this frame's sub-rectangle and marches a texel a pixel drawn", async () => {
    const viewport = new ViewportScale();
    viewport.configure(400, 200, 1);
    const { task, set, apply, dispose } = await make(viewport);
    try {
      viewport.setScale(0.5);
      expect([task.viewport?.width, task.viewport?.height]).toEqual([0.5, 0.5]);
      apply();
      expect(set.csTexel!.slice(0, 2)).toEqual([Math.fround(1 / 200), Math.fround(1 / 100)]);
      expect(set.mycoViewport).toEqual([0.5, 0.5, 1, 1]);
      viewport.setScale(0.75); // read live each frame: no rebuild
      expect([task.viewport?.width, task.viewport?.height]).toEqual([0.75, 0.75]);
    } finally {
      dispose();
    }
  });
});

describe("contact shadows in lit materials (ADR 0688)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`multiply each light's shadow by its mask channel in ${language}, compiled in only while the scene has contact-shadow lights`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const sun = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
        new PointLight("lamp", Vector3.Zero(), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        box.receiveShadows = true; // as every mesh renderer's mesh by default
        const off = await shaderText(new PBRMaterial("off", scene), box);
        expect(off.defines).not.toContain("MYCO_CONTACT_SHADOWS");

        setContactShadowLights(scene, [sun], 1);
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_CONTACT_SHADOWS");
        const f = on.fragment;
        const cast = language === "wgsl" ? "f32" : "float";
        const lights = [...f.matchAll(/aggShadow\s*\+=\s*shadow\s*;/g)].length;
        expect(lights).toBeGreaterThan(1);
        for (let i = 0; i < lights; i++) {
          // Light i's factor goes in just before Babylon adds its shadow to the totals.
          const at = f.indexOf(`mycoContactFactor(${cast}(${i}), mycoContact,`);
          expect(at).toBeGreaterThan(0);
          // Other factors on the same light (cloud shadow, many lights' ratio) may sit between, nothing else.
          const between = f.slice(at, at + f.slice(at).search(/aggShadow\s*\+=\s*shadow/));
          for (const line of between.split("\n").slice(1)) {
            if (line.trim()) expect(line).toMatch(/^\s*#|shadow\s*\*=/);
          }
        }
        expect(f).toContain(language === "wgsl" ? "uniforms.mycoContactLights" : "mycoContactLights);");
        expect(f).toContain(language === "wgsl" ? "textureLoad(mycoContactMask" : "texelFetch(mycoContactMask");
        // The mask is read once, before the lights.
        expect(f.indexOf("mycoContact =")).toBeLessThan(f.indexOf("mycoContactFactor(" + cast + "(0)"));
        // A blended material (water) compiles without them: the mask is the opaque surface behind it.
        const blended = new PBRMaterial("blended", scene);
        blended.alpha = 0.8;
        blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        expect((await shaderText(blended, box)).defines).not.toContain("MYCO_CONTACT_SHADOWS");
        setContactShadowLights(scene, [], 0);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});

describe("the contact-shadow pass in the frame graph (ADR 0688)", () => {
  it("marches the geometry pass's depth before the render pass, which reads its mask, and rebuilds only on a new channel count", async () => {
    const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
    const { TargetCamera } = await import("@babylonjs/core/Cameras/targetCamera.js");
    const { Color4 } = await import("@babylonjs/core/Maths/math.color.js");
    const { BabylonFrame } = await import("../render/babylon/frameGraph");
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => [];
    const scene = new Scene(engine);
    const camera = new TargetCamera("c", Vector3.Zero(), scene);
    const frame = new BabylonFrame(scene);
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: new Color4(0, 0, 0, 1), effects: null, toneMapping: "agx" as const, exposure: 1 };
    const lights = contactShadowLights();
    lights.count = 2;
    frame.contactShadows = lights;
    // Each frame, then the failed GPU build's settling, so the next frame may rebuild.
    const draw = async () => {
      frame.render([view], [], [], 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const added = vi.spyOn(FrameGraph.prototype, "addTask");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {}); // the GPU build itself fails on NullEngine
    try {
      await draw();
      const tasks = added.mock.calls.map(([task]) => task);
      const names = tasks.map((t) => t.name);
      const at = (name: string) => names.indexOf(name);
      expect(at("geometry0")).toBeGreaterThanOrEqual(0);
      expect(at("geometry0")).toBeLessThan(at("contactShadows0"));
      expect(at("contactShadows0")).toBeLessThan(at("render0"));
      const geometry = tasks[at("geometry0")] as FrameGraphGeometryRendererTask;
      const pass = tasks[at("contactShadows0")] as FrameGraphCustomPostProcessTask;
      expect(pass.sourceTexture).toBe(geometry.geometryViewDepthTexture);
      expect((tasks[at("render0")] as unknown as { reads: unknown[] }).reads).toContain(pass.outputTexture);

      // Other lights, the same count: the same graph. Another count: a new one.
      added.mockClear();
      lights.data[0] = 1;
      await draw();
      expect(added).not.toHaveBeenCalled();
      lights.count = 3;
      await draw();
      expect(added.mock.calls.map(([t]) => t.name)).toContain("contactShadows0");
      added.mockClear();
      lights.count = 0;
      await draw();
      expect(added.mock.calls.map(([t]) => t.name)).not.toContain("contactShadows0");
    } finally {
      added.mockRestore();
      logged.mockRestore();
      frame.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});
