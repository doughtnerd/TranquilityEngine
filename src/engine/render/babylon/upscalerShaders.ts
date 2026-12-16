/**
 * The temporal upscaler's shaders (ADR 0780 §1.3): prepare, accumulate and sharpen, written once in KSL (ADR 0250)
 * and registered in Babylon's shader store in WGSL and GLSL. Every pass is a full-screen fragment pass (no compute),
 * so WebGPU and WebGL2 run the same shaders. The functions are plain KSL, so tests run them as JavaScript.
 *
 * A port of AMD FidelityFX Super Resolution 2.2 (`GPUOpen-Effects/FidelityFX-FSR2` at `1680d1e`,
 * `src/ffx-fsr2-api/shaders/`), MIT licence:
 *
 *   Copyright (c) 2022-2023 Advanced Micro Devices, Inc. All rights reserved.
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 *   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
 *   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
 *   to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above
 *   copyright notice and this permission notice shall be included in all copies or substantial portions of the
 *   Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
 *   LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
 *   SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 *   OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 *   DEALINGS IN THE SOFTWARE.
 *
 * Each function cites the FSR 2 file and lines it ports. Where this port differs from FSR 2:
 * - **Gather, not scatter.** FSR 2 rebuilds the previous depth with atomics and writes new locks at output positions.
 *   Here prepare reads last frame's dilated depth and velocity (history textures) at the reprojected position, and
 *   accumulate evaluates the lock test at the internal pixel whose jittered sample falls in the output pixel (the
 *   same pixel FSR 2's `ComputeHrPosFromLrPos` writes to, so the same locks).
 * - **No luminance pyramid.** The lock's shading-change luma is the mean lock luma of the 3×3 internal neighbourhood,
 *   not a low mip of the exposure pyramid; exposure is the engine's (ADR 0686), read as the TAA resolve reads it.
 * - **Depth divergence** reads the input depth's 3×3, not the dilated depth (written by the same pass here).
 * - **History read:** the Catmull-Rom read of the TAA resolve (ADR 0685), not FSR 2's Lanczos history sample.
 * - **No 16-bit paths.** Zero-denominator guards where FSR 2 relies on the GPU's NaN rules (RCAS, the masks).
 *
 * Conventions (the frame wiring, W2-A, sets the uniforms to match):
 * - Depth is linear view depth, positive, in scene units; nearer is smaller.
 * - Velocity is a UV delta: `uv + velocity` is where the pixel was last frame (as the TAA resolve reads it).
 * - Jitter is in internal pixels, in UV axes: the internal pixel whose centre is `p` shows the scene at `p - jitter`
 *   (FSR 2's `Jitter()`).
 * - Internal textures are max-size targets read through the viewport helpers (`viewportScale.ts`); `upRender` is the
 *   current internal viewport size. Prepare's `uv` is the viewport UV; accumulate's and sharpen's the output UV.
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { shaderSource, type ShaderDialect, type ShaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS } from "./viewportScale";

/** One of the upscaler's passes: its name in the shader store, KSL source, uniforms, textures and render targets. */
export interface UpscalerShader {
  readonly name: string;
  readonly source: ShaderSource;
  readonly uniforms: readonly string[];
  readonly samplers: readonly string[];
  /** Render targets in attachment order (formats per ADR 0780 §1.3, as built). */
  readonly targets: readonly string[];
}

/**
 * RCAS strength from the camera's `sharpening` (0–1): FSR 2's remap (`ffx_fsr2.cpp:1004`, `-2·s + 2` stops) and
 * `FsrRcasCon` (`ffx_fsr1.h:673-685`, `exp2(-stops)`). The sharpen pass's `upSharpen.x`.
 */
export function rcasSharpness(sharpening: number): number {
  return Math.pow(2, -(-2 * sharpening + 2));
}

/**
 * The depth clip's field-of-view factor (FSR 2's `Kfov`, `ffx_fsr2_depth_clip.h:57-60`): the length of the view
 * ray through the viewport's corner over the one through its centre, at the same depth. `upDepthInfo.y`.
 */
export function depthClipFovFactor(fovY: number, aspect: number): number {
  const ty = Math.tan(fovY / 2);
  const tx = ty * aspect;
  return Math.sqrt(1 + tx * tx + ty * ty);
}

