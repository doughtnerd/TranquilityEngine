/**
 * Reflection-probe normalisation (ADR 0784 §7, T47): a reflection cube's specular scaled by the dynamic world probes'
 * irradiance over the cube's own irradiance, both in the reflected direction, so a cube captured with the lights on
 * darkens when they go out. HDRP's reflection probe normalisation with Adaptive Probe Volumes (Unity HDRP
 * documentation, "Adaptive Probe Volumes": reflection probe normalisation) is the reference: a luminance ratio, clamped.
 *
 * One rule, three spellings: `probeNormalisation` (JS, the model the tests check) and the same function in WGSL and
 * GLSL for the PBR materials (`babylon/probeVolumePlugin.ts`), all from the constants here.
 */

/** Rec. 709 luminance weights. */
export const LUMINANCE = [0.2126, 0.7152, 0.0722] as const;
/** Below this cube luminance the cube is black: its reflection is nothing to scale, so the scale is 1. */
export const NORMALISE_DARK = 1e-4;
/** The most a cube is brightened: past it a dark capture would bloom into fireflies (a GPU-tuned constant). */
export const NORMALISE_MAX = 2;

const lum = (c: ArrayLike<number>): number => LUMINANCE[0] * c[0]! + LUMINANCE[1] * c[1]! + LUMINANCE[2] * c[2]!;

/** The scale on a cube's reflection: the world probes' luminance over the cube's, in [0, `NORMALISE_MAX`]; 1 for a black cube. */
export function probeNormalisation(world: ArrayLike<number>, cube: ArrayLike<number>): number {
  const c = lum(cube);
  if (!(c > NORMALISE_DARK)) return 1;
  return Math.min(Math.max(lum(world) / c, 0), NORMALISE_MAX);
}

const f = (x: number): string => (Number.isInteger(x) ? `${x}.0` : String(x));
const weights = `${f(LUMINANCE[0])}, ${f(LUMINANCE[1])}, ${f(LUMINANCE[2])}`;

/** `probeNormalisation` in WGSL: `mycoProbeNormalise(world, cube) -> f32`. */
export const PROBE_NORMALISE_WGSL = /* wgsl */ `
fn mycoProbeNormalise(world: vec3f, cube: vec3f) -> f32 {
  let w = vec3f(${weights});
  let c = dot(cube, w);
  if (!(c > ${f(NORMALISE_DARK)})) { return 1.0; }
  return clamp(dot(world, w) / c, 0.0, ${f(NORMALISE_MAX)});
}
`;

/** `probeNormalisation` in GLSL ES 3.00. */
export const PROBE_NORMALISE_GLSL = /* glsl */ `
float mycoProbeNormalise(vec3 world, vec3 cube) {
  vec3 w = vec3(${weights});
  float c = dot(cube, w);
  if (!(c > ${f(NORMALISE_DARK)})) { return 1.0; }
  return clamp(dot(world, w) / c, 0.0, ${f(NORMALISE_MAX)});
}
`;
