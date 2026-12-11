/**
 * The hair shader's maths (ADR 0691 §3), renderer-neutral: written once in KSL (`shaderSource`, ADR 0250), so the
 * Babylon plugin (`babylon/hairMaterial.ts`) compiles it into WGSL and GLSL and the tests run the same text as
 * JavaScript against reference numbers.
 *
 * The model is Karis's real-time Marschner ("Physically Based Hair Shading in Unreal", 2016), the one HDRP's
 * physical hair also follows. Angles are measured against the strand tangent `T`: sinθ = T·dir.
 * - **R** (reflection off the cuticle): a Gaussian in the longitudinal half angle, shifted by the primary shift (the
 *   cuticle tilt; R's is negative), as wide as the primary roughness; Fresnel at the half angle; untinted.
 * - **TT** (through the fibre, the backlit glow): half R's width, shifted half R's shift the other way, Fresnel in and
 *   out, absorbed through the fibre by the colour, times `transmission` and `rimTint`.
 * - **TRT** (in, off the back, out): shifted by the secondary shift (the other way from R), as wide as the secondary
 *   roughness, tinted by the colour twice over.
 * - **Backlit** (`mycoHairBacklit`, ADR 0713): how much of TT a light behind the hair keeps, by the surface normal: all of
 *   it while the light grazes or faces the surface, none once it is half behind. Hair grows on a head, so light from
 *   well behind the hair surface has come through the head; the shadow map says so where it resolves the head, but a
 *   coarse one (the Low tier's single 30 m cascade) lost it and the whole cap glowed. Unreal's hair has a `Backlit`
 *   input for the same reason.
 * - **Diffuse:** a wrap term around the cylinder's normal facing the eye, blended a third of the way to Kajiya's
 *   `1 − |T·L|`.
 *
 * Units are Babylon's PBR material's: a light's diffuse is the diffuse term × N·L with no 1/π (Lambert is N·L), so
 * Karis's `(1/π)·…` diffuse loses the 1/π; the specular lobes are Karis's as they are (normalised Gaussians and
 * azimuthal terms), with no N·L: a fibre has none. The diffuse is multiplied by the albedo where Babylon sums it.
 *
 * Image-based light samples the environment along a reflection off the cylinder's normal tilted by each lobe's shift
 * (`mycoHairLobeNormal`), at the lobe's roughness, weighted by the lobe's Fresnel and tint with its azimuthal term
 * integrated around the strand (`mycoHairIblR`, `mycoHairIblTRT`).
 *
 * Coverage: Wyman and McGuire's hashed alpha test ("Hashed Alpha Testing", 2017), its isotropic form, with a per-frame
 * salt so TAA averages the noise into soft edges (`mycoHairHashedThreshold`). The screen derivative it needs is the
 * caller's (KSL has none).
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** Hair's index of refraction (keratin), as Marschner and Karis take it. */
export const HAIR_IOR = 1.55;

/** Hair's reflectance at normal incidence, ((1 − n) / (1 + n))². */
export const HAIR_F0 = ((1 - HAIR_IOR) / (1 + HAIR_IOR)) ** 2;

/**
 * Karis's TRT azimuthal term `exp(17 cos φ − 16.78)` integrated over φ in [−π, π]: what the image-based TRT lobe
 * weighs (R's, `0.25 cos(φ / 2)`, integrates to 1).
 */
export const HAIR_TRT_AZIMUTHAL = 0.7633;

/** The hair lobes in KSL: `mycoHairSpecular`, `mycoHairBacklit`, `mycoHairDiffuse`, the image-based light's helpers and the hashed alpha threshold. */
export const HAIR_SHADING: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, MYCO_HAIR_F0) = ${HAIR_F0.toFixed(7)};
CONST(KF, MYCO_HAIR_INV_IOR) = ${(1 / HAIR_IOR).toFixed(7)};
CONST(KF, MYCO_HAIR_SQRT_2PI) = 2.5066283;
CONST(KF, MYCO_HAIR_TRT_AZIMUTHAL) = ${HAIR_TRT_AZIMUTHAL};

FN(KF, mycoHairGauss, KF b, KF x) {
  VAR(KF, w) = max(b, 0.0001);
  return exp(-0.5 * x * x / (w * w)) / (MYCO_HAIR_SQRT_2PI * w);
}

FN(KF, mycoHairFresnel, KF cosTheta) {
  VAR(KF, m) = 1.0 - clamp(cosTheta, 0.0, 1.0);
  VAR(KF, m2) = m * m;
  return MYCO_HAIR_F0 + (1.0 - MYCO_HAIR_F0) * m2 * m2 * m;
}

FN(KF, mycoHairBeta, KF roughness) {
  VAR(KF, r) = clamp(roughness, 0.0039, 1.0);
  return r * r;
}

