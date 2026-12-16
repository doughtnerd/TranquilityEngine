/**
 * Screen-space reflections in an upscaling camera's internal viewport (ADR 0780 §2.2), so dynamic resolution keeps
 * moving the scale with SSR on. Babylon's SSR pipeline task runs its four post processes (the trace, two blurs and the
 * combiner) over whole targets; this one draws them in the sub-rectangle of their targets the camera's `ViewportScale`
 * covers this frame (each pass's relative `viewport`), and makes Babylon's shaders read through it, per task, with
 * Babylon's own hook for a post process's shader code (`EffectWrapper.RegisterShaderCodeProcessing`), as the ambient
 * occlusion pass does (`ambientOcclusionPass.ts`):
 * - every filtered read at the pixel's UV goes through `mycoViewUv` / `mycoViewUvAt` (clamped half a texel inside);
 * - the trace's pixel space is the drawn sub-rectangle: its size (`texSize`, the bounds of the march and the texel
 *   fetches of depth, normals and the hit colour) is the depth's allocated size × this frame's share, and its
 *   view-to-pixel matrix (`projectionPixel`, Babylon's from the allocated size) is scaled by the same share. The
 *   sub-rectangle starts at texel (0, 0), so fetched texels need no offset;
 * - the blur steps a texel drawn.
 * If Babylon's shader text changes, the patch throws (the build fails in the tests) rather than draw a stretched image.
 */
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphSSRRenderingPipelineTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/ssrRenderingPipelineTask.js";
import type { FrameGraphPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/postProcessTask.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { relativeViewport, VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS, type ViewportScale } from "./viewportScale";

/** Reads at the pixel's own UV of the trace's full-size inputs (its source and the reflectivity). */
const TRACE_READ_GLSL = /TEXTUREFUNC\((textureSampler|reflectivitySampler),vUV,0\.0\)/g;
const TRACE_READ_WGSL = /textureSampleLevel\((textureSampler|reflectivitySampler),(\w+),input\.vUV,0\.0\)/g;
/** The blur's reads of its source (the reflections, of their own size), at the pixel and along the blur. */
const BLUR_READ_GLSL = /TEXTUREFUNC\(textureSampler,(\w+),0\.0\)/g;
const BLUR_READ_WGSL = /textureSampleLevel\(textureSampler,(\w+),(input\.vUV|\w+),0\.0\)/g;
/** The combiner's reads: the blurred reflections, the image under them and the reflectivity. */
const COMBINE_READ_GLSL = /texture2D\((textureSampler|mainSampler|reflectivitySampler),vUV\)/g;
const COMBINE_READ_WGSL = /textureSample\((textureSampler|mainSampler|reflectivitySampler),(\w+),input\.vUV\)/g;
/** The trace's pixel space: the depth's size, and the view-to-pixel matrix handed to the march. */
const TEX_SIZE = /(texSize(?:: vec2f)?= ?vec2f?\(texture(?:Size|Dimensions)\(depthSampler,0\)\));/g;
const PROJECTION_PIXEL = /^((?:uniforms\.)?projectionPixel),$/m;
/** The blur's step: one texel of its source along its direction, times the radius. */
const BLUR_STEP = /((?:uniforms\.)?texelOffsetScale\.xy)\*blurRadius/;

type Kind = "trace" | "blur" | "combine";

const count = (code: string, re: RegExp) => code.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))?.length ?? 0;

