/**
 * Thick transmission's thickness from a shadow map (ADR 0785 §5.3, a diffusion profile's `transmission: "thick"`; ADR
 * 0691's "not built"), renderer-neutral: light reaching a pixel from behind has crossed the object from where the light
 * first met it, which is what the light's shadow map holds at the pixel's place in it. The thickness is the distance
 * from that first surface to the pixel, along the light's ray; the lit material then takes the profile's transmittance
 * at that thickness instead of the thickness map's (Jimenez et al. 2010; Unity HDRP's "thick object" transmission mode
 * reads its shadow maps the same way, docs only).
 *
 * The rules, one per kind of map, in KSL (compiled into skin's per-light statement,
 * `babylon/skinMaterial.ts`, and run as JavaScript by the tests). Each returns the thickness in world units, or a
 * negative number where the map can't say (the pixel outside it, a degenerate ray): the material then keeps the thin
 * thickness map's transmittance.
 * - `mycoThickPerspective`: a spot light's map, or a local light's virtual map (ADR 0782): it holds clip z / w of a
 *   perspective light matrix. `lightClip` and `pixelClip` are the light's position and the pixel's through that matrix,
 *   `span` the world distance between them. Along the ray from the light to the pixel z and w are both affine, so the
 *   first surface is where z / w meets the map's depth: no near or far plane, and the same for reversed or infinite
 *   depth. A first surface beyond the pixel (the pixel itself is the first, within the map's bias) is thickness 0.
 * - `mycoThickOrtho`: a sun cascade or a plain directional map, or a sun level of the virtual maps: depth is affine in
 *   world position, so the thickness is the depth difference times world units per unit of depth along the light
 *   (`unitsPerDepth`, signed: negative for a reversed depth buffer).
 * - `mycoThickDistance`: a point light's cube face, which holds Babylon's distance metric (`SM_USEDISTANCE`:
 *   `(distance + depthValues.x) / depthValues.y`), against the pixel's own distance from the light.
 * - `mycoThickChoose`: the thickness the transmittance takes: the map's where it has one, no thinner than the profile's
 *   thinnest (`minimum`, its thickness range's low end), else -1 (keep the thickness map's).
 *
 * References: Jimenez, Whelan, Sundstedt, Gutierrez, "Real-Time Realistic Skin Translucency", IEEE CG&A 30(4), 2010
 * (thickness from the shadow map's depth at the pixel); Dachsbacher and Stamminger, "Translucent Shadow Maps", EGSR 2003;
 * Unity HDRP documentation, "Diffusion Profile" (Transmission Mode: Thick Object).
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

export const THICK_TRANSMISSION_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoThickPerspective, KV4 lightClip, KV4 pixelClip, KF mapDepth, KF span) {
  VAR(KF, across) = (pixelClip.z - lightClip.z) - mapDepth * (pixelClip.w - lightClip.w);
  if (abs(across) < 0.000001) {
    return -1.0;
  }
  VAR(KF, t) = (mapDepth * lightClip.w - lightClip.z) / across;
  if (t < 0.0) {
    return -1.0;
  }
  return max(1.0 - t, 0.0) * span;
}
FN(KF, mycoThickOrtho, KF pixelDepth, KF mapDepth, KF unitsPerDepth) {
  return max((pixelDepth - mapDepth) * unitsPerDepth, 0.0);
}
FN(KF, mycoThickDistance, KF pixelDistance, KF mapValue, KV2 depthValues) {
  return max(pixelDistance - (mapValue * depthValues.y - depthValues.x), 0.0);
}
FN(KF, mycoThickChoose, KF fromMap, KF minimum) {
  if (fromMap < 0.0) {
    return -1.0;
  }
  return max(fromMap, minimum);
}
`);