/** Pure maths of FSR 2 (no textures, no uniforms). */
const COMMON = /* KSL */ `
// Lanczos 2, reference (ffx_fsr2_sample.h:127-137).
FN(KF, mycoUpLanczos2, KF x) {
  VAR(KF, a) = min(abs(x), 2.0);
  if (a < 0.001) { return 1.0; }
  VAR(KF, p) = 3.141592653589793 * a;
  return (sin(p) / p) * (sin(0.5 * p) / (0.5 * p));
}

// Lanczos 2 from the squared distance, FSR 1's approximation (ffx_fsr2_sample.h:157-177).
FN(KF, mycoUpLanczos2ApproxSq, KF x2) {
  VAR(KF, c) = min(x2, 4.0);
  VAR(KF, a) = 0.4 * c - 1.0;
  VAR(KF, b) = 0.25 * c - 1.0;
  return (1.5625 * a * a - 0.5625) * (b * b);
}

// YCoCg (ffx_fsr2_common.h:243-290).
FN(KV3, mycoUpToYCoCg, KV3 c) { return KV3(0.25 * c.x + 0.5 * c.y + 0.25 * c.z, 0.5 * c.x - 0.5 * c.z, -0.25 * c.x + 0.5 * c.y - 0.25 * c.z); }
FN(KV3, mycoUpFromYCoCg, KV3 y) { return KV3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }

// The HDR tonemap and its inverse (ffx_fsr2_common.h:335-343).
FN(KV3, mycoUpTonemap, KV3 c) { return c / (max(max(0.0, c.x), max(c.y, c.z)) + 1.0); }
FN(KV3, mycoUpInverseTonemap, KV3 c) { return c / max(1.0 / 65504.0, 1.0 - max(c.x, max(c.y, c.z))); }

// Exposed colour, held to half-float range (PrepareRgb, ffx_fsr2_common.h:493-501). NaN reads 0 on the GPU.
FN(KV3, mycoUpPrepareRgb, KV3 c, KF k) { return min(max(c * k, KV3(0.0)), KV3(65504.0)); }

// Luminance and perceived luminance (ffx_fsr2_common.h:293-317).
FN(KF, mycoUpLuma, KV3 c) { return dot(c, KV3(0.2126, 0.7152, 0.0722)); }
FN(KF, mycoUpPerceivedLuma, KV3 c) {
  VAR(KF, l) = mycoUpLuma(c);
  if (l <= 216.0 / 24389.0) { return l * (24389.0 / 27.0) * 0.01; }
  return (pow(l, 1.0 / 3.0) * 116.0 - 16.0) * 0.01;
}

// MinDividedByMax (ffx_fsr2_common.h:229-233).
FN(KF, mycoUpMinOverMax, KF a, KF b) {
  VAR(KF, m) = max(a, b);
  if (m != 0.0) { return min(a, b) / m; }
  return 0.0;
}

// One depth-clip tap where the current depth lies behind the previous one (diff > 0): how much the two can still be
// one surface, from Akeley's required separation (ffx_fsr2_depth_clip.h:52-66). size: the internal size in pixels.
FN(KF, mycoUpDepthClipTerm, KF current, KF previous, KF kfov, KV2 size) {
  VAR(KF, diff) = current - previous;
  VAR(KF, required) = 1.37e-05 * kfov * length(size) * max(current, previous);
  VAR(KF, power) = mix(1.0, 3.0, clamp(length(size) / length(KV2(1920.0, 1080.0)), 0.0, 1.0));
  return pow(clamp(required / diff, 0.0, 1.0), power);
}

// Thin-feature lock test on the 3×3 lock luma, row by row, the nucleus at 4 (ComputeThinFeatureConfidence,
// ffx_fsr2_lock.h:38-103).
FN(KB, mycoUpThinFeature, KF[9] luma) {
  VAR(KF[9], s) = luma;
  VAR(KF, nucleus) = s[4];
  VAR(KF, dissimilarMin) = 3.0e38;
  VAR(KF, dissimilarMax) = 0.0;
  VAR(KU, mask) = 16u;
  for (VAR(KI, i) = 0; i < 9; i++) {
    if (i != 4) {
      VAR(KF, difference) = max(s[i], nucleus) / min(s[i], nucleus);
      if (difference > 0.0 && difference < 1.05) {
        mask = mask | (1u << KU(i));
      } else {
        dissimilarMin = min(dissimilarMin, s[i]);
        dissimilarMax = max(dissimilarMax, s[i]);
      }
    }
  }
  if (!(nucleus > dissimilarMax || nucleus < dissimilarMin)) { return false; }
  // The four 2×2 corners around the nucleus: one all similar is a wide feature, not a thin one.
  if ((mask & 27u) == 27u || (mask & 54u) == 54u || (mask & 216u) == 216u || (mask & 432u) == 432u) { return false; }
  return true;
}

// The lock status update (UpdateLockStatus, ffx_fsr2_postprocess_lock_status.h:64-104). status: lifetime, temporal
// luma. Returns lifetime, temporal luma, this frame's lock contribution and the luminance difference.
FN(KV4, mycoUpUpdateLock, KV2 status, KF shading, KB newLock, KF reactive, KF accumulationMask, KF depthClip) {
  VAR(KF, lifetime) = status.x;
  VAR(KF, temporalLuma) = select(status.y, shading, status.y == 0.0);
  VAR(KF, diff) = 1.0 - mycoUpMinOverMax(temporalLuma, shading);
  if (newLock) {
    temporalLuma = shading;
    lifetime = select(1.0, 2.0, lifetime != 0.0);
  } else {
    if (lifetime <= 1.0) {
      temporalLuma = mix(temporalLuma, shading, 0.5);
    } else {
      if (diff > 0.1) { lifetime = 0.0; }
    }
  }
  VAR(KF, r) = max(reactive, clamp((diff - 0.1) * 10.0, 0.0, 1.0));
  lifetime = lifetime * (1.0 - r);
  lifetime = lifetime * clamp(1.0 - accumulationMask, 0.0, 1.0);
  lifetime = lifetime * select(0.0, 1.0, depthClip < 0.1);
  VAR(KF, lifetimeContribution) = clamp(lifetime - 1.0, 0.0, 1.0);
  VAR(KF, shadingContribution) = clamp(mycoUpMinOverMax(temporalLuma, shading), 0.0, 1.0);
  return KV4(lifetime, temporalLuma, clamp(clamp(lifetimeContribution * 4.0, 0.0, 1.0) * shadingContribution, 0.0, 1.0), diff);
}

// Luma instability (ComputeLumaInstabilityFactor, ffx_fsr2_accumulate.h:136-191). luma: this frame's, quantised to
// 1/255; history: the last four frames' (N-1 … N-4), or 0 where not sampled; boxSize: the rectification box's luma
// deviation.
FN(KF, mycoUpLumaInstability, KF luma, KV4 history, KF boxSize, KF accumulationMask, KF reactive) {
  VAR(KF, threshold) = 1.0 / 255.0;
  VAR(KF, d0) = luma - history.x;
  VAR(KF, least) = abs(d0);
  VAR(KF, instability) = 0.0;
  if (least >= threshold) {
    VAR(KF, d1) = luma - history.y;
    if (sign(d0) == sign(d1)) { least = min(least, abs(d1)); }
    VAR(KF, d2) = luma - history.z;
    if (sign(d0) == sign(d2)) { least = min(least, abs(d2)); }
    VAR(KF, d3) = luma - history.w;
    if (sign(d0) == sign(d3)) { least = min(least, abs(d3)); }
    VAR(KF, boxFactor) = pow(clamp(boxSize / 0.1, 0.0, 1.0), 6.0);
    instability = select(0.0, 1.0, least != abs(d0)) * boxFactor;
    instability = select(0.0, 1.0, instability > threshold);
    instability = instability * (1.0 - max(accumulationMask, pow(reactive, 1.0 / 6.0)));
  }
  // After the shift, N-4 is the old N-3: no instability until four frames of history exist.
  return instability * select(0.0, 1.0, history.z != 0.0);
}

// The history's base weight this frame (ComputeBaseAccumulationWeight, ffx_fsr2_accumulate.h:124-134).
FN(KF, mycoUpBaseAccumulation, KB existing, KF reactive, KF depthClip, KB inMotion, KF upsampledWeight, KF velocity) {
  VAR(KF, base) = select(0.0, 1.0, existing) * (1.0 - reactive) * (1.0 - depthClip);
  base = min(base, mix(base, upsampledWeight * 10.0, max(select(0.0, 1.0, inMotion), clamp(velocity * 10.0, 0.0, 1.0))));
  base = min(base, mix(base, upsampledWeight, clamp(velocity / 20.0, 0.0, 1.0)));
  return base;
}

// The temporal reactive factor stored in the history's alpha, negative while the pixel moves
// (ComputeTemporalReactiveFactor, ffx_fsr2_accumulate.h:193-209). velocity: output pixels a frame.
FN(KF, mycoUpTemporalReactive, KF factor, KF velocity, KF depthClip, KF dilatedReactive, KB isNew) {
  VAR(KF, f) = min(0.99, factor);
  f = max(f, mix(f, 0.4, clamp(velocity, 0.0, 1.0)));
  f = max(f * f, max(depthClip * 0.1, dilatedReactive));
  if (isNew) { f = 1.0; }
  if (clamp(velocity * 10.0, 0.0, 1.0) >= 1.0) { f = max(0.001, f) * -1.0; }
  return f;
}

// History rectification (RectifyHistory, ffx_fsr2_accumulate.h:57-98), in YCoCg. Returns the history and its weight.
FN(KV4, mycoUpRectify, KV3 history, KF accumulation, KV3 boxCenter, KV3 boxVec, KV3 aabbMin, KV3 aabbMax, KF scaleInfluence, KF velocity, KF depthClip, KF accumulationMask, KF lockContribution, KF instability, KF reactive) {
  VAR(KF, t) = max(depthClip, max(accumulationMask, clamp(velocity / 20.0, 0.0, 1.0)));
  VAR(KF, scale) = mix(scaleInfluence, 1.0, t);
  VAR(KV3, lo) = max(aabbMin, boxCenter - boxVec * scale);
  VAR(KV3, hi) = min(aabbMax, boxCenter + boxVec * scale);
  VAR(KV3, h) = history;
  VAR(KF, a) = accumulation;
  if (lo.x > h.x || lo.y > h.y || lo.z > h.z || h.x > hi.x || h.y > hi.y || h.z > hi.z) {
    VAR(KF, contribution) = clamp(max(instability, lockContribution) * (1.0 - pow(reactive, 0.5)), 0.0, 1.0);
    h = mix(clamp(history, lo, hi), history, KV3(contribution));
    a = mix(min(a, 0.1), a, contribution);
  }
  return KV4(h, a);
}

// The blend of the upsampled colour into the history, in a tonemapped space (Accumulate, ffx_fsr2_accumulate.h:36-55).
// history: YCoCg; upsampled: YCoCg and its Lanczos weight. Returns RGB.
FN(KV3, mycoUpBlend, KV3 history, KF accumulation, KV4 upsampled) {
  VAR(KF, total) = max(0.001, accumulation + upsampled.w);
  VAR(KV3, u) = mycoUpToYCoCg(mycoUpTonemap(mycoUpFromYCoCg(upsampled.xyz)));
  VAR(KV3, h) = mycoUpToYCoCg(mycoUpTonemap(mycoUpFromYCoCg(history)));
  return mycoUpInverseTonemap(mycoUpFromYCoCg(mix(h, u, KV3(upsampled.w / total))));
}

// RCAS on one pixel and its four neighbours (b above, d left, f right, h below), with FSR 2's denoise
// (FsrRcasF, ffx_fsr1.h:687-770, FSR_RCAS_LIMIT :651; FSR_RCAS_DENOISE, ffx_fsr2_rcas.h:24). strength: rcasSharpness.
FN(KV3, mycoUpRcas, KV3 b, KV3 d, KV3 e, KV3 f, KV3 h, KF strength) {
  VAR(KF, bL) = b.z * 0.5 + (b.x * 0.5 + b.y);
  VAR(KF, dL) = d.z * 0.5 + (d.x * 0.5 + d.y);
  VAR(KF, eL) = e.z * 0.5 + (e.x * 0.5 + e.y);
  VAR(KF, fL) = f.z * 0.5 + (f.x * 0.5 + f.y);
  VAR(KF, hL) = h.z * 0.5 + (h.x * 0.5 + h.y);
  VAR(KF, nz) = 0.25 * bL + 0.25 * dL + 0.25 * fL + 0.25 * hL - eL;
  VAR(KF, range) = max(max(max(bL, dL), eL), max(fL, hL)) - min(min(min(bL, dL), eL), min(fL, hL));
  nz = clamp(abs(nz) / max(range, 1.0e-20), 0.0, 1.0);
  nz = -0.5 * nz + 1.0;
  VAR(KV3, mn4) = min(min(b, d), min(f, h));
  VAR(KV3, mx4) = max(max(b, d), max(f, h));
  VAR(KV3, hitMin) = mn4 / max(mx4 * 4.0, KV3(1.0e-20));
  VAR(KV3, den) = mn4 * 4.0 - KV3(4.0);
  den = KV3(select(den.x, -1.0e-20, den.x == 0.0), select(den.y, -1.0e-20, den.y == 0.0), select(den.z, -1.0e-20, den.z == 0.0));
  VAR(KV3, hitMax) = (KV3(1.0) - mx4) / den;
  VAR(KV3, lobes) = max(-hitMin, hitMax);
  VAR(KF, lobe) = max(-0.1875, min(max(max(lobes.x, lobes.y), lobes.z), 0.0)) * strength;
  lobe = lobe * nz;
  return (b * lobe + d * lobe + h * lobe + f * lobe + e) / (4.0 * lobe + 1.0);
}

FN(KB, mycoUpOnScreen, KV2 p, KV2 size) { return p.x >= 0.0 && p.y >= 0.0 && p.x < size.x && p.y < size.y; }
FN(KB, mycoUpInside, KV2 uv) { return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0; }
`;

