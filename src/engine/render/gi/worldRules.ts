/**
 * The rules of GI's world lighting (ADR 0784 §4–§5), in KSL: compiled into the kernels (`worldKernels.ts`) and run as
 * JavaScript by the tests and by the CPU where it must agree with them. Renderer-neutral, no Babylon. Internal: not
 * public API.
 *
 * - **Radiance in one word** (`giPackRadiance`): each channel's log2, 11, 11 and 10 bits over `GI_RADIANCE_STOPS` stops
 *   from `2^GI_RADIANCE_LOW` (64, 64 and 32 steps a stop: at most 1.1 % and 2.2 % apart), so a voxel face and a probe
 *   texel cost 4 bytes, half of `rgba16float`. Below the floor is black.
 * - **A light's falloff** (`giLightFalloff`): Babylon's physical falloff, `1 / d²` (its PBR default), times the
 *   windowing glTF's `KHR_lights_punctual` gives a light with a range, `clamp(1 − (d / range)⁴, 0, 1)²` (Karis,
 *   "Real Shading in Unreal Engine 4", SIGGRAPH 2013 course notes p. 12), so a light's influence ends at its range as
 *   the world light grid assumes. A spot's cone is `smoothstep(cos outer, cos inner, cos θ)`.
 * - **A face's light** (`giFaceRadiance`, ADR 0810): Lambert, albedo × (E / π + the probes' E / π); the sun and local
 *   lights give E, as they do to the materials.
 * - **Sampling lights** (`giReservoirTake`): a weighted reservoir of one over a cell's lights (Chao, "A General
 *   Purpose Unequal Probability Sampling Plan", Biometrika 1982; Efraimidis and Spirakis 2006 for the weighted form),
 *   the same rule 0783's `samplingMath.ts` uses, written here because `render/gi/` may not import
 *   `render/manyLights/` (the guard in `engine/tests/domainImports.test.ts`).
 * - **Points spread over frames** (`giSpread`; Roberts 2018, "The Unreasonable Effectiveness of Quasirandom
 *   Sequences"): where a probe stands in its cell and a ray in its texel, so that a history of ten frames covers both.
 * - **Toroidal addresses** (`giWrap`) and the faces' normals (`giFaceNormal`, ±X, ±Y, ±Z as `layout.ts`' slabs).
 * - **Cookies** (`giCookieVoxelLookup`, ADR 0785 §2.4, T23): a light's cookie at a lit voxel, read where the forward
 *   path reads it (`lights/cookieRows.ts`' `mycoCookieLookup`) at the mip whose texel matches the voxel's footprint on the
 *   cookie (one voxel along the cookie's right and up axes), so a voxel takes the cookie's mean over what it covers:
 *   "the cookie at the voxel, coarse mip" (§2.4's table).
 * - **Continuing into the probes** (`giProbeSeesPoint`, `giSphereExit`; ADR 0784 §5–§6, Wright 2021 s. 70–82): a probe
 *   whose rays toward a point stopped short of it (by more than a fifth of the spacing) is behind a surface from it, and
 *   a probe's texel is read where the ray meets the sphere of the probe's hit distance (sphere parallax).
 * - **World probes for a surface** (`giProbeFrontWeight`, `giProbeReachesSurface`, `giProbeSurfaceWeight`; the kernel
 *   sums them over eight probes in `giProbeIrradiance`): a probe behind the surface, or in another room, holds light the
 *   surface never gets. Both tests are DDGI's (Majercik et al., "Dynamic Diffuse Global Illumination with Ray-Traced
 *   Irradiance Fields", JCGT 2019: the wrapped back-face weight and the visibility weight); the visibility is a test of
 *   the 64 stored distances, read bilinearly, against the surface's plane, not DDGI's mean and variance.
 * - **Feedback** (`giStampRecent`, `giUnreadTurn`, ADR 0804): a voxel or probe read within a window is in use and updates
 *   at its full rate; one no one read relights on a fraction of its turns, spread over its blocks.
 */
import { COOKIE_LOOKUP } from "../lights/cookieRows";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** The radiance word's floor, as a power of two, and the stops it spans. */
export const GI_RADIANCE_LOW = -16;
export const GI_RADIANCE_STOPS = 32;

export const GI_WORLD_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_RADIANCE_LOW) = ${GI_RADIANCE_LOW.toFixed(1)};
CONST(KF, GI_RADIANCE_STOPS) = ${GI_RADIANCE_STOPS.toFixed(1)};

