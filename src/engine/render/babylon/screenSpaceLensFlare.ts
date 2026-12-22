/**
 * Screen-space lens flare (ADR 0785 §4.3, HDRP's Screen Space Lens Flare, 17.1): ghosts, a warped halo and streaks made
 * from the bright parts of the image, not from lights. Part of bloom's chain (`bloomPass.ts`): one pass reads bloom's
 * level at mip bias 1 (`SSLF_DEFAULTS.bloomMipBias`: the second level, a quarter of the camera's size, already
 * thresholded by bloom's prefilter) and writes a target of that size, which the finish pass adds to the bloom before its
 * composite (`finishShader.ts`'s `sslfMix`), as HDRP writes its flare into the bloom texture. So the flare is scaled by
 * bloom's intensity, and runs only where bloom does (the pass plan's `sslf`, `passPlan.ts`).
 *
 * The maths (KSL, ADR 0250), from John Chapman's "Pseudo Lens Flare" (2013) and HDRP's documented settings:
 * - **Regular ghosts:** the image flipped through the screen's centre and scaled by the starting position (1.25):
 *   `q = c − (uv − c) × start`.
 * - **Reversed ghosts:** the image unflipped, scaled down about the centre by the scale (1.5): `q = c + (uv − c) / scale`.
 * - **Warped halo:** Chapman's halo, a ring a fixed share of the screen's height from the centre, made round by the
 *   aspect ratio (HDRP's "warped" flare), weighted toward the ring.
 * - **Vignette:** each ghost and halo sample is weighted down toward the screen's edge (HDRP's Vignette Effect 1), so
 *   bright edges don't pop in.
 * - **Streaks:** a 16-tap blur along `sslfStreakAngle` of the light above `sslfStreakThreshold` (on the exposed image),
 *   `sslfStreakLength` of the screen long, tent-weighted. In this one pass rather than a separate pair of blur passes:
 *   16 taps at quarter resolution cost less than a second target.
 * - **Chromatic aberration:** red and blue read apart along the direction from the centre (`sslfChromaticAberration`).
 * The result is `tint × intensity × (regular·R + reversed·V + warped·H + streaks·S)`, in the bloom's units (scene
 * linear, unexposed). Each sample counts once (HDRP's Samples 1).
 *
 * Cost: about 20 taps a quarter-resolution pixel (about 0.1 ms at 1440p output). Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { SSLF_DEFAULTS, type ScreenSpaceLensFlare } from "../postEffects";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { FrameGraphExposedPostProcessTask, type BabylonAutoExposure } from "./autoExposure";

/** The pass's name in the shader store ("<name>PixelShader"), its uniforms (vec4s) and its textures beside `textureSampler` (the bloom level). */
export const SSLF_SHADER = Object.freeze({
  name: "mycoScreenSpaceLensFlare",
  uniforms: Object.freeze(["sslfGhosts", "sslfStreak", "sslfShape", "sslfTint", "sslfAuto"]),
  samplers: Object.freeze(["sslfExposure"]),
  entry: "mycoSslfKernel",
});

