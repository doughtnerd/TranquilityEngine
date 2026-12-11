/**
 * Bloom (ADR 0722), renderer-neutral: an energy-conserving mip-chain bloom as HDRP's and Unreal's, its kernels in KSL
 * (ADR 0250; WGSL, GLSL and the JavaScript the tests run). `render/babylon/bloomPass.ts` runs them; the finish pass
 * composites the result (`BLOOM_COMPOSITE`).
 *
 * - `bloomPrefilterKernel`: the camera's image to half size with Jimenez's 13-tap filter, keeping only the light above
 *   the threshold, the threshold compared with the *exposed* colour (the
 *   adapted EV of automatic exposure, or the manual or physical exposure) through a soft knee: a threshold of 1 is a
 *   surface the exposure shows as white, whatever the scene's light level. 0 keeps everything (threshold-less).
 * - `bloomDownsampleKernel`: each level to the next, half its size (the same 13 taps).
 * - `bloomUpsampleKernel`: from the smallest level back up, a 3×3 tent of the level below mixed with this level's
 *   downsample by `scatter`: `mix(level, tent(below), scatter)`. The weights sum to one at every level, so the result
 *   holds as much light as the prefiltered image: it only moves it.
 *
 * The finish pass then adds `weight · (bloom − own)` to each pixel, `own` being the pixel's own light above the threshold,
 * so the light the glow spreads is the light the bright pixels give up: the image's energy is conserved (with a threshold of
 * 0 that is HDRP's `lerp(colour, bloom, intensity)`).
 *
 * No Karis average: it keeps a lone bright texel from flickering as a blob, but loses up to half the light of a highlight,
 * which the composite would then take from the pixel without giving back. The chain reads the image after TAA, which
 * already steadies such texels, and the colour buffer is clamped at half-float range (ADR 0707).
 */
import { shaderSource } from "./shaderSource/shaderSource";

/** The most mip levels the chain goes down (the first is half the camera's size, so the last is 1/64): screen-relative, as Unreal's. */
export const BLOOM_LEVELS = 6;

/**
 * The size of each level of the chain for a camera `width` × `height` pixels: halving from half size, at most
 * `BLOOM_LEVELS` levels, stopping before a side would fall under 2 pixels (always at least one level of at least 1×1).
 */
export function bloomLevelSizes(width: number, height: number): { width: number; height: number }[] {
  const sizes: { width: number; height: number }[] = [];
  let w = Math.max(1, Math.floor(width / 2)), h = Math.max(1, Math.floor(height / 2));
  sizes.push({ width: w, height: h });
  while (sizes.length < BLOOM_LEVELS && w >= 4 && h >= 4) {
    w = Math.floor(w / 2);
    h = Math.floor(h / 2);
    sizes.push({ width: w, height: h });
  }
  return sizes;
}

/** The scatter of the upsample (`bloomRadius` 0 to 1 onto 0.05 to 0.95, as HDRP maps its scatter). */
export function bloomScatter(radius: number): number {
  const r = Number.isFinite(radius) ? Math.min(1, Math.max(0, radius)) : 0.85;
  return 0.05 + 0.9 * r;
}

/** The share of the light above the threshold the finish pass scatters (`bloomIntensity` 1 is 30%), 0 to 1. */
export function bloomWeight(intensity: number): number {
  return Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity * 0.3)) : 0.3;
}

/**
 * The kernels' uniforms (vec4s):
 * - `bloomStep`: the sampled texture's texel size (x, y), the upsample's scatter, -
 * - `bloomShape`: the threshold (exposed), the exposure (manual or physical, or automatic exposure's compensation),
 *   automatic exposure on (1: times 1 / (1.2 · 2^EV) of the adapted EV in `exposureSampler`), -
 */
export const BLOOM_UNIFORMS: readonly string[] = Object.freeze(["bloomStep", "bloomShape"]);

/**
 * `bloomKnee(c, exposure, threshold)`, the share (0 to 1) of a colour above the threshold of its exposed brightness, with
 * a soft knee half the threshold wide (Unity's quadratic threshold); 1 with a threshold of 0. `bloomComposite(c, bloom,
 * exposure, threshold, weight)`: the colour with the glow added and its own share given up.
 */
export const BLOOM_COMPOSITE = shaderSource(/* KSL */ `
FN(KF, bloomKnee, KV3 c, KF exposure, KF threshold) {
  if (threshold <= 0.0) { return 1.0; }
  VAR(KF, br) = max(c.x, max(c.y, c.z)) * exposure;
  VAR(KF, knee) = threshold * 0.5;
  VAR(KF, soft) = clamp(br - threshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft * 0.25 / knee;
  return clamp(max(soft, br - threshold) / max(br, 1e-6), 0.0, 1.0);
}

FN(KV3, bloomComposite, KV3 c, KV3 bloom, KF exposure, KF threshold, KF weight) {
  return max(c + (bloom - c * bloomKnee(c, exposure, threshold)) * weight, KV3(0.0));
}
`);

const DECLARE = /* KSL */ `
TEXTURE2D(textureSampler);
UNIFORM(KV4, bloomStep);
UNIFORM(KV4, bloomShape);
`;

