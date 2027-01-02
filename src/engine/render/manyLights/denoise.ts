/**
 * The temporal and spatial filters (ADR 0783 §5, T16): the frame's raw lighting (`shade.ts`) accumulated into a
 * per-pixel history, then filtered sparsely where the history is young or noisy, and written to the lighting textures
 * the opaque materials read (`ManyLightsOutputs`). Internal.
 *
 * **Temporal** (`temporal`, one thread a pixel): the pixel's history is found through the geometry pass's motion vector
 * (ADR 0685: last frame's pixel is `pixel + velocity × size`) and read bilinearly from last frame's history, each of the
 * 4 taps kept only where last frame's surface there agrees (`mlHistoryTapValid`: the view depth expected through last
 * frame's camera, `PARAMS.PREVIOUS_CLIP`'s w, within 5 %, and world normals within 25°); no valid tap, or a cut, resets
 * it (`HISTORY_RESETS`). The history is clamped to its neighbourhood in YCoCg (Karis, "High Quality Temporal
 * Supersampling", SIGGRAPH 2014; Salvi's variance clipping, GDC 2016) and blended by `1 / length`; its length grows to
 * 32 frames, shorter where the pixel's samples came off the visible list (`mlHistoryLength`: low confidence, new lights,
 * react faster). A pixel with no agreeing sample (confidence −1) keeps its history unclamped. Specular is filtered
 * demodulated (divided by the environment BRDF's approximation, Karis' "Physically Based Shading on Mobile", 2014,
 * `mlEnvBrdf`), so the clamp isn't fooled by the surface's own specular colour.
 *
 * **A highlight moves with the lamp's image, not with the surface** (K132), so the specular history is read where that was
 * (`highlightBefore`): the lamp's distance, which the raw lighting holds, puts its image behind the surface
 * (`render/mirrorImage.ts`, shared with global illumination's reflections), and last frame's camera says where it stood in
 * the picture; on a surface that moves, the image goes with it as far as the mirror makes it small (`mlHighlightOffset`).
 * The distance is the mean over the neighbourhood, by the specular light of each: a pixel a highlight has just left, or
 * one without a sample, has it from the pixels beside it, so none is kept with the history.
 * - *Roughness* (`mlImageShare`): a rough surface's highlight is where the lamp is near as much as where it is mirrored,
 *   and moves less than the image. The share is the one by which a GGX lobe's light leans from the normal to the mirror
 *   direction (Lagarde and de Rousiers, "Moving Frostbite to PBR", SIGGRAPH 2014, §4.9.3): 1 for a smooth surface, 0.84
 *   at roughness 0.5, 0.45 at 0.8, 0 at 1. The share that carries the kernels' own lobe best from one frame to the next,
 *   over floors and balls and lamps from half a metre to four off, is 0.8 to 1.15 at 0.5, 0.5 to 1.05 at 0.8 and 0 to 1
 *   at 1: the rule is at the low end, where no surface fares worse than by its own motion. The whole of the image's
 *   motion would be a little better at 0.5, and up to nine times worse at 1.
 * - *Blur* (`mlSharpFrames`): a history read between pixels is blurred a little every frame, and a small highlight, half a
 *   pixel on a polished ball, is smeared over a dozen within a few. The frames it may hold are those whose blur stays
 *   under half the highlight's own radius (`mlHighlightRadius`); a highlight wider than some 10 pixels is never short of
 *   them, and a picture that stands still is read at its pixels' own middles and has no blur.
 * Nothing of this runs while neither camera nor surface moves.
 *
 * **A light that goes or comes** (K129) is taken out of the history, or put into it, before the history is looked at
 * (`changeAt`): the host knows which did (`lightChanges.ts`), and a light's own terms say what each gave the pixel. So it
 * is gone in its own frame, and what the other lights gave stays as smooth as it was. Where something may stand between
 * the two (`mlUnsureShare`) the share of it the pixel had is what fits the frame's neighbourhood best, and the history's
 * shadow ratio as far as the noise hides that. What is left is worth as many frames as its error is a frame's noise
 * (`mlRelitLength`): none where every light went.
 *
 * **The clamp must not move a still picture's history** (K107), or the picture settles off the lights' sum, by the same
 * amount at the same pixels every time. Two things keep it from that:
 * - *The neighbourhood* is 13 pixels of the 5 × 5 around the pixel (every other one, as a chequerboard: neighbours share
 *   sample pixels, so the ones between say little more), on the pixel's own surface (`mlHistoryTapValid`): a thin or
 *   bordering surface is not clamped to the light of the one behind it.
 * - *The clamp's reach* (`mlClampExtent`) is γσ of those pixels, for the light's change across them, and past that what
 *   the pixel's own noise explains of their mean. The noise (`mlNoiseStep`) is the running deviation of the frame's
 *   lighting from the history, kept with the history; a frame's neighbourhood alone can't say it, as samples that all
 *   missed one light agree with each other.
 * What lies past that reach is a change nobody told of (a shadow's): the history is drawn in and shortened by how far it
 * lay outside, and past twice the reach it is the neighbourhood's mean (`mlClampHistory`). It goes along the line to that
 * mean: each of YCoCg's axes by itself would keep the old light's hue at a strength it never had beside the brightness.
 * The 5 × 5, the moments kept over time and the shortening are the talk's (p. 34–35).
 *
 * **Spatial** (`spatial`): where the history is young (under 4 frames) or its 3 × 3 luminance's variance is over a
 * quarter of its squared mean (it deviates by half the mean), `taps` (8, 8, 12 by tier) Vogel-disc taps, rotated per
 * pixel and frame, shrinking as the history grows, with SVGF's edge-stopping weights (depth plane, normal, luminance:
 * Schied et al., "Spatiotemporal Variance-Guided Filtering", HPG 2017); elsewhere the history passes through. It
 * remodulates specular and writes `diffuse` (rgb, the shadow ratio in alpha) and `specular` (rgb), both `rgba16float`
 * storage textures.
 *
 * **Histories**: colour (`vec4u`, `lightingRecords.ts`: diffuse, demodulated specular, ratio, and the frames each of the
 * two holds: the longer of both, but where a moving highlight's was cut short) and geometry (`vec2u`:
 * half-float view depth, diffuse's and specular's noise, and the world normal, octahedral in 2 × 8 bits), each twice,
 * swapped every frame. Rows are this frame's width (last frame's in `PARAMS.PREVIOUS_SIZE`).
 *
 * **Bindings** (group 0): params, raw, colour history in and out, geometry history in and out, counters, the depth,
 * normal, reflectivity and velocity textures, the two output textures, then the lights that went and came.
 *
 * References: Narkowicz and Costa, "MegaLights", SIGGRAPH 2025 Advances, p. 33–39 (ideas only).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { MANY_LIGHTS_TIERS, type ManyLightsLevel } from "../lights/manyLightRules";
import { MIRROR_IMAGE } from "../mirrorImage";
import { shaderSource } from "../shaderSource/shaderSource";
import { MAX_CHANGES } from "./layout";
import { BABYLON_MINIMUM_VARIANCE } from "./lightEval";
import { LIGHTING_RECORDS_WGSL } from "./lightingRecords";
import { manyLightsMathWgsl, SURFACE_WGSL, tiledItems } from "./sampling";

/** The longest history, frames. */
export const MAX_HISTORY = 32;
/** The shortest history a pixel whose samples all came off the list keeps. */
export const MIN_HISTORY = 8;
/** The history a change of the light past the clamp's whole reach leaves. */
export const CHANGED_HISTORY = 4;
/**
 * How far the mean of `n` neighbours may lie from a still pixel's history, in deviations of the pixel's noise times √n:
 * 1.5 deviations for a whole neighbourhood of 13. The neighbours share samples, so this is far more than their mean's
 * standard error, and less than a change worth following. The price is lag where the noise is nearly the light itself (a
 * penumbra): there a change hides in the noise and fades with the 32 frames' average. A shorter reach follows it sooner
 * and brings the pattern back (at 3.6, two runs' errors correlate by 0.33 in place of 0.23; at 1.8, by 0.56).
 */
