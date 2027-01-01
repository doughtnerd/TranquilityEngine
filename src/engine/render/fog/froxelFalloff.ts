/**
 * A light's inverse square as a froxel has it (ADR 0783 §7, K130), for everything that lights the fog a froxel at a time:
 * the fog's own loop (`froxelMedia.ts`) and the many lights' volume (`manyLights/volume.ts`); the render core's loop has
 * the same in its own text (`native/render/shaders/fog/scatter.wgsl`). KSL: it compiles to WGSL and GLSL and runs as
 * JavaScript (the tests). Internal.
 *
 * A froxel is not a point. It is lit at one place a frame, another each frame, and 1 / d² has no bound: a froxel that
 * holds a lamp is thousands of times as bright in the frame its place lands beside the lamp, which the mean over the
 * frames shows as a soft spot that comes and goes. So the inverse square is a mean over the froxel, not its value at
 * the place:
 *
 * - **A bound**: (d² + 3 w²) / (d² + w²)², w half the froxel's width. It is 1 / d² a few widths off, 3 / w² at the light,
 *   and its integral over all space is that of 1 / d²: the 3 gives back just what the w² beside d² takes.
 * - **Along the view ray**, the exact mean of that over the froxel's slice, which is often many times as long as the
 *   froxel is wide: with q = h² + w² for a way h across the ray, it is 1 / (q + s²) + 2 w² / (q + s²)² at s along it,
 *   and both have a closed integral.
 *
 * So a lamp's halo keeps its light. Unreal's fog instead adds the froxel's size squared to d² (its
 * `r.VolumetricFog.InverseSquaredLightDistanceBiasScale`), which has a bound too and takes about half of the light
 * within a metre or two of a lamp (`froxelFalloff.test.ts` has the numbers).
 *
 * `offset`: from the lit place to the light. `ray`: the view ray's way, a unit long. `slice`: how far along it the
 * froxel's slice began before the place and ends after it, then half the froxel's width; metres.
 */
import { shaderSource } from "../shaderSource/shaderSource";

export const FROXEL_FALLOFF = shaderSource(/* KSL */ `
FN(KF, mycoFroxelFalloff, KV3 offset, KV3 ray, KV3 slice) {
  VAR(KF, along) = dot(offset, ray);
  VAR(KV3, off) = offset - ray * along;
  VAR(KF, width) = max(slice.z * slice.z, 1e-6);
  VAR(KF, q) = dot(off, off) + width;
  VAR(KF, a) = -slice.x - along;
  VAR(KF, b) = slice.y - along;
  VAR(KF, angle) = max(b - a, 1e-4) * sqrt(q);
  VAR(KF, share) = width / q;
  return atan2(angle, q + a * b) / angle * (1.0 + share) + share * (q - a * b) / ((q + a * a) * (q + b * b));
}
`);

/**
 * The part of a froxel's slice that is inside a spot's cone (K134): `x` how far along the ray from the lit place to one
 * in that part, as far into it as the place was into the slice, then how far the part began before it and ends after
 * it. The last two are 0 where the ray misses the cone. The light there, its falloff along this part, times the part's
 * share of the slice, is the slice's.
 *
 * Near its lamp a cone is thinner than a froxel is deep: a place anywhere in the slice was in it one frame in ten, and
 * as bright as ten then. The fog's memory, which holds to what stands about a froxel now, took that for a light that had
 * gone out, and lost it.
 *
 * `offset`, `ray`, `slice`: as in `mycoFroxelFalloff`. `direction`: the spot's way. `outer`: the cosine of half its cone;
 * one about as wide as a half space, or 0 for none, has the whole slice.
 */
export const FROXEL_BEAM = shaderSource(/* KSL */ `
FN(KV3, mycoFroxelBeam, KV3 offset, KV3 ray, KV3 slice, KV3 direction, KF outer) {
  if (outer < 0.02) {
    return KV3(0.0, slice.x, slice.y);
  }
  VAR(KF, k) = outer * outer;
  VAR(KF, turn) = dot(ray, direction);
  VAR(KF, down) = -dot(offset, direction);
  VAR(KF, a) = turn * turn - k;
  if (abs(a) < 1e-6) {
    a = -1e-6;
  }
  VAR(KF, b) = down * turn + k * dot(offset, ray);
  VAR(KF, c) = down * down - k * dot(offset, offset);
  VAR(KF, d) = b * b - a * c;
  if (a < 0.0 && d <= 0.0) {
    return KV3(0.0, 0.0, 0.0);
  }
  VAR(KF, q) = -b - select(-1.0, 1.0, b >= 0.0) * sqrt(max(d, 0.0));
  if (abs(q) < 1e-12) {
    q = 1e-12;
  }
  VAR(KF, first) = min(q / a, c / q);
  VAR(KF, last) = max(q / a, c / q);
  VAR(KF, begins) = -slice.x;
  VAR(KF, ends) = slice.y;
  if (a < 0.0) {
    if (down + turn * (first + last) * 0.5 <= 0.0) {
      return KV3(0.0, 0.0, 0.0);
    }
    begins = max(begins, first);
    ends = min(ends, last);
  } else {
    if (turn > 0.0) {
      begins = max(begins, last);
    } else {
      ends = min(ends, first);
    }
  }
  if (ends <= begins) {
    return KV3(0.0, 0.0, 0.0);
  }
  VAR(KF, on) = begins + (ends - begins) * slice.x / max(slice.x + slice.y, 1e-6);
  return KV3(on, on - begins, ends - on);
}
`);
