/**
 * The temporal filter (ADR 0784 §6, T38; Wright 2021 s. 98–100): each pixel's gathered diffuse and specular (the
 * traced reflections' for smooth pixels, `reflectionDenoise.ts`) blended with last frame's outputs at the pixel's
 * previous position (the geometry pass's linear velocity). History is rejected off screen, on a cut or resize
 * (`RESET`), and where last frame's surface there was at another depth than this pixel's (its previous view depth,
 * `previousClip`'s w, against the depth kept in the history's alpha): each of the four pixels the position falls between
 * is tested and left out on its own, since a depth interpolated across an edge is neither surface's.
 *
 * The blend is a running mean up to `GI_HISTORY_FRAMES` (reference mode: 256), as Lumen's; a traced
 * reflection's up to `GI_REFLECTION_FRAMES`, in which a frame counts for how well its rays covered the pixel's lobe
 * (`reflectionDenoise.ts`' coverage: the ratio estimator's sum, over frames as over pixels). A frame on which no screen
 * probe stood for the pixel counts for `GI_WORLD_PROBE_SAMPLE`: beside an edge, where the jittered probes miss a surface
 * on some frames, the world probes' coarser light stands in, and the frames that had a probe carry it.
 *
 * **The gather's history is not clamped to its neighbourhood**, and nothing else looks for a light that changed:
 * neighbouring pixels share four probes, so on a frame those are wrong their pixels agree on it, and a clamp makes the
 * error the history (Lumen's "can't use neighborhood clamp" either, Wright, Narkowicz and Kelly 2022 p. 166). A lamp
 * switched on or off is followed evenly, within the frames the mean holds. Lumen's faster mean where the rays hit
 * something fast is not built (ADR 0821).
 *
 * A traced reflection is clamped, to
 * its rays' mean over 13 of the 5 × 5 pixels around (every other one, on the pixel's own surface; each counted by its
 * coverage), as far as the frame's rays cover the pixel's own lobe (`giReflectionReach`): three deviations of those
 * pixels, and what the reflection's own noise explains, kept with the history (`giNoiseStep`). What lies past that
 * shortens the history by how far it lay outside. The form is the many lights' (`manyLights/denoise.ts`, K107; Salvi's
 * variance clipping, GDC 2016, in YCoCg), which this folder may not import, with a reach of its own. A traced
 * reflection's history is read at its virtual image's previous pixel (a point behind the surface along the view ray), §7's
 * "reprojected by the hit's distance": that distance behind a flat mirror, nearer behind one that bulges
 * (`mirrorImage.ts`, by how the surface turns along the way the image moves). Read at the flat mirror's distance, a
 * ball's history came from beside its place, every frame while the camera moved, and its reflection smeared (K128). It is
 * taken from pixels of the same surface alone, and is the surface's own where there are none.
 *
 * Writes this frame's outputs, which are next frame's history (ping-ponged by parity): diffuse with the view depth in
 * alpha, specular with the frames its mean holds, and the state: the frames the diffuse's holds, the reflection's noise,
 * and the frames since the surface came into view. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rules (`GATHER_HISTORY_RULES`): whether a pixel of history is the surface's, the history's weight, the clamp.
 */
import { MIRROR_IMAGE } from "../mirrorImage";
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/**
 * Frames the temporal filter averages at most: of the gather's light, of a traced reflection, and in reference mode.
 * Lumen's gather averages 10 (`r.Lumen.ScreenProbeGather.Temporal.MaxFramesAccumulated`) and leaves the rest to temporal
 * anti-aliasing, without which no tier gathers (`giRules`).
 */
export const GI_HISTORY_FRAMES = 10;
export const GI_REFLECTION_FRAMES = 32;
export const GI_REFERENCE_FRAMES = 256;
/** The depth gap, as a share of the depth, past which history is rejected. */
export const GI_HISTORY_DEPTH_TOLERANCE = 0.05;

