/**
 * Lens flare occlusion on the GPU (ADR 0785 §4.2, HDRP's Lens Flare (SRP) Occlusion: "based on the depth buffer"): one
 * small pass per camera, after its render pass and half-res composite and before the upscaler, writes one texel per
 * flare (`LENS_FLARE_MAX_PER_CAMERA`, 64) into a 64 × 1 half-float row, which the flare draw reads in its vertex shader
 * (`lensFlarePass.ts`'s `mycoFlareOcclusion`). There is no CPU readback.
 *
 * Per flare (its slot, a column of the data texture `flareOcclusionData`, filled each frame by `LensFlareView`):
 * - **row 0:** the test disc's centre in whole-view UV, the light's view depth moved `occlusionOffset` toward the camera,
 *   and the mode: 0 hidden (no flare, or the light behind the camera), 1 seen (occlusion off), 2 tested;
 * - **row 1:** the disc's radius (`occlusionRadius` metres, projected at the light's depth) in UV per axis, the sample
 *   count (`occlusionSamples`, 1–64) and whether off-screen samples count as seen (`allowOffScreen`);
 * - **row 2:** 1 when the slot is new this frame (no blend with what it held before).
 *
 * Samples lie on a Vogel (golden-angle) disc. One counts as seen where the geometry pass's view depth (at the internal
 * resolution, read through this frame's viewport, ADR 0780 §2.2) is at or beyond the light's: geometry in front hides it.
 * The share seen is blended with last frame's over about `LENS_FLARE_OCCLUSION_SECONDS` (0.1 s), so flares don't pop.
 * Blended surfaces don't occlude (HDRP's test reads depth only). Not done: dimming by the froxel fog's transmittance
 * (the ADR's §4.2 asks for it where volumetric fog runs).
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { LENS_FLARE_MAX_PER_CAMERA, LENS_FLARE_OCCLUSION_SECONDS } from "../lensFlare";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS, type ViewportScale } from "./viewportScale";

/** Rows of the per-flare data texture (`flareOcclusionData`): see the head of this file. */
export const LENS_FLARE_OCCLUSION_ROWS = 3;

/** The pass's name in the shader store ("<name>PixelShader"), its uniforms and textures, and its entry. */
export const LENS_FLARE_OCCLUSION_SHADER = Object.freeze({
  name: "mycoLensFlareOcclusion",
  uniforms: Object.freeze(["flareOcclusionInfo", ...VIEWPORT_SCALE_UNIFORMS]),
  samplers: Object.freeze(["flareOcclusionData", "flareDepth", "flareHistory"]),
  entry: "mycoFlareOcclusionKernel",
});

/** The pass's KSL (ADR 0250): the data, depth and history textures, the viewport helpers and the kernel (uv → rgba). */
export const LENS_FLARE_OCCLUSION_SOURCE: ShaderSource = shaderSource(
  /* KSL */ `
TEXTURE2D(flareOcclusionData);
TEXTURE2D(flareDepth);
TEXTURE2D(flareHistory);
// flareOcclusionInfo: the share of this frame's value in the blend (1 - exp(-dt / 0.1 s)), -, -, -
UNIFORM(KV4, flareOcclusionInfo);
`,
  VIEWPORT_SCALE_KSL,
  /* KSL */ `
FN(KV4, mycoFlareSlotData, KF slot, KF row) {
  return KTEX(flareOcclusionData, KV2((slot + 0.5) / ${LENS_FLARE_MAX_PER_CAMERA}.0, (row + 0.5) / ${LENS_FLARE_OCCLUSION_ROWS}.0));
}

// The share of the flare's test disc that is seen: place (u, v, view depth, mode), disc (radius u, radius v, samples,
// off-screen samples seen).
FN(KF, mycoFlareSeen, KV4 place, KV4 disc) {
  VAR(KF, mode) = floor(place.w + 0.5);
  if (mode < 0.5) { return 0.0; }
  if (mode < 1.5) { return 1.0; }
  VAR(KF, n) = clamp(floor(disc.z + 0.5), 1.0, 64.0);
  VAR(KF, seen) = 0.0;
  for (VAR(KI, i) = 0; i < 64; i++) {
    VAR(KF, k) = KF(i);
    if (k < n) {
      VAR(KF, r) = sqrt((k + 0.5) / n);
      VAR(KF, a) = k * 2.399963229728653;
      VAR(KV2, q) = place.xy + disc.xy * KV2(r * cos(a), r * sin(a));
      if (max(abs(q.x - 0.5), abs(q.y - 0.5)) > 0.5) {
        seen = seen + select(0.0, 1.0, disc.w > 0.5);
      } else {
        VAR(KF, depth) = KTEX(flareDepth, mycoViewUv(q)).x;
        seen = seen + select(0.0, 1.0, depth >= place.z);
      }
    }
  }
  return seen / n;
}

FN(KV4, ${LENS_FLARE_OCCLUSION_SHADER.entry}, KV2 uv) {
  VAR(KF, slot) = min(floor(uv.x * ${LENS_FLARE_MAX_PER_CAMERA}.0), ${LENS_FLARE_MAX_PER_CAMERA - 1}.0);
  VAR(KF, now) = mycoFlareSeen(mycoFlareSlotData(slot, 0.0), mycoFlareSlotData(slot, 1.0));
  VAR(KF, before) = KTEX(flareHistory, KV2((slot + 0.5) / ${LENS_FLARE_MAX_PER_CAMERA}.0, 0.5)).x;
  VAR(KF, k) = select(clamp(UNI(flareOcclusionInfo).x, 0.0, 1.0), 1.0, mycoFlareSlotData(slot, 2.0).x > 0.5);
  return KV4(mix(before, now, k), 0.0, 0.0, 1.0);
}
`,
);

