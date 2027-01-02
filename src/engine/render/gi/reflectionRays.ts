/**
 * Traced reflections' ray choice (ADR 0784 §7, T43; Lumen 2022 p. 182–186), in KSL: compiled into the reflection
 * kernel (`reflections.ts`) and run as JavaScript by `reflectionRays.test.ts`. Renderer-neutral, no Babylon. Internal:
 * not public API.
 *
 * - **Which pixels trace** (`giReflectionTraces`, `giQuarterTraces`): at or below `maxRoughnessToTrace`, and not a
 *   planar probe's receiver (ADR 0785 §1.4, T24: the geometry pass's flag, `render/geometryFlags.ts`; the planar view is
 *   that pixel's reflection, so it costs no ray); at `full`
 *   every such pixel, at `quarter` one of each 2 × 2 a frame, in turn (`giQuarterX`, `giQuarterY`).
 * - **The ray**: the GGX lobe's visible normals (Heitz, "Sampling the GGX Distribution of Visible Normals", JCGT 7(4),
 *   2018), so no sample faces away from the eye, in the pixel's tangent frame (Duff et al., "Building an Orthonormal
 *   Basis, Revisited", JCGT 6(1), 2017); its pdf over reflected directions is `D_v(H) / (4 V·H)` (`giLobePdf`), which
 *   the spatial reuse (`reflectionDenoise.ts`) weighs the rays by.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

export const REFLECTION_RAY_RULES: ShaderSource = shaderSource(/* KSL */ `
// Whether a pixel traces a reflection ray at all (not the sky, not a planar probe's receiver, not rougher than
// maxRoughness).
FN(KB, giReflectionTraces, KF roughness, KF maxRoughness, KB sky, KB planar) {
  return !sky && !planar && roughness <= maxRoughness;
}

// At quarter rate: which of a 2 x 2's columns and rows this frame's pixel stands in (each pixel in turn over four frames).
FN(KU, giQuarterX, KU frame) {
  return frame & 1u;
}
FN(KU, giQuarterY, KU frame) {
  return ((frame >> 1u) ^ frame) & 1u;
}

// At quarter rate: whether pixel (x, y) is this frame's pixel of its 2 x 2.
FN(KB, giQuarterTraces, KU x, KU y, KU frame) {
  return (x & 1u) == giQuarterX(frame) && (y & 1u) == giQuarterY(frame);
}

// The GGX alpha a reflection is sampled and weighed with (a mirror's is not 0).
FN(KF, giReflectionAlpha, KF roughness) {
  return max(roughness * roughness, 0.002);
}

// GGX's normal distribution at cos(N, H) = nh for alpha = roughness squared.
FN(KF, giGgxD, KF alpha, KF nh) {
  VAR(KF, a2) = max(alpha * alpha, 1e-8);
  VAR(KF, d) = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265358979 * d * d);
}

// Smith's masking for GGX at cos(N, V) = nv.
FN(KF, giSmithG1, KF alpha, KF nv) {
  VAR(KF, a2) = alpha * alpha;
  return 2.0 * nv / max(nv + sqrt(a2 + (1.0 - a2) * nv * nv), 1e-8);
}

// A visible normal of the GGX lobe (alpha) seen from ve (tangent space, z the normal) for u1, u2 in [0, 1) (Heitz 2018).
FN(KV3, giSampleVndf, KV3 ve, KF alpha, KF u1, KF u2) {
  VAR(KV3, vh) = normalize(KV3(alpha * ve.x, alpha * ve.y, ve.z));
  VAR(KF, lensq) = vh.x * vh.x + vh.y * vh.y;
  VAR(KV3, t1) = KV3(1.0, 0.0, 0.0);
  if (lensq > 0.0) {
    t1 = KV3(-vh.y, vh.x, 0.0) * inversesqrt(lensq);
  }
  VAR(KV3, t2) = cross(vh, t1);
  VAR(KF, r) = sqrt(u1);
  VAR(KF, phi) = 6.28318530717959 * u2;
  VAR(KF, p1) = r * cos(phi);
  VAR(KF, p2) = r * sin(phi);
  VAR(KF, s) = 0.5 * (1.0 + vh.z);
  p2 = (1.0 - s) * sqrt(max(1.0 - p1 * p1, 0.0)) + s * p2;
  VAR(KV3, nh) = t1 * p1 + t2 * p2 + vh * sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2));
  return normalize(KV3(alpha * nh.x, alpha * nh.y, max(nh.z, 0.0)));
}

// The pdf of a reflected direction whose half vector stands at cos(N, H) = nh, sampled by its visible normal from
// cos(N, V) = nv: D_v(h) / (4 v.h), in which the v.h cancels.
FN(KF, giLobePdf, KF alpha, KF nv, KF nh) {
  VAR(KF, v) = max(nv, 1e-6);
  return giSmithG1(alpha, v) * giGgxD(alpha, max(nh, 0.0)) / (4.0 * v);
}

// giLobePdf in two factors, for many directions against one pixel's lobe. What the pixel alone says:
FN(KF, giLobeSide, KF alpha, KF nv) {
  VAR(KF, v) = max(nv, 1e-6);
  return giSmithG1(alpha, v) / (4.0 * v);
}

// and giGgxD of the half vector between two directions whose sum is both, of any length, round unit n; alpha2 is alpha
// squared. By the sine, as a near mirror's 1 - cos^2 is lost to rounding.
FN(KF, giGgxHalf, KV3 n, KV3 both, KF alpha2) {
  VAR(KF, along) = max(dot(n, both), 0.0);
  VAR(KF, square) = dot(both, both);
  VAR(KF, d) = along * along * alpha2;
  if (along > 0.0) {
    VAR(KV3, across) = cross(n, both);
    d += dot(across, across);
  } else {
    d += square;
  }
  d = max(d, 1e-18);
  return alpha2 * (square / d) * (square / d) / 3.14159265358979;
}

// An orthonormal basis around unit n (Duff et al. 2017): columns tangent, bitangent, n.
FN(KM3, giBasis, KV3 n) {
  VAR(KF, sgn) = 1.0;
  if (n.z < 0.0) {
    sgn = -1.0;
  }
  VAR(KF, a) = -1.0 / (sgn + n.z);
  VAR(KF, b) = n.x * n.y * a;
  return KM3(KV3(1.0 + sgn * n.x * n.x * a, sgn * b, -sgn * n.x), KV3(b, sgn + n.y * n.y * a, -n.y), n);
}
`);
