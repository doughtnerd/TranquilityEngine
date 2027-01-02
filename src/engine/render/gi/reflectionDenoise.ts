/**
 * Reflections' denoise (ADR 0784 §7, T45; Lumen 2022 p. 175–181; Stachowiak, "Stochastic Screen-Space Reflections",
 * SIGGRAPH 2015 Advances course, for the reuse). Renderer-neutral, no Babylon. Internal: not public API.
 *
 * - **Spatial reuse** (`reflectionResolve`): a smooth pixel takes the rays of its neighbourhood (3 × 3 at `full`,
 *   5 × 5 at `quarter`, where one pixel in four traced; nine rays or so either way). Every pixel there sampled its own
 *   lobe, so a ray could have come from any of them, and it is weighed as such: this pixel's lobe toward the ray over
 *   the sum of all of theirs (`giReuseShare`; the balance heuristic, Veach and Guibas, "Optimally Combining Sampling
 *   Techniques for Monte Carlo Rendering", SIGGRAPH 1995), each by how alike its surface is to this pixel's
 *   (`giLikeness`). Over the ray's own pdf alone, a ray from the tail of its lobe (a pdf near 0) that landed in the
 *   middle of this pixel's outweighed all the others together: one ray was the light of all the 5 × 5 pixels around it,
 *   the bright squares of a mirror ball (K114). A share is at most 1 now where this pixel traced too, and the frame
 *   counts as one at most where it did not. Nothing is cut off a bright ray, so a lamp's reflection keeps its light.
 *   A group of 8 × 8 pixels reads the rays it shares once, into its own memory (as Unity's `DiffuseDenoiser.compute`
 *   does its neighbourhood): held in each pixel's arrays they were spilled, and the step took 20 ms (ADR 0821).
 * - **Coverage**: the shares sum to 1 on average, and in one frame to how well its rays cover the pixel's lobe: near 0
 *   for a near mirror on the three frames in four its own ray rests, whose neighbours' rays all look past it. The light is
 *   the shares' mean and the sum, at most 1, goes along (`giPackHit`): the history counts the frame for that much.
 * - **Temporal accumulation** is the gather's (`gatherHistory.ts`): a smooth pixel's specular history is read where its
 *   reflection was last frame (the virtual point behind the surface at the hit's distance), not where the surface was.
 * - **The bilateral pass** (`reflectionBilateral`, after the history; Lumen 2022 p. 181): a traced pixel whose history
 *   is new (fewer than `GI_BILATERAL_FRAMES` frames) or whose 3 × 3 neighbourhood is noisy (luminance deviation over
 *   mean past `GI_BILATERAL_DEVIATION`) is blended, by how new or noisy (`giBilateralAmount`), toward a 5 × 5 average
 *   weighted by distance, depth, normal and luminance likeness (`giBilateralWeight`). Its result is the view's
 *   specular; the history keeps the unfiltered accumulation, so the filter never feeds back into itself. It runs
 *   every frame: a noisy neighbourhood is filtered however old its history, and its result is the one texture the
 *   view's specular is. The filter itself is `bilateral.ts`', which the gather's diffuse uses too.
 *
 * KSL rules: the reuse and the packed hit (`REFLECTION_DENOISE_RULES`); the bilateral's amount and weight are `bilateral.ts`'.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { bilateralAverageWgsl } from "./bilateral";

export const REFLECTION_DENOISE_RULES: ShaderSource = shaderSource(/* KSL */ `
// How alike two pixels' surfaces are, 0 to 1: their relative depth gap and their normals' cosine.
FN(KF, giLikeness, KF depthGap, KF normalCos) {
  return clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
}

// A ray's share of a pixel's reflection: the pixel's own pdf of it (giLobePdf) over the summed pdfs of the pixels that
// could have sent it, each times its likeness; likeness: the ray's own pixel's.
FN(KF, giReuseShare, KF ownPdf, KF likeness, KF allPdfs) {
  return ownPdf * likeness / max(allPdfs, 1e-12);
}

// A reflection's hit distance (metres; 0: none) and coverage (0 to 1) as a whole number under 30720: 15 levels of
// coverage, by u in [0, 1) the nearer one more often and right on average, times 2048 of the distance's log2 (over 20
// stops from 2^-10 m, 0.7 % apart).
FN(KU, giHitCode, KF distance, KF coverage, KF u) {
  VAR(KF, level) = min(floor(clamp(coverage, 0.0, 1.0) * 14.0 + u), 14.0);
  VAR(KF, code) = 0.0;
  if (distance > 0.0) {
    code = clamp(floor((log2(distance) + 10.0) / 20.0 * 2046.0 + 1.5), 1.0, 2047.0);
  }
  return KU(level) * 2048u + KU(code);
}

FN(KF, giHitCodeDistance, KU code) {
  VAR(KU, stops) = code & 2047u;
  if (stops == 0u) {
    return 0.0;
  }
  return exp2((KF(stops) - 1.0) / 2046.0 * 20.0 - 10.0);
}

FN(KF, giHitCodeCoverage, KU code) {
  return KF(code >> 11u) / 14.0;
}
`);