FN(KV3, mycoHairSpecular, KV3 T, KV3 V, KV3 L, KV3 albedo, KV2 shifts, KV2 roughness, KF transmission, KV3 rimTint) {
  VAR(KF, sinL) = clamp(dot(T, L), -1.0, 1.0);
  VAR(KF, sinV) = clamp(dot(T, V), -1.0, 1.0);
  VAR(KF, cosThetaD) = max(cos(0.5 * abs(asin(sinV) - asin(sinL))), 0.01);
  VAR(KV3, lp) = L - T * sinL;
  VAR(KV3, vp) = V - T * sinV;
  VAR(KF, cosPhi) = dot(lp, vp) * inversesqrt(dot(lp, lp) * dot(vp, vp) + 0.0001);
  VAR(KF, cosHalfPhi) = sqrt(clamp(0.5 + 0.5 * cosPhi, 0.0, 1.0));
  VAR(KF, bR) = mycoHairBeta(roughness.x);
  VAR(KF, bTRT) = mycoHairBeta(roughness.y);
  VAR(KV3, tint) = max(albedo, KV3(0.0001));

  VAR(KF, sa) = sin(shifts.x);
  VAR(KF, ca) = cos(shifts.x);
  VAR(KF, shiftR) = 2.0 * sa * (ca * cosHalfPhi * sqrt(max(1.0 - sinV * sinV, 0.0)) + sa * sinV);
  VAR(KF, mR) = mycoHairGauss(bR * 1.4142136 * cosHalfPhi, sinL + sinV - shiftR);
  VAR(KF, fR) = mycoHairFresnel(sqrt(clamp(0.5 + 0.5 * dot(V, L), 0.0, 1.0)));
  VAR(KV3, s) = KV3(mR * 0.25 * cosHalfPhi * fR);

  VAR(KF, mTT) = mycoHairGauss(bR * 0.5, sinL + sinV + shifts.x * 0.5);
  VAR(KF, h) = cosHalfPhi * (1.0 + MYCO_HAIR_INV_IOR * (0.6 - 0.8 * cosPhi));
  VAR(KF, fTT) = mycoHairFresnel(cosThetaD * sqrt(clamp(1.0 - h * h, 0.0, 1.0)));
  VAR(KF, nTT) = exp(-3.65 * cosPhi - 3.98);
  VAR(KV3, tpTT) = pow(tint, KV3(0.5 * sqrt(clamp(1.0 - h * h * MYCO_HAIR_INV_IOR * MYCO_HAIR_INV_IOR, 0.0, 1.0)) / cosThetaD));
  s = s + tpTT * rimTint * (mTT * nTT * (1.0 - fTT) * (1.0 - fTT) * transmission);

  VAR(KF, mTRT) = mycoHairGauss(bTRT, sinL + sinV - shifts.y);
  VAR(KF, fTRT) = mycoHairFresnel(cosThetaD * 0.5);
  VAR(KF, nTRT) = exp(17.0 * cosPhi - 16.78);
  VAR(KV3, tpTRT) = pow(tint, KV3(0.8 / cosThetaD));
  s = s + tpTRT * (mTRT * nTRT * (1.0 - fTRT) * (1.0 - fTRT) * fTRT);
  return s;
}

FN(KF, mycoHairBacklit, KV3 N, KV3 L) {
  return smoothstep(-0.5, 0.0, dot(N, L));
}

FN(KF, mycoHairDiffuse, KV3 T, KV3 V, KV3 L) {
  VAR(KV3, n) = V - T * dot(V, T);
  n = n * inversesqrt(max(dot(n, n), 0.000001));
  VAR(KF, wrapped) = clamp((dot(n, L) + 1.0) * 0.25, 0.0, 1.0);
  VAR(KF, kajiya) = 1.0 - abs(dot(T, L));
  return mix(wrapped, kajiya, 0.33);
}

FN(KV3, mycoHairLobeNormal, KV3 T, KV3 V, KF shift) {
  VAR(KV3, n) = V - T * dot(V, T);
  n = n * inversesqrt(max(dot(n, n), 0.000001));
  return normalize(n * cos(0.5 * shift) + T * sin(0.5 * shift));
}

FN(KF, mycoHairIblR, KV3 T, KV3 V) {
  VAR(KF, sinV) = clamp(dot(T, V), -1.0, 1.0);
  return mycoHairFresnel(sqrt(max(1.0 - sinV * sinV, 0.0)));
}

FN(KV3, mycoHairIblTRT, KV3 T, KV3 V, KV3 albedo) {
  VAR(KF, sinV) = clamp(dot(T, V), -1.0, 1.0);
  VAR(KF, cosThetaD) = max(sqrt(max(1.0 - sinV * sinV, 0.0)), 0.01);
  VAR(KF, f) = mycoHairFresnel(cosThetaD * 0.5);
  return pow(max(albedo, KV3(0.0001)), KV3(0.8 / cosThetaD)) * ((1.0 - f) * (1.0 - f) * f * MYCO_HAIR_TRT_AZIMUTHAL);
}

FN(KF, mycoHairHash2, KV2 v) {
  return fract(10000.0 * sin(17.0 * v.x + 0.1 * v.y) * (0.1 + abs(sin(13.0 * v.y + v.x))));
}

FN(KF, mycoHairHash3, KV3 v) {
  return mycoHairHash2(KV2(mycoHairHash2(KV2(v.x, v.y)), v.z));
}

FN(KF, mycoHairHashedThreshold, KV3 p, KF maxDeriv, KF salt) {
  VAR(KF, lg) = log2(1.0 / max(maxDeriv, 0.00000001));
  VAR(KF, a0) = mycoHairHash3(floor(p * exp2(floor(lg))) + KV3(0.0, 0.0, salt));
  VAR(KF, a1) = mycoHairHash3(floor(p * exp2(ceil(lg))) + KV3(0.0, 0.0, salt));
  VAR(KF, t) = fract(lg);
  VAR(KF, x) = (1.0 - t) * a0 + t * a1;
  VAR(KF, a) = max(min(t, 1.0 - t), 0.0001);
  VAR(KF, r) = 0.0;
  if (x < 1.0 - a) {
    if (x < a) {
      r = x * x / (2.0 * a * (1.0 - a));
    } else {
      r = (x - 0.5 * a) / (1.0 - a);
    }
  } else {
    r = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * a * (1.0 - a));
  }
  return clamp(r, 0.000001, 1.0);
}
`);