export const NOISE_REACH = 5.4;
/**
 * How unsure the share of a light a pixel had is before anything is seen of it, as a variance: a share anywhere from 0 to
 * 1 has 0.08, one that is either has 0.25.
 */
const SHARE_VARIANCE = 0.2;
/** Bytes a pixel's colour and geometry history take (each held twice). */
export const HISTORY_BYTES = 16;
export const GEOMETRY_BYTES = 8;

export const DENOISE_MATH = shaderSource(MIRROR_IMAGE, /* KSL */ `
CONST(KF, ML_MAX_HISTORY) = ${MAX_HISTORY.toFixed(1)};
CONST(KF, ML_MIN_HISTORY) = ${MIN_HISTORY.toFixed(1)};
CONST(KF, ML_CHANGED_HISTORY) = ${CHANGED_HISTORY.toFixed(1)};
CONST(KF, ML_NOISE_REACH) = ${NOISE_REACH.toFixed(1)};
CONST(KF, ML_SHARE_VARIANCE) = ${SHARE_VARIANCE.toFixed(1)};
CONST(KF, ML_HALF_ROUNDING) = 0.002;
CONST(KF, ML_FARTHEST) = 65000.0;
CONST(KF, ML_STILL) = 0.01;

FN(KV3, mlToYCoCg, KV3 c) {
  return KV3(c.x * 0.25 + c.y * 0.5 + c.z * 0.25, c.x * 0.5 - c.z * 0.5, c.x * -0.25 + c.y * 0.5 - c.z * 0.25);
}

FN(KV3, mlFromYCoCg, KV3 c) {
  return KV3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

FN(KV3, mlClampExtent, KV3 mean, KV3 sigma, KF gamma, KF noise, KF taps) {
  VAR(KF, chance) = noise * ML_NOISE_REACH / sqrt(max(taps, 1.0));
  return sigma * gamma + KV3(chance + mean.x * ML_HALF_ROUNDING + 1e-6);
}

FN(KF, mlClampReach, KV3 history, KV3 mean, KV3 extent) {
  VAR(KV3, d) = abs(mlToYCoCg(history) - mean) / extent;
  return max(d.x, max(d.y, d.z));
}

FN(KF, mlClampDistance, KV3 history, KV3 mean, KV3 extent) {
  return max(mlClampReach(history, mean, extent) - 1.0, 0.0);
}

FN(KV3, mlClampHistory, KV3 history, KV3 mean, KV3 extent) {
  VAR(KF, reach) = mlClampReach(history, mean, extent);
  if (reach <= 1.0) {
    return history;
  }
  VAR(KF, kept) = max(2.0 - reach, 0.0) / reach;
  return max(mlFromYCoCg(mean + (mlToYCoCg(history) - mean) * kept), KV3(0.0));
}

FN(KF, mlUnsureShare, KV3 missing, KV3 unsure, KF usual, KF noise) {
  VAR(KF, doubt) = noise * noise + 1e-12;
  return clamp((dot(missing, unsure) + usual * doubt) / (dot(unsure, unsure) + doubt), 0.0, 1.0);
}

FN(KV3, mlRelight, KV3 history, KV3 sure, KV3 unsure, KF share) {
  return max(history + sure + unsure * share, KV3(0.0));
}

FN(KF, mlRelitNoise, KF noise, KV3 sigma, KF before, KF after) {
  if (after <= before) {
    return noise * after / max(before, 1e-9);
  }
  return max(noise, length(sigma) * (after - before) / after);
}

FN(KF, mlRelitLength, KF previous, KF noise, KF relit, KV3 sigma, KV3 unsure) {
  VAR(KF, frame) = max(relit * relit, dot(sigma, sigma)) + 1e-14;
  VAR(KF, change) = dot(unsure, unsure);
  VAR(KF, kept) = (noise * noise + 1e-14) / max(previous, 1.0) + ML_SHARE_VARIANCE * change * frame / (change + frame);
  return clamp(frame / kept, 1.0, max(previous, 1.0));
}

FN(KF, mlHistoryLength, KF previous, KF confidence, KB valid, KF distance) {
  if (!valid) {
    return 1.0;
  }
  VAR(KF, most) = ML_MIN_HISTORY + (ML_MAX_HISTORY - ML_MIN_HISTORY) * clamp(confidence, 0.0, 1.0);
  VAR(KF, unchanged) = ML_CHANGED_HISTORY + (ML_MAX_HISTORY - ML_CHANGED_HISTORY) * (1.0 - clamp(distance, 0.0, 1.0));
  return clamp(previous + 1.0, 1.0, min(most, unchanged));
}

// The share of its image's motion a highlight has, the rest being the surface's.
FN(KF, mlImageShare, KF roughness) {
  VAR(KF, alpha) = roughness * roughness;
  VAR(KF, gloss) = clamp(1.0 - alpha, 0.0, 1.0);
  return gloss * (sqrt(gloss) + alpha);
}

// How far beside the surface's pixel last frame its highlight's was. apart: from the surface to the image, as if nothing
// but the camera had moved; moved: how far the surface itself went (now to then); ride: the part of that the image goes
// with it, none at a flat mirror.
FN(KV2, mlHighlightOffset, KV2 apart, KV2 moved, KF ride, KF share) {
  VAR(KV2, offset) = (apart - moved * (1.0 - ride)) * share;
  if (length(offset) < ML_STILL) {
    return KV2(0.0, 0.0);
  }
  return offset;
}

// A highlight's radius in pixels: where the lobe's half vector is the GGX's alpha off the normal, and a quarter is left. The
// image stands image metres behind the surface, which is away metres off the eye; a pixel is pixel metres a metre off.
FN(KF, mlHighlightRadius, KF roughness, KF image, KF away, KF pixel) {
  VAR(KF, alpha) = roughness * roughness + ${BABYLON_MINIMUM_VARIANCE};
  return 2.0 * alpha * image / ((image + away) * pixel);
}

// What reading a picture at a place (whole at the pixels' middles) blurs it by: the variance, in pixels.
FN(KF, mlReadBlur, KV2 at) {
  VAR(KV2, f) = at - floor(at);
  return f.x * (1.0 - f.x) + f.y * (1.0 - f.y);
}

// The frames a history read with that blur every frame may hold: their blur is half a highlight's radius.
FN(KF, mlSharpFrames, KF blur, KF radius) {
  return min(1.0 + radius * radius * 0.25 / max(blur, 1e-6), ML_MAX_HISTORY);
}

FN(KF, mlNoiseStep, KF noise, KV3 sigma, KV3 history, KV3 current, KF alpha) {
  if (alpha >= 1.0) {
    return length(sigma);
  }
  VAR(KV3, d) = mlToYCoCg(current) - mlToYCoCg(history);
  return sqrt((1.0 - alpha) * (noise * noise + alpha * dot(d, d)));
}

FN(KB, mlHistoryTapValid, KF expectedDepth, KF storedDepth, KV3 normal, KV3 storedNormal) {
  if (storedDepth <= 0.0) {
    return false;
  }
  if (abs(storedDepth - expectedDepth) > expectedDepth * 0.05) {
    return false;
  }
  return dot(normal, storedNormal) > 0.9;
}

FN(KV2, mlOctEncode, KV3 n) {
  VAR(KV3, v) = n * (1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6));
  if (v.z >= 0.0) {
    return KV2(v.x, v.y);
  }
  VAR(KF, sx) = 1.0;
  if (v.x < 0.0) {
    sx = -1.0;
  }
  VAR(KF, sy) = 1.0;
  if (v.y < 0.0) {
    sy = -1.0;
  }
  return KV2((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy);
}

FN(KV3, mlOctDecode, KV2 e) {
  VAR(KV3, v) = KV3(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    VAR(KF, sx) = 1.0;
    if (v.x < 0.0) {
      sx = -1.0;
    }
    VAR(KF, sy) = 1.0;
    if (v.y < 0.0) {
      sy = -1.0;
    }
    v = KV3((1.0 - abs(e.y)) * sx, (1.0 - abs(e.x)) * sy, v.z);
  }
  return normalize(v);
}

FN(KV3, mlEnvBrdf, KV3 f0, KF f90, KF NdotV, KF roughness) {
  VAR(KV4, r) = KV4(-1.0, -0.0275, -0.572, 0.022) * roughness + KV4(1.0, 0.0425, 1.04, -0.04);
  VAR(KF, a004) = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  VAR(KF, a) = -1.04 * a004 + r.z;
  VAR(KF, b) = 1.04 * a004 + r.w;
  return max(f0 * a + KV3(b * f90), KV3(0.001));
}

FN(KB, mlSpatialNeeded, KF historyLength, KF relativeVariance) {
  if (historyLength < 4.0) {
    return true;
  }
  return relativeVariance > 0.25;
}

FN(KV2, mlTapOffset, KU i, KU taps, KF angle, KF radius) {
  VAR(KF, r) = sqrt((KF(i) + 0.5) / KF(max(taps, 1u))) * radius;
  VAR(KF, a) = KF(i) * 2.39996323 + angle;
  return KV2(cos(a) * r, sin(a) * r);
}

FN(KF, mlSpatialWeight, KF depth, KF otherDepth, KV3 normal, KV3 otherNormal, KF luminance, KF otherLuminance, KF sigma) {
  if (otherDepth <= 0.0) {
    return 0.0;
  }
  VAR(KF, wz) = exp(-abs(otherDepth - depth) / (depth * 0.02 + 1e-4));
  VAR(KF, n) = max(dot(normal, otherNormal), 0.0);
  VAR(KF, n2) = n * n;
  VAR(KF, n4) = n2 * n2;
  VAR(KF, n8) = n4 * n4;
  VAR(KF, wl) = exp(-abs(otherLuminance - luminance) / (sigma * 4.0 + 1e-4));
  return wz * n8 * n8 * n8 * n8 * wl;
}
`);