// One channel's code over bits' range (max code m): 0 is black, 1..m the stops above the floor.
FN(KU, giRadianceCode, KF c, KF m) {
  if (c <= exp2(GI_RADIANCE_LOW)) {
    return 0u;
  }
  VAR(KF, code) = floor((log2(c) - GI_RADIANCE_LOW) / GI_RADIANCE_STOPS * (m - 1.0) + 1.5);
  return KU(clamp(code, 1.0, m));
}

FN(KF, giRadianceValue, KU code, KF m) {
  if (code == 0u) {
    return 0.0;
  }
  return exp2((KF(code) - 1.0) / (m - 1.0) * GI_RADIANCE_STOPS + GI_RADIANCE_LOW);
}

// RGB radiance (non-negative) as one word: red in bits 0-10, green 11-21, blue 22-31.
FN(KU, giPackRadiance, KV3 c) {
  VAR(KU, r) = giRadianceCode(c.x, 2047.0);
  VAR(KU, g) = giRadianceCode(c.y, 2047.0);
  VAR(KU, b) = giRadianceCode(c.z, 1023.0);
  return r | (g << 11u) | (b << 22u);
}

FN(KV3, giUnpackRadiance, KU w) {
  return KV3(giRadianceValue(w & 2047u, 2047.0), giRadianceValue((w >> 11u) & 2047u, 2047.0), giRadianceValue(w >> 22u, 1023.0));
}

// A punctual light's falloff at distance d: 1 / d² (at least 1 cm away), windowed to 0 at range (no window: range <= 0).
FN(KF, giLightFalloff, KF d, KF range) {
  VAR(KF, inverseSquare) = 1.0 / max(d * d, 0.0001);
  if (range <= 0.0) {
    return inverseSquare;
  }
  VAR(KF, x) = d / range;
  VAR(KF, w) = clamp(1.0 - x * x * x * x, 0.0, 1.0);
  return inverseSquare * w * w;
}

// The light leaving a Lambert face (ADR 0810): albedo × (direct / π + bounced), direct the lights' irradiance E (the
// sun's lux × cos, a local light's falloff × cos), bounced the probes' irradiance over π (the E / π they hold, as
// Babylon's environment irradiance). The materials' own lights take the same 1 / π (Babylon's computeDiffuseLighting).
FN(KV3, giFaceRadiance, KV3 albedo, KV3 direct, KV3 bounced) {
  return albedo * (direct * 0.3183098861837907 + bounced);
}

// A spot's cone at the cosine of the angle off its axis.
FN(KF, giSpotCone, KF cosAngle, KF cosOuter, KF cosInner) {
  return smoothstep(cosOuter, max(cosInner, cosOuter + 0.0001), cosAngle);
}

// Whether a world probe sees a point dist metres away, its rays toward it having gone reach metres: they must reach it,
// less a fifth of the probe spacing (a texel spans 64 directions, and the distances are blended over frames).
FN(KB, giProbeSeesPoint, KF reach, KF dist, KF spacing) {
  return reach >= dist - spacing * 0.2;
}

// How much a world probe height metres in front of a surface's plane (negative: behind it) lights that surface: none from
// behind, whole from half the probe spacing on. A probe beside the plane sees the surface edge on, or is past the end of
// it, behind the wall it meets.
FN(KF, giProbeFrontWeight, KF height, KF spacing) {
  return clamp(height / (0.5 * spacing), 0.0, 1.0);
}

// Whether a world probe's ray toward a surface got to it: the ray went reach metres in a direction near the surface's
// point, which is dist metres away, and stopped above metres in front of the surface's plane; the probe itself is height
// metres in front of it. 1: it stopped on the plane (the ray is of a texel, not of the point, so it meets the plane
// elsewhere), or no shorter than the point less a tenth of the spacing. 0: neither, something stands between. A ray stops
// half a field voxel off what it hits, a sixteenth of the spacing (a probe every 8 field voxels); a probe low over the
// plane is held to a share of its height instead, or the wall beside it would pass for the plane.
FN(KF, giProbeReachesSurface, KF reach, KF dist, KF above, KF height, KF spacing) {
  VAR(KF, byDistance) = clamp((reach - (dist - spacing * 0.2)) / (spacing * 0.1), 0.0, 1.0);
  VAR(KF, skin) = max(spacing * 0.0625 * min(height / (0.25 * spacing), 1.0), 1.0e-5);
  VAR(KF, byPlane) = 1.0 - clamp((above - skin) / (skin * 0.6), 0.0, 1.0);
  return max(byDistance, byPlane);
}

// A world probe's weight for a surface, over its trilinear one: how far in front it is, and the share seen of its rays
// toward the surface that got there, squared so a probe mostly blocked counts for little. Never 0: where every probe
// around a surface is behind it or blocked, their plain mean stands, and one good probe outweighs it a thousand times.
FN(KF, giProbeSurfaceWeight, KF front, KF seen) {
  return max(front * seen * seen, 0.001);
}