/** What a frame whose light came from the world probes, no screen probe standing for the pixel, counts for: a tenth. */
export const GI_WORLD_PROBE_SAMPLE = 0.1;

export const GATHER_HISTORY_RULES: ShaderSource = shaderSource(MIRROR_IMAGE, /* KSL */ `
CONST(KF, GI_HISTORY_DEPTH_TOLERANCE) = ${GI_HISTORY_DEPTH_TOLERANCE};
CONST(KF, GI_WORLD_PROBE_SAMPLE) = ${fl(GI_WORLD_PROBE_SAMPLE)};

// Whether a pixel of history holds this pixel's surface: the depth it keeps (0: the sky) against the depth expected, this
// pixel's in last frame's view.
FN(KB, giHistoryStands, KF expected, KF kept) {
  return kept > 0.0 && abs(expected - kept) <= max(expected, 1e-4) * GI_HISTORY_DEPTH_TOLERANCE;
}

// History's share of the blend: a running mean of frames (at most maxFrames), this frame counting for counts of one.
FN(KF, giHistoryWeight, KF frames, KF maxFrames, KF counts) {
  VAR(KF, n) = clamp(frames, 0.0, max(maxFrames - 1.0, 0.0));
  return n / (n + max(counts, 1e-4));
}

FN(KV3, giToYCoCg, KV3 c) {
  return KV3(c.x * 0.25 + c.y * 0.5 + c.z * 0.25, c.x * 0.5 - c.z * 0.5, c.x * -0.25 + c.y * 0.5 - c.z * 0.25);
}

FN(KV3, giFromYCoCg, KV3 c) {
  return KV3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

// How far (YCoCg) a reflection's history may lie from the mean of the pixels around: three of their deviations, one of
// the reflection's own noise, and a half float's rounding.
FN(KV3, giReflectionReach, KV3 mean, KV3 sigma, KF noise) {
  return sigma * 3.0 + KV3(noise + mean.x * 0.002 + 1e-6);
}

// A history brought within reach of mean (YCoCg), as far as this frame's rays cover the pixel's own lobe (coverage): a
// near mirror's pixel without a ray of its own is not brought to what its neighbours see.
FN(KV3, giReflectionClamp, KV3 history, KV3 mean, KV3 reach, KF coverage) {
  VAR(KV3, clamped) = max(giFromYCoCg(clamp(giToYCoCg(history), mean - reach, mean + reach)), KV3(0.0));
  return mix(history, clamped, coverage);
}

// How far the clamp moved a history, over its reach.
FN(KF, giClampDistance, KV3 history, KV3 clamped, KV3 reach) {
  VAR(KV3, d) = abs(giToYCoCg(history) - giToYCoCg(clamped)) / reach;
  return max(d.x, max(d.y, d.z));
}

// The frames a reflection's mean holds with this one: frames before it and coverage for it, fewer the farther the clamp
// moved the history (a reach or more: this frame alone).
FN(KF, giReflectionFrames, KF frames, KF maxFrames, KF coverage, KF distance) {
  VAR(KF, most) = 1.0 + (maxFrames - 1.0) * (1.0 - clamp(distance, 0.0, 1.0));
  return max(min(frames + coverage, most), max(coverage, 1e-3));
}

// The running deviation of the frames' reflections (their mean over the pixels around, YCoCg) from the history.
FN(KF, giNoiseStep, KF noise, KV3 mean, KV3 history, KF share) {
  VAR(KV3, d) = mean - giToYCoCg(history);
  return sqrt((1.0 - share) * (noise * noise + share * dot(d, d)));
}
`);

