/**
 * Automatic exposure's shaders (ADR 0686), renderer-neutral: the fragment kernels in KSL (ADR 0250; one text for WGSL,
 * GLSL and the JavaScript the tests run) and the WebGPU compute shaders in WGSL. `render/babylon/autoExposure.ts`
 * runs them; the maths repeats `render/exposure.ts`.
 *
 * - `exposureLuminanceKernel`: the camera's colour into a small texture of EV100 (log2 luminance + 3), clamped to the
 *   range, four bilinear taps per texel.
 * - `exposureReduceKernel` (WebGL2): averages a 4×4 block of the texture before it (four bilinear taps), a quarter of
 *   its size each step, down to 1×1: the average EV (the geometric mean of luminance).
 * - `exposureAdaptKernel` (WebGL2): last frame's adapted EV (a history texture) one step toward that average.
 * - `EXPOSURE_HISTOGRAM_WGSL` / `EXPOSURE_ADAPT_WGSL` (WebGPU): a 64-bin histogram of the EV texture, then the average
 *   of the bins between two percentiles, adapted into a storage buffer and a 1×1 texture the finish pass reads.
 *
 * The adapted value is an EV100; the finish pass turns it into exposure 1 / (1.2 · 2^EV).
 */
import { EXPOSURE_HISTOGRAM_BINS, LUMINANCE_EV100_OFFSET } from "./exposure";
import { fl, shaderSource } from "./shaderSource/shaderSource";

/** The size of the EV texture the luminance kernel writes (square): 256 → 64 → 16 → 4 → 1 on WebGL2. */
export const EXPOSURE_LUMINANCE_SIZE = 256;

/**
 * The fragment kernels' uniforms (vec4s):
 * - `exposureRange`: min EV100, max EV100, -, -
 * - `exposureStep`: the sampled texture's texel size (x, y), -, -
 * - `exposureAdapt`: speed up, speed down (EV per second), dt (seconds), reset (1: jump to the target)
 */
export const EXPOSURE_UNIFORMS: readonly string[] = Object.freeze(["exposureRange", "exposureStep", "exposureAdapt"]);

/** The adapt kernel's extra sampler: last frame's adapted EV. */
export const EXPOSURE_ADAPT_SAMPLERS: readonly string[] = Object.freeze(["exposurePrevious"]);

/** One adaptation step (`adaptEv` in `exposure.ts`), with a reset; parameters only, so the compute shader embeds it. */
const ADAPT_FN = /* KSL */ `
FN(KF, exposureAdaptEv, KF current, KF goal, KF dt, KF speedUp, KF speedDown, KF reset) {
  VAR(KF, diff) = goal - current;
  VAR(KF, speed) = select(speedDown, speedUp, diff > 0.0);
  if (reset > 0.5) { return goal; }
  if (speed <= 0.0) { return goal; }
  VAR(KF, stride) = speed * max(dt, 0.0);
  if (abs(diff) <= stride) { return goal; }
  return current + sign(diff) * stride;
}
`;

const DECLARE = /* KSL */ `
TEXTURE2D(textureSampler);
UNIFORM(KV4, exposureRange);
UNIFORM(KV4, exposureStep);
UNIFORM(KV4, exposureAdapt);
`;

const LUMINANCE = /* KSL */ `
FN(KF, exposureEv, KV2 uv) {
  VAR(KV3, c) = max(KTEX(textureSampler, uv).xyz, KV3(0.0));
  VAR(KF, l) = dot(c, KV3(0.2126, 0.7152, 0.0722));
  return clamp(log2(max(l, 1e-6)) + ${fl(LUMINANCE_EV100_OFFSET)}, UNI(exposureRange).x, UNI(exposureRange).y);
}

// Four taps a quarter of a target texel from its centre: each a bilinear average of the colour there.
FN(KV4, exposureLuminanceKernel, KV2 uv) {
  VAR(KV2, d) = UNI(exposureStep).xy * 0.25;
  VAR(KF, ev) = exposureEv(uv + KV2(-d.x, -d.y)) + exposureEv(uv + KV2(d.x, -d.y)) + exposureEv(uv + KV2(-d.x, d.y)) + exposureEv(uv + d);
  return KV4(ev * 0.25, 0.0, 0.0, 1.0);
}
`;

const REDUCE = /* KSL */ `
// A 4x4 block of the texture before (texel size exposureStep.xy): four bilinear taps, each between four texels.
FN(KV4, exposureReduceKernel, KV2 uv) {
  VAR(KV2, d) = UNI(exposureStep).xy;
  VAR(KF, ev) = KTEX(textureSampler, uv + KV2(-d.x, -d.y)).x + KTEX(textureSampler, uv + KV2(d.x, -d.y)).x + KTEX(textureSampler, uv + KV2(-d.x, d.y)).x + KTEX(textureSampler, uv + d).x;
  return KV4(ev * 0.25, 0.0, 0.0, 1.0);
}
`;