/** Babylon's SSR fragment shader of pass `kind` (either language) reading through the internal viewport. */
function viewportAwareSsr(code: string, kind: Kind): string {
  const wgsl = code.includes("varying vUV: vec2f;");
  const varying = wgsl ? "varying vUV: vec2f;" : "varying vec2 vUV;";
  const u = wgsl ? "uniforms." : "";
  const sizes = count(code, /texture(?:Size|Dimensions)\(depthSampler,0\)/);
  const changed = () => new Error(`Babylon's screen-space reflection shaders changed (${kind}): check ssrViewport.ts`);
  if (!code.includes(varying) || count(code, TEX_SIZE) !== sizes) throw changed();
  /** A filtered read of texture `t` at `uv` held in the sub-rectangle, for a texture of its own size. */
  const at = (t: string, uv: string) => `mycoViewUvAt(${uv},1.0/${wgsl ? "vec2f(textureDimensions" : "vec2(textureSize"}(${t},0)))`;
  let patched: string;
  if (kind === "trace") {
    const reads = count(code, wgsl ? TRACE_READ_WGSL : TRACE_READ_GLSL);
    if (reads < 3 || sizes !== 1 || !PROJECTION_PIXEL.test(code)) throw changed();
    // The trace's inputs share the camera's allocation: `mycoViewUv`.
    patched = wgsl
      ? code.replace(TRACE_READ_WGSL, (_, t: string, s: string) => `textureSampleLevel(${t},${s},mycoViewUv(input.vUV),0.0)`)
      : code.replace(TRACE_READ_GLSL, (_, t: string) => `TEXTUREFUNC(${t},mycoViewUv(vUV),0.0)`);
    const scale = wgsl
      ? `mat4x4f(vec4f(${u}mycoViewport.x,0.0,0.0,0.0),vec4f(0.0,${u}mycoViewport.y,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(0.0,0.0,0.0,1.0))`
      : "mat4(vec4(mycoViewport.x,0.0,0.0,0.0),vec4(0.0,mycoViewport.y,0.0,0.0),vec4(0.0,0.0,1.0,0.0),vec4(0.0,0.0,0.0,1.0))";
    patched = patched.replace(PROJECTION_PIXEL, (_, m: string) => `${scale}*${m},`);
  } else if (kind === "blur") {
    const reads = count(code, wgsl ? BLUR_READ_WGSL : BLUR_READ_GLSL);
    if (reads < 3 || !BLUR_STEP.test(code)) throw changed();
    patched = wgsl
      ? code.replace(BLUR_READ_WGSL, (_, s: string, uv: string) => `textureSampleLevel(textureSampler,${s},${at("textureSampler", uv)},0.0)`)
      : code.replace(BLUR_READ_GLSL, (_, uv: string) => `TEXTUREFUNC(textureSampler,${at("textureSampler", uv)},0.0)`);
    patched = patched.replace(BLUR_STEP, (_, step: string) => `${step}/${u}mycoViewport.xy*blurRadius`);
  } else {
    const reads = count(code, wgsl ? COMBINE_READ_WGSL : COMBINE_READ_GLSL);
    if (reads < 4) throw changed();
    patched = wgsl
      ? code.replace(COMBINE_READ_WGSL, (_, t: string, s: string) => `textureSample(${t},${s},${at(t, "input.vUV")})`)
      : code.replace(COMBINE_READ_GLSL, (_, t: string) => `texture2D(${t},${at(t, "vUV")})`);
  }
  return patched.replace(TEX_SIZE, (_, size: string) => `${size}*${u}mycoViewport.xy;`).replace(varying, `${varying}\n${VIEWPORT_SCALE_KSL.text(wgsl ? "wgsl" : "glsl")}\n`);
}

/** Each task's own name for Babylon's shader-code hook (it is keyed by the post processes' names). */
let tasksMade = 0;

/** The four passes of Babylon's SSR pipeline task (private there), each a post-process task with a `viewport`. */
interface SsrPasses {
  _ssr: FrameGraphPostProcessTask;
  _ssrBlurX: FrameGraphPostProcessTask;
  _ssrBlurY: FrameGraphPostProcessTask;
  _ssrBlurCombiner: FrameGraphPostProcessTask;
}

/**
 * @internal Babylon's SSR pipeline task drawn in a camera's internal viewport (see the head of this file). Make it with
 * `create`: the shader hook is registered before Babylon's pipeline makes its post processes.
 */
export class FrameGraphViewportSSRTask extends FrameGraphSSRRenderingPipelineTask {
  private constructor(
    name: string,
    frameGraph: FrameGraph,
    textureType: number,
    private readonly hooked: readonly string[],
    /** The camera's internal viewport, read each frame. */
    readonly viewport: ViewportScale,
  ) {
    super(hooked[0]!, frameGraph, textureType);
    this.name = name; // the task's and its passes' names; the post processes keep the hook's
    const rect = relativeViewport(viewport);
    const passes = this as unknown as SsrPasses;
    for (const pass of [passes._ssr, passes._ssrBlurX, passes._ssrBlurY, passes._ssrBlurCombiner]) pass.viewport = rect;
  }

  /** Camera `name`'s reflections in `viewport` (its passes' targets as Babylon's task allocates them, `textureType`). */
  static create(name: string, frameGraph: FrameGraph, textureType: number, viewport: ViewportScale): FrameGraphViewportSSRTask {
    // A name of this task's own keeps another graph's task of the same name (a rebuild) from taking or dropping its hook.
    const id = `${name}#${tasksMade++}`;
    const hooked = [id, `${id} BlurX`, `${id} BlurY`, `${id} BlurCombiner`] as const;
    const kinds: Kind[] = ["trace", "blur", "blur", "combine"];
    const bind = (_: string, effect: Effect): void => viewport.bind(effect);
    hooked.forEach((name, k) => {
      EffectWrapper.RegisterShaderCodeProcessing(name, {
        processCodeAfterIncludes: (_, shaderType, code) => (shaderType === "fragment" ? viewportAwareSsr(code, kinds[k]!) : code),
        // Its own define, so a compiled effect is never shared with an unpatched SSR of the same settings.
        defineCustomBindings: (_, defines, uniforms) => {
          uniforms.push(...VIEWPORT_SCALE_UNIFORMS);
          return `${defines ?? ""}\n#define MYCO_VIEWPORT\n`;
        },
        bindCustomBindings: bind,
      });
    });
    return new FrameGraphViewportSSRTask(name, frameGraph, textureType, hooked, viewport);
  }

  override getClassName(): string {
    return "FrameGraphViewportSSRTask";
  }

  override dispose(): void {
    super.dispose();
    for (const hooked of this.hooked) EffectWrapper.RegisterShaderCodeProcessing(hooked);
  }
}
