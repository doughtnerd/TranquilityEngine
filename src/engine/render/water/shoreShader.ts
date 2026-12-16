/**
 * White water near shores and things in the water (ADR 0663 §2), written once in KSL (ADR 0250): the water's renderer
 * splices it into its vertex and fragment shaders, and tests run its JavaScript build. It reads:
 * - `mycoDepthMap`: the surface's baked depth map (`depthMap.ts`) as a two-channel filtered texture, (depth, shore
 *   distance) per texel, laid out as the map's grid (texel (i, j) at u = (i + 0.5) / resolution, v likewise with j);
 *   without a map, a 1×1 stand-in of deep water far from shore;
 * - `mycoShoreMap`: (uv per local unit = 1 / the map's size, uv per texel = 1 / its resolution, 0, 0); (0, 1, 0, 0)
 *   without a map, so every read lands on the stand-in;
 * - `mycoShoreFoam`: (shore foam width m, contact foam width m (0: off), 1 to fade opacity in the shallows else 0, 0);
 * - `mycoSceneDepth` and `mycoSceneView`: the opaque scene's linear view depth (frame graph, ADR 0109) and (its width,
 *   its height, 1 while it is bound else 0, 0).
 *
 * The foam functions take a 0–1 `noise` (the water's foam grain) that tears them into patches:
 * - `mycoSurfFoam`: on the crest's front face where the wave breaks (`mycoWaveBreaking` > 0);
 * - `mycoSwash`: a band running up the shore as each crest arrives, placed by the open-sea wave phase at the point;
 * - `mycoShoreLineFoam`: along the shore line, out to a width;
 * - `mycoContactFoam`: where the opaque scene behind the water is within a width of it (hulls, poles, anything not in
 *   the map); `mycoWhiteWater` leaves out the bed itself (the scene no nearer than the water is deep there).
 * `mycoShallowFade` is 1 at the shore line falling to 0 a metre deep: the shallow colour blend and the opacity fade.
 * `mycoWhiteWater` puts them together: the foam is the largest of the four (the water adds its crest and wake foam), with
 * the shallow fade. In deep water far from shore (no map) and with nothing behind the water it is (0, 0): the water
 * draws as it did before shores.
 */
import { fl, shaderSource } from "../shaderSource/shaderSource";
import { DEEP_WATER_DEPTH, FAR_FROM_SHORE } from "./depthMap";

/** How far above the bed (m) something behind the water must stand to get contact foam, not the bed itself. */
const BED_MARGIN = 0.15;
/** Depth over which shallow water blends toward `shallowColor` and fades out (m). */
export const SHALLOW_FADE_DEPTH = 1;

/** The texture declarations the plugin's samplers need (part of `SHORE_SHADER`; a material plugin that omits declarations writes these out itself). */
export const SHORE_TEXTURES = shaderSource(/* KSL */ `
TEXTURE2D(mycoDepthMap);
TEXTURE2D(mycoSceneDepth);
`);