const WORKGROUP = 64;

function denoiseWgsl(taps: number): string {
  return /* wgsl */ `
${manyLightsMathWgsl()}
${DENOISE_MATH.text("wgsl")}
${LIGHTING_RECORDS_WGSL}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> raw: array<vec4u>;
@group(0) @binding(2) var<storage, read> historyIn: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> historyOut: array<vec4u>;
@group(0) @binding(4) var<storage, read> geometryIn: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> geometryOut: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(7) var depthTex: texture_2d<f32>;
@group(0) @binding(8) var normalTex: texture_2d<f32>;
@group(0) @binding(9) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(10) var velocityTex: texture_2d<f32>;
@group(0) @binding(11) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(12) var specularOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var<storage, read> changes: array<MlLight>;

const ML_TAPS = ${taps}u;

${SURFACE_WGSL}

/** A pixel's geometry history: its view depth, the noise of diffuse and specular (\`mlNoiseStep\`) and its world normal. */
struct MlGeometry {
  depth: f32,
  diffuseNoise: f32,
  specularNoise: f32,
  normal: vec3f,
}

fn packGeometry(g: MlGeometry) -> vec2u {
  let v = min(vec3f(g.depth, g.diffuseNoise, g.specularNoise), vec3f(ML_FARTHEST));
  return vec2u(pack2x16float(v.xy), pack2x16float(vec2f(v.z, 0.0)) | pack4x8snorm(vec4f(0.0, 0.0, mlOctEncode(g.normal))));
}

fn unpackGeometry(v: vec2u) -> MlGeometry {
  let a = unpack2x16float(v.x);
  return MlGeometry(a.x, a.y, unpack2x16float(v.y & 0xffffu).x, mlOctDecode(unpack4x8snorm(v.y).zw));
}

/** Whether pixel \`q\` shows the surface \`s\`. */
fn sameSurface(q: vec2i, s: MlSurface) -> bool {
  let n = textureLoad(normalTex, q + params.origin, 0).xyz;
  return mlHistoryTapValid(s.depth, textureLoad(depthTex, q + params.origin, 0).r, s.normal, n / max(length(n), 1e-6));
}

fn envOf(s: MlSurface) -> vec3f {
  return mlEnvBrdf(s.f0, s.f90, clamp(dot(s.normal, s.view), 0.0, 1.0), s.roughness);
}

fn worldNormal(n: vec3f) -> vec3f {
  return normalize((params.inverseView * vec4f(n, 0.0)).xyz);
}

/** What the lights that went and came change of a pixel's light, demodulated as the history is. */
struct MlChange {
  /** Of the lights nothing can stand before. */
  sureDiffuse: vec3f,
  sureSpecular: vec3f,
  /** Of those whose light the pixel may have had a share of alone: a shadow, a cookie, an area light's shape. */
  unsureDiffuse: vec3f,
  unsureSpecular: vec3f,
}

// Which of the lights that went, then of those that came, reach any surface a group's pixels show: a bit each.
var<workgroup> changesNear: array<atomic<u32>, ${(2 * MAX_CHANGES) / 32}>;
// The group's farthest depth, and how far its nearest is under ML_FARTHEST, as their bits (which are in the floats' order).
var<workgroup> groupFarthest: atomic<u32>;
var<workgroup> groupNearest: atomic<u32>;

/** The row of change \`i\`: of those that went, then of those that came. */
fn mlChangeRow(i: u32) -> u32 {
  return select(i, i - params.gone + ${MAX_CHANGES}u, i >= params.gone);
}

/** A ball (its middle, its radius) about the surfaces the 8 × 8 pixels from \`first\` show, \`nearest\` to \`farthest\` metres deep. */
fn mlGroupBall(first: vec2u, nearest: f32, farthest: f32) -> vec4f {
  var corners: array<vec3f, 8>;
  var middle = vec3f(0.0);
  for (var k = 0u; k < 8u; k = k + 1u) {
    let px = vec2f(first) + vec2f(f32(k & 1u), f32((k >> 1u) & 1u)) * 7.0;
    corners[k] = mlPixelPosition(px, params.jitter, select(nearest, farthest, k >= 4u), params.size, params.projectX, params.projectY);
    middle = middle + corners[k] * 0.125;
  }
  var radius = 0.0;
  for (var k = 0u; k < 8u; k = k + 1u) {
    radius = max(radius, distance(middle, corners[k]));
  }
  return vec4f(middle, radius * 1.001 + 0.01);
}

/** Marks change \`i\` where its light reaches into \`ball\`. */
fn mlMarkChange(i: u32, ball: vec4f) {
  let light = changes[mlChangeRow(i)];
  if (distance(mlLightPosition(light), ball.xyz) < light.range + ball.w) {
    atomicOr(&changesNear[i / 32u], 1u << (i % 32u));
  }
}

fn changeAt(s: MlSurface, env: vec3f) -> MlChange {
  var c = MlChange(vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0));
  let count = params.gone + params.came;
  for (var word = 0u; word * 32u < count; word = word + 1u) {
   for (var left = atomicLoad(&changesNear[word]); left != 0u; left = left & (left - 1u)) {
    let i = word * 32u + firstTrailingBit(left);
    let came = i >= params.gone;
    let light = changes[mlChangeRow(i)];
    if (!mlShadable(light)) {
      continue;
    }
    var d = vec3f(0.0);
    var sp = vec3f(0.0);
    let area = light.kind == ML_LIGHT_AREA;
    if (area) {
      // (its shape without a surface's table: the share the picture shows of it is found beside this)
      d = light.color * mlAreaLightTerms(light, s, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)).x;
      sp = d;
    } else {
      let toLight = mlLightPosition(light) - s.position;
      if (dot(toLight, toLight) >= light.range * light.range) {
        continue;
      }
      let t = mlLightTerms(light, s);
      let f = vec3f(mlFresnel(t.z, s.f0.x, s.f90), mlFresnel(t.z, s.f0.y, s.f90), mlFresnel(t.z, s.f0.z, s.f90));
      // (a light too weak to be sampled here was never in the history: \`importanceOf\`)
      if (mlImportance(mlLuminance(light.color) * (t.x + t.y * max(f.x, max(f.y, f.z))) * params.exposure, params.threshold) <= 0.0) {
        continue;
      }
      d = light.color * t.x;
      sp = light.color * f * t.y / env;
    }
    let way = select(-1.0, 1.0, came);
    if (area || light.cookie != ML_NONE || (light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) != 0u) {
      c.unsureDiffuse = c.unsureDiffuse + d * way;
      c.unsureSpecular = c.unsureSpecular + sp * way;
    } else {
      c.sureDiffuse = c.sureDiffuse + d * way;
      c.sureSpecular = c.sureSpecular + sp * way;
    }
   }
  }
  return c;
}

/** What last frame kept of a surface: the light, its noise, and whether any pixel there was the surface's. */
struct MlBefore {
  light: MlKept,
  diffuseNoise: f32,
  specularNoise: f32,
  valid: bool,
}

/** Last frame's history at pixel \`at\`, from the taps that hold a surface \`expected\` metres deep with normal \`nw\`. */
fn historyAt(at: vec2f, expected: f32, nw: vec3f) -> MlBefore {
  let base = floor(at);
  let fr = at - base;
  let pw = u32(params.previousSize.x);
  let ph = u32(params.previousSize.y);
  var h = MlBefore(MlKept(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0), 0.0, 0.0, false);
  var total = 0.0;
  for (var t = 0u; t < 4u; t = t + 1u) {
    let q = vec2i(base) + vec2i(i32(t % 2u), i32(t / 2u));
    if (q.x < 0 || q.y < 0 || q.x >= i32(pw) || q.y >= i32(ph)) {
      continue;
    }
    let k = u32(q.y) * pw + u32(q.x);
    let g = unpackGeometry(geometryIn[k]);
    if (!mlHistoryTapValid(expected, g.depth, nw, g.normal)) {
      continue;
    }
    var b = fr.x;
    if (t % 2u == 0u) {
      b = 1.0 - fr.x;
    }
    if (t / 2u == 0u) {
      b = b * (1.0 - fr.y);
    } else {
      b = b * fr.y;
    }
    let l = mlUnpackKept(historyIn[k]);
    h.light.diffuse = h.light.diffuse + l.diffuse * b;
    h.light.specular = h.light.specular + l.specular * b;
    h.light.ratio = h.light.ratio + l.ratio * b;
    h.light.frames = h.light.frames + l.frames * b;
    h.light.specularFrames = h.light.specularFrames + l.specularFrames * b;
    h.diffuseNoise = h.diffuseNoise + g.diffuseNoise * b;
    h.specularNoise = h.specularNoise + g.specularNoise * b;
    total = total + b;
  }
  h.valid = total > 0.01;
  if (h.valid) {
    let inverse = 1.0 / total;
    h.light.diffuse = h.light.diffuse * inverse;
    h.light.specular = h.light.specular * inverse;
    h.light.ratio = h.light.ratio * inverse;
    h.light.frames = h.light.frames * inverse;
    h.light.specularFrames = h.light.specularFrames * inverse;
    h.diffuseNoise = h.diffuseNoise * inverse;
    h.specularNoise = h.specularNoise * inverse;
  }
  return h;
}

/** A view position's clip position in last frame's view. */
fn clipBefore(p: vec3f) -> vec4f {
  return params.previousClip * (params.inverseView * vec4f(p, 1.0));
}

/** How much the surface at \`px\` bulges along \`way\` (pixels): over the pixels two away on either side that are its own. */
fn bulgeAt(px: vec2u, s: MlSurface, way: vec2f) -> f32 {
  var along = vec2i(2, 0);
  if (length(way) >= ML_STILL) {
    along = vec2i(round(normalize(way) * 2.0));
  }
  var points = array<vec3f, 2>(s.position, s.position);
  var normals = array<vec3f, 2>(s.normal, s.normal);
  for (var k = 0; k < 2; k = k + 1) {
    let q = vec2i(px) + along * (k * 2 - 1);
    if (q.x < 0 || q.y < 0 || q.x >= i32(params.size.x) || q.y >= i32(params.size.y)) {
      continue;
    }
    if (!sameSurface(q, s)) {
      continue;
    }
    let o = mlSurfaceAt(vec2u(q));
    points[k] = o.position;
    normals[k] = o.normal;
  }
  return mirrorCurvature(normals[1] - normals[0], points[1] - points[0]);
}

/** Where a highlight was last frame: its pixel, how deep the surface was there, and the most frames its history may hold. */
struct MlHighlight {
  at: vec2f,
  depth: f32,
  most: f32,
}

/** The highlight at \`px\` of lamps \`distance\` metres off a surface whose own pixel was \`at\`, its clip position \`clip\`. */
fn highlightBefore(px: vec2u, s: MlSurface, at: vec2f, clip: vec4f, distance: f32) -> MlHighlight {
  var out = MlHighlight(at, clip.w, ML_MAX_HISTORY);
  // (a pixel's number to where its ray met the picture)
  let middle = vec2f(0.5) - params.jitter;
  let flat = clipBefore(s.position - s.view * distance);
  if (clip.w <= 1e-6 || flat.w <= 1e-6) {
    return out;
  }
  let way = mlPreviousPixel(flat, params.size).xy - at - middle;
  if (length(way) < ML_STILL && mlReadBlur(at) < ML_STILL * ML_STILL) {
    return out;
  }
  let image = mirrorImageDistance(distance, bulgeAt(px, s, way), dot(s.normal, s.view));
  let there = clipBefore(s.position - s.view * image);
  if (there.w <= 1e-6) {
    return out;
  }
  let own = mlPreviousPixel(clip, params.size).xy;
  let ride = (1.0 - image / distance) * clip.w / there.w;
  let offset = mlHighlightOffset(mlPreviousPixel(there, params.size).xy - own, at + middle - own, ride, mlImageShare(s.roughness));
  let ray = vec2f(px) + middle;
  let here = dot(s.normal, mlViewRay(ray.x, ray.y, params.size, params.projectX, params.projectY));
  let beside = dot(s.normal, mlViewRay(ray.x + offset.x, ray.y + offset.y, params.size, params.projectX, params.projectY));
  out.at = at + offset;
  out.depth = min(clip.w * mirrorDepthRatio(here, beside), ML_FARTHEST);
  out.most = mlSharpFrames(mlReadBlur(out.at), mlHighlightRadius(s.roughness, image, length(s.position), 2.0 * abs(params.projectY) / params.size.y));
  return out;
}

// This frame's light a group's 8 x 8 pixels look at, each read once: theirs and two pixels' around them. The diffuse
// (YCoCg) and its confidence (under 0: none there), the specular and how far off its lamp is, the normal and the depth.
var<workgroup> nearDiffuse: array<vec4f, 144>;
var<workgroup> nearSpecular: array<vec4f, 144>;
var<workgroup> nearSurface: array<vec4f, 144>;

// corner: the first of them.
fn mlLoadNear(corner: vec2i, k: u32) {
  let q = corner + vec2i(vec2u(k % 12u, k / 12u));
  nearDiffuse[k] = vec4f(0.0, 0.0, 0.0, -1.0);
  if (q.x < 0 || q.y < 0 || q.x >= i32(params.size.x) || q.y >= i32(params.size.y)) {
    return;
  }
  let l = mlUnpackRaw(raw[u32(q.y) * u32(params.size.x) + u32(q.x)]);
  if (l.confidence < 0.0) {
    return;
  }
  let n = textureLoad(normalTex, q + params.origin, 0).xyz;
  nearDiffuse[k] = vec4f(mlToYCoCg(l.diffuse), l.confidence);
  nearSpecular[k] = vec4f(l.specular, l.distance);
  nearSurface[k] = vec4f(n / max(length(n), 1e-6), textureLoad(depthTex, q + params.origin, 0).r);
}

@compute @workgroup_size(${WORKGROUP})
fn temporal(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) lid: u32) {
  let w = u32(params.size.x);
  let item = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let px = mlTiled(item, w);
  let corner = vec2i(mlTiled(item - lid, w)) - vec2i(2);
  for (var k = lid; k < 144u; k = k + ${WORKGROUP}u) {
    mlLoadNear(corner, k);
  }
  let inside = px.x < w && px.y < u32(params.size.y);
  let changed = params.gone + params.came;
  if (changed > 0u) {
    if (inside) {
      let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
      if (!mlIsSky(d, params.far)) {
        atomicMax(&groupFarthest, bitcast<u32>(d));
        atomicMax(&groupNearest, bitcast<u32>(max(ML_FARTHEST - d, 0.0)));
      }
    }
    workgroupBarrier();
    let farthest = bitcast<f32>(atomicLoad(&groupFarthest));
    if (farthest > 0.0) {
      let ball = mlGroupBall(mlTiled(item - lid, w), ML_FARTHEST - bitcast<f32>(atomicLoad(&groupNearest)), farthest);
      for (var i = lid; i < changed; i = i + ${WORKGROUP}u) {
        mlMarkChange(i, ball);
      }
    }
  }
  workgroupBarrier();
  if (inside) {
    temporalAt(px, corner);
  }
}

fn temporalAt(px: vec2u, corner: vec2i) {
  let w = u32(params.size.x);
  let i = px.x + px.y * w;
  let s = mlSurfaceAt(px);
  if (s.sky) {
    historyOut[i] = vec4u(0u);
    geometryOut[i] = vec2u(0u);
    return;
  }
  let env = envOf(s);
  var current = mlUnpackRaw(raw[i]);
  current.specular = current.specular / env;

  // The neighbourhood's mean and deviation in YCoCg, over every other pixel of 5 × 5 on this pixel's surface (specular
  // demodulated by this pixel's BRDF).
  var m1d = vec3f(0.0);
  var m2d = vec3f(0.0);
  var m1s = vec3f(0.0);
  var m2s = vec3f(0.0);
  var count = 0.0;
  // The highlights' luminance, and the same times how far off their lamps lie.
  var shine = 0.0;
  var reach = 0.0;
  for (var dy = -2; dy <= 2; dy = dy + 1) {
    for (var dx = (dy & 1) - 2; dx <= 2; dx = dx + 2) {
      let q = vec2i(px) + vec2i(dx, dy) - corner;
      let k = q.x + q.y * 12;
      let d = nearDiffuse[k];
      if (d.a < 0.0 || !mlHistoryTapValid(s.depth, nearSurface[k].w, s.normal, nearSurface[k].xyz)) {
        continue;
      }
      let l = nearSpecular[k];
      let sp = mlToYCoCg(l.rgb / env);
      m1d = m1d + d.rgb;
      m2d = m2d + d.rgb * d.rgb;
      m1s = m1s + sp;
      m2s = m2s + sp * sp;
      count = count + 1.0;
      let part = mlLuminance(l.rgb);
      shine = shine + part;
      reach = reach + part * l.a;
    }
  }
  let inv = 1.0 / max(count, 1.0);
  let meanD = m1d * inv;
  let meanS = m1s * inv;
  let sigmaD = sqrt(max(m2d * inv - meanD * meanD, vec3f(0.0)));
  let sigmaS = sqrt(max(m2s * inv - meanS * meanS, vec3f(0.0)));

  // Last frame's history at the reprojected pixel, its taps kept where its surface agrees.
  let nw = worldNormal(s.normal);
  let clip = clipBefore(s.position);
  let expected = min(clip.w, ML_FARTHEST);
  // (the velocity's y is up the picture, whichever way its rows run)
  let velocity = textureLoad(velocityTex, vec2i(px) + params.origin, 0).xy;
  let at = vec2f(px) + velocity * vec2f(1.0, sign(params.projectY)) * params.size;
  var before = MlBefore(MlKept(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0), 0.0, 0.0, false);
  if ((params.flags & ML_VIEW_CUT) == 0u) {
    before = historyAt(at, expected, nw);
  }
  let valid = before.valid;
  if (!valid) {
    atomicAdd(&counters.historyResets, 1u);
  }
  var history = before.light;
  var diffuseNoise = before.diffuseNoise;
  var specularNoise = before.specularNoise;
  // (the specular's is the same but where a moving highlight's was cut short, until it has caught up)
  let shorter = history.specularFrames < history.frames;
  // The specular's is read where the highlight was, and holds no more frames than leave it its shape.
  var most = ML_MAX_HISTORY;
  if (valid && shine > 0.0) {
    let was = highlightBefore(px, s, at, clip, reach / shine);
    most = was.most;
    if (was.at.x != at.x || was.at.y != at.y) {
      let there = historyAt(was.at, was.depth, nw);
      if (there.valid) {
        history.specular = there.light.specular;
        history.specularFrames = there.light.specularFrames;
        specularNoise = there.specularNoise;
      }
    }
  }
  var heldD = history.frames;
  var heldS = history.specularFrames;
  // What the frame's samples may have missed of the lights that came, which no list names yet.
  var unseenD = 0.0;
  var unseenS = 0.0;
  if (valid && params.gone + params.came > 0u) {
    // The lights that went leave the history, and those that came enter it, before it is looked at.
    let c = changeAt(s, env);
    var shareD = history.ratio;
    var shareS = history.ratio;
    if (count > 0.0) {
      shareD = mlUnsureShare(mlFromYCoCg(meanD) - history.diffuse - c.sureDiffuse, c.unsureDiffuse, history.ratio, max(diffuseNoise, length(sigmaD)));
      shareS = mlUnsureShare(mlFromYCoCg(meanS) - history.specular - c.sureSpecular, c.unsureSpecular, history.ratio, max(specularNoise, length(sigmaS)));
    }
    let d = mlRelight(history.diffuse, c.sureDiffuse, c.unsureDiffuse, shareD);
    let sp = mlRelight(history.specular, c.sureSpecular, c.unsureSpecular, shareS);
    let noiseD = mlRelitNoise(diffuseNoise, sigmaD, mlLuminance(history.diffuse), mlLuminance(d));
    let noiseS = mlRelitNoise(specularNoise, sigmaS, mlLuminance(history.specular), mlLuminance(sp));
    heldD = mlRelitLength(heldD, diffuseNoise, noiseD, sigmaD, c.unsureDiffuse);
    heldS = mlRelitLength(heldS, specularNoise, noiseS, sigmaS, c.unsureSpecular);
    diffuseNoise = noiseD;
    specularNoise = noiseS;
    unseenD = max(mlLuminance(d) - mlLuminance(history.diffuse), 0.0);
    unseenS = max(mlLuminance(sp) - mlLuminance(history.specular), 0.0);
    history.diffuse = d;
    history.specular = sp;
    history.frames = max(heldD, heldS);
    history.specularFrames = select(history.frames, heldS, shorter);
  }
  var out = MlKept(vec3f(0.0), vec3f(0.0), 1.0, 0.0, 0.0);
  if (current.confidence < 0.0) {
    if (valid) {
      out = history;
    }
  } else {
    let gamma = 1.0 + current.confidence;
    let extentD = mlClampExtent(meanD, sigmaD, gamma, diffuseNoise + unseenD, count);
    let extentS = mlClampExtent(meanS, sigmaS, gamma, specularNoise + unseenS, count);
    let hd = mlClampHistory(history.diffuse, meanD, extentD);
    let hs = mlClampHistory(history.specular, meanS, extentS);
    // Each signal blends by its own change; the length kept is the longer, so a change of one doesn't unsettle the other.
    let lengthD = mlHistoryLength(heldD, current.confidence, valid, mlClampDistance(history.diffuse, meanD, extentD));
    let lengthS = min(mlHistoryLength(heldS, current.confidence, valid, mlClampDistance(history.specular, meanS, extentS)), most);
    let alphaD = 1.0 / lengthD;
    let alphaS = 1.0 / lengthS;
    diffuseNoise = mlNoiseStep(diffuseNoise, sigmaD, hd, current.diffuse, alphaD);
    specularNoise = mlNoiseStep(specularNoise, sigmaS, hs, current.specular, alphaS);
    let longer = max(lengthD, lengthS);
    out = MlKept(mix(hd, current.diffuse, alphaD), mix(hs, current.specular, alphaS), mix(history.ratio, current.ratio, alphaD), longer, longer);
    if (shorter || most < longer) {
      out.specularFrames = lengthS;
    }
  }
  historyOut[i] = mlPackKept(out);
  geometryOut[i] = packGeometry(MlGeometry(s.depth, diffuseNoise, specularNoise, nw));
}

// The luminance a group's 8 x 8 pixels kept, and a pixel's around them; under 0: none there.
var<workgroup> nearLuminance: array<f32, 100>;

@compute @workgroup_size(${WORKGROUP})
fn spatial(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) lid: u32) {
  let w = u32(params.size.x);
  let h = u32(params.size.y);
  let item = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let px = mlTiled(item, w);
  let corner = vec2i(mlTiled(item - lid, w)) - vec2i(1);
  for (var k = lid; k < 100u; k = k + ${WORKGROUP}u) {
    let q = corner + vec2i(vec2u(k % 10u, k / 10u));
    var y = -1.0;
    if (q.x >= 0 && q.y >= 0 && q.x < i32(w) && q.y < i32(h)) {
      let l = mlUnpackKept(historyOut[u32(q.y) * w + u32(q.x)]);
      y = mlLuminance(l.diffuse + l.specular);
    }
    nearLuminance[k] = y;
  }
  workgroupBarrier();
  if (px.x >= w || px.y >= h) {
    return;
  }
  let i = px.x + px.y * w;
  let s = mlSurfaceAt(px);
  if (s.sky) {
    textureStore(diffuseOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    textureStore(specularOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let centre = mlUnpackKept(historyOut[i]);
  let nw = worldNormal(s.normal);
  let lum = mlLuminance(centre.diffuse + centre.specular);

  var m1 = 0.0;
  var m2 = 0.0;
  var n = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let q = vec2i(px) + vec2i(dx, dy) - corner;
      let y = nearLuminance[q.x + q.y * 10];
      if (y < 0.0) {
        continue;
      }
      m1 = m1 + y;
      m2 = m2 + y * y;
      n = n + 1.0;
    }
  }
  m1 = m1 / max(n, 1.0);
  let variance = max(m2 / max(n, 1.0) - m1 * m1, 0.0);
  var result = centre;
  if (mlSpatialNeeded(centre.frames, variance / max(m1 * m1, 1e-8))) {
    let sigma = sqrt(variance);
    let angle = mlHashNumber(px.x, px.y, 11u, params.frame) * 6.28318530718;
    let radius = mix(4.0, 1.5, clamp(centre.frames / 4.0, 0.0, 1.0)) * f32(max(params.sampleStride, 1u));
    var sum = centre;
    var weight = 1.0;
    for (var t = 0u; t < ML_TAPS; t = t + 1u) {
      let q = vec2i(round(vec2f(px) + mlTapOffset(t, ML_TAPS, angle, radius)));
      if (q.x < 0 || q.y < 0 || q.x >= i32(w) || q.y >= i32(h)) {
        continue;
      }
      let k = u32(q.y) * w + u32(q.x);
      let g = unpackGeometry(geometryOut[k]);
      let l = mlUnpackKept(historyOut[k]);
      let wt = mlSpatialWeight(s.depth, g.depth, nw, g.normal, lum, mlLuminance(l.diffuse + l.specular), sigma);
      sum.diffuse = sum.diffuse + l.diffuse * wt;
      sum.specular = sum.specular + l.specular * wt;
      sum.ratio = sum.ratio + l.ratio * wt;
      weight = weight + wt;
    }
    result.diffuse = sum.diffuse / weight;
    result.specular = sum.specular / weight;
    result.ratio = sum.ratio / weight;
  }
  textureStore(diffuseOut, vec2i(px), vec4f(result.diffuse, clamp(result.ratio, 0.0, 1.0)));
  textureStore(specularOut, vec2i(px), vec4f(min(result.specular * envOf(s), vec3f(65000.0)), 1.0));
}
`;
}

