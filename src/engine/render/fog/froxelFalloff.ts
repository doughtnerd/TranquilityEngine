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
 * How wide a lamp's light is spread in a froxel's width, as a share of it (`slice.z` of both functions here), in the
 * render core and the many lights' volume. A half is the least that has a bound; at three quarters a lamp that lies
 * between two froxels is as bright as one in the middle of one, so that it is steady as the froxels are lit at another
 * place each frame (K134).
 */
export const FROXEL_SPREAD = 0.75;

/**
 * A spot's light as a froxel has it (K134): `w` the mean over its slice of the inverse square and the cone together;
 * `xyz` from the lamp to the place in its beam that the froxel stands for, for what has to be asked at one place (the
 * phase, the range, a cookie, a shadow).
 *
 * Near its lamp a cone is thinner than a froxel. Lit at one place a frame the froxel is then in it or out of it, by
 * chance: the beam was a column of squares that came and went. So the beam is never thinner than a froxel: at the height
 * h under the lamp its radius squared is (h tan)² + w², w the froxel's spread, and it has what the cone has at the same
 * share of its radius, times tan² / ((h tan)² + w²) in the place of 1 / h². Across it that is the light of the true cone
 * at each height, to the last bit, and far from the lamp it is the true cone. Above the lamp it fades out over ±w.
 *
 * The view ray's part in the beam has a closed form (a hyperboloid's two crossings); the mean along it is taken at the
 * three places of Gauss.
 *
 * `offset`, `ray`, `slice`: as in `mycoFroxelFalloff`. `direction`: the spot's way. `cone`: the scale and the bias that
 * take a cosine to the cone's falloff. A cone about as wide as a half space is lit at the place, as a point light is.
 */
export const FROXEL_SPOT = shaderSource(FROXEL_FALLOFF, /* KSL */ `
FN(KF, mycoFroxelBeam, KF height, KF squared, KF tan2, KF width, KV2 cone) {
  VAR(KF, radius2) = height * height * tan2 + width * width;
  VAR(KF, cosine2) = 1.0 / (1.0 + tan2 * max(squared - height * height, 0.0) / radius2);
  VAR(KF, falls) = clamp(sqrt(cosine2) * cone.x + cone.y, 0.0, 1.0);
  return falls * falls * cosine2 * tan2 / radius2 * clamp(0.5 + 0.5 * height / width, 0.0, 1.0);
}

FN(KV4, mycoFroxelSpot, KV3 offset, KV3 ray, KV3 slice, KV3 direction, KV2 cone) {
  VAR(KF, outer) = 0.0;
  if (cone.x > 1e-4) {
    outer = -cone.y / cone.x;
  }
  VAR(KF, down) = -dot(offset, direction);
  VAR(KF, squared) = dot(offset, offset);
  if (outer < 0.02) {
    VAR(KF, wide) = clamp(down / sqrt(max(squared, 1e-12)) * cone.x + cone.y, 0.0, 1.0);
    return KV4(offset * -1.0, wide * wide * mycoFroxelFalloff(offset, ray, slice));
  }
  VAR(KF, whole) = max(slice.x + slice.y, 1e-6);
  VAR(KF, width) = max(slice.z, 1e-4);
  VAR(KF, k) = outer * outer;
  VAR(KF, tan2) = max(1.0 / k - 1.0, 1e-6);
  VAR(KF, turn) = dot(ray, direction);
  VAR(KF, along) = -dot(offset, ray);
  VAR(KF, a) = turn * turn - k;
  if (abs(a) < 1e-6) {
    a = -1e-6;
  }
  VAR(KF, b) = down * turn - k * along;
  VAR(KF, c) = down * down - k * (squared - width * width);
  VAR(KF, d) = b * b - a * c;
  VAR(KF, begins) = -slice.x;
  VAR(KF, ends) = slice.y;
  if (d > 0.0) {
    VAR(KF, q) = -b - select(-1.0, 1.0, b >= 0.0) * sqrt(d);
    if (abs(q) < 1e-12) {
      q = 1e-12;
    }
    VAR(KF, first) = min(q / a, c / q);
    VAR(KF, last) = max(q / a, c / q);
    if (a < 0.0) {
      begins = max(begins, first);
      ends = min(ends, last);
    } else {
      if (turn > 0.0 && down + turn * first <= 0.0) {
        begins = max(begins, last);
      }
      if (turn <= 0.0 && down + turn * last <= 0.0) {
        ends = min(ends, first);
      }
    }
  } else {
    if (a < 0.0) {
      return KV4(0.0, 0.0, 0.0, 0.0);
    }
  }
  if (turn > 1e-6) {
    begins = max(begins, (-width - down) / turn);
  } else {
    if (turn < -1e-6) {
      ends = min(ends, (-width - down) / turn);
    } else {
      if (down < -width) {
        return KV4(0.0, 0.0, 0.0, 0.0);
      }
    }
  }
  if (ends <= begins) {
    return KV4(0.0, 0.0, 0.0, 0.0);
  }
  VAR(KF, mid) = (begins + ends) * 0.5;
  VAR(KF, step) = (ends - begins) * 0.38729833462;
  VAR(KF, near) = mid - step;
  VAR(KF, away) = mid + step;
  VAR(KF, light) = mycoFroxelBeam(down + turn * mid, squared + (2.0 * along + mid) * mid, tan2, width, cone) * 8.0;
  light = light + mycoFroxelBeam(down + turn * near, squared + (2.0 * along + near) * near, tan2, width, cone) * 5.0;
  light = light + mycoFroxelBeam(down + turn * away, squared + (2.0 * along + away) * away, tan2, width, cone) * 5.0;
  VAR(KF, on) = begins + (ends - begins) * slice.x / whole;
  VAR(KF, height) = down + turn * on;
  VAR(KV3, side) = ray * on - offset - direction * height;
  VAR(KF, under) = max(height, width * 0.25);
  VAR(KF, pull) = min(1.0, 0.95 * under * sqrt(tan2) / max(length(side), 1e-6));
  return KV4(direction * under + side * pull, light * (ends - begins) / (18.0 * whole));
}
`);
