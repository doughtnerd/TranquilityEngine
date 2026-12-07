/**
 * The eye shader's maths (ADR 0691 §4), renderer-neutral: written once in KSL (`shaderSource`, ADR 0250), so the
 * Babylon plugin (`babylon/eyeMaterial.ts`) and eye shader graphs compile it into WGSL and GLSL, and the tests run the
 * same text as JavaScript against reference numbers.
 *
 * **The eye.** One convex eyeball mesh whose UV centre (0.5, 0.5) is the pupil. Inside `irisRadius` (in UV units) of
 * it is the cornea; beyond it the sclera.
 *
 * **Refraction** (`mycoEyeIrisOffset`): the view ray bends at the cornea by Snell's law (`corneaIOR`, air outside) and
 * travels down to the iris plane, which lies `irisDepth` (mm) behind the cornea's apex. The anterior chamber is taken as
 * a paraboloid, so the depth under a point of the cornea at `ρ` iris radii from the pupil is `irisDepth · (1 − ρ²)`
 * (`mycoEyeChamberDepth`): the full depth at the pupil, none at the limbus. The iris plane is taken parallel to the
 * cornea's tangent plane at the pixel, which is exact at the pupil, where the depth is greatest, and costs nothing where
 * the cornea tilts most, at the limbus, where the depth goes to 0. The ray's offset along the tangent plane is turned
 * into a UV offset with the surface's UV gradients (`mycoEyeUvOffset`, the cotangent frame of the screen derivatives
 * of position and UV, which the caller passes: KSL has no derivatives). Positions are metres (the engine's unit), so
 * the depth in mm is scaled by 0.001: an eye modelled at real size (about 24 mm across) refracts as a real one.
 *
 * **The iris** (`mycoEyeIrisUv`): the iris texture covers the iris, its edge the limbus. `pupilScale` widens (> 1) or
 * narrows (< 1) the pupil by remapping the radius `ρ' = ρ / (s + (1 − s) ρ)`: the centre scales by 1/s, the limbus stays.
 * The limbal ring (`mycoEyeLimbal`) is a band `limbalRingWidth` iris radii either side of the limbus, seen through the
 * cornea where the refracted ray lands. The caustic (`mycoEyeCaustic`): the cornea focuses light from one side onto
 * the far side of the iris, so a light's diffuse there is brightened in proportion to how far the pixel lies from the
 * pupil away from the light, and how grazing the light is (its component along the surface).
 *
 * `mycoEyeResolve` runs once per pixel and leaves its results in private globals the lighting code reads.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** The cornea's index of refraction (the human cornea, Gullstrand's eye). */
export const CORNEA_IOR = 1.376;

/** How strongly the caustic brightens a light's diffuse on the far side of the iris, at the limbus under a grazing light. */
export const EYE_CAUSTIC_STRENGTH = 1.5;

/** The width of the iris mask's soft edge at the limbus, in iris radii. */
export const EYE_IRIS_EDGE = 0.04;

/** The eye's maths in KSL: the refraction, the iris mapping, the limbal ring, the caustic, and the per-pixel resolve. */
export const EYE_SHADING: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, MYCO_EYE_CAUSTIC) = ${EYE_CAUSTIC_STRENGTH.toFixed(4)};
CONST(KF, MYCO_EYE_EDGE) = ${EYE_IRIS_EDGE.toFixed(4)};

GLOBAL(KV2, mycoEyeUv);
GLOBAL(KV2, mycoEyeIris);
GLOBAL(KF, mycoEyeMask);
GLOBAL(KF, mycoEyeRing);
GLOBAL(KV3, mycoEyeDir);

FN(KV3, mycoEyeRefract, KV3 I, KV3 N, KF eta) {
  VAR(KF, c) = dot(N, I);
  VAR(KF, k) = 1.0 - eta * eta * (1.0 - c * c);
  if (k < 0.0) {
    return KV3(0.0, 0.0, 0.0);
  }
  return I * eta - N * (eta * c + sqrt(k));
}

FN(KF, mycoEyeChamberDepth, KF rho, KF depth) {
  return depth * max(1.0 - rho * rho, 0.0);
}

