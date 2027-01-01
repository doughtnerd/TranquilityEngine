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
