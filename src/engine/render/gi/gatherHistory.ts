/**
 * The temporal filter (ADR 0784 §6, T38; Wright 2021 s. 98–100): each pixel's gathered diffuse and specular (the
 * traced reflections' for smooth pixels, `reflectionDenoise.ts`) blended with last frame's outputs at the pixel's
 * previous position (the geometry pass's linear velocity). History is rejected off screen, on a cut or resize
 * (`RESET`), and where last frame's surface there was at another depth than this pixel's (its previous view depth,
 * `previousClip`'s w, against the depth kept in the history's alpha): each of the four pixels the position falls between
 * is tested and left out on its own, since a depth interpolated across an edge is neither surface's. A pixel no screen
 * probe stood for this frame (the gather's negative depth: beside an edge, where the jittered probes miss a surface on
 * some frames) has the world probes' coarser light, which counts for `GI_WORLD_PROBE_SAMPLE` of a frame, unclamped: the
 * screen probes of the frames that had one carry it, and a pixel that never has one still follows its light. History is
 * clamped to a widened box of this frame's
 * 3 × 3 neighbourhood, which is what lets it follow a light that changed or a fast mover (the faster update Lumen gets
 * from its per-ray velocity). A traced reflection's history is read at its virtual image's previous pixel (the point the
 * hit's distance behind the surface along the view ray), §7's "reprojected by the hit's distance". The blend is a running mean up to `HISTORY_FRAMES` (reference mode: 256, no clamp).
 * Writes this frame's outputs, which are next frame's history (ping-ponged by parity): diffuse with the view depth in
 * alpha, specular with the accumulated frames. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rules (`GATHER_HISTORY_RULES`): whether a pixel of history is the surface's, and the history's weight.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Frames the temporal filter averages at most (to tune on a GPU), and in reference mode. */
export const GI_HISTORY_FRAMES = 16;
export const GI_REFERENCE_FRAMES = 256;
/** The depth gap, as a share of the depth, past which history is rejected. */
export const GI_HISTORY_DEPTH_TOLERANCE = 0.05;

/** What a frame whose light came from the world probes, no screen probe standing for the pixel, counts for: a tenth. */
export const GI_WORLD_PROBE_SAMPLE = 0.1;

export const GATHER_HISTORY_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_HISTORY_DEPTH_TOLERANCE) = ${GI_HISTORY_DEPTH_TOLERANCE};
CONST(KF, GI_WORLD_PROBE_SAMPLE) = ${GI_WORLD_PROBE_SAMPLE};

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
`);

export const GATHER_HISTORY_WGSL = /* wgsl */ `
var<workgroup> historyResets: atomic<u32>;

// This frame's specular at a pixel: the traced reflections' for a smooth pixel while they run, else the gather's.
fn giCurrentSpecular(px: vec2i) -> vec3f {
  let g = textureLoad(gatherSpecularTex, px, 0);
  if ((view.flags & GI_VIEW_REFLECTIONS) != 0u && g.a <= view.maxRoughness) {
    return textureLoad(resolvedTex, px, 0).rgb;
  }
  return g.rgb;
}

struct GiHistory {
  diffuse: vec3f,
  // The specular, and the frames accumulated.
  specular: vec4f,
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
    kept += share;
  }
  // (a share under a hundredth is the rounding of a position that is a pixel's own)
  if (kept < 0.01) {
    return GiHistory(vec3f(0.0), vec4f(0.0), false);
  }
  return GiHistory(diffuse / kept, specular / kept, true);
}

@compute @workgroup_size(8, 8)
fn gatherHistory(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&historyResets, 0u);
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  let inside = id.x < size.x && id.y < size.y;
  if (inside) {
    let px = vec2i(id.xy);
    let current = textureLoad(gatherDiffuseTex, px, 0);
    let depth = abs(current.a);
    if (depth <= 0.0) {
      textureStore(diffuseOut, px, vec4f(0.0));
      textureStore(specularOut, px, vec4f(0.0));
    } else {
      let spec = giCurrentSpecular(px);
      let reference = (view.flags & GI_VIEW_REFERENCE) != 0u;
      // Where the surface was last frame, and how deep it was then.
      let world = giToWorld(giPixelPosition(vec2f(id.xy), depth));
      let c = view.previousClip * vec4f(world, 1.0);
      let velocity = textureLoad(velocityTex, px, 0).xy;
      let prev = vec2f(id.xy) + vec2f(0.5) + velocity * view.size;
      let onScreen = all(prev >= vec2f(0.0)) && all(prev < view.size);
      let valid = onScreen && (view.flags & GI_VIEW_RESET) == 0u;
      // A traced reflection is a sample of its own, whatever stood for the diffuse.
      let traced = (view.flags & GI_VIEW_REFLECTIONS) != 0u && textureLoad(gatherSpecularTex, px, 0).a <= view.maxRoughness;
      let diffuseSample = select(1.0, GI_WORLD_PROBE_SAMPLE, current.a < 0.0);
      let specularSample = select(diffuseSample, 1.0, traced);
      var history = GiHistory(vec3f(0.0), vec4f(0.0), false);
      if (valid) {
        history = giHistoryAt(prev, c.w);
      }
      let stands = history.stands;
      var diffuseHistory = history.diffuse;
      var hs = history.specular;
      // A traced reflection moves with its virtual image (the hit's distance behind the surface), not the surface.
      if (stands && traced) {
        let hitDistance = textureLoad(resolvedTex, px, 0).a;
        if (hitDistance > 0.0) {
          let eye = normalize(world - view.eye);
          let mirrored = giPreviousPixel(world + eye * hitDistance);
          if (mirrored.z > 0.5) {
            let frames = hs.a;
            hs = vec4f(textureSampleLevel(historySpecularTex, skySampler, mirrored.xy / view.size, 0.0).rgb, frames);
          }
        }
      }
      let maxFrames = select(view.historyFrames, ${GI_REFERENCE_FRAMES}.0, reference);
      let w = select(0.0, giHistoryWeight(hs.a, maxFrames, diffuseSample), stands);
      let specularWeight = select(0.0, giHistoryWeight(hs.a, maxFrames, specularSample), stands);
      var specularHistory = hs.rgb;
      if (!reference && stands) {
        // A widened box of this frame's neighbourhood.
        var lo = current.rgb;
        var hi = current.rgb;
        var slo = spec;
        var shi = spec;
        for (var j = -1; j <= 1; j++) {
          for (var i = -1; i <= 1; i++) {
            let q = clamp(px + vec2i(i, j), vec2i(0), vec2i(size) - vec2i(1));
            let d = textureLoad(gatherDiffuseTex, q, 0).rgb;
            let sp = giCurrentSpecular(q);
            lo = min(lo, d);
            hi = max(hi, d);
            slo = min(slo, sp);
            shi = max(shi, sp);
          }
        }
        if (diffuseSample == 1.0) {
          diffuseHistory = clamp(diffuseHistory, lo * 0.5, hi * 2.0 + vec3f(1e-4));
        }
        if (specularSample == 1.0) {
          specularHistory = clamp(specularHistory, slo * 0.5, shi * 2.0 + vec3f(1e-4));
        }
      }
      if (!stands) {
        atomicAdd(&historyResets, 1u);
      }
      let frames = min(select(0.0, hs.a, stands) + specularSample, maxFrames);
      textureStore(diffuseOut, px, vec4f(mix(current.rgb, diffuseHistory, w), depth));
      textureStore(specularOut, px, vec4f(mix(spec, specularHistory, specularWeight), frames));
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
