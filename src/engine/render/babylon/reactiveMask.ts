/**
 * The temporal upscaler's reactive mask (ADR 0780 §1.4): an R8G8 target at the internal resolution, drawn right before
 * the upscaler (`upscaler.ts`) and read by its prepare pass.
 *
 * - **R, reactive.** FSR 2's auto-generated reactivity (AMD FidelityFX FSR 2.2, MIT, `GPUOpen-Effects/FidelityFX-FSR2`
 *   at `1680d1e`, `src/ffx-fsr2-api/shaders/ffx_fsr2_autogen_reactive_pass.glsl:85-90`, the README's "Automatically
 *   generating reactivity"): the largest channel of `|final − opaque|`, both tonemapped, times a scale and held at a
 *   cutoff. `opaque` is ADR 0779's scene colour copy, taken before the blended queues draw; `final` is the internal image
 *   the upscaler takes (after the half-res composite). So what draws without motion vectors (transparent queues,
 *   particles, ribbons, world canvases, the half-res composite) leans the upscaler toward the current frame.
 * - **G, composition** (FSR 2's transparency-and-composition mask, `ffx_fsr2_upsample.h`'s `fTransparencyAndComposition`):
 *   the materials' own `Surface.reactive` (ADR 0780 §1.4), which the geometry pass wrote into its linear velocity
 *   target's blue (`geometryFlags.ts`, on upscaling cameras only: `CameraPassPlan.geometry.reactive`) and this pass
 *   copies (`compositionTexture`); 0 without it. In place of a depth-equal pass drawing the opaque meshes again: the
 *   geometry pass already draws each of them once with the same vertex code, so the value costs one channel of a target
 *   it writes anyway, and no draw, pipeline or shader variant.
 *
 * The pass draws into this frame's sub-rectangle of its max-size target (ADR 0780 §2.1) and reads through the viewport
 * helpers (`viewportScale.ts`). Colour is pre-exposed as the upscaler's is (ADR 0707): the camera's exposure, or with
 * automatic exposure last frame's adapted EV.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import type { AdaptedEv } from "./autoExposure";
import { drawInViewport } from "./upscaler";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS, type ViewportScale } from "./viewportScale";

/** FSR 2's autogen defaults as ADR 0780 §1.4 takes them: the scale on the colour difference, and the most it reaches. */
export const REACTIVE_SCALE = 5;
export const REACTIVE_CUTOFF = 0.9;

/** The reactive pass's shader: its name in the shader store, KSL source, uniforms and textures. */
export interface ReactiveMaskShader {
  readonly name: string;
  readonly source: ShaderSource;
  readonly uniforms: readonly string[];
  readonly samplers: readonly string[];
}

const SOURCE = shaderSource(
  /* KSL */ `
// reactiveInfo: the scale, the cutoff, the exposure, 1 with automatic exposure (or 0).
UNIFORM(KV4, reactiveInfo);
// reactiveComposition.x: 1 when reactiveCompositionSampler holds the materials' reactive in its blue (or 0: none).
UNIFORM(KV4, reactiveComposition);
TEXTURE2D(reactiveColor);
TEXTURE2D(reactiveOpaque);
TEXTURE2D(reactiveExposureSampler);
TEXTURE2D(reactiveCompositionSampler);
`,
  VIEWPORT_SCALE_KSL,
  /* KSL */ `
FN(KF, mycoReactiveExposure) {
  VAR(KF, ev) = KTEX(reactiveExposureSampler, KV2(0.5, 0.5)).x;
  return max(UNI(reactiveInfo).z * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(reactiveInfo).w > 0.5), 1e-20);
}

// Exposed and tonemapped (FSR 2's Tonemap, ffx_fsr2_common.h:335-338), NaN and Inf held to half-float range first.
FN(KV3, mycoReactiveTonemap, KV3 c, KF k) {
  VAR(KV3, e) = min(max(c * k, KV3(0.0)), KV3(65504.0));
  return e / (max(max(e.x, e.y), e.z) + 1.0);
}

// The mask at a viewport UV: R reactive (autogen), G composition (the materials' reactive).
FN(KV4, mycoReactiveMask, KV2 uv) {
  VAR(KV2, at) = mycoViewUv(uv);
  VAR(KF, k) = mycoReactiveExposure();
  VAR(KV3, post) = mycoReactiveTonemap(KTEX(reactiveColor, at).xyz, k);
  VAR(KV3, pre) = mycoReactiveTonemap(KTEX(reactiveOpaque, at).xyz, k);
  VAR(KV3, delta) = abs(post - pre);
  VAR(KF, r) = min(max(delta.x, max(delta.y, delta.z)) * UNI(reactiveInfo).x, UNI(reactiveInfo).y);
  VAR(KF, g) = clamp(KTEX(reactiveCompositionSampler, at).z * UNI(reactiveComposition).x, 0.0, 1.0);
  return KV4(r, g, 0.0, 1.0);
}
`,
);

/** The reactive pass's shader, registered in both languages when this module loads. */
export const REACTIVE_MASK: ReactiveMaskShader = {
  name: "mycoReactiveMask",
  source: SOURCE,
  uniforms: ["reactiveInfo", "reactiveComposition", ...VIEWPORT_SCALE_UNIFORMS],
  samplers: ["reactiveColor", "reactiveOpaque", "reactiveExposureSampler", "reactiveCompositionSampler"],
};