export const GATHER_HISTORY_WGSL = /* wgsl */ `
var<workgroup> historyResets: atomic<u32>;
// This frame's reflections a group's 8 x 8 pixels look at, each read once: theirs and two pixels' around them. The light
// (YCoCg) and its coverage (under 0: no reflection there), and the surface's normal and depth.
var<workgroup> nearLight: array<vec4f, 144>;
var<workgroup> nearSurface: array<vec4f, 144>;

// corner: the first of them.
fn giLoadNear(corner: vec2i, k: u32) {
  let q = corner + vec2i(vec2u(k % 12u, k / 12u));
  nearLight[k] = vec4f(0.0, 0.0, 0.0, -1.0);
  if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
    return;
  }
  let r = textureLoad(resolvedTex, q, 0);
  if (r.a <= 0.0) {
    return;
  }
  let n = textureLoad(normalTex, giImageTexel(q), 0).xyz;
  nearLight[k] = vec4f(giToYCoCg(r.rgb), giUnpackHit(r.a).y);
  nearSurface[k] = vec4f(n / max(length(n), 1e-6), textureLoad(depthTex, giImageTexel(q), 0).r);
}

struct GiHistory {
  diffuse: vec3f,
  // The specular, and the frames its mean holds.
  specular: vec4f,
  // The frames the diffuse's mean holds, the reflection's noise, the frames since the surface came into view.
  state: vec3f,
  // Whether any pixel of history there is the surface's.
  stands: bool,
}

// Last frame's outputs where a surface now expected metres deep in that frame's view was, prev (pixels): bilinear over
// the pixels that hold that surface.
fn giHistoryAt(prev: vec2f, expected: f32) -> GiHistory {
  let at = prev - vec2f(0.5);
  let f = at - floor(at);
  var diffuse = vec3f(0.0);
  var specular = vec4f(0.0);
  var state = vec3f(0.0);
  var kept = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let o = vec2u(k & 1u, k >> 1u);
    let q = vec2i(floor(at)) + vec2i(o);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
      continue;
    }
    let texel = textureLoad(historyDiffuseTex, q, 0);
    if (!giHistoryStands(expected, texel.a)) {
      continue;
    }
    let share = select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u);
    diffuse += texel.rgb * share;
    specular += textureLoad(historySpecularTex, q, 0) * share;
    state += textureLoad(historyStateTex, q, 0).xyz * share;
    kept += share;
  }
  // (a share under a hundredth is the rounding of a position that is a pixel's own)
  if (kept < 0.01) {
    return GiHistory(vec3f(0.0), vec4f(0.0), vec3f(0.0), false);
  }
  return GiHistory(diffuse / kept, specular / kept, state / kept, true);
}

// How much the surface at px (world, normal; depth deep) bulges along way (pixels): over the pixels two away on either
// side that are the same surface's, 0 where neither is.
fn giBulge(px: vec2i, depth: f32, world: vec3f, normal: vec3f, way: vec2f) -> f32 {
  let along = vec2i(round(way / max(length(way), 1e-6) * 2.0));
  var points = array<vec3f, 2>(world, world);
  var normals = array<vec3f, 2>(normal, normal);
  for (var k = 0; k < 2; k++) {
    let q = px + along * (k * 2 - 1);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
      continue;
    }
    let d = textureLoad(depthTex, giImageTexel(q), 0).r;
    if (giIsSkyDepth(d) || !giHistoryStands(depth, d)) {
      continue;
    }
    points[k] = giToWorld(giPixelPosition(vec2f(q), d));
    normals[k] = giNormalToWorld(textureLoad(normalTex, giImageTexel(q), 0).xyz);
  }
  return mirrorCurvature(normals[1] - normals[0], points[1] - points[0]);
}

// Last frame's specular at prev (pixels), from the pixels there that hold a surface expected metres deep; else, other.
fn giSpecularAt(prev: vec2f, expected: f32, other: vec3f) -> vec3f {
  let at = prev - vec2f(0.5);
  let f = at - floor(at);
  var sum = vec3f(0.0);
  var kept = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let o = vec2u(k & 1u, k >> 1u);
    let q = vec2i(floor(at)) + vec2i(o);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size)) || !giHistoryStands(expected, textureLoad(historyDiffuseTex, q, 0).a)) {
      continue;
    }
    let share = select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u);
    sum += textureLoad(historySpecularTex, q, 0).rgb * share;
    kept += share;
  }
  return select(other, sum / max(kept, 1e-6), kept >= 0.01);
}

// Last frame's reflection for px (a surface at world, depth deep; then at prev, before metres deep), whose hit lay
// distance metres off: where its image was then, or other.
fn giReflectedBefore(px: vec2i, depth: f32, world: vec3f, prev: vec2f, before: f32, distance: f32, other: vec3f) -> vec3f {
  let ray = normalize(world - view.eye);
  let flat = giPreviousPixel(world + ray * distance);
  if (flat.z <= 0.5) {
    return other;
  }
  let normal = giNormalToWorld(textureLoad(normalTex, giImageTexel(px), 0).xyz);
  let bulge = giBulge(px, depth, world, normal, flat.xy - prev);
  let image = giPreviousPixel(world + ray * mirrorImageDistance(distance, bulge, -dot(ray, normal)));
  if (image.z <= 0.5) {
    return other;
  }
  // The depth the surface's plane has there.
  let viewNormal = textureLoad(normalTex, giImageTexel(px), 0).xyz;
  let here = dot(viewNormal, giPixelPosition(vec2f(px), 1.0));
  let there = dot(viewNormal, giPixelPosition(vec2f(px) + image.xy - prev, 1.0));
  return giSpecularAt(image.xy, before * mirrorDepthRatio(here, there), other);
}

// The reflection at px (a traced pixel, depth deep; the resolve's texel, hit its distance and coverage) blended with its
// history, whose frames count for before and whose noise is noise: the light, the frames its mean holds, the noise.
struct GiReflection {
  light: vec3f,
  frames: f32,
  noise: f32,
}

fn giBlendReflection(px: vec2i, corner: vec2i, depth: f32, current: vec3f, coverage: f32, history: vec3f, before: f32, noise: f32, maxFrames: f32, clamps: bool) -> GiReflection {
  let own = px.x - corner.x + (px.y - corner.y) * 12;
  let normal = nearSurface[own].xyz;
  var first = vec3f(0.0);
  var second = vec3f(0.0);
  var weight = 0.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = (j & 1) - 2; i <= 2; i += 2) {
      let k = own + i + j * 12;
      let c = nearLight[k];
      if (c.a < 0.0 || !giHistoryStands(depth, nearSurface[k].w) || dot(normal, nearSurface[k].xyz) <= 0.9) {
        continue;
      }
      let w = c.a + 1e-4;
      first += c.rgb * w;
      second += c.rgb * c.rgb * w;
      weight += w;
    }
  }
  let mean = first / max(weight, 1e-6);
  let sigma = sqrt(max(second / max(weight, 1e-6) - mean * mean, vec3f(0.0)));
  if (before <= 0.0) {
    return GiReflection(current, max(coverage, 1e-3), length(sigma));
  }
  var kept = history;
  var distance = 0.0;
  if (clamps) {
    let reach = giReflectionReach(mean, sigma, noise);
    kept = giReflectionClamp(history, mean, reach, coverage);
    distance = giClampDistance(history, kept, reach);
  }
  let frames = giReflectionFrames(before, maxFrames, coverage, distance);
  let share = min(coverage / frames, 1.0);
  return GiReflection(mix(kept, current, share), frames, giNoiseStep(noise, mean, kept, share));
}

struct GiKept {
  // The light, and the frames its mean holds.
  diffuse: vec4f,
  specular: vec4f,
  noise: f32,
  // Frames since the surface came into view.
  age: f32,
  // Whether the pixel had a history.
  stands: bool,
}

// This frame's light at px (a surface depth deep) blended with what the pixel kept; corner: of what its group holds.
fn giKeepLight(px: vec2i, depth: f32, corner: vec2i) -> GiKept {
  let diffuse = textureLoad(gatherDiffuseTex, px, 0);
  let specular = textureLoad(gatherSpecularTex, px, 0);
  let reference = (view.flags & GI_VIEW_REFERENCE) != 0u;
  // Where the surface was last frame, and how deep it was then.
  let world = giToWorld(giPixelPosition(vec2f(px), depth));
  let c = view.previousClip * vec4f(world, 1.0);
  // (the velocity's y is up the picture, whichever way its rows run)
  let velocity = textureLoad(velocityTex, giImageTexel(px), 0).xy * vec2f(1.0, sign(view.projectY));
  let prev = vec2f(px) + vec2f(0.5) + velocity * view.size;
  var history = GiHistory(vec3f(0.0), vec4f(0.0), vec3f(0.0), false);
  if (all(prev >= vec2f(0.0)) && all(prev < view.size) && (view.flags & GI_VIEW_RESET) == 0u) {
    history = giHistoryAt(prev, c.w);
  }
  let maxFrames = select(view.historyFrames, ${GI_REFERENCE_FRAMES}.0, reference);
  let counts = diffuse.a;
  let diffuseFrames = min(history.state.x, maxFrames);
  let specularFrames = min(history.specular.a, maxFrames);
  var out: GiKept;
  out.stands = history.stands;
  out.age = min(history.state.z + 1.0, maxFrames);
  out.diffuse = vec4f(mix(diffuse.rgb, history.diffuse, giHistoryWeight(diffuseFrames, maxFrames, counts)), min(diffuseFrames + counts, maxFrames));
  // The traced reflection's texel, 0 in its alpha where the pixel traces none.
  var resolved = vec4f(0.0);
  if ((view.flags & GI_VIEW_REFLECTIONS) != 0u) {
    resolved = textureLoad(resolvedTex, px, 0);
  }
  if (resolved.a <= 0.0) {
    out.specular = vec4f(mix(specular.rgb, history.specular.rgb, giHistoryWeight(specularFrames, maxFrames, counts)), min(specularFrames + counts, maxFrames));
    out.noise = 0.0;
    return out;
  }
  let hit = giUnpackHit(resolved.a);
  var reflected = history.specular.rgb;
  // A traced reflection moves with its virtual image, not the surface.
  if (history.stands && hit.x > 0.0) {
    reflected = giReflectedBefore(px, depth, world, prev, c.w, hit.x, reflected);
  }
  let r = giBlendReflection(px, corner, depth, resolved.rgb, hit.y, reflected, history.specular.a, history.state.y, select(${GI_REFLECTION_FRAMES}.0, maxFrames, reference), !reference);
  out.specular = vec4f(r.light, r.frames);
  out.noise = r.noise;
  return out;
}

@compute @workgroup_size(8, 8)
fn gatherHistory(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&historyResets, 0u);
  }
  let corner = vec2i(wid.xy * 8u) - vec2i(2);
  if ((view.flags & GI_VIEW_REFLECTIONS) != 0u) {
    for (var k = lid; k < 144u; k += 64u) {
      giLoadNear(corner, k);
    }
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  if (id.x < size.x && id.y < size.y) {
    let px = vec2i(id.xy);
    let depth = textureLoad(depthTex, giImageTexel(px), 0).r;
    if (giIsSkyDepth(depth)) {
      textureStore(diffuseOut, px, vec4f(0.0));
      textureStore(specularOut, px, vec4f(0.0));
      textureStore(stateOut, px, vec4f(0.0));
    } else {
      let kept = giKeepLight(px, depth, corner);
      if (!kept.stands) {
        atomicAdd(&historyResets, 1u);
      }
      textureStore(diffuseOut, px, vec4f(kept.diffuse.rgb, depth));
      textureStore(specularOut, px, kept.specular);
      textureStore(stateOut, px, vec4f(kept.diffuse.a, kept.noise, kept.age, 0.0));
    }
  }
  workgroupBarrier();
  if (lid == 0u) {
    let resets = atomicLoad(&historyResets);
    if (resets > 0u) {
      atomicAdd(&giCounters.historyResets, resets);
    }
  }
}
`;
