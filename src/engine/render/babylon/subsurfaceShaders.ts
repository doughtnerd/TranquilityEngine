/**
 * The subsurface pass's shader (ADR 0691 §2, ADR 0785 §5.3), written once in KSL (ADR 0250) and registered in Babylon's
 * shader store in WGSL and GLSL, one variant per tier sample count (`SUBSURFACE_SAMPLES`, the ceiling). A full-screen
 * pass over a camera's opaque image, run where the diffuse target marks a subsurface pixel:
 *
 * - **Inputs.** The diffuse target (rgb: the pixel's diffuse light before albedo, or before √albedo for a
 *   `prePostScatter` profile, as the material writes it; a: `SUBSURFACE_ID_BASE` + its profile id + the subsurface
 *   mask's share, below that for every other surface), the geometry pass's linear view depth and albedo, and the profile
 *   table (`render/subsurface.ts`, four vec4s a profile).
 * - **Sample count** (Golubev 2018, HDRP's `SubsurfaceScattering.compute`): the profile's filter radius projected at the
 *   pixel's depth, in pixels: under one pixel the blur is skipped (HDRP's Max Radius rule), else one sample per four
 *   pixels of its disk, at most the tier's count. Distant characters and foliage then cost almost nothing.
 * - **Samples.** Radii stratify the widest channel's CDF for the pixel's count (`(i + ½)/n`), each inverted in closed
 *   form (`mycoSssRadius`); angles step by the golden angle, the disk turned by the frame's rotation and a per-pixel one
 *   (interleaved gradient noise), scaled to the screen by the pixel's depth and the projection.
 * - **Weights.** A sample's weight is the profile at its true distance (its offset and its depth difference) over the
 *   density it was drawn with, per channel, so samples across a depth jump fade out with the profile; normalised by
 *   their sum. A sample on another profile's pixel (or on a surface without one) counts as the centre's own light times
 *   the profile's border colour, with that weight (HDRP's border attenuation colour): it never brightens the centre, and
 *   black drops it (ADR 0691's rule).
 * - **Output.** `(blurred − diffuse) × albedo × mask` (`× √albedo` for `prePostScatter`: the texturing mode at the
 *   composite), added (blend one, one) to the image, which already holds `diffuse × albedo + specular`: subsurface
 *   pixels end with the blurred diffuse and their sharp specular. Elsewhere 0.
 * - **Internal viewport** (ADR 0780 §2.2). The pass draws into this frame's sub-rectangle of the image (dynamic
 *   resolution); its UVs are whole-view UVs, and every texture is read through `mycoViewUv` (`viewportScale.ts`), so
 *   a sample near the sub-rectangle's edge never reads the stale texels beyond it.
 *
 * The functions are plain KSL, so tests run them as JavaScript (`shaderSource(...).js`).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { SUBSURFACE_ID_BASE, SUBSURFACE_MASK_RANGE, SUBSURFACE_MAX_PROFILES, SUBSURFACE_PROFILE_ROW_FLOATS, SUBSURFACE_SAMPLES } from "../subsurface";
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL } from "./viewportScale";

/** vec4s per profile row in `sssProfiles`. */
const ROW = SUBSURFACE_PROFILE_ROW_FLOATS / 4;

/**
 * The pass's uniforms: `sssProj` and `sssFrame` vec4s, the profile table (a vec4 array, `SUBSURFACE_PROFILE_ROW_FLOATS`
 * / 4 a profile), and the internal viewport's (`VIEWPORT_SCALE_UNIFORMS`, vec4s).
 */
export const SUBSURFACE_UNIFORMS = ["sssProj", "sssFrame", "sssProfiles", "mycoViewport", "mycoViewportTexel"] as const;
/** The pass's textures. */
export const SUBSURFACE_SAMPLERS = ["sssDiffuse", "sssDepth", "sssAlbedo"] as const;

