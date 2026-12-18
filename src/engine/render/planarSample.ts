/**
 * How a receiver reads a camera's planar reflection views (ADR 0785 §1.3), renderer-neutral: the per-pixel rule in KSL
 * (`PLANAR_SAMPLE_KSL`, compiled to WGSL and GLSL for the receiver plugin, `babylon/planarReceiver.ts`, and to JavaScript
 * for tests), and the uniform layout the renderer packs (`packPlanarProbe`). No Babylon here.
 *
 * **The views.** A camera's rendered probes sit in one texture, the *atlas*: each probe's mirrored view in a slot of its
 * own (`babylon/planarReflections.ts`), with a mip chain for rough receivers. One sampler, whatever the count, so a PBR
 * shader stays inside WebGL2's sixteen.
 *
 * **Which probe a pixel takes** (§1.3): of the probes in the uniforms, those whose slab holds the pixel (inside the
 * rectangle, at most `influenceDepth` off the plane), whose `maxRoughness` the pixel's roughness doesn't pass, and whose
 * normal its normal faces (dot > 0); among them the nearest plane. Per pixel rather than per draw, so batched and
 * instanced draws (one draw for many renderers, ADR 0108) take the right probe on each instance.
 *
 * **Where it reads** (§1.3): the view was drawn with the camera's view reflected in the plane (`V' = M · V`), so the
 * reflection of what lies along the pixel's reflected ray `r` is where `p + r · t` projects through the view's
 * view-projection (`VP' = M · V · P`). On a flat mirror (the normal is the plane's) that is the pixel's own screen
 * position for any `t`; a bent normal (water's ripples, a normal map) offsets it along the reflected ray, as the ADR
 * asks. `t` is the distance from the eye (at least `PLANAR_RAY_MIN` metres), so the offset keeps its size on screen. A
 * view kept from an earlier frame (`onEnable`, `onDemand`, the alternate frames of `everyFrame`) is read through the
 * view-projection it was drawn with, so what it shows stays on the mirror while the camera moves.
 *
 * **The mip** (§1.3): `planarMip(roughness, PLANAR_MIP_DISTANCE, k, maxMip)`. The ADR's distance is the reflected
 * point's distance from the plane, which needs the view's depth; the views keep none (the oblique projection's depth
 * isn't linear), so the distance is taken as a constant share: the blur's footprint on screen then follows roughness
 * alone, as a contact-hardening-free blur (Babylon's `MirrorTexture` blurs by a constant kernel too).
 *
 * **The Gaussian** (§1.2): the atlas's mips are the GPU's box chain (a pass can't read one level of the texture it
 * renders another level of, on WebGPU without a view per level, on WebGL2 without a feedback loop), so the blur §1.2
 * asks of each level is done where it is read: `mycoPlanarTap(lookup, ±1, ±1)` gives four taps on the level under the
 * one asked for, `PLANAR_GAUSSIAN_TAP` texels of that level off on each axis, which with bilinear filtering is the
 * binomial [1 3 3 1] / 8 kernel over its 4 × 4 texels (Godot's blur pyramid's separable Gaussian, one level at a time):
 * a smooth lobe without the box chain's blocky texels. Between levels 0 and 1 the taps close in to one point, so a
 * mirror reads one sharp texel. Each tap is held inside the probe's slot (`mycoPlanarBounds`, set by the lookup).
 *
 * **Where it has no data** (§1.3): off the view, and within `PLANAR_EDGE_FADE` of its edge, the weight falls to 0 and the
 * receiver keeps its reflection probe or the environment; where the view drew nothing (alpha 0, beyond `far`) the
 * receiver plugin weighs by the texel's alpha too.
 *
 * **Uniforms** (all vec4): `mycoPlanarInfo` (probe count, 1 / atlas width, 1 / atlas height, 0) and `mycoPlanar`,
 * `PLANAR_VEC4S` per probe (see `packPlanarProbe`). `mycoPlanarGain` and `mycoPlanarBounds` (private globals) hold the
 * chosen probe's intensity and its slot's readable rectangle after `mycoPlanarLookup`.
 */
