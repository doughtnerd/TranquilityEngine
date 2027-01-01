/**
 * The temporal filter (ADR 0784 §6, T38; Wright 2021 s. 98–100): each pixel's gathered diffuse and specular (the
 * traced reflections' for smooth pixels, `reflectionDenoise.ts`) blended with last frame's outputs at the pixel's
 * previous position (the geometry pass's linear velocity). History is rejected off screen, on a cut or resize
 * (`RESET`), and where last frame's surface there was at another depth than this pixel's (its previous view depth,
 * `previousClip`'s w, against the depth kept in the history's alpha): each of the four pixels the position falls between
 * is tested and left out on its own, since a depth interpolated across an edge is neither surface's.
 *
 * The blend is a running mean up to `GI_HISTORY_FRAMES` (reference mode: 256), in which a frame counts for what it knows:
 * the diffuse for the share of the light the probes' rays have told (`probeMemory.ts`; `GI_WORLD_PROBE_SAMPLE` where no
 * screen probe stood for the pixel: beside an edge, where the jittered probes miss a surface on some frames, the world
 * probes' coarser light stands in, and the frames that had a probe carry it), a traced reflection for how well its rays
 * covered the pixel's lobe (`reflectionDenoise.ts`' coverage: the ratio estimator's sum, over frames as over pixels).
 *
 * **Following a light that changed** (K114). The gather's history is not clamped to its neighbourhood: neighbouring
 * pixels share four probes, so on a frame those are wrong their pixels agree on it, and a clamp makes the error the
 * history (Lumen's "can't use neighborhood clamp" either, Wright, Narkowicz and Kelly 2022 p. 166; theirs follows a change
 * no faster than its ten frames). The probes know: `giLightChange` compares each direction's new rays with its
 * own memory, and a change of the light there shortens the history of the pixels around, of both lights, to none at once
 * for a light switched off (`giHistoryFrames`).
 *
 * A traced reflection also shows what lights no probe much (a small lamp, something moving), so it is clamped too, to
 * its rays' mean over 13 of the 5 × 5 pixels around (every other one, on the pixel's own surface; each counted by its
 * coverage), as far as the frame's rays cover the pixel's own lobe (`giReflectionReach`): three deviations of those
 * pixels, and what the reflection's own noise explains, kept with the history (`giNoiseStep`). What lies past that
 * shortens the history by how far it lay outside. The form is the many lights' (`manyLights/denoise.ts`, K107; Salvi's
 * variance clipping, GDC 2016, in YCoCg), which this folder may not import, with a reach of its own. A traced
 * reflection's history is read at its virtual image's previous pixel (a point behind the surface along the view ray), §7's
 * "reprojected by the hit's distance": that distance behind a flat mirror, nearer behind one that bulges
 * (`giImageDistance`, by how the surface turns along the way the image moves). Read at the flat mirror's distance, a
 * ball's history came from beside its place, every frame while the camera moved, and its reflection smeared (K128). It is
 * taken from pixels of the same surface alone, and is the surface's own where there are none.
 *
 * Writes this frame's outputs, which are next frame's history (ping-ponged by parity): diffuse with the view depth in
 * alpha, specular with the frames its mean holds, and the state: the frames the diffuse's holds, the reflection's noise,
 * and the frames since the surface came into view. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rules (`GATHER_HISTORY_RULES`): whether a pixel of history is the surface's, the history's weight, the clamp.
 */
import { fl, shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Frames the temporal filter averages at most, and in reference mode. */
export const GI_HISTORY_FRAMES = 32;
export const GI_REFERENCE_FRAMES = 256;
/** The depth gap, as a share of the depth, past which history is rejected. */
export const GI_HISTORY_DEPTH_TOLERANCE = 0.05;

/** What a frame whose light came from the world probes, no screen probe standing for the pixel, counts for: a tenth. */
export const GI_WORLD_PROBE_SAMPLE = 0.1;

export const GATHER_HISTORY_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_HISTORY_DEPTH_TOLERANCE) = ${GI_HISTORY_DEPTH_TOLERANCE};
CONST(KF, GI_WORLD_PROBE_SAMPLE) = ${fl(GI_WORLD_PROBE_SAMPLE)};

// Whether a pixel of history holds this pixel's surface: the depth it keeps (0: the sky) against the depth expected, this
// pixel's in last frame's view.
FN(KB, giHistoryStands, KF expected, KF kept) {
  return kept > 0.0 && abs(expected - kept) <= max(expected, 1e-4) * GI_HISTORY_DEPTH_TOLERANCE;
}

