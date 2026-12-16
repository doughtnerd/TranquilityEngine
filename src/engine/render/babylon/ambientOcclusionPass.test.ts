// ADR 0780 §2.2: ambient occlusion in the internal viewport. Babylon's SSAO2 passes, as this task makes them, read
// through the viewport's helpers (checked on the shader text Babylon compiles on a NullEngine, both languages) and bind
// this frame's sub-rectangle; lit materials hold their occlusion read inside it.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "../../tests/pbrShaderSource";
import { FrameGraphAmbientOcclusionTask } from "./ambientOcclusionPass";
import { setScreenAmbientOcclusion } from "./ambientOcclusionMaterial";
import { ViewportScale } from "./viewportScale";

/** Until `wrapper`'s effect has compiled (its shader loads asynchronously). */
async function ready(wrapper: EffectWrapper): Promise<Effect> {
  for (let tries = 0; !wrapper.isReady(); tries++) {
    if (tries >= 200) throw new Error(`${wrapper.name} never became ready`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return wrapper.drawWrapper.effect!;
}

/** A camera's AO task on a NullEngine in `language`: 400 × 200, occlusion at half size. */
function make(language: "glsl" | "wgsl") {
  const engine = nullEngine(language);
  const scene = new Scene(engine);
  const graph = new FrameGraph(scene);
  const task = new FrameGraphAmbientOcclusionTask("ao0", graph, { width: 400, height: 200 }, 0.5);
  const passes = { ssao: task.ssao._ssaoPostProcess, blurX: task.ssao._ssaoBlurXPostProcess, blurY: task.ssao._ssaoBlurYPostProcess };
  return { engine, scene, graph, task, passes, dispose: () => (task.dispose(), graph.dispose(), scene.dispose(), engine.dispose()) };
}

describe("ambient occlusion in the internal viewport (ADR 0780 §2.2)", () => {
  for (const language of ["glsl", "wgsl"] as const) {
    it(`reads depth, normals and occlusion through this frame's sub-rectangle and blurs a texel drawn (${language})`, async () => {
      const { passes, dispose } = make(language);
      try {
        const u = language === "wgsl" ? "uniforms." : "";
        const ssao = (await ready(passes.ssao)).fragmentSourceCode;
        const blurX = (await ready(passes.blurX)).fragmentSourceCode;
        const blurY = (await ready(passes.blurY)).fragmentSourceCode;
        for (const code of [ssao, blurX, blurY]) {
          expect(code).toContain("mycoViewUv");
          // No read of Babylon's left unpatched.
          const read = language === "wgsl" ? "textureSampleLevel\\((S),\\w+," : "textureLod\\((S),";
          expect(code).not.toMatch(new RegExp(read.replace("S", "depthSampler|normalSampler") + "(?!mycoViewUv)"));
          expect(code).not.toMatch(new RegExp(read.replace("S", "textureSampler|image") + "(?!mycoAoUv)"));
        }
        expect(ssao).toMatch(/\(depthSampler,(depthSamplerSampler,)?mycoViewUv\((input\.)?vUV\),0\.0\)/);
        expect(ssao).toMatch(/\(normalSampler,(normalSamplerSampler,)?mycoViewUv\((input\.)?vUV\),0\.0\)/);
        expect(ssao).toMatch(/\(depthSampler,(depthSamplerSampler,)?mycoViewUv\(offset\.xy\),0\.0\)/);
        expect(blurX).toMatch(/\(textureSampler,(textureSamplerSampler,)?mycoAoUv\(samplePos\),0\.0\)/);
        expect(blurX).toContain(`(1.0/(${u}outSize*${u}mycoViewport.x),0.0)`);
        expect(blurY).toContain(`(0.0,1.0/(${u}outSize*${u}mycoViewport.y))`);
      } finally {
        dispose();
      }
    });
  }

  it("binds the whole target at full scale, and this frame's and last frame's sub-rectangles under a viewport", async () => {
    const { scene, graph, task, passes, dispose } = make("glsl");
    try {
      const set: Record<string, number[]> = {};
      const effects = [await ready(passes.ssao), await ready(passes.blurX), await ready(passes.blurY)];
      for (const e of effects) e.setFloat4 = ((name: string, ...v: number[]) => ((set[name] = v), e)) as Effect["setFloat4"];
      passes.ssao.bind();
      expect(set.mycoViewport).toEqual([1, 1, 1, 1]);
      expect(set.mycoViewportTexel).toEqual([1 / 400, 1 / 200, 400, 200]);
      expect(set.mycoAoTexel).toEqual([1 / 200, 1 / 100, 0, 0]);

      // Under the camera's viewport (taken when the task records), read live each frame.
      const viewport = new ViewportScale();
      viewport.configure(400, 200, 1);
      task.viewport = viewport;
      const texture = (name: string) => graph.textureManager.createRenderTargetTexture(name, { size: { width: 400, height: 200 }, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [2], formats: [5], useSRGBBuffers: [false], labels: [name] } });
      task.depthTexture = texture("depth");
      task.normalTexture = texture("normal");
      task.camera = new TargetCamera("c", Vector3.Zero(), scene);
      graph.addTask(task);
      await graph.buildAsync(false).catch(() => {}); // records the task; the GPU side of the build may fail on NullEngine
      viewport.setScale(0.5);
      passes.blurX.bind();
      expect(set.mycoViewport).toEqual([0.5, 0.5, 1, 1]);
      expect(set.mycoAoTexel).toEqual([1 / 200, 1 / 100, 0, 0]);
      viewport.setScale(0.75);
      passes.ssao.bind();
      expect(set.mycoViewport).toEqual([0.75, 0.75, 0.5, 0.5]); // last frame's, for nothing here but the helpers' history
    } finally {
      dispose();
    }
  });

  it("holds lit materials' occlusion read inside the camera's sub-rectangle (both languages)", async () => {
    for (const language of ["glsl", "wgsl"] as const) {
      const engine = nullEngine(language) as NullEngine;
      const scene = new Scene(engine);
      try {
        setScreenAmbientOcclusion(scene, true);
        const { fragment } = await shaderText(new PBRMaterial("lit", scene));
        expect(fragment).toContain(language === "wgsl" ? "min(fragmentInputs.position.xy * uniforms.mycoSSAOInfo.xy, uniforms.mycoSSAOInfo.zw)" : "min(gl_FragCoord.xy * mycoSSAOInfo.xy, mycoSSAOInfo.zw)");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    }
  });
});
