/**
 * The subsurface pass's shader (ADR 0691 §2), written once in KSL (ADR 0250) and registered in Babylon's shader store
 * in WGSL and GLSL, one variant per sample count (`SUBSURFACE_SAMPLES`). A full-screen pass over a camera's opaque
 * image, run where the diffuse target marks skin:
 *
 * - **Inputs.** The diffuse target (rgb: the skin's diffuse light before albedo, as the skin material writes it; a:
 *   `SUBSURFACE_ID_BASE` + its profile id, below that for every other surface), the geometry pass's linear view depth
 *   and albedo, the profile table and the frame's disk samples (`render/subsurface.ts`).
 * - **Blur.** Each sample's offset (in units of the profile's widest distance) is turned by the frame's rotation and a
 *   per-pixel one (interleaved gradient noise), scaled to the screen by the pixel's depth and the projection, and read
 *   back. Samples that aren't skin are dropped. A sample's weight is the profile at its true distance (its offset and
 *   its depth difference) over the density it was drawn with, per channel, so samples across a depth jump fade out
 *   with the profile; the weights are normalised by their sum.
 * - **Output.** `(blurred − diffuse) × albedo`, added (blend one, one) to the image, which already holds
 *   `diffuse × albedo + specular`: skin pixels end with the blurred diffuse and their sharp specular. Elsewhere 0.
 * - **Internal viewport** (ADR 0780 §2.2). The pass draws into this frame's sub-rectangle of the image (dynamic
 *   resolution); its UVs are whole-view UVs, and every texture is read through `mycoViewUv` (`viewportScale.ts`), so
 *   a sample near the sub-rectangle's edge never reads the stale texels beyond it.
 *
 * The functions are plain KSL, so tests run them as JavaScript (`shaderSource(...).js`).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { SUBSURFACE_ID_BASE, SUBSURFACE_MAX_PROFILES, SUBSURFACE_MAX_SAMPLES, SUBSURFACE_SAMPLES } from "../subsurface";
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { VIEWPORT_SCALE_KSL } from "./viewportScale";

/**
 * The pass's uniforms: `sssProj` and `sssFrame` vec4s, the sample and profile tables vec4 arrays, and the internal
 * viewport's (`VIEWPORT_SCALE_UNIFORMS`, vec4s).
 */
export const SUBSURFACE_UNIFORMS = ["sssProj", "sssFrame", "sssSamples", "sssProfiles", "mycoViewport", "mycoViewportTexel"] as const;
/** The pass's textures. */
export const SUBSURFACE_SAMPLERS = ["sssDiffuse", "sssDepth", "sssAlbedo"] as const;

/** The per-pixel maths: which profile a diffuse texel holds, a sample's weight and the per-pixel turn. */
export const SUBSURFACE_COMMON = shaderSource(/* KSL */ `
// The profile id a diffuse texel's alpha holds, or -1 where it isn't skin (Babylon writes 0 or 1 there).
FN(KI, mycoSssProfileId, KF a) {
  if (a < ${fl(SUBSURFACE_ID_BASE - 0.5)}) { return -1; }
  return min(max(KI(floor(a - ${fl(SUBSURFACE_ID_BASE - 0.5)})), 0), ${SUBSURFACE_MAX_PROFILES - 1});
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
// sssSamples: per sample, its offset x and y and radius in units of the profile's widest distance, -
UNIFORM(KV4[${SUBSURFACE_MAX_SAMPLES}], sssSamples);
// sssProfiles: per profile id, the red, green and blue shape distances and the widest (mm)
UNIFORM(KV4[${SUBSURFACE_MAX_PROFILES}], sssProfiles);
TEXTURE2D(sssDiffuse);
TEXTURE2D(sssDepth);
TEXTURE2D(sssAlbedo);

FN(KV4, mycoSubsurface, KV2 uv) {
  VAR(KV2, here) = mycoViewUv(uv);
  VAR(KV4, c) = KTEX(sssDiffuse, here);
  VAR(KI, id) = mycoSssProfileId(c.w);
  if (id < 0) { return KV4(0.0); }
  VAR(KV4, prof) = UNI(sssProfiles)[id];
  VAR(KF, z) = abs(KTEX(sssDepth, here).x);
  if (z <= 0.0 || prof.w <= 0.0) { return KV4(0.0); }
  // UV per unit of offset: the widest distance in metres, projected at the pixel's depth.
  VAR(KF, w) = mix(z, 1.0, UNI(sssProj).z);
  VAR(KV2, scale) = KV2(UNI(sssProj).x, UNI(sssProj).y) * (0.5 * prof.w * UNI(sssProj).w / w);
  VAR(KF, a) = 6.28318531 * mycoSssNoise(floor(uv * UNI(sssFrame).zw));
  VAR(KF, ca) = cos(a);
  VAR(KF, sa) = sin(a);
  VAR(KF, cr) = UNI(sssFrame).x * ca - UNI(sssFrame).y * sa;
  VAR(KF, sr) = UNI(sssFrame).y * ca + UNI(sssFrame).x * sa;
  VAR(KV3, sum) = KV3(0.0);
  VAR(KV3, total) = KV3(0.0);
  for (VAR(KI, i) = 0; i < ${samples}; i++) {
    VAR(KV4, s) = UNI(sssSamples)[i];
    VAR(KV2, at) = mycoViewUv(uv + KV2(s.x * cr - s.y * sr, s.x * sr + s.y * cr) * scale);
    VAR(KV4, t) = KTEX(sssDiffuse, at);
    if (mycoSssProfileId(t.w) >= 0) {
      VAR(KF, dz) = (abs(KTEX(sssDepth, at).x) - z) / UNI(sssProj).w;
      VAR(KF, rp) = s.z * prof.w;
      VAR(KV3, wt) = mycoSssWeight(sqrt(rp * rp + dz * dz), rp, prof.xyz, prof.w);
      sum = sum + t.xyz * wt;
      total = total + wt;
    }
  }
  if (total.x <= 0.0) { return KV4(0.0); }
  return KV4((sum / total - c.xyz) * KTEX(sssAlbedo, here).xyz, 0.0);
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