/** The camera's exposure, as the TAA resolve reads it (taaShaders.ts): with automatic exposure, last frame's EV. */
const EXPOSURE = /* KSL */ `
FN(KF, mycoUpExposure) {
  VAR(KF, ev) = KTEX(upExposureSampler, KV2(0.5, 0.5)).x;
  return max(UNI(upExposure).x * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(upExposure).y > 0.5), 1e-20);
}
`;

/** Internal-texture addressing through the viewport helpers. */
const INTERNAL = /* KSL */ `
// Internal pixel p (integer coordinates) to its UV in the allocated texture, clamped into the viewport (ClampLoad).
FN(KV2, mycoUpLrUv, KV2 p) { return mycoViewUv((p + 0.5) * UNI(upRender).zw); }
`;

// upRender: the internal viewport's size in pixels (x, y) and one pixel in its UV (z, w).
// upDisplay: the output size in pixels and one output pixel in UV.
// upExposure: the exposure, 1 with automatic exposure (or 0), 0, 0 (as taaExposure).
const DECLARE_COMMON = /* KSL */ `
UNIFORM(KV4, upRender);
UNIFORM(KV4, upDisplay);
UNIFORM(KV4, upExposure);
TEXTURE2D(upExposureSampler);
`;

const PREPARE = shaderSource(
  /* KSL */ `
// upDepthInfo: the far distance (depth at or past it is sky), FSR 2's Kfov (depthClipFovFactor), 0, 0.
UNIFORM(KV4, upDepthInfo);
TEXTURE2D(upColor);
TEXTURE2D(upDepth);
TEXTURE2D(upVelocity);
TEXTURE2D(upReactive);
TEXTURE2D(upPrevDepth);
TEXTURE2D(upPrevVelocity);
`,
  DECLARE_COMMON,
  VIEWPORT_SCALE_KSL,
  COMMON,
  EXPOSURE,
  INTERNAL,
  /* KSL */ `
// The nearest depth of the 3×3 neighbourhood and the velocity at it (FindNearestDepth, ReconstructAndDilate,
// ffx_fsr2_reconstruct_dilated_velocity_and_previous_depth.h:51-96, :118-140). Returns depth, velocity, 0.
FN(KV4, mycoUpNearest, KV2 uv) {
  VAR(KV2, size) = UNI(upRender).xy;
  VAR(KV2, p) = floor(uv * size);
  VAR(KF, nearest) = KTEX(upDepth, mycoUpLrUv(p)).x;
  VAR(KV2, at) = p;
  for (VAR(KI, y) = -1; y <= 1; y++) {
    for (VAR(KI, x) = -1; x <= 1; x++) {
      VAR(KV2, q) = p + KV2(KF(x), KF(y));
      if ((x != 0 || y != 0) && mycoUpOnScreen(q, size)) {
        VAR(KF, d) = KTEX(upDepth, mycoUpLrUv(q)).x;
        if (d < nearest) { nearest = d; at = q; }
      }
    }
  }
  VAR(KV2, v) = KTEX(upVelocity, mycoUpLrUv(at)).xy;
  return KV4(nearest, v.x, v.y, 0.0);
}

// The lock luma: perceived luminance of the exposed, tonemapped colour, to the 1/6 (ComputeLockInputLuma,
// ffx_fsr2_reconstruct_dilated_velocity_and_previous_depth.h:98-116).
FN(KF, mycoUpLockLuma, KV2 uv) {
  VAR(KV2, p) = floor(uv * UNI(upRender).xy);
  VAR(KV3, c) = mycoUpTonemap(mycoUpPrepareRgb(KTEX(upColor, mycoUpLrUv(p)).xyz, mycoUpExposure()));
  return pow(mycoUpPerceivedLuma(c), 1.0 / 6.0);
}

// Disocclusion by depth (ComputeDepthClip, ffx_fsr2_depth_clip.h:27-77): the previous frame's dilated depth, read
// bilinearly where the pixel was (gathered, see the head comment), against this pixel's.
FN(KF, mycoUpDepthClip, KV2 uv, KF depth, KV2 velocity) {
  VAR(KV2, prevSize) = UNI(mycoViewport).zw * UNI(mycoViewportTexel).zw;
  VAR(KV2, pos) = (uv + velocity) * prevSize - 0.5;
  VAR(KV2, base) = floor(pos);
  VAR(KV2, fr) = pos - base;
  VAR(KF, sum) = 0.0;
  VAR(KF, weights) = 0.0;
  for (VAR(KI, y) = 0; y <= 1; y++) {
    for (VAR(KI, x) = 0; x <= 1; x++) {
      VAR(KV2, q) = base + KV2(KF(x), KF(y));
      VAR(KF, w) = select(1.0 - fr.x, fr.x, x == 1) * select(1.0 - fr.y, fr.y, y == 1);
      if (mycoUpOnScreen(q, prevSize) && w > 0.01) {
        VAR(KF, previous) = KTEX(upPrevDepth, mycoPrevViewUv((q + 0.5) / prevSize)).x;
        if (depth - previous > 0.0) {
          sum = sum + mycoUpDepthClipTerm(depth, previous, UNI(upDepthInfo).y, UNI(upRender).xy) * w;
          weights = weights + w;
        }
      }
    }
  }
  if (weights > 0.0) { return clamp(1.0 - sum / weights, 0.0, 1.0); }
  return 0.0;
}

// 0 where the previous depth falls steeply across the reprojected pixel (EvaluateSurface, ffx_fsr2_depth_clip.h:219-226).
FN(KF, mycoUpSurface, KV2 uv, KV2 velocity) {
  VAR(KV2, prevSize) = UNI(mycoViewport).zw * UNI(mycoViewportTexel).zw;
  VAR(KV2, q) = floor((uv + velocity) * prevSize);
  VAR(KF, d0) = KTEX(upPrevDepth, mycoPrevViewUv((q + KV2(0.5, -0.5)) / prevSize)).x;
  VAR(KF, d1) = KTEX(upPrevDepth, mycoPrevViewUv((q + KV2(0.5, 0.5)) / prevSize)).x;
  VAR(KF, d2) = KTEX(upPrevDepth, mycoPrevViewUv((q + KV2(0.5, 1.5)) / prevSize)).x;
  return 1.0 - select(0.0, 1.0, d0 - d1 > d1 * 0.01 && d1 - d2 > d2 * 0.01);
}

// Disocclusion by velocity: how far the 3×3's motion turns from the pixel's (ComputeMotionDivergence,
// ffx_fsr2_depth_clip.h:79-106).
FN(KF, mycoUpMotionDivergence, KV2 p) {
  VAR(KV2, nucleus) = KTEX(upVelocity, mycoUpLrUv(p)).xy;
  VAR(KF, least) = 1.0;
  VAR(KF, fastest) = length(nucleus);
  if (length(nucleus * UNI(upRender).xy) > 0.01) {
    for (VAR(KI, y) = -1; y <= 1; y++) {
      for (VAR(KI, x) = -1; x <= 1; x++) {
        VAR(KV2, v) = KTEX(upVelocity, mycoUpLrUv(p + KV2(KF(x), KF(y)))).xy;
        VAR(KF, l) = length(v);
        fastest = max(l, fastest);
        l = max(l, fastest);
        least = min(least, dot(v / l, nucleus / l));
      }
    }
  }
  return clamp(1.0 - least, 0.0, 1.0) * clamp(fastest / 0.01, 0.0, 1.0);
}

// The 3×3's depth spread, 0 where it sees the sky (ComputeDepthDivergence, ffx_fsr2_depth_clip.h:108-133).
FN(KF, mycoUpDepthDivergence, KV2 p) {
  VAR(KV2, size) = UNI(upRender).xy;
  VAR(KF, far) = UNI(upDepthInfo).x;
  VAR(KF, hi) = 0.0;
  VAR(KF, lo) = far;
  VAR(KB, sky) = false;
  for (VAR(KI, y) = -1; y <= 1; y++) {
    for (VAR(KI, x) = -1; x <= 1; x++) {
      VAR(KV2, q) = p + KV2(KF(x), KF(y));
      VAR(KF, d) = 0.0;
      if (mycoUpOnScreen(q, size)) { d = KTEX(upDepth, mycoUpLrUv(q)).x; }
      if (d >= far) { sky = true; }
      lo = min(lo, d);
      hi = max(hi, d);
    }
  }
  if (sky || hi <= 0.0) { return 0.0; }
  return 1.0 - lo / hi;
}

// Motion that differs from last frame's at the reprojected point (ComputeTemporalMotionDivergence,
// ffx_fsr2_depth_clip.h:135-146).
FN(KF, mycoUpTemporalMotionDivergence, KV2 uv, KV2 velocity) {
  VAR(KV2, previous) = KTEX(upPrevVelocity, mycoPrevViewUv(uv + velocity)).xy;
  VAR(KF, px) = length(velocity * UNI(upDisplay).xy);
  if (px > 1.0) { return mix(0.0, 1.0 - clamp(length(previous) / length(velocity), 0.0, 1.0), clamp(pow(px / 20.0, 3.0), 0.0, 1.0)); }
  return 0.0;
}

// The reactive and composition masks, dilated over similar colours (PreProcessReactiveMasks,
// ffx_fsr2_depth_clip.h:148-204). A sample whose masks are both 0 adds nothing (pow(0, p) = 0), so the per-sample
// test is FSR 2's sum test.
FN(KV2, mycoUpReactiveMasks, KV2 p, KF motionDivergence) {
  VAR(KV3, reference) = KTEX(upColor, mycoUpLrUv(p)).xyz;
  VAR(KV2, factor) = KV2(0.0, motionDivergence);
  for (VAR(KI, y) = -1; y <= 1; y++) {
    for (VAR(KI, x) = -1; x <= 1; x++) {
      VAR(KV2, q) = mycoUpLrUv(p + KV2(KF(x), KF(y)));
      VAR(KV2, m) = KTEX(upReactive, q).xy;
      VAR(KV3, c) = KTEX(upColor, q).xyz;
      VAR(KF, maxLenSq) = max(dot(reference, reference), dot(c, c));
      if (m.x + m.y > 0.0 && maxLenSq > 0.0) {
        VAR(KF, power) = 1.0 + (6.0 - dot(reference, c) / maxLenSq * 6.0);
        factor = max(factor, KV2(pow(m.x, power), pow(m.y, power)));
      }
    }
  }
  return factor;
}

// The masks target (DepthClip, ffx_fsr2_depth_clip.h:228-262): dilated reactive, disocclusion (depth clip),
// accumulation mask (composition and motion divergence), 1.
FN(KV4, mycoUpMasks, KV2 uv, KV4 nearest) {
  VAR(KV2, p) = floor(uv * UNI(upRender).xy);
  VAR(KV2, velocity) = nearest.yz;
  if (length(velocity * UNI(upDisplay).xy) <= 0.01) { velocity = KV2(0.0); }
  VAR(KF, clip) = mycoUpDepthClip(uv, nearest.x, velocity) * mycoUpSurface(uv, velocity);
  VAR(KF, temporal) = clamp(mycoUpTemporalMotionDivergence(uv, nearest.yz) - mycoUpDepthDivergence(p), 0.0, 1.0);
  VAR(KV2, masks) = mycoUpReactiveMasks(p, max(temporal, mycoUpMotionDivergence(p)));
  return KV4(masks.x, clip, masks.y, 1.0);
}
`,
);