/** The per-pixel maths: which profile a diffuse texel holds, its mask, a sample's radius, count and weight, the turn. */
export const SUBSURFACE_COMMON = shaderSource(/* KSL */ `
// The profile id a diffuse texel's alpha holds, or -1 where it isn't a subsurface pixel (Babylon writes 0 or 1 there).
// The mask's share sits in the alpha's fraction, below 1.
FN(KI, mycoSssProfileId, KF a) {
  if (a < ${fl(SUBSURFACE_ID_BASE - 0.5)}) { return -1; }
  return min(max(KI(floor(a - ${fl(SUBSURFACE_ID_BASE - 0.125)})), 0), ${SUBSURFACE_MAX_PROFILES - 1});
}

// The subsurface mask (0-1) a diffuse texel's alpha holds for profile \`id\`: 1 at the whole number.
FN(KF, mycoSssMask, KF a, KI id) {
  return clamp(1.0 - (a - ${fl(SUBSURFACE_ID_BASE)} - KF(id)) * ${fl(1 / SUBSURFACE_MASK_RANGE)}, 0.0, 1.0);
}

// The radius (in shape distances) within which share \`u\` of Burley's profile's energy lands: the CDF
// 1 - e^-x/4 - 3e^(-x/3)/4 inverted in closed form. With y = e^(-x/3) it is y^3 + 3y = 4v (v = 1 - u), whose real root
// is y = A - 1/A, A = cbrt(2v + sqrt(4v^2 + 1)) (Cardano).
FN(KF, mycoSssRadius, KF u) {
  VAR(KF, v) = clamp(1.0 - u, 0.000000001, 1.0);
  VAR(KF, big) = pow(2.0 * v + sqrt(4.0 * v * v + 1.0), ${fl(1 / 3)});
  return -3.0 * log(max(big - 1.0 / big, 0.000000001));
}

// Golubev's adaptive count (ADR 0785 §5.3; HDRP's SubsurfaceScattering.compute, Golubev 2018): 0 under one pixel of
// filter radius (HDRP's Max Radius rule: the blur is skipped), else a sample per four pixels of its disk (HDRP's
// SSS_PIXELS_PER_SAMPLE), at least 1 and at most the tier's \`ceiling\` (\`SUBSURFACE_SAMPLES\`).
FN(KI, mycoSssCount, KF radiusPixels, KI ceiling) {
  if (radiusPixels < 1.0) { return 0; }
  return min(ceiling, max(1, KI(floor(3.14159265 * radiusPixels * radiusPixels * 0.25))));
}

// A sample's weight per channel: Burley's profile (shape distances \`d\`, mm) at its true distance \`r3\` (mm) over the
// density its planar radius \`rp\` (mm) was drawn with (the profile of the widest distance \`dmax\`, per unit area). The
// constant 1/8π of both cancels. On flat skin the widest channel weighs 1 for every sample.
FN(KV3, mycoSssWeight, KF r3, KF rp, KV3 d, KF dmax) {
  VAR(KF, p) = max(rp, 0.000001);
  VAR(KF, r) = max(r3, p);
  VAR(KF, pdf) = (exp(-p / dmax) + exp(-p / (3.0 * dmax))) / (dmax * p);
  VAR(KV3, profile) = (exp(KV3(-r) / d) + exp(KV3(-r) / (d * 3.0))) / (d * r);
  return profile * (1.0 / pdf);
}

// Interleaved gradient noise (Jimenez 2014): a different turn of the disk per pixel.
FN(KF, mycoSssNoise, KV2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, KV2(0.06711056, 0.00583715))));
}
`);

/** One sample count's shader: its name in the store, its KSL and its entry function. */
export interface SubsurfacePassShader {
  readonly name: string;
  readonly source: ShaderSource;
  readonly entry: string;
  /** The tier's count: the most samples a pixel takes (fewer where its filter radius is small). */
  readonly samples: number;
}

