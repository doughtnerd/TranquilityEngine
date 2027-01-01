/**
 * Where a mirror shows a thing (K128, K132), in KSL: the rules by which a reflection's history is found in last frame's
 * picture. What a surface reflects is seen behind it, at its virtual image, and moves over the picture as that does, not
 * as the surface; so a temporal filter that reads a reflection, or a lamp's highlight, where the surface was smears it
 * while the camera moves. Global illumination's traced reflections (`gi/gatherHistory.ts`) and the many lights' highlights
 * (`manyLights/denoise.ts`) both read it here. Pure functions, no bindings. Internal: not public API.
 *
 * - `mirrorCurvature`: how much the surface bulges, from two of its points and their normals.
 * - `mirrorImageDistance`: how far behind the surface the image stands.
 * - `mirrorDepthRatio`: how deep the surface is where the image was, to tell its pixels there from another surface's.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

export const MIRROR_IMAGE: ShaderSource = shaderSource(/* KSL */ `
// How much a surface bulges (1 / metres; a ball's 1 / radius, below 0 a bowl) from one point of it to another.
FN(KF, mirrorCurvature, KV3 normalStep, KV3 positionStep) {
  return dot(normalStep, positionStep) / max(dot(positionStep, positionStep), 1e-12);
}

// How far behind a mirror the image of what lies distance in front of it stands, seen at cosine from the normal: as far
// behind a flat one, nearer behind one that bulges (the mirror equation, in the plane of the ray). A bowl's image, which
// may stand in front of it, is taken for a flat mirror's.
FN(KF, mirrorImageDistance, KF distance, KF curvature, KF cosine) {
  return distance / (1.0 + 2.0 * distance * max(curvature, 0.0) / max(cosine, 0.1));
}

// The depth a surface's plane has at another pixel, over its depth at this one: here and there are its normal times the
// view rays (a metre deep) of the two. 1 where the other ray does not meet the plane.
FN(KF, mirrorDepthRatio, KF here, KF there) {
  if (here * there <= 0.0) {
    return 1.0;
  }
  return clamp(here / there, 0.5, 2.0);
}
`);
