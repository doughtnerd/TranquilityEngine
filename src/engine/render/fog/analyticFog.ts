/**
 * Analytic fog as shader source (KSL, ADR 0250): exponential height fog (ADR 0110) and fog volumes (ADR 0672), and the
 * one function every fogged draw calls, which reads volumetric fog's atlas instead with `MYCO_VOLUMETRIC_FOG`
 * (ADR 0675, `froxelLookup.ts`). Renderer-neutral: who compiles it declares the atlas's sampler and binds the uniforms
 * (on Babylon, `babylon/heightFog.ts`).
 */
import { FOG_VOLUME_MAX } from "../fogVolumes";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { FROXEL_LOOKUP } from "./froxelLookup";

/** How many vec4s each fog volume takes in `mycoFogVolumes` (the matrix's three rows, colour and density, falloff). */
export const FOG_VOLUME_VEC4S = 5;

/**
 * Height fog's density and its amount along a segment, compiled in only with the define. The density at a point,
 * `d · e^(−falloff · (y − base))` (the exponent capped at 8, so points far below the base, such as froxels under the
 * sea, don't overflow), is written once: the froxel passes evaluate it per froxel (ADR 0675), and the
 * analytic amount integrates it in closed form from the segment's start.
 */
const AMOUNT = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoHeightFog);
UNIFORM(KV4, mycoHeightFogColor);
UNIFORM(KV4, mycoHeightFogSun);
UNIFORM(KV4, mycoHeightFogSunDir);
#ifdef MYCO_HEIGHT_FOG
// ADR 0726: the fog's colour seen along eye -> p: its ambient-lit colour plus the sun's share through a Henyey-Greenstein
// lobe (mycoHeightFogSun: the share as isotropic, w the anisotropy), so it glows towards the sun.
FN(KV3, mycoHeightFogLit, KV3 p, KV3 eye) {
  VAR(KV3, v) = p - eye;
  VAR(KF, len) = max(length(v), 1e-4);
  VAR(KF, mu) = dot(v / len, UNI(mycoHeightFogSunDir).xyz);
  VAR(KF, g) = UNI(mycoHeightFogSun).w;
  VAR(KF, g2) = g * g;
  VAR(KF, lobe) = (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5);
  return UNI(mycoHeightFogColor).xyz + UNI(mycoHeightFogSun).xyz * lobe;
}
FN(KF, mycoHeightFogDensity, KV3 p) {
  return max(0.0, UNI(mycoHeightFog).x) * exp(-max(1e-4, UNI(mycoHeightFog).z) * max(0.0, p.y - UNI(mycoHeightFog).y));
}
FN(KF, mycoHeightFogAmount, KV3 p, KV3 eye) {
  VAR(KF, f) = max(1e-4, UNI(mycoHeightFog).z);
  VAR(KF, dy) = p.y - eye.y;
  VAR(KF, fd) = f * dy;
  VAR(KF, k) = 1.0;
  if (abs(fd) > 1e-4) { k = (1.0 - exp(-fd)) / fd; }
  VAR(KF, integral) = mycoHeightFogDensity(eye) * distance(p, eye) * k;
  return clamp(1.0 - exp(-integral), 0.0, 1.0);
}
#endif
`);

/**
 * Fog volumes (ADR 0672): each is `FOG_VOLUME_VEC4S` vec4s of `mycoFogVolumes`: the world-to-unit-sphere matrix's three
 * rows, (colour, density), (falloff, 0, 0, 0); `mycoFogVolumeInfo.x` is how many there are. A volume's unit-sphere point
 * and its density `density · (1 − falloff · r²)` inside are written once (`mycoFogVolumeUnit`, `mycoFogVolumeDensityAt`,
 * which the froxel passes evaluate per froxel, ADR 0675).
 *
 * `mycoFogVolumesAt` integrates them from `eye` to `p`: their colour (weighted by optical depth) in xyz and their amount
 * `1 − e^(−opticalDepth)` in w. In unit-sphere space the ray is `e + t·d` (t from 0 at the eye to 1 at the pixel), so
 * `r² = |e|² + 2t(e·d) + t²|d|²` and the density integrates over the segment inside the sphere `[t0, t1]` in closed form
 * (a cubic); times the ray's world length, since t measures it.
 */
const VOLUMES = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoFogVolumeInfo);
UNIFORM(KV4[${FOG_VOLUME_MAX * FOG_VOLUME_VEC4S}], mycoFogVolumes);
#ifdef MYCO_FOG_VOLUMES
FN(KV3, mycoFogVolumeUnit, KI b, KV3 p) {
  VAR(KV4, r0) = UNI(mycoFogVolumes)[b];
  VAR(KV4, r1) = UNI(mycoFogVolumes)[b + 1];
  VAR(KV4, r2) = UNI(mycoFogVolumes)[b + 2];
  return KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}
FN(KV4, mycoFogVolumeDensityAt, KV3 p) {
  VAR(KF, sigma) = 0.0;
  VAR(KV3, col) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoFogVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${FOG_VOLUME_VEC4S};
    VAR(KV3, q) = mycoFogVolumeUnit(b, p);
    VAR(KF, r2) = dot(q, q);
    if (r2 < 1.0) {
      VAR(KV4, cd) = UNI(mycoFogVolumes)[b + 3];
      VAR(KF, f) = clamp(UNI(mycoFogVolumes)[b + 4].x, 0.0, 1.0);
      VAR(KF, d) = max(0.0, cd.w) * max(0.0, 1.0 - f * r2);
      sigma = sigma + d;
      col = col + cd.xyz * d;
    }
  }
  return KV4(col.x, col.y, col.z, sigma);
}
FN(KV4, mycoFogVolumesAt, KV3 p, KV3 eye) {
  VAR(KF, len) = distance(p, eye);
  VAR(KF, tau) = 0.0;
  VAR(KV3, col) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoFogVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${FOG_VOLUME_VEC4S};
    VAR(KV3, e) = mycoFogVolumeUnit(b, eye);
    VAR(KV3, d) = mycoFogVolumeUnit(b, p) - e;
    VAR(KF, a) = dot(d, d);
    VAR(KF, hb) = dot(e, d);
    VAR(KF, c0) = dot(e, e);
    VAR(KF, disc) = hb * hb - a * (c0 - 1.0);
    if (a > 1e-12 && disc > 0.0) {
      VAR(KF, sq) = sqrt(disc);
      VAR(KF, t0) = clamp((-hb - sq) / a, 0.0, 1.0);
      VAR(KF, t1) = clamp((-hb + sq) / a, 0.0, 1.0);
      if (t1 > t0) {
        VAR(KV4, cd) = UNI(mycoFogVolumes)[b + 3];
        VAR(KF, f) = clamp(UNI(mycoFogVolumes)[b + 4].x, 0.0, 1.0);
        VAR(KF, s1) = t1 - t0;
        VAR(KF, s2) = t1 * t1 - t0 * t0;
        VAR(KF, s3) = t1 * t1 * t1 - t0 * t0 * t0;
        VAR(KF, integral) = s1 * (1.0 - f * c0) - f * (hb * s2 + a * s3 / 3.0);
        VAR(KF, od) = max(0.0, cd.w) * len * max(0.0, integral);
        tau = tau + od;
        col = col + cd.xyz * od;
      }
    }
  }
  if (tau <= 0.0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  return KV4(col.x / tau, col.y / tau, col.z / tau, 1.0 - exp(-tau));
}
#endif
`);