export const REFLECTION_BILATERAL_WGSL = /* wgsl */ `
${bilateralAverageWgsl("giSpecularBilateralAverage", "specularCurrentTex", true)}

@compute @workgroup_size(8, 8)
fn reflectionBilateral(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let centre = textureLoad(specularCurrentTex, px, 0);
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(filteredOut, px, centre);
    return;
  }
  // The neighbourhood's luminance deviation over its mean.
  var mean = 0.0;
  var square = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let q = clamp(px + vec2i(i, j), vec2i(0), vec2i(size) - vec2i(1));
      let l = giLuma(textureLoad(specularCurrentTex, q, 0).rgb);
      mean += l;
      square += l * l;
    }
  }
  mean /= 9.0;
  let deviation = sqrt(max(square / 9.0 - mean * mean, 0.0)) / max(mean, 1e-4);
  let amount = giBilateralAmount(centre.a, deviation);
  if (amount <= 0.0) {
    textureStore(filteredOut, px, centre);
    return;
  }
  let average = giSpecularBilateralAverage(px, size, centre.rgb, s.depth, s.normal);
  textureStore(filteredOut, px, vec4f(mix(centre.rgb, average, amount), centre.a));
}
`;

export const REFLECTION_DENOISE_WGSL = /* wgsl */ `
// A hit's code (giHitCode) in one half float of a texture: the normal positive halves, in order (they are 30720, and a
// texture keeps each exactly). 0 is no reflection.
fn giPackHit(distance: f32, coverage: f32, u: f32) -> f32 {
  return unpack2x16float(1024u + giHitCode(distance, coverage, u)).x;
}

// The hit distance and coverage in a resolved reflection's alpha (over 0).
fn giUnpackHit(alpha: f32) -> vec2f {
  let code = (pack2x16float(vec2f(alpha, 0.0)) & 0xffffu) - 1024u;
  return vec2f(giHitCodeDistance(code), giHitCodeCoverage(code));
}

struct GiResolved {
  radiance: vec3f,
  distance: f32,
  // How well the rays covered the pixel's lobe: their shares' sum (0: no ray near).
  coverage: f32,
}

// A ray, and the pixel that sent it.
struct GiRay {
  // Its light and hit distance (under 0: no ray).
  hit: vec4f,
  // Its direction, and the lobe's alpha squared.
  way: vec4f,
  // The pixel's normal, and giLobeSide of it.
  normal: vec4f,
  // The way to the eye, and the pixel's depth.
  eye: vec4f,
}

// The rays a group's 8 x 8 pixels share, each read once: from a ring of pixels around them, or, at quarter rate, of two.
var<workgroup> resolveRays: array<GiRay, 100>;

// Which pixels' rays a group at origin holds: the first one, how far they are apart, and how many a row.
fn giRayTile(origin: vec2i) -> vec4i {
  if ((view.flags & GI_VIEW_REFLECTIONS_FULL) != 0u) {
    return vec4i(origin - vec2i(1), 1, 10);
  }
  return vec4i(origin - vec2i(2) + vec2i(vec2u(giQuarterX(view.frame), giQuarterY(view.frame))), 2, 6);
}

fn giLoadRay(tile: vec4i, k: i32) {
  let q = tile.xy + vec2i(k % tile.w, k / tile.w) * tile.z;
  resolveRays[k].hit = vec4f(0.0, 0.0, 0.0, -1.0);
  if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
    return;
  }
  let hit = textureLoad(reflectionTex, q, 0);
  if (hit.a < 0.0) {
    return;
  }
  let o = giPixelAt(vec2u(q));
  if (o.sky) {
    return;
  }
  let alpha = giReflectionAlpha(o.roughness);
  resolveRays[k].hit = vec4f(hit.rgb, min(hit.a, 1000.0));
  resolveRays[k].way = vec4f(giOctDecode(textureLoad(reflectionRayTex, q, 0).xy), alpha * alpha);
  resolveRays[k].normal = vec4f(o.normal, giLobeSide(alpha, dot(o.normal, o.toEye)));
  resolveRays[k].eye = vec4f(o.toEye, o.depth);
}

// How alike the surfaces of ray k's pixel and s are; 0 where there is no ray.
fn giRayLikeness(k: i32, s: GiPixel) -> f32 {
  if (resolveRays[k].hit.a < 0.0) {
    return 0.0;
  }
  return giLikeness(abs(resolveRays[k].eye.w - s.depth) / max(s.depth, 1e-4), dot(resolveRays[k].normal.xyz, s.normal));
}

// The reflection of pixel px, whose surface is s, from the rays traced around it (tile: its group's).
fn giResolveReflection(px: vec2i, s: GiPixel, tile: vec4i) -> GiResolved {
  // Every pixel of the 3 x 3; or, at quarter rate, those of the 5 x 5 whose turn it was: every other one each way.
  let at = px - tile.xy;
  let first = (at - vec2i(1)) / tile.z;
  let last = (at + vec2i(tile.z)) / tile.z;
  let alpha = giReflectionAlpha(s.roughness);
  let side = giLobeSide(alpha, dot(s.normal, s.toEye));
  var sum = vec4f(0.0);
  var coverage = 0.0;
  for (var j = first.y; j <= last.y; j++) {
    for (var i = first.x; i <= last.x; i++) {
      let a = i + j * tile.w;
      let likeness = giRayLikeness(a, s);
      if (likeness <= 0.0) {
        continue;
      }
      let l = resolveRays[a].way.xyz;
      var all = 0.0;
      for (var m = first.y; m <= last.y; m++) {
        for (var n = first.x; n <= last.x; n++) {
          let b = n + m * tile.w;
          let alike = giRayLikeness(b, s);
          if (alike > 0.0) {
            all += giGgxHalf(resolveRays[b].normal.xyz, l + resolveRays[b].eye.xyz, resolveRays[b].way.w) * resolveRays[b].normal.w * alike;
          }
        }
      }
      let share = giReuseShare(giGgxHalf(s.normal, l + s.toEye, alpha * alpha) * side, likeness, all);
      sum += resolveRays[a].hit * share;
      coverage += share;
    }
  }
  if (coverage <= 1e-6) {
    return GiResolved(vec3f(0.0), 0.0, 0.0);
  }
  return GiResolved(max(sum.rgb / coverage, vec3f(0.0)), sum.a / coverage, coverage);
}

@compute @workgroup_size(8, 8)
fn reflectionResolve(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let tile = giRayTile(vec2i(wid.xy * 8u));
  for (var k = i32(lid); k < tile.w * tile.w; k += 64) {
    giLoadRay(tile, k);
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(resolvedOut, px, vec4f(0.0));
    return;
  }
  var r = giResolveReflection(px, s, tile);
  if (r.coverage <= 0.0) {
    // No ray near: the gather's coarse lobe stands in, and counts for nothing beside a history.
    r.radiance = textureLoad(gatherSpecularTex, px, 0).rgb;
  }
  let u = giHash((id.x + id.y * size.x) * 9781u + view.frame * 6271u + 3u);
  textureStore(resolvedOut, px, vec4f(r.radiance, giPackHit(r.distance, r.coverage, u)));
}
`;