/** The filters' kernel at a quality (its spatial taps). */
export function denoiseKernel(quality: ManyLightsLevel): GpuKernelSpec {
  return {
    label: `many lights denoise ${quality}`,
    code: denoiseWgsl(MANY_LIGHTS_TIERS[quality].spatialTaps),
    entryPoints: ["temporal", "spatial"],
    bindings: [
      { binding: 0, kind: "read" },
      { binding: 1, kind: "read" },
      { binding: 2, kind: "read" },
      { binding: 3, kind: "storage" },
      { binding: 4, kind: "read" },
      { binding: 5, kind: "storage" },
      { binding: 6, kind: "storage" },
      { binding: 7, kind: "texture" },
      { binding: 8, kind: "texture" },
      { binding: 9, kind: "texture" },
      { binding: 10, kind: "texture" },
      { binding: 11, kind: "writeTexture" },
      { binding: 12, kind: "writeTexture" },
      { binding: 13, kind: "read" },
    ],
    workgroup: WORKGROUP,
  };
}

/** What the filters read and write; the histories are the filter's own. */
export interface DenoiseInputs {
  params: GpuBuffer;
  raw: GpuBuffer;
  counters: GpuBuffer;
  /** The lights that went and came (`LightTable.changes`; how many: `PARAMS.GONE`, `PARAMS.CAME`). */
  changes: GpuBuffer;
  depth: unknown;
  normals: unknown;
  reflectivity: unknown;
  velocity: unknown;
  /** Storage views of the output textures. */
  diffuse: unknown;
  specular: unknown;
  version: number;
}

