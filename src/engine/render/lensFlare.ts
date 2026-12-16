/**
 * Data-driven lens flares (ADR 0785 §4.2, HDRP's Lens Flare (SRP)), the renderer-neutral part: where each element's
 * copies land on the screen, how faded and bright a flare is, and the limits the GPU passes are built to. The asset
 * format is `scene/lensFlare.ts`'s; the occlusion pass (`babylon/lensFlareOcclusion.ts`) and the instanced draw
 * (`babylon/lensFlarePass.ts`) use these. No Babylon here.
 *
 * **Screen space** here is NDC: x and y in −1…1, (0, 0) the screen's centre, +y up. A flare's axis runs from its light's
 * projected position through the centre; an element at `position` p sits at `light × (1 − p)` (p = 1 the centre,
 * p = 2 the light mirrored through it). A directional light's flare sits at infinity along the light (its direction
 * projected with w = 0). Positions are rectilinear: with Panini on, the draw maps them through `paniniForward`.
 */
import type { LensFlareElement, LensFlareElementType } from "../scene/lensFlare";
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** The most flares a camera draws and tests (ADR 0785 §4.2): the occlusion row texture's width. */
export const LENS_FLARE_MAX_PER_CAMERA = 64;

/** Copies an element may draw. */
export const LENS_FLARE_MAX_COUNT = 64;

/** The occlusion samples a `LensFlare` takes by default (HDRP's Sample Count). */
export const LENS_FLARE_DEFAULT_SAMPLES = 16;

/** The occlusion value follows the tested one over about this many seconds, so flares don't pop (ADR 0785 §4.2). */
export const LENS_FLARE_OCCLUSION_SECONDS = 0.1;

/** Floats per copy in `layoutFlareElement`'s output: NDC x, y, size (share of the screen's height), rotation (radians). */
export const LENS_FLARE_COPY_FLOATS = 4;

/** The KSL functions of the flare draw and its procedural shapes (ADR 0785 §4.2). */
export const LENS_FLARE_KSL = Object.freeze({
  /** `KF mycoFlareCircle(KV2 p, KF falloff)`: coverage of a unit circle at `p` (−1…1). */
  circle: "mycoFlareCircle",
  /** `KF mycoFlarePolygon(KV2 p, KF sides, KF roundness, KF falloff)`: a regular polygon's coverage. */
  polygon: "mycoFlarePolygon",
  /** `KF mycoFlareRing(KV2 p, KF falloff)`: a thin ring's coverage. */
  ring: "mycoFlareRing",
  /** `KF mycoFlareOcclusion(KU index)`: the flare's occlusion texel, read in the vertex shader (0 collapses its quads). */
  occlusion: "mycoFlareOcclusion",
} as const);

/** The shape code the draw's fragment shader switches on (`mycoFlareShape`), per element type. */
export const LENS_FLARE_SHAPE_CODE: Readonly<Record<LensFlareElementType, number>> = Object.freeze({ image: 0, circle: 1, polygon: 2, ring: 3 });

/**
 * The procedural shapes (ADR 0785 §4.2), signed-distance coverage in KSL (ADR 0250), so no texture assets are needed.
 * `p` is the point in the element's quad, −1…1 on each axis (aspect and rotation already applied by the quad); the shape's
 * outer edge is at radius 1, softened inward over `falloff` (a share of the radius, the element's `edgeFalloff`).
 * - circle: 1 inside radius 1 − falloff, 0 at 1;
 * - polygon: a regular `sides`-gon with its corners on the unit circle (the SDF of a regular polygon, Inigo Quilez's
 *   "2D distance functions", MIT, in polar form), its edge distance blended toward the circle's by `roundness`;
 * - ring: a band at radius 1 − falloff, falling off over `falloff` on each side (at least 1% of the radius).
 * `mycoFlareShape(p, shape)` picks one by `LENS_FLARE_SHAPE_CODE` (`shape` = code, falloff, sides, roundness); `image` is
 * the texture's, sampled by the draw itself, so it returns 1 for it.
 */
export const LENS_FLARE_SHAPES_SOURCE: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoFlareEdge, KF d, KF falloff) {
  VAR(KF, f) = max(falloff, 0.0001);
  return 1.0 - smoothstep(1.0 - f, 1.0, d);
}

FN(KF, mycoFlareCircle, KV2 p, KF falloff) {
  return mycoFlareEdge(length(p), falloff);
}

FN(KF, mycoFlarePolygon, KV2 p, KF sides, KF roundness, KF falloff) {
  VAR(KF, n) = max(sides, 3.0);
  VAR(KF, sector) = 6.283185307179586 / n;
  VAR(KF, a) = atan2(p.y, p.x);
  VAR(KF, local) = a - sector * floor(a / sector + 0.5);
  VAR(KF, r) = length(p);
  // The distance to the edge along the sector's middle, scaled so the corners sit on radius 1.
  VAR(KF, edge) = r * cos(local) / cos(3.141592653589793 / n);
  VAR(KF, d) = mix(edge, r, clamp(roundness, 0.0, 1.0));
  return mycoFlareEdge(d, falloff);
}