/** The pass's KSL: its uniforms and textures, then the kernel (`SSLF_SHADER.entry`, uv → rgba). */
export const SSLF_SOURCE: ShaderSource = shaderSource(/* KSL */ `
TEXTURE2D(textureSampler);
TEXTURE2D(sslfExposure);
// sslfGhosts: regular, reversed, warped multipliers, chromatic aberration (0-1)
UNIFORM(KV4, sslfGhosts);
// sslfStreak: streaks multiplier, length (share of the screen), angle (radians), threshold (on the exposed image)
UNIFORM(KV4, sslfStreak);
// sslfShape: starting position, scale, the screen's aspect (width / height), vignette (0-1)
UNIFORM(KV4, sslfShape);
// sslfTint: tint (linear) times intensity, and the exposure the finish pass applies in w (with automatic exposure, its
// compensation)
UNIFORM(KV4, sslfTint);
// sslfAuto.x: 1 with automatic exposure (the adapted EV in sslfExposure), else 0
UNIFORM(KV4, sslfAuto);

// The exposure the finish pass applies (finishShader.ts's exposureScale), for the streaks' threshold.
FN(KF, mycoSslfExposure) {
  VAR(KF, ev) = KTEX(sslfExposure, KV2(0.5, 0.5)).x;
  return max(UNI(sslfTint).w * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(sslfAuto).x > 0.5), 0.000001);
}

FN(KV3, mycoSslfTap, KV2 q, KV2 shift) {
  VAR(KF, r) = KTEX(textureSampler, q + shift).x;
  VAR(KF, g) = KTEX(textureSampler, q).y;
  VAR(KF, b) = KTEX(textureSampler, q - shift).z;
  return max(KV3(r, g, b), KV3(0.0));
}

// 1 at the centre, falling to 0 at the screen's edge (and outside it), blended in by the vignette weight.
FN(KF, mycoSslfVignette, KV2 q) {
  VAR(KV2, d) = abs(q - KV2(0.5, 0.5)) * 2.0;
  VAR(KF, edge) = 1.0 - smoothstep(0.7, 1.0, max(d.x, d.y));
  return mix(1.0, edge, clamp(UNI(sslfShape).w, 0.0, 1.0));
}

FN(KV3, mycoSslfGhost, KV2 q, KV2 shift) {
  return mycoSslfTap(q, shift) * mycoSslfVignette(q);
}

FN(KV3, mycoSslfHalo, KV2 uv, KV2 shift) {
  VAR(KF, aspect) = max(UNI(sslfShape).z, 0.0001);
  VAR(KV2, d) = (KV2(0.5, 0.5) - uv) * KV2(aspect, 1.0);
  VAR(KF, len) = length(d);
  if (len < 0.00001) { return KV3(0.0); }
  VAR(KV2, ring) = (d / len) * 0.4;
  VAR(KV2, q) = uv + ring / KV2(aspect, 1.0);
  VAR(KF, w) = 1.0 - clamp(length((q - KV2(0.5, 0.5)) * KV2(aspect, 1.0)) / 0.70710678, 0.0, 1.0);
  return mycoSslfTap(q, shift) * (w * w * w * w * w) * mycoSslfVignette(q);
}

FN(KV3, mycoSslfStreak, KV2 uv) {
  VAR(KF, aspect) = max(UNI(sslfShape).z, 0.0001);
  VAR(KF, angle) = UNI(sslfStreak).z;
  VAR(KV2, along) = KV2(cos(angle) / aspect, sin(angle)) * (UNI(sslfStreak).y * 0.5);
  VAR(KF, exposure) = mycoSslfExposure();
  VAR(KF, threshold) = UNI(sslfStreak).w;
  VAR(KV3, sum) = KV3(0.0);
  for (VAR(KI, i) = 0; i < 16; i++) {
    VAR(KF, t) = (KF(i) + 0.5) / 8.0 - 1.0;
    VAR(KV3, c) = max(KTEX(textureSampler, uv + along * t).xyz, KV3(0.0)) * exposure;
    VAR(KF, bright) = max(c.x, max(c.y, c.z));
    VAR(KF, keep) = max(bright - threshold, 0.0) / max(bright, 0.000001);
    sum = sum + c * (keep * (1.0 - abs(t)));
  }
  return sum / (8.0 * exposure);
}

FN(KV4, mycoSslfKernel, KV2 uv) {
  VAR(KV2, c) = KV2(0.5, 0.5);
  VAR(KV2, fromCentre) = uv - c;
  VAR(KF, len) = length(fromCentre);
  VAR(KV2, shift) = KV2(0.0, 0.0);
  if (len > 0.00001) { shift = (fromCentre / len) * (UNI(sslfGhosts).w * 0.02); }
  VAR(KV3, regular) = mycoSslfGhost(c - fromCentre * UNI(sslfShape).x, shift);
  VAR(KV3, reversed) = mycoSslfGhost(c + fromCentre / max(UNI(sslfShape).y, 0.0001), shift);
  VAR(KV3, halo) = mycoSslfHalo(uv, shift);
  VAR(KV3, f) = regular * UNI(sslfGhosts).x + reversed * UNI(sslfGhosts).y + halo * UNI(sslfGhosts).z;
  if (UNI(sslfStreak).x > 0.0) { f = f + mycoSslfStreak(uv) * UNI(sslfStreak).x; }
  return KV4(f * UNI(sslfTint).xyz, 1.0);
}
`);

/** Registers the pass's fragment shader in Babylon's shader store, both languages (once). */
function register(): void {
  const name = `${SSLF_SHADER.name}PixelShader`;
  if (ShaderStore.ShadersStoreWGSL[name]) return;
  ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${SSLF_SOURCE.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${SSLF_SHADER.entry}(fragmentInputs.vUV);\n}\n`;
  ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${SSLF_SOURCE.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${SSLF_SHADER.entry}(vUV);\n}\n`;
}
register();