/** One view's filters and histories, sized for its largest viewport. */
export class Denoise {
  private readonly kernel: GpuKernel;
  /** The colour histories (`HISTORY_BYTES` a pixel), read and written in turn; `latest` is the one written last. */
  readonly histories: readonly [GpuBuffer, GpuBuffer];
  private readonly history: [GpuBuffer, GpuBuffer];
  private readonly geometry: [GpuBuffer, GpuBuffer];
  private readonly dispatches = [
    { entry: "temporal", items: 0 },
    { entry: "spatial", items: 0 },
  ];
  private boundVersion = -1;
  private readonly groups: [unknown, unknown] = [null, null];
  private bound: DenoiseInputs | null = null;
  private frame = 0;
  private readonly resources = [0, 1].map((parity) => (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    const read = parity;
    const write = 1 - parity;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.raw },
      { binding: 2, buffer: this.history[read] },
      { binding: 3, buffer: this.history[write] },
      { binding: 4, buffer: this.geometry[read] },
      { binding: 5, buffer: this.geometry[write] },
      { binding: 6, buffer: b.counters },
      { binding: 7, view: b.depth },
      { binding: 8, view: b.normals },
      { binding: 9, view: b.reflectivity },
      { binding: 10, view: b.velocity },
      { binding: 11, view: b.diffuse },
      { binding: 12, view: b.specular },
      { binding: 13, buffer: b.changes },
    ];
  });

  constructor(device: GpuDevice, quality: ManyLightsLevel, maxWidth: number, maxHeight: number) {
    this.kernel = new GpuKernel(device, denoiseKernel(quality));
    const pixels = Math.max(1, maxWidth * maxHeight);
    const make = (label: string, bytes: number): GpuBuffer => device.createBuffer({ size: pixels * bytes, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: `many lights ${label}` });
    this.history = [make("history 0", HISTORY_BYTES), make("history 1", HISTORY_BYTES)];
    this.histories = this.history;
    this.geometry = [make("history geometry 0", GEOMETRY_BYTES), make("history geometry 1", GEOMETRY_BYTES)];
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Which of `histories` the last `encode` wrote (0 before any). */
  get latest(): number {
    return 1 - ((this.frame + 1) & 1);
  }

  /** Record the temporal then the spatial filter over the `width × height` viewport; the histories swap. */
  encode(encoder: GpuEncoder, inputs: DenoiseInputs, width: number, height: number): void {
    if (inputs.version !== this.boundVersion || this.groups[0] === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.groups[0] = this.kernel.group("even", this.resources[0]!);
      this.groups[1] = this.kernel.group("odd", this.resources[1]!);
    }
    this.dispatches[0]!.items = this.dispatches[1]!.items = tiledItems(width, height);
    this.kernel.encode(encoder, this.groups[this.frame & 1], this.dispatches);
    this.frame++;
  }

  dispose(): void {
    this.kernel.dispose();
    for (const b of this.history) b.destroy();
    for (const b of this.geometry) b.destroy();
  }
}