FN(KF, mycoFlareRing, KV2 p, KF falloff) {
  VAR(KF, f) = max(falloff, 0.01);
  VAR(KF, band) = abs(length(p) - (1.0 - f));
  return 1.0 - smoothstep(0.0, f, band);
}

FN(KF, mycoFlareShape, KV2 p, KV4 shape) {
  VAR(KF, code) = floor(shape.x + 0.5);
  if (code == 1.0) { return mycoFlareCircle(p, shape.y); }
  if (code == 2.0) { return mycoFlarePolygon(p, shape.z, shape.w, shape.y); }
  if (code == 3.0) { return mycoFlareRing(p, shape.y); }
  return 1.0;
}
`);

/**
 * Write element `element`'s copies for a flare whose light projects to `lightX`, `lightY` (NDC) into `out` from `offset`,
 * `LENS_FLARE_COPY_FLOATS` each: positions along the axis by `position`, `spread` and `distribution` (`random` from the
 * element's `seed`, so a flare looks the same every frame), sizes by `scale` (× `scaleCurve` for `curve`) and
 * `globalScale`, rotation by `rotation` and, with `autoRotate`, the axis's angle. Returns the copies written (`count`,
 * at most `LENS_FLARE_MAX_COUNT`). Allocates nothing.
 */
export function layoutFlareElement(element: LensFlareElement, lightX: number, lightY: number, globalScale: number, out: Float32Array, offset: number): number {
  const want = element.count;
  let n = want >= 1 ? Math.floor(want) : 0;
  if (n > LENS_FLARE_MAX_COUNT) n = LENS_FLARE_MAX_COUNT;
  const room = Math.floor((out.length - offset) / LENS_FLARE_COPY_FLOATS);
  if (n > room) n = room > 0 ? room : 0;
  const axis = element.autoRotate ? Math.atan2(lightY, lightX) : 0;
  const rotation = (element.rotation * Math.PI) / 180 + axis;
  const distribution = element.distribution;
  const last = n > 1 ? n - 1 : 1;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / last : 0;
    let along = 0;
    let sizeMul = 1;
    if (distribution === "uniform") along = element.spread * t;
    else if (distribution === "random") along = element.spread * hash01(element.seed, i);
    else {
      along = element.spread * (element.positionCurve[0] + (element.positionCurve[1] - element.positionCurve[0]) * t);
      sizeMul = element.scaleCurve[0] + (element.scaleCurve[1] - element.scaleCurve[0]) * t;
    }
    const k = 1 - (element.position + along);
    const o = offset + i * LENS_FLARE_COPY_FLOATS;
    out[o] = lightX * k;
    out[o + 1] = lightY * k;
    out[o + 2] = element.scale * globalScale * sizeMul;
    out[o + 3] = rotation;
  }
  return n;
}

/** A `LensFlare` component's fades, as `lensFlareFade` reads them. */
export interface LensFlareFades {
  /** Metres from the camera where the distance fade starts and where the flare is gone (start ≥ end: no fade). */
  readonly distanceFade: readonly [number, number];
  /** The share of the screen's half-size, at its edge, over which the flare fades out (0: none). */
  readonly screenEdgeFade: number;
}

/**
 * How much of a flare is left by its fades (ADR 0785 §4.2), 0–1: the distance fade (linear from start to end) times the
 * screen-edge fade at the light's NDC position (1 inside, falling to 0 at the screen's edge over `screenEdgeFade`).
 */
export function lensFlareFade(fades: LensFlareFades, distance: number, lightX: number, lightY: number): number {
  let fade = 1;
  const start = fades.distanceFade[0];
  const end = fades.distanceFade[1];
  if (start < end) fade = distance <= start ? 1 : distance >= end ? 0 : (end - distance) / (end - start);
  const edge = fades.screenEdgeFade;
  if (edge > 0) {
    const ax = lightX < 0 ? -lightX : lightX;
    const ay = lightY < 0 ? -lightY : lightY;
    const inside = 1 - (ax > ay ? ax : ay); // 1 at the centre, 0 at the screen's edge, negative off it
    fade *= inside >= edge ? 1 : inside <= 0 ? 0 : inside / edge;
  }
  return fade;
}

/**
 * The scale on a flare's brightness from its light (ADR 0785 §4.2): `min(1, exposedLuminance)`, the light's
 * pre-exposed luminance at its position (ADR 0707), so a dim light doesn't flare and no flare is brighter than authored.
 * Negative or NaN reads 0.
 */
export function lensFlareLightScale(exposedLuminance: number): number {
  return exposedLuminance > 0 ? (exposedLuminance < 1 ? exposedLuminance : 1) : 0;
}

/** A deterministic value in [0, 1) from a seed and an index (integer mixing: the same every frame, no state). */
function hash01(seed: number, index: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}