// The frames a history counts for where the light changed by change (0 to 1) this frame: all, to none.
FN(KF, giHistoryFrames, KF frames, KF maxFrames, KF change) {
  return min(frames, maxFrames * (1.0 - change));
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

// How much a surface bulges (1 / metres; a ball's 1 / radius, below 0 a bowl) from one point of it to another.
FN(KF, giCurvature, KV3 normalStep, KV3 positionStep) {
  return dot(normalStep, positionStep) / max(dot(positionStep, positionStep), 1e-12);
}

// How far behind a mirror the image of what lies distance in front of it stands, seen at cosine from the normal: as far
// behind a flat one, nearer behind one that bulges (the mirror equation, in the plane of the ray). A bowl's image, which
// may stand in front of it, is taken for a flat mirror's.
FN(KF, giImageDistance, KF distance, KF curvature, KF cosine) {
  return distance / (1.0 + 2.0 * distance * max(curvature, 0.0) / max(cosine, 0.1));
}

// The running deviation of the frames' reflections (their mean over the pixels around, YCoCg) from the history.
FN(KF, giNoiseStep, KF noise, KV3 mean, KV3 history, KF share) {
  VAR(KV3, d) = mean - giToYCoCg(history);
  return sqrt((1.0 - share) * (noise * noise + share * dot(d, d)));
}
`);

export const GATHER_HISTORY_WGSL = /* wgsl */ `
var<workgroup> historyResets: atomic<u32>;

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
  return giCurvature(normals[1] - normals[0], points[1] - points[0]);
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
  let image = giPreviousPixel(world + ray * giImageDistance(distance, bulge, -dot(ray, normal)));
  if (image.z <= 0.5) {
    return other;
  }
  // The depth the surface's plane has there.
  let viewNormal = textureLoad(normalTex, giImageTexel(px), 0).xyz;
  let here = dot(viewNormal, giPixelPosition(vec2f(px), 1.0));
  let there = dot(viewNormal, giPixelPosition(vec2f(px) + image.xy - prev, 1.0));
  let steeper = select(1.0, clamp(here / there, 0.5, 2.0), here * there > 0.0);
  return giSpecularAt(image.xy, before * steeper, other);
}

// The reflection at px (a traced pixel, depth deep; the resolve's texel, hit its distance and coverage) blended with its
// history, whose frames count for before and whose noise is noise: the light, the frames its mean holds, the noise.
struct GiReflection {
  light: vec3f,
  frames: f32,
  noise: f32,
}

fn giBlendReflection(px: vec2i, depth: f32, current: vec3f, coverage: f32, history: vec3f, before: f32, noise: f32, maxFrames: f32, clamps: bool) -> GiReflection {
  let normal = textureLoad(normalTex, giImageTexel(px), 0).xyz;
  var first = vec3f(0.0);
  var second = vec3f(0.0);
  var weight = 0.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = (j & 1) - 2; i <= 2; i += 2) {
      let q = px + vec2i(i, j);
      if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
        continue;
      }
      let r = textureLoad(resolvedTex, q, 0);
      let other = textureLoad(normalTex, giImageTexel(q), 0).xyz;
      if (r.a <= 0.0 || !giHistoryStands(depth, textureLoad(depthTex, giImageTexel(q), 0).r) || dot(normal, other) <= 0.9 * length(normal) * length(other)) {
        continue;
      }
      let c = giToYCoCg(r.rgb);
      let w = giUnpackHit(r.a).y + 1e-4;
      first += c * w;
      second += c * c * w;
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

// This frame's light at px (a surface depth deep) blended with what the pixel kept.
fn giKeepLight(px: vec2i, depth: f32) -> GiKept {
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
  let change = select(specular.a, 0.0, reference);
  let counts = select(diffuse.a, 1.0, reference && diffuse.a > GI_WORLD_PROBE_SAMPLE);
  let diffuseFrames = giHistoryFrames(history.state.x, maxFrames, change);
  let specularFrames = giHistoryFrames(history.specular.a, maxFrames, change);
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
  let r = giBlendReflection(px, depth, resolved.rgb, hit.y, reflected, specularFrames, history.state.y, maxFrames, !reference);
  out.specular = vec4f(r.light, r.frames);
  out.noise = r.noise;
  return out;
}

@compute @workgroup_size(8, 8)
fn gatherHistory(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&historyResets, 0u);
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
      let kept = giKeepLight(px, depth);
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