function blurPass(samples: number): SubsurfacePassShader {
  const source = shaderSource(
    SUBSURFACE_COMMON,
    VIEWPORT_SCALE_KSL,
    /* KSL */ `
// sssProj: the projection's P00 and P11, orthographic (0/1), metres per millimetre (0.001)
UNIFORM(KV4, sssProj);
// sssFrame: cos and sin of the frame's rotation, the target's width and height drawn this frame (texels)
UNIFORM(KV4, sssFrame);
// sssProfiles: per profile id, ${ROW} vec4s (render/subsurface.ts, packDiffusionProfileRow): the shape distances (mm)
// and the filter radius; the border colour and the texturing mode; the transmission tint and mode; the thickness
// range, the diffuse shading power
UNIFORM(KV4[${SUBSURFACE_MAX_PROFILES * ROW}], sssProfiles);
TEXTURE2D(sssDiffuse);
TEXTURE2D(sssDepth);
TEXTURE2D(sssAlbedo);

FN(KV4, mycoSubsurface, KV2 uv) {
  VAR(KV2, here) = mycoViewUv(uv);
  VAR(KV4, c) = KTEX(sssDiffuse, here);
  VAR(KI, id) = mycoSssProfileId(c.w);
  if (id < 0) { return KV4(0.0); }
  VAR(KV4, shape) = UNI(sssProfiles)[id * ${ROW}];
  VAR(KV4, edge) = UNI(sssProfiles)[id * ${ROW} + 1];
  VAR(KF, z) = abs(KTEX(sssDepth, here).x);
  VAR(KF, widest) = max(shape.x, max(shape.y, shape.z));
  if (z <= 0.0 || widest <= 0.0) { return KV4(0.0); }
  // UV per millimetre at the pixel's depth, and the filter radius in this frame's pixels.
  VAR(KF, w) = mix(z, 1.0, UNI(sssProj).z);
  VAR(KV2, mm) = KV2(UNI(sssProj).x, UNI(sssProj).y) * (0.5 * UNI(sssProj).w / w);
  VAR(KI, count) = mycoSssCount(shape.w * mm.x * UNI(sssFrame).z, ${samples});
  if (count == 0) { return KV4(0.0); }
  VAR(KF, a) = 6.28318531 * mycoSssNoise(floor(uv * UNI(sssFrame).zw));
  VAR(KF, ca) = cos(a);
  VAR(KF, sa) = sin(a);
  VAR(KF, cr) = UNI(sssFrame).x * ca - UNI(sssFrame).y * sa;
  VAR(KF, sr) = UNI(sssFrame).y * ca + UNI(sssFrame).x * sa;
  VAR(KF, inv) = 1.0 / KF(count);
  VAR(KV3, sum) = KV3(0.0);
  VAR(KV3, total) = KV3(0.0);
  for (VAR(KI, i) = 0; i < ${samples}; i++) {
    if (i >= count) { break; }
    VAR(KF, rp) = mycoSssRadius((KF(i) + 0.5) * inv) * widest;
    VAR(KF, ang) = KF(i) * 2.39996323;
    VAR(KF, ox) = rp * cos(ang);
    VAR(KF, oy) = rp * sin(ang);
    VAR(KV2, at) = mycoViewUv(uv + KV2(ox * cr - oy * sr, ox * sr + oy * cr) * mm);
    VAR(KV4, t) = KTEX(sssDiffuse, at);
    VAR(KF, dz) = (abs(KTEX(sssDepth, at).x) - z) / UNI(sssProj).w;
    VAR(KV3, wt) = mycoSssWeight(sqrt(rp * rp + dz * dz), rp, shape.xyz, widest);
    if (mycoSssProfileId(t.w) == id) {
      sum = sum + t.xyz * wt;
      total = total + wt;
    } else {
      sum = sum + c.xyz * edge.xyz * wt;
      total = total + edge.xyz * wt;
    }
  }
  // A channel no sample counted for keeps the centre's light.
  VAR(KV3, counted) = step(KV3(0.000000000000000000000000000001), total);
  VAR(KV3, blurred) = mix(c.xyz, sum / max(total, KV3(0.000000000000000000000000000001)), counted);
  VAR(KV3, albedo) = KTEX(sssAlbedo, here).xyz;
  VAR(KV3, tex) = mix(albedo, sqrt(max(albedo, KV3(0.0))), edge.w);
  return KV4((blurred - c.xyz) * tex * mycoSssMask(c.w, id), 0.0);
}
`,
  );
  return { name: `mycoSubsurface${samples}`, source, entry: "mycoSubsurface", samples };
}

/** The pass's shader for each sample count a tier quality takes, registered in both languages when this module loads. */
export const SUBSURFACE_PASSES: ReadonlyMap<number, SubsurfacePassShader> = new Map(
  [...new Set(Object.values(SUBSURFACE_SAMPLES).filter((n) => n > 0))].map((n) => [n, blurPass(n)]),
);

/** The pass's shader for `samples` per pixel (a count no quality takes gets the next larger one's, or the largest). */
export function subsurfacePass(samples: number): SubsurfacePassShader {
  let best: SubsurfacePassShader | null = null;
  for (const pass of SUBSURFACE_PASSES.values()) {
    if (pass.samples >= samples && (!best || pass.samples < best.samples)) best = pass;
  }
  if (best) return best;
  for (const pass of SUBSURFACE_PASSES.values()) if (!best || pass.samples > best.samples) best = pass;
  return best!;
}

for (const pass of SUBSURFACE_PASSES.values()) {
  ShaderStore.ShadersStore[`${pass.name}PixelShader`] = `varying vec2 vUV;\n${pass.source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${pass.entry}(vUV);\n}\n`;
  ShaderStore.ShadersStoreWGSL[`${pass.name}PixelShader`] = `varying vUV: vec2f;\n${pass.source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${pass.entry}(input.vUV);\n}\n`;
}