const ADAPT = /* KSL */ `
TEXTURE2D(exposurePrevious);
// The 1x1 average (textureSampler) and last frame's adapted EV (exposurePrevious): one step of adaptation.
FN(KV4, exposureAdaptKernel, KV2 uv) {
  VAR(KF, goal) = clamp(KTEX(textureSampler, KV2(0.5, 0.5)).x, UNI(exposureRange).x, UNI(exposureRange).y);
  VAR(KF, current) = KTEX(exposurePrevious, KV2(0.5, 0.5)).x;
  VAR(KV4, a) = UNI(exposureAdapt);
  VAR(KF, ev) = exposureAdaptEv(current, goal, a.z, a.x, a.y, a.w);
  return KV4(clamp(ev, UNI(exposureRange).x, UNI(exposureRange).y), 0.0, 0.0, 1.0);
}
`;

/** A fragment kernel: its source, entry function (uv → rgba) and samplers beside `textureSampler`. */
export interface ExposureKernel {
  readonly source: ReturnType<typeof shaderSource>;
  readonly entry: string;
  readonly samplers: readonly string[];
}

/** The fragment kernels, by name. */
export const EXPOSURE_KERNELS: Readonly<Record<"luminance" | "reduce" | "adapt", ExposureKernel>> = {
  luminance: { source: shaderSource(DECLARE, LUMINANCE), entry: "exposureLuminanceKernel", samplers: [] },
  reduce: { source: shaderSource(DECLARE, REDUCE), entry: "exposureReduceKernel", samplers: [] },
  adapt: { source: shaderSource(DECLARE, ADAPT_FN, ADAPT), entry: "exposureAdaptKernel", samplers: EXPOSURE_ADAPT_SAMPLERS },
};

/** The compute shaders' parameters (a uniform buffer of three vec4s, in this order). */
export const EXPOSURE_PARAMS: Readonly<Record<string, number>> = Object.freeze({ range: 4, adapt: 4, percent: 4 });

const PARAMS_WGSL = /* wgsl */ `
struct ExposureParams {
  range: vec4f,   // min EV100, max EV100, -, -
  adapt: vec4f,   // speed up, speed down, dt, reset
  percent: vec4f, // low percentile, high percentile (0 to 100), -, -
};
`;

const BINS = EXPOSURE_HISTOGRAM_BINS;

/** WebGPU: counts the EV texture's texels into the histogram's bins (16×16 per workgroup, through a shared histogram). */
export const EXPOSURE_HISTOGRAM_WGSL = /* wgsl */ `${PARAMS_WGSL}
@group(0) @binding(0) var evTexture: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>, ${BINS}>;
@group(0) @binding(2) var<uniform> params: ExposureParams;
var<workgroup> localBins: array<atomic<u32>, ${BINS}>;

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li < ${BINS}u) { atomicStore(&localBins[li], 0u); }
  workgroupBarrier();
  let dims = textureDimensions(evTexture);
  if (id.x < dims.x && id.y < dims.y) {
    let ev = textureLoad(evTexture, vec2i(id.xy), 0).r;
    let span = max(params.range.y - params.range.x, 1e-3);
    let t = clamp((ev - params.range.x) / span, 0.0, 1.0);
    atomicAdd(&localBins[min(u32(t * ${fl(BINS)}), ${BINS - 1}u)], 1u);
  }
  workgroupBarrier();
  if (li < ${BINS}u) { atomicAdd(&bins[li], atomicLoad(&localBins[li])); }
}
`;

/**
 * WebGPU: the average EV of the bins between the two percentiles (`percentileAverageEv`), adapted from the state
 * buffer's EV (`adaptEv`), written to the state and to the 1×1 texture; the bins are cleared for the next frame.
 */
export const EXPOSURE_ADAPT_WGSL = /* wgsl */ `${PARAMS_WGSL}
@group(0) @binding(0) var<storage, read_write> bins: array<u32, ${BINS}>;
@group(0) @binding(1) var<storage, read_write> state: array<f32, 4>;
@group(0) @binding(2) var<uniform> params: ExposureParams;
@group(0) @binding(3) var exposureOut: texture_storage_2d<rgba16float, write>;
var<workgroup> counts: array<f32, ${BINS}>;
${shaderSource(ADAPT_FN).text("wgsl")}
@compute @workgroup_size(${BINS}, 1, 1)
fn main(@builtin(local_invocation_index) li: u32) {
  counts[li] = f32(bins[li]);
  bins[li] = 0u;
  workgroupBarrier();
  if (li != 0u) { return; }
  var total = 0.0;
  for (var i = 0u; i < ${BINS}u; i++) { total += counts[i]; }
  let lo = clamp(min(params.percent.x, params.percent.y), 0.0, 100.0) * 0.01 * total;
  let hi = clamp(max(params.percent.x, params.percent.y), 0.0, 100.0) * 0.01 * total;
  var below = 0.0;
  var sum = 0.0;
  var weight = 0.0;
  for (var i = 0u; i < ${BINS}u; i++) {
    let start = below;
    below += counts[i];
    let inside = min(below, hi) - max(start, lo);
    if (inside > 0.0) {
      sum += inside * (params.range.x + (f32(i) + 0.5) / ${fl(BINS)} * (params.range.y - params.range.x));
      weight += inside;
    }
  }
  let current = state[0];
  let goal = select(current, sum / max(weight, 1e-6), weight > 0.0);
  let ev = clamp(exposureAdaptEv(current, goal, params.adapt.z, params.adapt.x, params.adapt.y, params.adapt.w), params.range.x, params.range.y);
  state[0] = ev;
  textureStore(exposureOut, vec2i(0, 0), vec4f(ev, 0.0, 0.0, 1.0));
}
`;