ShaderStore.ShadersStore[`${REACTIVE_MASK.name}PixelShader`] = `varying vec2 vUV;\n${SOURCE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = mycoReactiveMask(vUV);\n}\n`;
ShaderStore.ShadersStoreWGSL[`${REACTIVE_MASK.name}PixelShader`] = `varying vUV: vec2f;\n${SOURCE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = mycoReactiveMask(input.vUV);\n}\n`;

/**
 * One camera's reactive mask. Set the final internal image (`colorTexture`) and the scene colour copy (`opaqueTexture`)
 * before the graph records, and the geometry pass's linear velocity (`compositionTexture`) when its blue holds the
 * materials' reactive; `outputTexture` (R8G8, the camera's max internal size) is what the upscaler reads.
 */
export class FrameGraphReactiveMaskTask extends FrameGraphTask {
  colorTexture: FrameGraphTextureHandle | undefined;
  opaqueTexture: FrameGraphTextureHandle | undefined;
  /** The geometry pass's RGBA linear velocity, its blue the materials' reactive (G), or undefined: G is 0. */
  compositionTexture: FrameGraphTextureHandle | undefined;
  /** Automatic exposure's adapted EV, or null without it. Set before the graph records. */
  exposureEv: AdaptedEv | null = null;
  readonly outputTexture: FrameGraphTextureHandle;

  private readonly effect: EffectWrapper;
  private exposure = 1;
  private autoExposure = false;
  /** The render context of the pass being run (set in its execute function, read by its bindings: no closure a frame). */
  private context: FrameGraphRenderContext | null = null;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    private readonly viewport: ViewportScale,
  ) {
    super(name, frameGraph);
    const engine = frameGraph.engine;
    this.effect = new EffectWrapper({
      engine,
      name: REACTIVE_MASK.name,
      fragmentShader: REACTIVE_MASK.name,
      useShaderStore: true,
      useAsPostProcess: true,
      allowEmptySourceTexture: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...REACTIVE_MASK.uniforms],
      samplers: [...REACTIVE_MASK.samplers],
    });
    // Allocated with the graph at the camera's max internal size (ADR 0780 §2.1).
    this.outputTexture = frameGraph.textureManager.createRenderTargetTexture(name, {
      size: { width: viewport.allocatedWidth, height: viewport.allocatedHeight },
      sizeIsPercentage: false,
      options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RG], useSRGBBuffers: [false], labels: [name] },
    });
  }

  override getClassName(): string {
    return "MycoReactiveMaskTask";
  }

  override isReady(): boolean {
    return this.effect.isReady();
  }

  /** This frame's exposure, as the finish pass applies it (`setExposure` of the TAA resolve). Allocates nothing. */
  setExposure(exposure: number, auto: boolean): void {
    this.exposure = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
    this.autoExposure = auto;
  }

  record(): void {
    const { colorTexture: color, opaqueTexture: opaque, compositionTexture: composition } = this;
    if (color === undefined || opaque === undefined) throw new Error(`reactive mask task "${this.name}": colour and opaque textures are required`);
    const ev = this.exposureEv;
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(this.outputTexture);
    pass.addDependencies([color, opaque]);
    if (ev?.handle !== undefined) pass.addDependencies(ev.handle);
    if (composition !== undefined) pass.addDependencies(composition);
    const engine = this._frameGraph.engine;
    const viewport = this.viewport;
    const bind = (): void => {
      const effect = this.effect.drawWrapper.effect!;
      effect.setFloat4("reactiveInfo", REACTIVE_SCALE, REACTIVE_CUTOFF, this.exposure, this.autoExposure && !!ev ? 1 : 0);
      viewport.bind(effect);
      if (ev?.texture) effect.setTexture("reactiveExposureSampler", ev.texture);
      else this.context!.bindTextureHandle(effect, "reactiveExposureSampler", ev?.handle ?? color);
      this.context!.bindTextureHandle(effect, "reactiveColor", color);
      this.context!.bindTextureHandle(effect, "reactiveOpaque", opaque);
      // Without the materials' reactive, G reads the colour and weighs it 0 (a texture must be bound either way).
      effect.setFloat4("reactiveComposition", composition !== undefined ? 1 : 0, 0, 0, 0);
      this.context!.bindTextureHandle(effect, "reactiveCompositionSampler", composition ?? color);
      this.effect.bind();
    };
    pass.setExecuteFunc((context) => {
      if (!this.effect.drawWrapper.effect) return;
      this.context = context;
      context.setTextureSamplingMode(color, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      // The copy is sampled trilinearly by the transmissive queue (drawn before this); its level 0 here, texel for texel.
      context.setTextureSamplingMode(opaque, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      if (composition !== undefined) context.setTextureSamplingMode(composition, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      drawInViewport(context, engine, viewport, this.effect.drawWrapper, bind);
    });
    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(this.outputTexture);
    disabled.addDependencies([color, opaque]);
    if (composition !== undefined) disabled.addDependencies(composition);
    disabled.setExecuteFunc(() => {});
  }

  override dispose(): void {
    this.effect.dispose();
    super.dispose();
  }
}