export interface ScreenSpaceLensFlareOptions {
  index: number;
  /** Bloom's level at mip bias 1 and its size: what the flare reads, and the size it writes at. */
  source: FrameGraphTextureHandle;
  size: { width: number; height: number };
  /** Automatic exposure's passes (the streak threshold is on the exposed image), or null. */
  exposure: BabylonAutoExposure | null;
  /** Any texture, bound where the exposure sampler is unread (no automatic exposure). */
  placeholder: () => BaseTexture;
  /** The camera's output aspect (width / height), so the halo is round. */
  aspect: number;
}

/** One camera's screen-space lens flare pass, inside its bloom chain. */
export class BabylonScreenSpaceLensFlare {
  /** The flare at `size`, which the finish pass adds to the bloom. */
  readonly output: FrameGraphTextureHandle;
  private readonly ghosts: [number, number, number, number] = [1, 1, 1, 0];
  private readonly streak: [number, number, number, number] = [1, 0.5, 0, 0.25];
  private readonly shape: [number, number, number, number] = [SSLF_DEFAULTS.startingPosition, SSLF_DEFAULTS.scale, 1, SSLF_DEFAULTS.vignette];
  private readonly tint: [number, number, number, number] = [1, 1, 1, 1];
  private auto = false;
  private readonly task: FrameGraphExposedPostProcessTask;

  constructor(graph: FrameGraph, scene: Scene, o: ScreenSpaceLensFlareOptions) {
    const engine = scene.getEngine();
    const name = `sslf${o.index}`;
    this.shape[2] = o.aspect > 0 && Number.isFinite(o.aspect) ? o.aspect : 1;
    const half = engine.getCaps().textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT;
    const target = graph.textureManager.createRenderTargetTexture(name, {
      size: o.size,
      sizeIsPercentage: false,
      options: { createMipMaps: false, samples: 1, types: [half], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] },
    });
    const task = new FrameGraphExposedPostProcessTask(name, graph, {
      name: SSLF_SHADER.name,
      fragmentShader: SSLF_SHADER.name,
      useShaderStore: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...SSLF_SHADER.uniforms],
      samplers: [...SSLF_SHADER.samplers],
    });
    task.sourceTexture = o.source;
    task.sourceSamplingMode = Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
    task.targetTexture = target;
    task.idleWhenDisabled = true; // the finish pass doesn't read the flare while it is off (`sslfMix.x`)
    this.task = task;
    if (o.exposure) o.exposure.bindTo(task, SSLF_SHADER.samplers[0]);
    else task.onApplyObservable.add((effect: Effect) => effect.setTexture(SSLF_SHADER.samplers[0]!, o.placeholder()));
    task.onApplyObservable.add((effect: Effect) => {
      effect.setFloat4("sslfGhosts", this.ghosts[0], this.ghosts[1], this.ghosts[2], this.ghosts[3]);
      effect.setFloat4("sslfStreak", this.streak[0], this.streak[1], this.streak[2], this.streak[3]);
      effect.setFloat4("sslfShape", this.shape[0], this.shape[1], this.shape[2], this.shape[3]);
      effect.setFloat4("sslfTint", this.tint[0], this.tint[1], this.tint[2], this.tint[3]);
      effect.setFloat4("sslfAuto", this.auto ? 1 : 0, 0, 0, 0);
    });
    graph.addTask(task);
    this.output = task.outputTexture;
  }

  /**
   * ADR 0821: whether the pass runs this frame; off for a camera without the flare (or without bloom) whose view has the
   * pass for another camera's sake, when the finish pass mustn't add it (`sslfMix.x` 0). Allocates nothing.
   */
  run(on: boolean): void {
    this.task.disabled = !on;
  }

  /**
   * This frame's settings (`PostEffects.sslf`) and the exposure the finish pass applies (`auto`: the compensation on
   * top of automatic exposure's adapted EV, which the pass reads on the GPU). Allocates nothing.
   */
  update(s: ScreenSpaceLensFlare, exposure: number, auto: boolean): void {
    this.auto = auto;
    this.ghosts[0] = s.regular;
    this.ghosts[1] = s.reversed;
    this.ghosts[2] = s.warped;
    this.ghosts[3] = s.chromaticAberration;
    this.streak[0] = s.streaks;
    this.streak[1] = s.streakLength;
    this.streak[2] = (s.streakAngle * Math.PI) / 180;
    this.streak[3] = s.streakThreshold;
    this.tint[0] = s.tint[0] * s.intensity;
    this.tint[1] = s.tint[1] * s.intensity;
    this.tint[2] = s.tint[2] * s.intensity;
    this.tint[3] = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
  }
}