FN(KV3, mycoEyeIrisOffset, KV3 V, KV3 N, KF ior, KF h) {
  VAR(KV3, t) = mycoEyeRefract(KV3(0.0, 0.0, 0.0) - V, N, 1.0 / max(ior, 1.0));
  VAR(KF, down) = max(0.0 - dot(t, N), 0.05);
  VAR(KV3, o) = t * (h / down);
  return o - N * dot(o, N);
}

FN(KV2, mycoEyeUvOffset, KV3 off, KV3 N, KV3 dp1, KV3 dp2, KV2 duv1, KV2 duv2) {
  VAR(KV3, p2) = cross(dp2, N);
  VAR(KV3, p1) = cross(N, dp1);
  VAR(KF, det) = dot(dp1, p2);
  if (abs(det) < 1e-30) {
    return KV2(0.0, 0.0);
  }
  VAR(KV3, gu) = (p2 * duv1.x + p1 * duv2.x) / det;
  VAR(KV3, gv) = (p2 * duv1.y + p1 * duv2.y) / det;
  return KV2(dot(off, gu), dot(off, gv));
}

FN(KV3, mycoEyeUvDirection, KV2 d, KV3 dp1, KV3 dp2, KV2 duv1, KV2 duv2) {
  VAR(KF, det) = duv1.x * duv2.y - duv2.x * duv1.y;
  VAR(KV3, w) = (dp1 * (duv2.y * d.x - duv2.x * d.y) + dp2 * (duv1.x * d.y - duv1.y * d.x)) * select(1.0, -1.0, det < 0.0);
  VAR(KF, l) = length(w);
  if (l < 1e-20) {
    return KV3(0.0, 0.0, 0.0);
  }
  return w / l;
}

FN(KV2, mycoEyeIrisUv, KV2 uv, KF irisRadius, KF pupilScale) {
  VAR(KV2, c) = (uv - KV2(0.5, 0.5)) / max(irisRadius, 0.0001);
  VAR(KF, rho) = min(length(c), 1.0);
  VAR(KF, s) = max(pupilScale, 0.01);
  VAR(KV2, p) = c / (s + (1.0 - s) * rho);
  return p * 0.5 + KV2(0.5, 0.5);
}

FN(KF, mycoEyeIrisMask, KF rho) {
  return 1.0 - smoothstep(1.0 - MYCO_EYE_EDGE, 1.0, rho);
}

FN(KF, mycoEyeLimbal, KF rho, KF width) {
  return 1.0 - smoothstep(0.0, max(width, 0.0001), abs(rho - 1.0));
}

FN(KF, mycoEyeCaustic, KV3 dir, KV3 L, KV3 N) {
  VAR(KV3, lt) = L - N * dot(L, N);
  return 1.0 + MYCO_EYE_CAUSTIC * max(0.0 - dot(dir, lt), 0.0);
}

FN(void, mycoEyeResolve, KV2 uv, KV3 N, KV3 V, KV3 dp1, KV3 dp2, KV2 duv1, KV2 duv2, KV4 iris, KF ringWidth) {
  VAR(KF, radius) = max(iris.x, 0.0001);
  VAR(KF, rhoS) = length(uv - KV2(0.5, 0.5)) / radius;
  VAR(KF, h) = mycoEyeChamberDepth(rhoS, iris.y) * 0.001;
  VAR(KV3, off) = mycoEyeIrisOffset(V, N, iris.w, h);
  VAR(KV2, refr) = uv + mycoEyeUvOffset(off, N, dp1, dp2, duv1, duv2);
  VAR(KF, rhoR) = length(refr - KV2(0.5, 0.5)) / radius;
  mycoEyeMask = mycoEyeIrisMask(rhoS);
  mycoEyeUv = mix(uv, refr, mycoEyeMask);
  mycoEyeIris = mycoEyeIrisUv(refr, radius, iris.z);
  mycoEyeRing = mycoEyeLimbal(mix(rhoS, rhoR, mycoEyeMask), ringWidth);
  mycoEyeDir = mycoEyeUvDirection(refr - KV2(0.5, 0.5), dp1, dp2, duv1, duv2) * (min(rhoR, 1.0) * mycoEyeMask);
}
`);