import { fl, shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** Most mirrored views one camera renders (the Ultra tier's `planarReflections`). */
export const PLANAR_MAX_VIEWS = 4;
/**
 * Most probes the receivers read: coplanar probes share one view (Unreal's planar reflection is per plane), each still
 * a record of its own (its rectangle, influence and roughness), so there may be more records than views.
 */
export const PLANAR_MAX_PROBES = 8;
/** vec4s per probe in `mycoPlanar`. */
export const PLANAR_VEC4S = 10;
/** The share of the view (0–1, per side) over which a receiver fades back to its reflection probe at the view's edge. */
export const PLANAR_EDGE_FADE = 0.05;
/** Least distance (metres) along the reflected ray that a bent normal's offset is measured at. */
export const PLANAR_RAY_MIN = 1;
/** The reflected point's distance from the plane, as a share of the eye's, that the mip is chosen for. */
export const PLANAR_MIP_DISTANCE = 0.5;

/**
 * Where the Gaussian read's four taps sit, in texels of the level under the one asked for (see the module): ±0.75 on
 * each axis, which is the binomial [1 3 3 1] / 8 kernel over that level's 4 × 4 texels, done with bilinear taps.
 */
export const PLANAR_GAUSSIAN_TAP = 0.75;

/** The uniforms' names (each a vec4; `mycoPlanar` is `PLANAR_MAX_PROBES * PLANAR_VEC4S` of them). */
export const PLANAR_INFO_UNIFORM = "mycoPlanarInfo";
export const PLANAR_PROBES_UNIFORM = "mycoPlanar";
/** The atlas texture's name. */
export const PLANAR_ATLAS = "mycoPlanarAtlas";

/** One probe's values for `packPlanarProbe` (kept and refilled by the caller: nothing allocated per frame). */
export interface PlanarProbeUniforms {
  /** The mirror's plane in world space, `[a, b, c, d]` (unit normal, positive in front). */
  readonly plane: ArrayLike<number>;
  /** World to the probe's rigid local frame (16 numbers, `Matrix.m` order): x and y along the rectangle, metres. */
  readonly worldToLocal: ArrayLike<number>;
  halfWidth: number;
  halfHeight: number;
  influenceDepth: number;
  intensity: number;
  /** The view-projection the probe's view was drawn with (`M · V · P`, `Matrix.m` order). */
  readonly viewProjection: ArrayLike<number>;
  /** The probe's slot in the atlas, in atlas UV: left, bottom, width, height. */
  readonly slot: ArrayLike<number>;
  maxRoughness: number;
  /** `planarMipK` of the view. */
  mipK: number;
  /** The coarsest mip a receiver reads (0: a pure mirror, `roughReflections` off). */
  maxMip: number;
}

/**
 * Writes probe `k`'s `PLANAR_VEC4S` vec4s into `out` (`mycoPlanar`'s values):
 * 0 the plane; 1–2 the local x and y rows (`dot(row.xyz, p) + row.w`); 3 half width, half height, influence depth,
 * intensity; 4–7 the view-projection's clip rows (`clip_j = dot(row_j.xyz, p) + row_j.w`); 8 the slot; 9 max roughness,
 * mip k, max mip.
 */
export function packPlanarProbe(out: Float32Array, k: number, u: PlanarProbeUniforms): void {
  const o = k * PLANAR_VEC4S * 4;
  const m = u.worldToLocal;
  const vp = u.viewProjection;
  for (let i = 0; i < 4; i++) out[o + i] = u.plane[i];
  // Local x and y: p × M, so x = p·(m0, m4, m8) + m12 and y = p·(m1, m5, m9) + m13.
  for (let r = 0; r < 2; r++) {
    out[o + 4 + r * 4] = m[r];
    out[o + 5 + r * 4] = m[4 + r];
    out[o + 6 + r * 4] = m[8 + r];
    out[o + 7 + r * 4] = m[12 + r];
  }
  out[o + 12] = u.halfWidth;
  out[o + 13] = u.halfHeight;
  out[o + 14] = u.influenceDepth;
  out[o + 15] = u.intensity;
  for (let j = 0; j < 4; j++) {
    out[o + 16 + j * 4] = vp[j];
    out[o + 17 + j * 4] = vp[4 + j];
    out[o + 18 + j * 4] = vp[8 + j];
    out[o + 19 + j * 4] = vp[12 + j];
  }
  for (let i = 0; i < 4; i++) out[o + 32 + i] = u.slot[i];
  out[o + 36] = u.maxRoughness;
  out[o + 37] = u.mipK;
  out[o + 38] = u.maxMip;
  out[o + 39] = 0;
}

/**
 * `mycoPlanarLookup(p, n, eye, roughness)`: the atlas UV (xy), mip (z) and weight (w, 0 where the pixel takes no probe)
 * of world position `p` with unit normal `n`, seen from `eye`; `mycoPlanarGain` is then the chosen probe's intensity.
 */
export const PLANAR_SAMPLE_KSL: ShaderSource = shaderSource(/* KSL */ `
UNIFORM(KV4, ${PLANAR_INFO_UNIFORM});
UNIFORM(KV4[${PLANAR_MAX_PROBES * PLANAR_VEC4S}], ${PLANAR_PROBES_UNIFORM});
GLOBAL(KF, mycoPlanarGain);
GLOBAL(KV4, mycoPlanarBounds);
FN(KV4, mycoPlanarLookup, KV3 p, KV3 n, KV3 eye, KF roughness) {
  mycoPlanarGain = 0.0;
  VAR(KI, count) = KI(UNI(${PLANAR_INFO_UNIFORM}).x + 0.5);
  VAR(KI, best) = -1;
  VAR(KF, nearest) = 1e30;
  for (VAR(KI, i) = 0; i < ${PLANAR_MAX_PROBES}; i++) {
    if (i >= count) { break; }
    VAR(KI, b) = i * ${PLANAR_VEC4S};
    VAR(KV4, pl) = UNI(${PLANAR_PROBES_UNIFORM})[b];
    VAR(KV4, rx) = UNI(${PLANAR_PROBES_UNIFORM})[b + 1];
    VAR(KV4, ry) = UNI(${PLANAR_PROBES_UNIFORM})[b + 2];
    VAR(KV4, ext) = UNI(${PLANAR_PROBES_UNIFORM})[b + 3];
    VAR(KV4, rule) = UNI(${PLANAR_PROBES_UNIFORM})[b + 9];
    VAR(KF, off) = abs(dot(pl.xyz, p) + pl.w);
    VAR(KF, lx) = abs(dot(rx.xyz, p) + rx.w);
    VAR(KF, ly) = abs(dot(ry.xyz, p) + ry.w);
    if (lx <= ext.x && ly <= ext.y && off <= ext.z && roughness <= rule.x && dot(n, pl.xyz) > 0.0 && off < nearest) {
      best = i;
      nearest = off;
    }
  }
  if (best < 0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KI, c) = best * ${PLANAR_VEC4S};
  VAR(KV3, toP) = p - eye;
  VAR(KF, along) = max(length(toP), ${fl(PLANAR_RAY_MIN)});
  VAR(KV3, v) = toP / max(length(toP), 1e-6);
  VAR(KV3, r) = v - n * (2.0 * dot(v, n));
  VAR(KV3, q) = p + r * along;
  VAR(KV4, c0) = UNI(${PLANAR_PROBES_UNIFORM})[c + 4];
  VAR(KV4, c1) = UNI(${PLANAR_PROBES_UNIFORM})[c + 5];
  VAR(KV4, c3) = UNI(${PLANAR_PROBES_UNIFORM})[c + 7];
  VAR(KF, w) = dot(c3.xyz, q) + c3.w;
  if (w <= 1e-6) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KF, u) = (dot(c0.xyz, q) + c0.w) / w * 0.5 + 0.5;
  VAR(KF, t) = (dot(c1.xyz, q) + c1.w) / w * 0.5 + 0.5;
  VAR(KF, edge) = min(min(u, 1.0 - u), min(t, 1.0 - t));
  VAR(KF, weight) = clamp(edge / ${fl(PLANAR_EDGE_FADE)}, 0.0, 1.0);
  if (weight <= 0.0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  VAR(KV4, mip) = UNI(${PLANAR_PROBES_UNIFORM})[c + 9];
  VAR(KF, lod) = clamp(log2(1.0 + roughness * roughness * ${fl(PLANAR_MIP_DISTANCE)} * mip.y), 0.0, mip.z);
  VAR(KV4, slot) = UNI(${PLANAR_PROBES_UNIFORM})[c + 8];
  VAR(KF, texel) = exp2(ceil(lod)) * 0.5;
  VAR(KF, insetU) = UNI(${PLANAR_INFO_UNIFORM}).y * texel;
  VAR(KF, insetV) = UNI(${PLANAR_INFO_UNIFORM}).z * texel;
  VAR(KF, au) = clamp(slot.x + u * slot.z, slot.x + insetU, slot.x + slot.z - insetU);
  VAR(KF, av) = clamp(slot.y + t * slot.w, slot.y + insetV, slot.y + slot.w - insetV);
  mycoPlanarGain = UNI(${PLANAR_PROBES_UNIFORM})[c + 3].w;
  mycoPlanarBounds = KV4(slot.x + insetU, slot.y + insetV, slot.x + slot.z - insetU, slot.y + slot.w - insetV);
  return KV4(au, av, lod, weight);
}

FN(KV3, mycoPlanarTap, KV4 l, KF sx, KF sy) {
  VAR(KF, level) = max(l.z - 1.0, 0.0);
  VAR(KF, spread) = ${fl(PLANAR_GAUSSIAN_TAP)} * exp2(level) * clamp(l.z, 0.0, 1.0);
  VAR(KV2, uv) = KV2(l.x, l.y) + KV2(UNI(${PLANAR_INFO_UNIFORM}).y * sx, UNI(${PLANAR_INFO_UNIFORM}).z * sy) * spread;
  uv = clamp(uv, KV2(mycoPlanarBounds.x, mycoPlanarBounds.y), KV2(mycoPlanarBounds.z, mycoPlanarBounds.w));
  return KV3(uv.x, uv.y, level);
}
`);