ShaderStore.ShadersStoreWGSL[`${LENS_FLARE_OCCLUSION_SHADER.name}PixelShader`] = `varying vUV: vec2f;\n${LENS_FLARE_OCCLUSION_SOURCE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${LENS_FLARE_OCCLUSION_SHADER.entry}(fragmentInputs.vUV);\n}\n`;
ShaderStore.ShadersStore[`${LENS_FLARE_OCCLUSION_SHADER.name}PixelShader`] = `precision highp float;\nvarying vec2 vUV;\n${LENS_FLARE_OCCLUSION_SOURCE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${LENS_FLARE_OCCLUSION_SHADER.entry}(vUV);\n}\n`;

/** The share of this frame's occlusion in the blend after `dt` seconds (an exponential follow over 0.1 s). */
export function occlusionBlend(dt: number): number {
  if (!(dt > 0)) return 1;
  return 1 - Math.exp(-dt / LENS_FLARE_OCCLUSION_SECONDS);
}

/**
 * One camera's occlusion pass. `data` is filled each frame (`LensFlareView`) and uploaded by `upload`; `outputTexture`
 * (64 × 1, a history texture: it reads what it wrote last frame) is what the flare draw reads.
 */
export class FrameGraphLensFlareOcclusionTask extends FrameGraphTask {
  /** The geometry pass's view depth (internal resolution). Set before the graph records. */
  depthTexture: FrameGraphTextureHandle | undefined;
  readonly outputTexture: FrameGraphTextureHandle;
  /** Per slot, `LENS_FLARE_OCCLUSION_ROWS` rows of RGBA (see the head of this file), uploaded by `upload`. */
  readonly data = new Float32Array(LENS_FLARE_MAX_PER_CAMERA * LENS_FLARE_OCCLUSION_ROWS * 4);
  /** This frame's blend (`occlusionBlend`). */
  blend = 1;

  private readonly effect: EffectWrapper;
  private readonly dataTexture: RawTexture;
  private context: FrameGraphRenderContext | null = null;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    scene: Scene,
    private readonly viewport: ViewportScale,
  ) {
    super(name, frameGraph);
    const engine = frameGraph.engine;
    this.effect = new EffectWrapper({
      engine,
      name: LENS_FLARE_OCCLUSION_SHADER.name,
      fragmentShader: LENS_FLARE_OCCLUSION_SHADER.name,
      useShaderStore: true,
      useAsPostProcess: true,
      allowEmptySourceTexture: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...LENS_FLARE_OCCLUSION_SHADER.uniforms],
      samplers: [...LENS_FLARE_OCCLUSION_SHADER.samplers],
    });
    this.dataTexture = new RawTexture(this.data, LENS_FLARE_MAX_PER_CAMERA, LENS_FLARE_OCCLUSION_ROWS, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    this.dataTexture.name = `${name}Data`;
    const half = engine.getCaps().textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT;
    this.outputTexture = frameGraph.textureManager.createRenderTargetTexture(name, {
      size: { width: LENS_FLARE_MAX_PER_CAMERA, height: 1 },
      sizeIsPercentage: false,
      isHistoryTexture: true,
      options: { createMipMaps: false, samples: 1, types: [half], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] },
    });
  }

  override getClassName(): string {
    return "MycoLensFlareOcclusionTask";
  }

  override isReady(): boolean {
    return this.effect.isReady();
  }

  /** Uploads `data` (call once a frame, after filling it). */
  upload(): void {
    this.dataTexture.update(this.data);
  }

  record(): void {
    const depth = this.depthTexture;
    if (depth === undefined) throw new Error(`lens flare occlusion task "${this.name}": the depth texture is required`);
    const output = this.outputTexture;
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(output);
    pass.addDependencies([depth, output]);
    const viewport = this.viewport;
    const bind = (): void => {
      const effect = this.effect.drawWrapper.effect!;
      effect.setFloat4("flareOcclusionInfo", this.blend, 0, 0, 0);
      viewport.bind(effect);
      effect.setTexture("flareOcclusionData", this.dataTexture);
      this.context!.bindTextureHandle(effect, "flareDepth", depth);
      this.context!.bindTextureHandle(effect, "flareHistory", output);
      this.effect.bind();
    };
    pass.setExecuteFunc((context) => {
      if (!this.effect.drawWrapper.effect) return;
      this.context = context;
      context.setTextureSamplingMode(depth, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      context.applyFullScreenEffect(this.effect.drawWrapper, bind);
    });
    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(output);
    disabled.addDependencies([depth]);
    disabled.setExecuteFunc(() => {});
  }

  override dispose(): void {
    this.effect.dispose();
    this.dataTexture.dispose();
    super.dispose();
  }
}
