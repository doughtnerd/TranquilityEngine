/**
 * The temporal filter (ADR 0784 §6, T38; Wright 2021 s. 98–100): each pixel's gathered diffuse and specular (the
 * traced reflections' for smooth pixels, `reflectionDenoise.ts`) blended with last frame's outputs at the pixel's
 * previous position (the geometry pass's linear velocity). History is rejected off screen, on a cut or resize
 * (`RESET`), and where last frame's surface there was at another depth than this pixel's (its previous view depth,
 * `previousClip`'s w, against the depth kept in the history's alpha); it is clamped to a widened box of this frame's
 * 3 × 3 neighbourhood, which is what lets it follow a light that changed or a fast mover (the faster update Lumen gets
 * from its per-ray velocity). A traced reflection's history is read at its virtual image's previous pixel (the point the
 * hit's distance behind the surface along the view ray), §7's "reprojected by the hit's distance". The blend is a running mean up to `HISTORY_FRAMES` (reference mode: 256, no clamp).
 * Writes this frame's outputs, which are next frame's history (ping-ponged by parity): diffuse with the view depth in
 * alpha, specular with the accumulated frames. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * KSL rule (`GATHER_HISTORY_RULES`): the history's weight.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Frames the temporal filter averages at most (to tune on a GPU), and in reference mode. */
export const GI_HISTORY_FRAMES = 16;
export const GI_REFERENCE_FRAMES = 256;
/** The depth gap, as a share of the depth, past which history is rejected. */
export const GI_HISTORY_DEPTH_TOLERANCE = 0.05;

export const GATHER_HISTORY_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, GI_HISTORY_DEPTH_TOLERANCE) = ${GI_HISTORY_DEPTH_TOLERANCE};

// History's share of the blend: 0 when it isn't valid (off screen, a reset) or its depth isn't the surface's (expected:
// this pixel's depth in last frame's view; kept: the depth the history holds); else a running mean of frames, at most
// maxFrames.
FN(KF, giHistoryWeight, KF expected, KF kept, KF frames, KF maxFrames, KB valid) {
  if (!valid || kept <= 0.0) {
    return 0.0;
  }
  if (abs(expected - kept) > max(expected, 1e-4) * GI_HISTORY_DEPTH_TOLERANCE) {
    return 0.0;
  }
  VAR(KF, n) = clamp(frames, 0.0, max(maxFrames - 1.0, 0.0));
  return n / (n + 1.0);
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
    let depth = current.a;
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
      var hd = vec4f(0.0);
      var hs = vec4f(0.0);
      if (valid) {
        let uv = prev / view.size;
        hd = textureSampleLevel(historyDiffuseTex, skySampler, uv, 0.0);
        hs = textureSampleLevel(historySpecularTex, skySampler, uv, 0.0);
        // A traced reflection moves with its virtual image (the hit's distance behind the surface), not the surface.
        let g = textureLoad(gatherSpecularTex, px, 0);
        if ((view.flags & GI_VIEW_REFLECTIONS) != 0u && g.a <= view.maxRoughness) {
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
      }
      let maxFrames = select(view.historyFrames, ${GI_REFERENCE_FRAMES}.0, reference);
      let w = giHistoryWeight(c.w, hd.a, hs.a, maxFrames, valid);
      var diffuseHistory = hd.rgb;
      var specularHistory = hs.rgb;
      if (!reference && w > 0.0) {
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
        diffuseHistory = clamp(diffuseHistory, lo * 0.5, hi * 2.0 + vec3f(1e-4));
        specularHistory = clamp(specularHistory, slo * 0.5, shi * 2.0 + vec3f(1e-4));
      }
      if (w <= 0.0) {
        atomicAdd(&historyResets, 1u);
      }
      let frames = select(1.0, min(hs.a + 1.0, maxFrames), w > 0.0);
      textureStore(diffuseOut, px, vec4f(mix(current.rgb, diffuseHistory, w), depth));
      textureStore(specularOut, px, vec4f(mix(spec, specularHistory, w), frames));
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