const DOWNSAMPLE = /* KSL */ `
FN(KV3, bloomTap, KV2 uv) {
  return max(KTEX(textureSampler, uv).xyz, KV3(0.0));
}

// Jimenez's 13 taps (SIGGRAPH 2014): five overlapping 2x2 groups, the centre one weighted 0.5 and the corner ones 0.125.
FN(KV3, bloomDownsample13, KV2 uv) {
  VAR(KV2, d) = UNI(bloomStep).xy;
  VAR(KV3, t0) = bloomTap(uv + KV2(-2.0, -2.0) * d);
  VAR(KV3, t1) = bloomTap(uv + KV2(0.0, -2.0) * d);
  VAR(KV3, t2) = bloomTap(uv + KV2(2.0, -2.0) * d);
  VAR(KV3, t3) = bloomTap(uv + KV2(-1.0, -1.0) * d);
  VAR(KV3, t4) = bloomTap(uv + KV2(1.0, -1.0) * d);
  VAR(KV3, t5) = bloomTap(uv + KV2(-2.0, 0.0) * d);
  VAR(KV3, t6) = bloomTap(uv);
  VAR(KV3, t7) = bloomTap(uv + KV2(2.0, 0.0) * d);
  VAR(KV3, t8) = bloomTap(uv + KV2(-1.0, 1.0) * d);
  VAR(KV3, t9) = bloomTap(uv + KV2(1.0, 1.0) * d);
  VAR(KV3, t10) = bloomTap(uv + KV2(-2.0, 2.0) * d);
  VAR(KV3, t11) = bloomTap(uv + KV2(0.0, 2.0) * d);
  VAR(KV3, t12) = bloomTap(uv + KV2(2.0, 2.0) * d);
  VAR(KV3, centre) = (t3 + t4 + t8 + t9) * 0.125;
  VAR(KV3, corners) = (t0 + t1 + t5 + t6) + (t1 + t2 + t6 + t7) + (t5 + t6 + t10 + t11) + (t6 + t7 + t11 + t12);
  return centre + corners * 0.03125;
}
`;

const PREFILTER = /* KSL */ `
TEXTURE2D(exposureSampler);
// The exposure the finish pass applies (finishShader.ts's exposureScale): bloomShape.y, times, with automatic exposure,
// 1 / (1.2 * 2^EV100) of the adapted EV.
FN(KF, bloomExposure) {
  VAR(KF, ev) = KTEX(exposureSampler, KV2(0.5, 0.5)).x;
  return UNI(bloomShape).y * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(bloomShape).z > 0.5);
}

FN(KV4, bloomPrefilterKernel, KV2 uv) {
  VAR(KF, exposure) = bloomExposure();
  VAR(KV3, c) = bloomDownsample13(uv);
  return KV4(c * bloomKnee(c, exposure, UNI(bloomShape).x), 1.0);
}
`;

const DOWN = /* KSL */ `
FN(KV4, bloomDownsampleKernel, KV2 uv) {
  return KV4(bloomDownsample13(uv), 1.0);
}
`;

const UP = /* KSL */ `
TEXTURE2D(bloomHigh);
// The level below (textureSampler, texel size bloomStep.xy) through a 3x3 tent, mixed with this level's downsample.
FN(KV4, bloomUpsampleKernel, KV2 uv) {
  VAR(KV2, d) = UNI(bloomStep).xy;
  VAR(KV3, s) = KTEX(textureSampler, uv).xyz * 4.0;
  s = s + (KTEX(textureSampler, uv + KV2(-d.x, 0.0)).xyz + KTEX(textureSampler, uv + KV2(d.x, 0.0)).xyz + KTEX(textureSampler, uv + KV2(0.0, -d.y)).xyz + KTEX(textureSampler, uv + KV2(0.0, d.y)).xyz) * 2.0;
  s = s + KTEX(textureSampler, uv - d).xyz + KTEX(textureSampler, uv + d).xyz + KTEX(textureSampler, uv + KV2(-d.x, d.y)).xyz + KTEX(textureSampler, uv + KV2(d.x, -d.y)).xyz;
  return KV4(mix(KTEX(bloomHigh, uv).xyz, s * 0.0625, UNI(bloomStep).z), 1.0);
}
`;

/** A kernel: its source, entry function (uv → rgba) and samplers beside `textureSampler`. */
export interface BloomKernel {
  readonly source: ReturnType<typeof shaderSource>;
  readonly entry: string;
  readonly samplers: readonly string[];
}

/** The kernels, by name. */
export const BLOOM_KERNELS: Readonly<Record<"prefilter" | "downsample" | "upsample", BloomKernel>> = {
  prefilter: { source: shaderSource(DECLARE, BLOOM_COMPOSITE, DOWNSAMPLE, PREFILTER), entry: "bloomPrefilterKernel", samplers: Object.freeze(["exposureSampler"]) },
  downsample: { source: shaderSource(DECLARE, DOWNSAMPLE, DOWN), entry: "bloomDownsampleKernel", samplers: Object.freeze([]) },
  upsample: { source: shaderSource(DECLARE, UP), entry: "bloomUpsampleKernel", samplers: Object.freeze(["bloomHigh"]) },
};