const ACCUMULATE = shaderSource(
  /* KSL */ `
// upJitter: the jitter in internal pixels (x, y), 1 to start the history again (a cut) or 0, the jitter phase count.
UNIFORM(KV4, upJitter);
TEXTURE2D(upColor);
TEXTURE2D(upDilatedVelocity);
TEXTURE2D(upLockLuma);
TEXTURE2D(upMasks);
TEXTURE2D(upHistory);
TEXTURE2D(upLockStatus);
TEXTURE2D(upLumaHistory);
`,
  DECLARE_COMMON,
  VIEWPORT_SCALE_KSL,
  COMMON,
  EXPOSURE,
  INTERNAL,
  /* KSL */ `
// The rectification box of the last upsample (FSR 2's RectificationBox, ffx_fsr2_common.h:108-216).
GLOBAL(KV3, mycoUpBoxCenter);
GLOBAL(KV3, mycoUpBoxVec);
GLOBAL(KV3, mycoUpBoxMin);
GLOBAL(KV3, mycoUpBoxMax);
// The accumulate pass's other targets: the lock status (lifetime, temporal luma) and the luma history.
GLOBAL(KV4, mycoUpOutLock);
GLOBAL(KV4, mycoUpOutLuma);

// The history colour at uv, by the TAA resolve's five-tap Catmull-Rom, each tap held to half-float range.
FN(KV3, mycoUpHistoryAt, KV2 uv) {
  VAR(KV2, texel) = UNI(upDisplay).zw;
  VAR(KV2, pos) = uv / texel;
  VAR(KV2, c1) = floor(pos - 0.5) + 0.5;
  VAR(KV2, f) = pos - c1;
  VAR(KV2, w0) = f * (-0.5 + f * (1.0 - 0.5 * f));
  VAR(KV2, w1) = 1.0 + f * f * (-2.5 + 1.5 * f);
  VAR(KV2, w2) = f * (0.5 + f * (2.0 - 1.5 * f));
  VAR(KV2, w3) = f * f * (-0.5 + 0.5 * f);
  VAR(KV2, w12) = w1 + w2;
  VAR(KV2, t12) = (c1 + w2 / w12) * texel;
  VAR(KV2, t0) = (c1 - 1.0) * texel;
  VAR(KV2, t3) = (c1 + 2.0) * texel;
  VAR(KF, a) = w12.x * w0.y;
  VAR(KF, b) = w0.x * w12.y;
  VAR(KF, c) = w12.x * w12.y;
  VAR(KF, d) = w3.x * w12.y;
  VAR(KF, e) = w12.x * w3.y;
  VAR(KV3, sum) = mycoUpPrepareRgb(KTEX(upHistory, KV2(t12.x, t0.y)).xyz, 1.0) * a + mycoUpPrepareRgb(KTEX(upHistory, KV2(t0.x, t12.y)).xyz, 1.0) * b
    + mycoUpPrepareRgb(KTEX(upHistory, t12).xyz, 1.0) * c + mycoUpPrepareRgb(KTEX(upHistory, KV2(t3.x, t12.y)).xyz, 1.0) * d
    + mycoUpPrepareRgb(KTEX(upHistory, KV2(t12.x, t3.y)).xyz, 1.0) * e;
  return mycoUpPrepareRgb(sum / (a + b + c + d + e), 1.0);
}

// The Lanczos-2 upsample of the internal colour around the output pixel, with deringing, and the rectification box
// (ComputeUpsampledColorAndWeight, ffx_fsr2_upsample.h:77-175; FSR 2.2 takes the 3×3 nearest the output pixel).
// Returns YCoCg and the weight; the box is left in the globals.
FN(KV4, mycoUpUpsample, KV2 uv, KF reactive, KF depthClip, KF velocity, KB isNew, KF k) {
  VAR(KV2, size) = UNI(upRender).xy;
  VAR(KV2, src) = uv * size;
  VAR(KV2, ip) = floor(src);
  VAR(KV2, unjittered) = ip + 0.5 - UNI(upJitter).xy;
  VAR(KB, flipX) = unjittered.x > src.x;
  VAR(KB, flipY) = unjittered.y > src.y;
  VAR(KV2, topLeft) = KV2(select(-1.0, -2.0, flipX), select(-1.0, -2.0, flipY));
  VAR(KV2, baseOffset) = unjittered - src;
  VAR(KF, kernelReactive) = max(reactive, select(0.0, 1.0, isNew));
  VAR(KF, biasMax) = min(1.99, 1.0 + (UNI(upDisplay).x / size.x - 1.0)) * (1.0 - kernelReactive);
  VAR(KF, biasMin) = max(1.0, (1.0 + biasMax) * 0.3);
  VAR(KF, bias) = mix(biasMax, biasMin, max(0.0, max(0.25 * depthClip, kernelReactive)));
  VAR(KF, curve) = mix(-2.0, -3.0, clamp(velocity / 50.0, 0.0, 1.0));
  VAR(KV4, sum) = KV4(0.0);
  VAR(KF, boxWeight) = 0.0;
  mycoUpBoxCenter = KV3(0.0);
  mycoUpBoxVec = KV3(0.0);
  mycoUpBoxMin = KV3(65504.0);
  mycoUpBoxMax = KV3(-65504.0);
  for (VAR(KI, row) = 0; row < 3; row++) {
    for (VAR(KI, col) = 0; col < 3; col++) {
      VAR(KV2, offset) = topLeft + KV2(select(KF(col), KF(3 - col), flipX), select(KF(row), KF(3 - row), flipY));
      VAR(KV2, sampleOffset) = baseOffset + offset;
      VAR(KV2, q) = ip + offset;
      VAR(KV3, s) = mycoUpToYCoCg(mycoUpPrepareRgb(KTEX(upColor, mycoUpLrUv(q)).xyz, k));
      VAR(KV2, biased) = sampleOffset * bias;
      VAR(KF, w) = select(0.0, 1.0, mycoUpOnScreen(q, size)) * mycoUpLanczos2ApproxSq(dot(biased, biased));
      sum = sum + KV4(s * w, w);
      VAR(KF, bw) = exp(curve * dot(sampleOffset, sampleOffset));
      mycoUpBoxMin = min(mycoUpBoxMin, s);
      mycoUpBoxMax = max(mycoUpBoxMax, s);
      mycoUpBoxCenter = mycoUpBoxCenter + s * bw;
      mycoUpBoxVec = mycoUpBoxVec + s * s * bw;
      boxWeight = boxWeight + bw;
    }
  }
  boxWeight = select(1.0, boxWeight, abs(boxWeight) > 0.001);
  mycoUpBoxCenter = mycoUpBoxCenter / boxWeight;
  mycoUpBoxVec = sqrt(abs(mycoUpBoxVec / boxWeight - mycoUpBoxCenter * mycoUpBoxCenter));
  if (sum.w > 0.001) {
    return KV4(clamp(sum.xyz / sum.w, mycoUpBoxMin, mycoUpBoxMax), sum.w / 12.0);
  }
  return KV4(sum.xyz, 0.0);
}

// One output pixel (Accumulate, ffx_fsr2_accumulate.h:211-296, with ReprojectHistoryColor and
// ReprojectHistoryLockStatus, ffx_fsr2_reproject.h:99-136, and FinalizeLockStatus, :105-122). Returns the history
// (RGB without exposure, the temporal reactive factor); the other targets are left in the globals.
FN(KV4, mycoUpAccumulate, KV2 uv) {
  VAR(KF, k) = mycoUpExposure();
  VAR(KV2, size) = UNI(upRender).xy;
  VAR(KV2, display) = UNI(upDisplay).xy;
  VAR(KV2, jitter) = UNI(upJitter).xy;
  VAR(KV2, lrUv) = mycoViewUv(uv + jitter * UNI(upRender).zw);
  VAR(KV2, nearestPixel) = floor(uv * size);
  VAR(KV2, velocity) = KTEX(upDilatedVelocity, mycoUpLrUv(nearestPixel)).xy;
  VAR(KF, speed) = length(velocity * display);
  VAR(KV2, reprojected) = uv + velocity;
  VAR(KB, existing) = mycoUpInside(reprojected);
  VAR(KV4, masks) = KTEX(upMasks, lrUv);
  VAR(KF, reactive) = masks.x;
  VAR(KF, depthClip) = clamp(masks.y, 0.0, 1.0);
  VAR(KF, accumulationMask) = masks.z;
  VAR(KB, isNew) = !existing || UNI(upJitter).z > 0.5;

  VAR(KV3, history) = KV3(0.0);
  VAR(KV2, lock) = KV2(0.0);
  VAR(KF, temporal) = 0.0;
  VAR(KB, inMotion) = false;
  if (!isNew) {
    history = mycoUpToYCoCg(mycoUpPrepareRgb(mycoUpHistoryAt(reprojected), k));
    VAR(KF, alpha) = KTEX(upHistory, reprojected).w;
    temporal = clamp(abs(alpha), 0.0, 1.0);
    inMotion = alpha < 0.0;
    lock = KTEX(upLockStatus, reprojected).xy;
  }

  // New locks, gathered: the internal pixel whose jittered sample lies in this output pixel (ComputeLock,
  // ffx_fsr2_lock.h:105-112; ComputeHrPosFromLrPos, ffx_fsr2_common.h:431-437).
  VAR(KV2, lr) = floor(uv * size + jitter);
  VAR(KF[9], luma) = KF[9](0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  VAR(KF, shading) = 0.0;
  for (VAR(KI, y) = 0; y < 3; y++) {
    for (VAR(KI, x) = 0; x < 3; x++) {
      VAR(KF, l) = KTEX(upLockLuma, mycoUpLrUv(lr + KV2(KF(x - 1), KF(y - 1)))).x;
      luma[y * 3 + x] = l;
      shading = shading + l / 9.0;
    }
  }
  VAR(KV2, home) = floor((lr + 0.5 - jitter) * display / size);
  VAR(KV2, here) = floor(uv * display);
  VAR(KB, newLock) = home.x == here.x && home.y == here.y && mycoUpOnScreen(lr, size) && mycoUpThinFeature(luma);

  VAR(KF, thisReactive) = max(reactive, temporal);
  VAR(KV4, status) = mycoUpUpdateLock(lock, shading, newLock, thisReactive, accumulationMask, depthClip);
  thisReactive = max(thisReactive, clamp((status.w - 0.1) * 10.0, 0.0, 1.0));

  VAR(KV4, upsampled) = mycoUpUpsample(uv, thisReactive, depthClip, speed, isNew, k);

  VAR(KF, frameLuma) = mycoUpBoxCenter.x;
  frameLuma = frameLuma / (1.0 + max(0.0, frameLuma));
  frameLuma = round(frameLuma * 255.0) / 255.0;
  VAR(KV4, lumaHistory) = KV4(0.0);
  if (max(max(depthClip, accumulationMask), status.w) < 0.1 && !isNew) { lumaHistory = KTEX(upLumaHistory, reprojected); }
  VAR(KF, instability) = mycoUpLumaInstability(frameLuma, lumaHistory, mycoUpBoxVec.x, accumulationMask, thisReactive);
  mycoUpOutLuma = KV4(frameLuma, lumaHistory.x, lumaHistory.y, lumaHistory.z);

  VAR(KF, accumulation) = mycoUpBaseAccumulation(existing, thisReactive, depthClip, inMotion, upsampled.w, speed);
  VAR(KV3, colour) = KV3(0.0);
  if (isNew) {
    colour = mycoUpFromYCoCg(upsampled.xyz);
  } else {
    VAR(KF, area) = (size.x / display.x) * (size.y / display.y);
    VAR(KF, influence) = min(20.0, pow(1.0 / area, 3.0));
    VAR(KV4, rectified) = mycoUpRectify(history, accumulation, mycoUpBoxCenter, mycoUpBoxVec, mycoUpBoxMin, mycoUpBoxMax, influence, speed, depthClip, accumulationMask, status.z, instability, reactive);
    colour = mycoUpBlend(rectified.xyz, rectified.w, upsampled);
  }

  VAR(KF, lifetime) = status.x;
  if (!mycoUpInside(uv - velocity)) {
    lifetime = 0.0;
  } else {
    lifetime = max(0.0, lifetime - upsampled.w / (UNI(upJitter).w * (0.74 / 12.0)));
  }
  mycoUpOutLock = KV4(lifetime, status.y, 0.0, 1.0);
  return KV4(min(max(colour / k, KV3(0.0)), KV3(65504.0)), mycoUpTemporalReactive(thisReactive, speed, depthClip, reactive, isNew));
}
`,
);