export const SHORE_SHADER = shaderSource(SHORE_TEXTURES, /* KSL */ `
UNIFORM(KV4, mycoShoreMap);
UNIFORM(KV4, mycoShoreFoam);
UNIFORM(KV4, mycoSceneView);
FN(KV2, mycoDepthAt, KV2 rest) {
  // (depth, shore distance) at a local rest position: the map's bilinear read, deep water far from shore outside it.
  VAR(KV2, uv) = rest * UNI(mycoShoreMap).x + KV2(0.5);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return KV2(${fl(DEEP_WATER_DEPTH)}, ${fl(FAR_FROM_SHORE)}); }
  VAR(KV4, t) = KTEX(mycoDepthMap, uv);
  return KV2(t.x, t.y);
}
FN(KV4, mycoShoreAt, KV2 rest) {
  // (depth, shore distance, seaward direction): the direction is the shore distance's gradient, normalised (0 without
  // a map), by forward differences one texel each way.
  VAR(KV2, here) = mycoDepthAt(rest);
  VAR(KV4, m) = UNI(mycoShoreMap);
  if (m.x <= 0.0) { return KV4(here, 0.0, 0.0); }
  VAR(KF, h) = m.y / m.x;
  VAR(KV2, g) = KV2(mycoDepthAt(rest + KV2(h, 0.0)).y - here.y, mycoDepthAt(rest + KV2(0.0, h)).y - here.y);
  VAR(KF, len) = length(g);
  if (len <= 1e-6) { return KV4(here, 0.0, 0.0); }
  return KV4(here, g / len);
}
FN(KF, mycoFoamBreakup, KF cover, KF noise) {
  // cover (0–1) of the area foams; the noise tears it into patches (all foam at cover 1, none at 0).
  VAR(KF, c) = clamp(cover, 0.0, 1.0);
  return c * smoothstep(0.95 - c, 1.3 - c, noise);
}
FN(KF, mycoSurfFoam, KF breaking, KF front, KF crest, KF noise) {
  // front: the surface's slope up toward the sea (> 0 on a shore-bound crest's front face); crest: 0 in troughs, 1 on crests.
  if (breaking <= 0.0) { return 0.0; }
  VAR(KF, face) = smoothstep(0.02, 0.2, front) * smoothstep(0.3, 0.7, crest);
  return mycoFoamBreakup(face * clamp(breaking * 3.0, 0.0, 1.0), noise);
}
FN(KF, mycoSwashRunup, KF maxHeight) {
  // How far the swash band runs (m) for waves summing to maxHeight.
  return clamp(maxHeight * 1.5, 0.3, 4.0);
}
FN(KF, mycoSwash, KF shore, KF phase, KF runup, KF noise) {
  // phase: the open-sea waves' height at the point, 0 (trough) to 1 (crest). The band's landward edge rides from two
  // runups out at a trough to half a runup up the shore at a crest; it thickens and brightens as the crest arrives.
  if (runup <= 0.0) { return 0.0; }
  VAR(KF, edge) = runup * (2.0 - 2.5 * phase);
  VAR(KF, behind) = shore - edge;
  VAR(KF, width) = 0.3 + 0.5 * runup * phase;
  VAR(KF, band) = smoothstep(-0.15, 0.05, behind) * (1.0 - smoothstep(width * 0.5, width, behind));
  return mycoFoamBreakup(band * smoothstep(0.15, 0.8, phase), noise);
}
FN(KF, mycoShoreLineFoam, KF shore, KF width, KF noise) {
  if (width <= 0.0) { return 0.0; }
  VAR(KF, near) = 1.0 - smoothstep(width * 0.3, width, max(shore, 0.0));
  return mycoFoamBreakup(near, noise);
}
FN(KF, mycoContactFoam, KF gap, KF width, KF noise) {
  // gap: how far behind the water the opaque scene is along the view ray (m).
  if (width <= 0.0 || gap < -0.05) { return 0.0; }
  VAR(KF, near) = 1.0 - smoothstep(width * 0.35, width, max(gap, 0.0));
  return mycoFoamBreakup(near, noise);
}
FN(KF, mycoSceneGap, KV2 frag, KF viewDepth, KF rayScale) {
  // The distance (m) from the water at pixel frag (viewDepth from the camera's plane) to the opaque scene behind
  // it, along the view ray (rayScale = ray length / view depth, 1 for an orthographic camera); far without depth.
  VAR(KV4, v) = UNI(mycoSceneView);
  if (v.z < 0.5) { return 1e9; }
  VAR(KF, behind) = abs(KTEX(mycoSceneDepth, frag / v.xy).x);
  if (behind <= 0.0) { return 1e9; }
  return (behind - viewDepth) * rayScale;
}
FN(KF, mycoShallowFade, KF depth) {
  return 1.0 - smoothstep(0.0, ${fl(SHALLOW_FADE_DEPTH)}, depth);
}
FN(KV2, mycoWhiteWater, KV4 site, KF breaking, KF front, KF crest, KF phase, KF maxHeight, KF gap, KF noise) {
  // (foam, shallow fade): the largest of surf, swash, shore foam and contact foam, and mycoShallowFade. site: as
  // mycoShoreAt gives it; maxHeight: the waves' summed amplitude; gap: mycoSceneGap; the rest as the functions above.
  VAR(KF, foam) = mycoSurfFoam(breaking, front, crest, noise);
  if (maxHeight > 0.0) { foam = max(foam, mycoSwash(site.y, phase, mycoSwashRunup(maxHeight), noise)); }
  foam = max(foam, mycoShoreLineFoam(site.y, UNI(mycoShoreFoam).x, noise));
  // The bed under shallow water (a swash sheet over the sand) is not something in the water: only what stands well
  // above it, nearer than the water is deep there, gets contact foam.
  foam = max(foam, mycoContactFoam(select(gap, 1e9, gap > site.x - ${fl(BED_MARGIN)}), UNI(mycoShoreFoam).y, noise));
  return KV2(foam, mycoShallowFade(site.x));
}
`);
