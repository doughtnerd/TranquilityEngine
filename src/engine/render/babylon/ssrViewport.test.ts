// ADR 0780 §2.2: screen-space reflections in the internal viewport. Babylon's SSR passes, as this task makes them, read
// through the viewport's helpers and trace in the drawn sub-rectangle's pixels (checked on the shader text Babylon
// compiles on a NullEngine, both languages), and bind this frame's sub-rectangle.
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { nullEngine } from "../../tests/pbrShaderSource";
import "./ssrShaders";
import { FrameGraphViewportSSRTask } from "./ssrViewport";
import { ViewportScale } from "./viewportScale";

/** Until `wrapper`'s effect has compiled (its shader loads asynchronously). */
async function ready(wrapper: EffectWrapper): Promise<Effect> {
  for (let tries = 0; !wrapper.isReady(); tries++) {
    if (tries >= 200) throw new Error(`${wrapper.name} never became ready`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return wrapper.drawWrapper.effect!;
}

/** A camera's SSR task on a NullEngine in `language`, set as the frame sets it (blurred, Fresnel), in a 400 × 200 viewport. */
function make(language: "glsl" | "wgsl") {
  const engine = nullEngine(language);
  const scene = new Scene(engine);
  const graph = new FrameGraph(scene);
  const viewport = new ViewportScale();
  viewport.configure(600, 300, 2 / 3);
  const task = FrameGraphViewportSSRTask.create("ssr0", graph, 2, viewport);
  task.ssr.blurDispersionStrength = 0.03;
  task.ssr.useFresnel = true;
  task.ssr.enableSmoothReflections = true;
  const passes = { trace: task.ssr._ssrPostProcess, blurX: task.ssr._ssrBlurXPostProcess, blurY: task.ssr._ssrBlurYPostProcess, combine: task.ssr._ssrBlurCombinerPostProcess };
  return { viewport, task, passes, dispose: () => (task.dispose(), graph.dispose(), scene.dispose(), engine.dispose()) };
}

describe("screen-space reflections in the internal viewport (ADR 0780 §2.2)", () => {
  for (const language of ["glsl", "wgsl"] as const) {
    it(`reads through this frame's sub-rectangle and traces in its pixels (${language})`, async () => {
      const { passes, task, dispose } = make(language);
      try {
        const wgsl = language === "wgsl";
        const u = wgsl ? "uniforms." : "";
        const uv = wgsl ? "input.vUV" : "vUV";
        const trace = (await ready(passes.trace)).fragmentSourceCode;
        const blurX = (await ready(passes.blurX)).fragmentSourceCode;
        const blurY = (await ready(passes.blurY)).fragmentSourceCode;
        const combine = (await ready(passes.combine)).fragmentSourceCode;
        expect(task.name).toBe("ssr0"); // the task keeps the frame's name; only its post processes carry the hook's
        for (const code of [trace, blurX, blurY, combine]) expect(code).toContain("mycoViewRectUv");
        // The trace: the source and reflectivity at the pixel, through the sub-rectangle; its pixel space the drawn one.
        const read = (t: string) => (wgsl ? new RegExp(`textureSampleLevel\\(${t},\\w+,(.+?),0\\.0\\)`, "g") : new RegExp(`TEXTUREFUNC\\(${t},(.+?),0\\.0\\)`, "g"));
        const coords = (code: string, t: string) => [...code.matchAll(read(t))].map((m) => m[1]);
        expect(coords(trace, "reflectivitySampler")).toEqual([`mycoViewUv(${uv})`]);
        expect(coords(trace, "textureSampler").length).toBeGreaterThanOrEqual(1);
        for (const c of coords(trace, "textureSampler")) expect(c).toBe(`mycoViewUv(${uv})`);
        expect(trace).toMatch(wgsl ? /texSize: vec2f= vec2f\(textureDimensions\(depthSampler,0\)\)\*uniforms\.mycoViewport\.xy;/ : /texSize=vec2\(textureSize\(depthSampler,0\)\)\*mycoViewport\.xy;/);
        expect(trace).toContain(wgsl ? `mat4x4f(vec4f(${u}mycoViewport.x,0.0,0.0,0.0),vec4f(0.0,${u}mycoViewport.y,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(0.0,0.0,0.0,1.0))*${u}projectionPixel,` : "mat4(vec4(mycoViewport.x,0.0,0.0,0.0),vec4(0.0,mycoViewport.y,0.0,0.0),vec4(0.0,0.0,1.0,0.0),vec4(0.0,0.0,0.0,1.0))*projectionPixel,");
        // The blurs: every read of the reflections through the sub-rectangle of their own size; a step a texel drawn.
        const size = (t: string) => (wgsl ? `1.0/vec2f(textureDimensions(${t},0))` : `1.0/vec2(textureSize(${t},0))`);
        for (const blur of [blurX, blurY]) {
          const reads = coords(blur, "textureSampler");
          expect(reads.length).toBe(3); // at the pixel twice, and along the blur (in `processSample`)
          for (const c of reads) expect(c).toMatch(new RegExp(`^mycoViewUvAt\\((${uv.replace(".", "\\.")}|offsetUV),${size("textureSampler").replace(/[().]/g, "\\$&")}\\)$`));
          expect(blur).toContain(`${u}texelOffsetScale.xy/${u}mycoViewport.xy*blurRadius`);
        }
        // The combiner: the blurred reflections, the image under them and the reflectivity, each through the sub-rectangle.
        for (const t of ["textureSampler", "mainSampler", "reflectivitySampler"]) expect(combine).toContain(`${t},${wgsl ? `${t === "mainSampler" ? "textureSampler" : t}Sampler,` : ""}mycoViewUvAt(${uv},${size(t)})`);
        expect(combine).not.toMatch(wgsl ? /textureSample\(\w+,\w+,fragmentInputs\.vUV\)/ : /texture2D\(\w+,vUV\)/);
        expect(combine).toMatch(wgsl ? /textureDimensions\(depthSampler,0\)\)\*uniforms\.mycoViewport\.xy;/ : /textureSize\(depthSampler,0\)\)\*mycoViewport\.xy;/);
      } finally {
        dispose();
      }
    });
  }

  for (const language of ["glsl", "wgsl"] as const) {
    it(`leaves a planar probe's receivers alone: no ray, and the image under them kept (ADR 0785 §1.4, T24; ${language})`, async () => {
      const { passes, dispose } = make(language);
      try {
        const wgsl = language === "wgsl";
        const trace = (await ready(passes.trace)).fragmentSourceCode;
        const combine = (await ready(passes.combine)).fragmentSourceCode;
        const flags = wgsl ? "textureLoad(normalSampler,vec2<i32>(input.vUV*texSize),0).a" : "texelFetch(normalSampler,ivec2(vUV*texSize),0).a";
        const out = (v: string) => (wgsl ? `fragmentOutputs.color=${v};return fragmentOutputs;` : `gl_FragColor=${v};return;`);
        for (const code of [trace, combine]) {
          expect(code).toMatch(wgsl ? /fn mycoPlanarReceiverPixel\(flags: f32\) -> bool/ : /bool mycoPlanarReceiverPixel\(float flags\)/);
          // Tested at the pixel, right after its normal is read (texSize the drawn rectangle's, as the viewport sets it).
          const at = code.indexOf(`if (mycoPlanarReceiverPixel(${flags})) {`);
          expect(at).toBeGreaterThan(code.indexOf("csNormal"));
          expect(at).toBeLessThan(code.indexOf("csReflectedVector") < 0 ? code.indexOf("reflectionMultiplier") : code.indexOf("csReflectedVector"));
        }
        // The trace starts no ray there: the blurred reflections hold nothing at the pixel (the frame always blurs).
        const traced = trace.slice(trace.indexOf("if (mycoPlanarReceiverPixel("));
        expect(traced.slice(0, traced.indexOf("}"))).toContain(out(wgsl ? "vec4f(0.)" : "vec4(0.)"));
        expect(traced.indexOf(out(wgsl ? "vec4f(0.)" : "vec4(0.)"))).toBeLessThan(traced.indexOf("traceScreenSpaceRay1"));
        // The combiner leaves the image as it is (the planar receiver's own reflection), not darkened under an empty one.
        const combined = combine.slice(combine.indexOf("if (mycoPlanarReceiverPixel("));
        expect(combined.slice(0, combined.indexOf("}"))).toContain(out("color"));
        expect(combined.indexOf(out("color"))).toBeLessThan(combined.indexOf("colorMultiplier"));
      } finally {
        dispose();
      }
    });
  }

  it("binds this frame's and last frame's sub-rectangles to every pass, read live", async () => {
    const { viewport, passes, dispose } = make("glsl");
    try {
      const set: Record<string, number[]> = {};
      const all = [passes.trace, passes.blurX, passes.blurY, passes.combine];
      for (const p of all) {
        const e = await ready(p);
        e.setFloat4 = ((name: string, ...v: number[]) => ((set[name] = v), e)) as Effect["setFloat4"];
      }
      const alloc = { w: viewport.allocatedWidth, h: viewport.allocatedHeight };
      viewport.setScale(0.5);
      for (const p of all) {
        delete set.mycoViewport;
        p.bind();
        expect(set.mycoViewport).toEqual([viewport.width / alloc.w, viewport.height / alloc.h, 1, 1]);
        expect(set.mycoViewportTexel).toEqual([1 / alloc.w, 1 / alloc.h, alloc.w, alloc.h]);
      }
    } finally {
      dispose();
    }
  });
});