// ADR 0780 §1.6: the output-size guides depth of field and motion blur read in place of the internal textures, from the
// internal texel nearest the output pixel (as FSR 2's ComputeHrPosFromLrPos pairs them, without the jitter). Babylon's
// motion blur scales the velocity it decodes by the texture's alpha (the encoded velocity's coverage), so the velocity
// guide is the encoded velocity whole, alpha included, in a target of its own.
const GUIDES = shaderSource(
  /* KSL */ `
UNIFORM(KV4, upRender);
TEXTURE2D(upDilatedDepth);
TEXTURE2D(upBlurVelocity);
`,
  VIEWPORT_SCALE_KSL,
  INTERNAL,
  /* KSL */ `
// The depth guide, left for the second target.
GLOBAL(KF, mycoUpOutDepth);

// One output pixel's guides: returns the motion-blur velocity (Babylon's encoding, its coverage in alpha).
FN(KV4, mycoUpGuides, KV2 uv) {
  VAR(KV2, nearestPixel) = floor(uv * UNI(upRender).xy);
  VAR(KV2, at) = mycoUpLrUv(nearestPixel);
  mycoUpOutDepth = KTEX(upDilatedDepth, at).x;
  return KTEX(upBlurVelocity, at);
}
`,
);

const SHARPEN = shaderSource(
  /* KSL */ `
// upSharpen: RCAS strength (rcasSharpness), 0, 0, 0.
UNIFORM(KV4, upSharpen);
TEXTURE2D(upSharpenInput);
`,
  DECLARE_COMMON,
  COMMON,
  EXPOSURE,
  /* KSL */ `
// RCAS on the exposed history (ffx_fsr2_rcas.h:32-54).
FN(KV4, mycoUpSharpen, KV2 uv) {
  VAR(KV2, t) = UNI(upDisplay).zw;
  VAR(KF, k) = mycoUpExposure();
  VAR(KV3, b) = mycoUpPrepareRgb(KTEX(upSharpenInput, uv + KV2(0.0, -t.y)).xyz, k);
  VAR(KV3, d) = mycoUpPrepareRgb(KTEX(upSharpenInput, uv + KV2(-t.x, 0.0)).xyz, k);
  VAR(KV3, e) = mycoUpPrepareRgb(KTEX(upSharpenInput, uv).xyz, k);
  VAR(KV3, f) = mycoUpPrepareRgb(KTEX(upSharpenInput, uv + KV2(t.x, 0.0)).xyz, k);
  VAR(KV3, h) = mycoUpPrepareRgb(KTEX(upSharpenInput, uv + KV2(0.0, t.y)).xyz, k);
  return KV4(mycoUpRcas(b, d, e, f, h, UNI(upSharpen).x) / k, 1.0);
}
`,
);