/**
 * The fog code every fogged draw shares. `mycoAnalyticFog(p, eye)` is the analytic fog along a segment as light added
 * (rgb) and transmittance (a): height fog, then fog volumes nearer the eye, each compiled in only with its define, so a
 * colour `c` behind it shows as `c · a + rgb`. `mycoApplyHeightFog` returns the fogged colour; `mycoHeightFogFactor` how
 * much fog covers the pixel (both kinds), for additive draws that fade towards black.
 *
 * With `MYCO_VOLUMETRIC_FOG` (ADR 0675: transparent surfaces while volumetric fog is on) both read the camera's
 * integrated froxel atlas at the fragment instead (`mycoVolumetricSegment`): within the grid its value, beyond it the far
 * slice's composed with the analytic fog from the grid's end to the fragment. A camera without a grid this frame
 * (`mycoVolInfo.x` 0) falls back to the analytic fog.
 */
const FOG = shaderSource(
  AMOUNT,
  VOLUMES,
  /* KSL */ `
FN(KV4, mycoAnalyticFog, KV3 p, KV3 eye) {
  VAR(KV4, r) = KV4(0.0, 0.0, 0.0, 1.0);
#ifdef MYCO_HEIGHT_FOG
  VAR(KF, h) = mycoHeightFogAmount(p, eye);
  VAR(KV3, hc) = mycoHeightFogLit(p, eye);
  r = KV4(hc.x * h, hc.y * h, hc.z * h, 1.0 - h);
#endif
#ifdef MYCO_FOG_VOLUMES
  VAR(KV4, v) = mycoFogVolumesAt(p, eye);
  VAR(KF, keep) = 1.0 - v.w;
  r = KV4(r.x * keep + v.x * v.w, r.y * keep + v.y * v.w, r.z * keep + v.z * v.w, r.w * keep);
#endif
  return r;
}
#ifdef MYCO_VOLUMETRIC_FOG
`,
  FROXEL_LOOKUP,
  /* KSL */ `
FN(KV4, mycoVolumetricSegment, KV3 p, KV3 eye) {
  VAR(KV3, v) = mycoFroxelToView(p, UNI(mycoVolView)[0], UNI(mycoVolView)[1], UNI(mycoVolView)[2]);
  VAR(KV2, uv) = mycoFroxelUv(v, UNI(mycoVolProj), UNI(mycoVolProj2));
  if (v.z <= UNI(mycoVolInfo).w) { return mycoFroxelIntegrated(uv, v.z); }
  VAR(KV4, g) = mycoFroxelIntegrated(uv, UNI(mycoVolInfo).w);
  VAR(KV4, a) = mycoAnalyticFog(p, mycoFroxelEnd(p, eye, v.z));
  return KV4(g.x + g.w * a.x, g.y + g.w * a.y, g.z + g.w * a.z, g.w * a.w);
}
#endif
FN(KV4, mycoFogSegment, KV3 p, KV3 eye) {
#ifdef MYCO_VOLUMETRIC_FOG
  if (UNI(mycoVolInfo).x > 0.5) { return mycoVolumetricSegment(p, eye); }
#endif
  return mycoAnalyticFog(p, eye);
}
FN(KF, mycoHeightFogFactor, KV3 p, KV3 eye) {
  return 1.0 - mycoFogSegment(p, eye).w;
}
FN(KV3, mycoApplyHeightFog, KV3 c, KV3 p, KV3 eye) {
  VAR(KV4, s) = mycoFogSegment(p, eye);
  return c * s.w + s.xyz;
}
// An emissive draw's light seen through fog (ADR 0785 §6.8): attenuated, with no fog light of its own. c is the light
// after Babylon's distance fog mixed fogColor in at factor f (c = mix(fogColor, own, f); fogColor 0 and f 1 without it).
FN(KV3, mycoFogTransmitOnly, KV3 c, KV3 fogColor, KF f, KV3 p, KV3 eye) {
  VAR(KV3, own) = max(c - fogColor * (1.0 - f), KV3(0.0));
  return own * mycoFogSegment(p, eye).w;
}
`,
);

/** The analytic fog's uniforms, which a froxel pass binds (on Babylon with `bindFogMedia`). */
export const FOG_MEDIA_UNIFORMS: readonly string[] = Object.freeze(["mycoHeightFog", "mycoHeightFogColor", "mycoHeightFogSun", "mycoHeightFogSunDir", "mycoFogVolumeInfo", "mycoFogVolumes"]);

/**
 * @internal The fog code as a shader source (ADR 0250), for the froxel passes (ADR 0675): the density functions
 * (`mycoHeightFogDensity`, `mycoFogVolumeDensityAt`) and `mycoAnalyticFog` (the beyond-range term). Compile it with
 * `MYCO_HEIGHT_FOG` and `MYCO_FOG_VOLUMES` defined and bind `FOG_MEDIA_UNIFORMS`.
 */
export function fogMediaShader(): ShaderSource {
  return FOG;
}

/** The passes compile the analytic fog in always; its values (zero when off) are uniforms. */
export const MEDIA_DEFINES = "#define MYCO_HEIGHT_FOG\n#define MYCO_FOG_VOLUMES\n";