// Where a ray from o (relative to a sphere's centre) along unit dir leaves the sphere of radius r: the distance along
// it, or -1 when it doesn't (o outside and the ray passing it, or the sphere behind).
FN(KF, giSphereExit, KV3 o, KV3 dir, KF r) {
  VAR(KF, b) = dot(o, dir);
  VAR(KF, disc) = b * b - (dot(o, o) - r * r);
  if (disc < 0.0) {
    return -1.0;
  }
  VAR(KF, t) = -b + sqrt(disc);
  if (t <= 0.0) {
    return -1.0;
  }
  return t;
}

// Whether the sphere (centre, radius) reaches the box [lo, hi].
FN(KB, giSphereTouchesBox, KV3 centre, KF radius, KV3 lo, KV3 hi) {
  VAR(KV3, gap) = max(max(lo - centre, centre - hi), KV3(0.0));
  return dot(gap, gap) <= radius * radius;
}

// The toroidal slot of whole coordinate v in a ring of n.
FN(KI, giWrap, KI v, KI n) {
  return ((v % n) + n) % n;
}

// Face f's outward normal: +X, -X, +Y, -Y, +Z, -Z.
FN(KV3, giFaceNormal, KU f) {
  VAR(KU, axis) = f / 2u;
  VAR(KF, s) = 1.0 - 2.0 * KF(f % 2u);
  if (axis == 0u) {
    return KV3(s, 0.0, 0.0);
  }
  if (axis == 1u) {
    return KV3(0.0, s, 0.0);
  }
  return KV3(0.0, 0.0, s);
}

// The face of a voxel a ray in direction d sees on axis (0, 1, 2): the one facing back along d.
FN(KU, giFaceFacing, KV3 d, KU axis) {
  VAR(KF, c) = d.x;
  if (axis == 1u) {
    c = d.y;
  }
  if (axis == 2u) {
    c = d.z;
  }
  return axis * 2u + select(0u, 1u, c > 0.0);
}

// A hash of x to [0, 1) (PCG's final permutation, O'Neill 2014).
FN(KF, giHash, KU x) {
  VAR(KU, state) = x * 747796405u + 2891336453u;
  VAR(KU, word) = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return KF((word >> 22u) ^ word) / 4294967296.0;
}

// A point of the unit square for each frame, of a series of its own for each key: a start by chance, then steps (Roberts'
// R2, the plastic number's powers) that cover the square evenly in however many frames follow.
FN(KV2, giSpread, KU key, KU frame) {
  VAR(KF, step) = KF(frame & 1023u);
  VAR(KF, x) = giHash(key * 2u) + step * 0.7548776662;
  VAR(KF, y) = giHash(key * 2u + 1u) + step * 0.5698402910;
  return KV2(x - floor(x), y - floor(y));
}

// A weighted reservoir of one: whether candidate weight w replaces the pick, given the sum so far (w included) and u in [0, 1).
FN(KB, giReservoirTake, KF weightSum, KF w, KF u) {
  return w > 0.0 && u * weightSum < w;
}

// The share of a voxel clipmap's faces relit this frame: face index i is in phase when i mod period is phase.
FN(KB, giInPhase, KU i, KU period, KU phase) {
  return (i % max(period, 1u)) == phase;
}

// Feedback (ADR 0804): a stamp (frame + 1 when last read, 0 never) is recent within window frames.
FN(KB, giStampRecent, KU frame, KU stamp, KU window) {
  return frame + 1u - stamp < window;
}

// An unread voxel relights on every every-th turn of its block (frame / period turns), blocks spread over the turns.
FN(KB, giUnreadTurn, KU frame, KU period, KU block, KU every) {
  return ((frame / max(period, 1u) + block) % max(every, 1u)) == 0u;
}
`);

/**
 * The cookie read at a lit voxel (see the head): `(atlas u, atlas v, level, inside)` for cookie row r0–r4 at `p`, for a
 * voxel `voxel` metres wide. With `COOKIE_LOOKUP`'s projections; the kernel samples the atlas there.
 */
export const GI_COOKIE_RULES: ShaderSource = shaderSource(
  COOKIE_LOOKUP,
  /* KSL */ `
FN(KV4, giCookieVoxelLookup, KV4 r0, KV4 r1, KV4 r2, KV4 r3, KV4 r4, KV3 p, KF voxel) {
  return mycoCookieLookup(r0, r1, r2, r3, r4, p, KV3(r2.x, r2.y, r2.z) * voxel, KV3(r3.x, r3.y, r3.z) * voxel);
}
`,
);