const COMMON_UNIFORMS = ["upRender", "upDisplay", "upExposure"];

/** Prepare, at internal resolution. */
export const UPSCALER_PREPARE: UpscalerShader = {
  name: "mycoUpscalePrepare",
  source: PREPARE,
  uniforms: [...COMMON_UNIFORMS, ...VIEWPORT_SCALE_UNIFORMS, "upDepthInfo"],
  samplers: ["upColor", "upDepth", "upVelocity", "upReactive", "upPrevDepth", "upPrevVelocity", "upExposureSampler"],
  targets: ["dilatedDepth R16F", "dilatedVelocity RG16F", "lockLuma R16F", "masks RGBA8 (reactive, disocclusion, accumulation mask)"],
};

/** Accumulate, at output resolution. */
export const UPSCALER_ACCUMULATE: UpscalerShader = {
  name: "mycoUpscaleAccumulate",
  source: ACCUMULATE,
  uniforms: [...COMMON_UNIFORMS, ...VIEWPORT_SCALE_UNIFORMS, "upJitter"],
  samplers: ["upColor", "upDilatedVelocity", "upLockLuma", "upMasks", "upHistory", "upLockStatus", "upLumaHistory", "upExposureSampler"],
  targets: ["history RGBA16F (colour, temporal reactive)", "lockStatus RG16F (lifetime, temporal luma)", "lumaHistory RGBA8"],
};

/**
 * The output-size guides (ADR 0780 §1.6), at output resolution, when the plan has depth of field or motion blur: the
 * encoded velocity of the nearest internal texel, alpha included (what motion blur reads), and the dilated depth there
 * (what depth of field reads).
 */
export const UPSCALER_GUIDES: UpscalerShader = {
  name: "mycoUpscaleGuides",
  source: GUIDES,
  uniforms: ["upRender", ...VIEWPORT_SCALE_UNIFORMS],
  samplers: ["upDilatedDepth", "upBlurVelocity"],
  targets: ["velocityGuide RGBA16F (Babylon's encoded velocity)", "depthGuide R16F (linear view depth)"],
};

/** Sharpen (RCAS), at output resolution. */
export const UPSCALER_SHARPEN: UpscalerShader = {
  name: "mycoUpscaleSharpen",
  source: SHARPEN,
  uniforms: [...COMMON_UNIFORMS, "upSharpen"],
  samplers: ["upSharpenInput", "upExposureSampler"],
  targets: ["output RGBA16F"],
};

/** A fragment shader: the source's text, the MRT outputs declared, and `main` writing them. */
function fragment(dialect: ShaderDialect, source: ShaderSource, outputs: readonly (readonly [string, string | null])[], setup = ""): string {
  const glsl = dialect === "glsl";
  const out = (i: number) => (glsl ? `mycoOut${i}` : `fragmentOutputs.fragData${i}`);
  const lines: string[] = [];
  const guarded = (define: string | null, text: string) => (define ? [`#ifdef ${define}`, text, "#endif"] : [text]);
  lines.push(glsl ? "varying vec2 vUV;" : "varying vUV: vec2f;");
  if (glsl && outputs.length > 1) outputs.forEach(([, define], i) => lines.push(...guarded(define, `layout(location = ${i}) out vec4 ${out(i)};`)));
  lines.push(source.text(dialect));
  lines.push(glsl ? "void main(void) {" : "@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {");
  lines.push(glsl ? "  vec2 uv = vUV;" : "  let uv = input.vUV;");
  if (setup) lines.push(`  ${setup.replace(/^KV4 /, glsl ? "vec4 " : "let ")};`);
  outputs.forEach(([expr, define], i) => {
    const vec4 = expr.replace(/\bKV4\(/g, glsl ? "vec4(" : "vec4f(");
    const target = outputs.length > 1 ? out(i) : glsl ? "gl_FragColor" : "fragmentOutputs.color";
    lines.push(...guarded(define, `  ${target} = ${vec4};`));
  });
  lines.push("}");
  return lines.join("\n");
}

const PREPARE_OUT = [
  ["KV4(nearest.x, 0.0, 0.0, 1.0)", null],
  ["KV4(nearest.yz, 0.0, 1.0)", null],
  ["KV4(mycoUpLockLuma(uv), 0.0, 0.0, 1.0)", null],
  ["mycoUpMasks(uv, nearest)", null],
] as const;
const ACCUMULATE_OUT = [
  ["mycoUpAccumulate(uv)", null],
  ["mycoUpOutLock", null],
  ["mycoUpOutLuma", null],
] as const;
const GUIDES_OUT = [
  ["mycoUpGuides(uv)", null],
  ["KV4(mycoUpOutDepth, 0.0, 0.0, 1.0)", null],
] as const;

for (const dialect of ["glsl", "wgsl"] as const) {
  const store = dialect === "glsl" ? ShaderStore.ShadersStore : ShaderStore.ShadersStoreWGSL;
  store[`${UPSCALER_PREPARE.name}PixelShader`] = fragment(dialect, PREPARE, PREPARE_OUT, "KV4 nearest = mycoUpNearest(uv)");
  store[`${UPSCALER_ACCUMULATE.name}PixelShader`] = fragment(dialect, ACCUMULATE, ACCUMULATE_OUT);
  store[`${UPSCALER_GUIDES.name}PixelShader`] = fragment(dialect, GUIDES, GUIDES_OUT);
  store[`${UPSCALER_SHARPEN.name}PixelShader`] = fragment(dialect, SHARPEN, [["mycoUpSharpen(uv)", null]]);
}
