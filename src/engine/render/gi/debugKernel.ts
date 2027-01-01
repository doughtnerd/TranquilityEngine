/**
 * GI's debug views (ADR 0784 §11; T42, T48 and wave 3's `giScene`, `giWorldProbes`): one image a view, `rgba16float`
 * at internal resolution, linear (the blit in `babylon/giDebugView.ts` shows it). Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * Two entry points, so that the world's views run without the gather (at `low`):
 * - `giDebugWorld`: `giScene`, the field ray-marched from the eye and shaded with voxel lighting (Lumen's "Lumen Scene"),
 *   pink where the hit's voxel has no face lit; `giWorldProbes`, the probes of the finest clipmap along the eye ray as
 *   small spheres showing their radiance toward the sphere's normal (moved probes rimmed green, invalid ones red) over
 *   the field shaded with their irradiance.
 * - `giDebugView`: `giScreenProbes` (each 16 × 16 cell shows its probe's filtered 8 × 8 map, scaled 2×, and the probe's
 *   pixel as a dot: white, yellow for an adaptive probe in the cell's corner), `giTrace` (the same tiles coloured by
 *   the source that answered each texel's rays: screen green, field blue, world probes yellow, sky cyan, none (history
 *   or fill) grey), `giDiffuse`, `giSpecular` (this frame's outputs), `giHistory` (frames accumulated, black to white),
 *   `giReflectionRays` (pixels that trace a reflection ray green, brighter where one was traced this frame, others red).
 */

/** The views, as the kernels number them (`GI_VIEW.DEBUG_MODE`). */
export const GI_DEBUG_MODE = {
  giScene: 1,
  giWorldProbes: 2,
  giScreenProbes: 3,
  giTrace: 4,
  giDiffuse: 5,
  giSpecular: 6,
  giHistory: 7,
  giReflectionRays: 8,
} as const;

export type GiDebugMode = keyof typeof GI_DEBUG_MODE;

/** Views `giDebugWorld` draws (the rest are `giDebugView`'s and need the gather). */
export const GI_WORLD_DEBUG_MODES: readonly GiDebugMode[] = ["giScene", "giWorldProbes"];

export const GI_DEBUG_WGSL = /* wgsl */ `
const GI_DEBUG_SCENE: u32 = ${GI_DEBUG_MODE.giScene}u;
const GI_DEBUG_WORLD_PROBES: u32 = ${GI_DEBUG_MODE.giWorldProbes}u;
const GI_DEBUG_SCREEN_PROBES: u32 = ${GI_DEBUG_MODE.giScreenProbes}u;
const GI_DEBUG_TRACE: u32 = ${GI_DEBUG_MODE.giTrace}u;
const GI_DEBUG_DIFFUSE: u32 = ${GI_DEBUG_MODE.giDiffuse}u;
const GI_DEBUG_SPECULAR: u32 = ${GI_DEBUG_MODE.giSpecular}u;
const GI_DEBUG_HISTORY: u32 = ${GI_DEBUG_MODE.giHistory}u;
const GI_DEBUG_REFLECTION_RAYS: u32 = ${GI_DEBUG_MODE.giReflectionRays}u;

// The eye ray through a pixel, in world space.
fn giEyeRay(px: vec2u) -> vec3f {
  return normalize((view.inverseView * vec4f(giPixelPosition(vec2f(px), 1.0), 0.0)).xyz);
}

// Whether the voxel at p has a face that sees a surface (the lit coverage).
fn giHasCoverage(p: vec3f) -> bool {
  let k = giClipmapAt(p);
  if (k == 4u) {
    return false;
  }
  let w = vec3i(floor(p / params.voxelClipmaps[k].voxel));
  for (var f = 0u; f < GI_VOXEL_FACES; f++) {
    if (surfaceWords[giFaceWord(k, w, f)] != GI_SURFACE_EMPTY) {
      return true;
    }
  }
  return false;
}

// The finest probe clipmap holding p, or 4.
fn giProbeClipmapAt(p: vec3f) -> u32 {
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let rel = vec3i(floor((p - c.origin) / c.spacing + vec3f(0.5)));
    if (all(rel >= vec3i(0)) && all(rel < vec3i(c.grid))) {
      return k;
    }
  }
  return 4u;
}

@compute @workgroup_size(8, 8)
fn giDebugWorld(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let dir = giEyeRay(id.xy);
  let reach = select(1000.0, view.far, view.far > 0.0);
  let hit = traceFieldHit(view.eye, dir, reach, FIELD_RAY_EXPAND);
  var colour = vec3f(0.0);
  if (hit.hit) {
    let p = view.eye + dir * hit.t;
    if (view.debugMode == GI_DEBUG_SCENE) {
      colour = select(vec3f(1.0, 0.0, 1.0), giHitLighting(p, dir, false), giHasCoverage(p));
    } else {
      let n = fieldNormal(p);
      colour = giProbeIrradiance(p, n, p - dir * 0.05, n, false) * 0.5;
    }
  } else if (view.debugMode == GI_DEBUG_SCENE) {
    colour = giSky(dir);
  }
  if (view.debugMode == GI_DEBUG_WORLD_PROBES) {
    // The probes along the eye ray, as spheres a fifth of their spacing wide.
    let end = select(reach, hit.t, hit.hit);
    var t = 0.0;
    for (var i = 0u; i < 256u && t < end; i++) {
      let q = view.eye + dir * t;
      let k = giProbeClipmapAt(q);
      if (k == 4u) {
        break;
      }
      let spacing = params.probeClipmaps[k].spacing;
      let w = vec3i(floor(q / spacing));
      let slot = giProbeSlot(k, w);
      let state = slot * GI_PROBE_WORDS + GI_PROBE_STATE;
      let offset = vec3f(bitcast<f32>(probeData[state]), bitcast<f32>(probeData[state + 1u]), bitcast<f32>(probeData[state + 2u]));
      let centre = giProbePosition(k, w) + offset;
      let radius = spacing * 0.1;
      let oc = view.eye - centre;
      let b = dot(oc, dir);
      let disc = b * b - (dot(oc, oc) - radius * radius);
      if (disc >= 0.0) {
        let s = -b - sqrt(disc);
        if (s > 0.0 && s < end) {
          let n = normalize(view.eye + dir * s - centre);
          let flags = probeData[state + 3u];
          let texel = giOctDirectionTexel(n, GI_PROBE_OCT_SIZE);
          colour = giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + texel.x + texel.y * GI_PROBE_OCT_SIZE]);
          let rim = 1.0 - abs(dot(n, dir));
          if ((flags & GI_PROBE_INVALID) != 0u) {
            colour = mix(colour, vec3f(1.0, 0.0, 0.0), step(0.5, rim));
          } else if ((flags & GI_PROBE_MOVED) != 0u) {
            colour = mix(colour, vec3f(0.0, 1.0, 0.0), step(0.5, rim));
          }
          break;
        }
      }
      t += spacing * 0.25;
    }
  }
  textureStore(debugOut, vec2i(id.xy), vec4f(colour, 1.0));
}

fn giSourceColour(source: u32) -> vec3f {
  switch source {
    case 1u: { return vec3f(0.1, 0.9, 0.1); }
    case 2u: { return vec3f(0.1, 0.3, 1.0); }
    case 3u: { return vec3f(1.0, 0.9, 0.1); }
    case 4u: { return vec3f(0.2, 0.9, 0.9); }
    default: { return vec3f(0.3); }
  }
}

@compute @workgroup_size(8, 8)
fn giDebugView(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  var colour = vec3f(0.0);
  let mode = view.debugMode;
  if (mode == GI_DEBUG_SCREEN_PROBES || mode == GI_DEBUG_TRACE) {
    let half = giThisHalf();
    let cell = min(id.xy / GI_SCREEN_PROBE_PIXELS, view.grid - vec2u(1u));
    let probe = cell.x + cell.y * view.grid.x;
    let inCell = id.xy % GI_SCREEN_PROBE_PIXELS;
    let texel = min(inCell / 2u, vec2u(GI_PROBE_OCT_SIZE - 1u));
    let t = texel.x + texel.y * GI_PROBE_OCT_SIZE;
    if ((giRecordFlags(half, probe) & GI_SCREEN_PROBE_FLAG_EMPTY) == 0u) {
      if (mode == GI_DEBUG_SCREEN_PROBES) {
        colour = giUnpackRadiance(probeMaps[giFilteredAt(probe) + t]);
      } else {
        colour = giSourceColour(u32(unpack2x16float(probeMaps[giRawAt(half, probe) + t * 2u + 1u]).y) & 7u);
      }
      let at = giRecordPixel(half, probe);
      if (mode == GI_DEBUG_SCREEN_PROBES && all(abs(vec2i(at) - px) <= vec2i(1))) {
        colour = vec3f(1.0);
      }
    }
    // An adaptive probe of this pixel's 8 x 8 cell: a yellow dot at its pixel.
    if (mode == GI_DEBUG_SCREEN_PROBES && (view.flags & GI_VIEW_ADAPTIVE) != 0u) {
      let a = min(id.xy / GI_ADAPTIVE_PIXELS, view.grid * 2u - vec2u(1u));
      let slot = adaptiveRead[1u + a.x + a.y * view.grid.x * 2u];
      if (slot != GI_NONE && slot < view.adaptiveCapacity) {
        let at = giRecordPixel(half, view.grid.x * view.grid.y + slot);
        if (all(abs(vec2i(at) - px) <= vec2i(1))) {
          colour = vec3f(1.0, 1.0, 0.0);
        }
      }
    }
  } else if (mode == GI_DEBUG_DIFFUSE) {
    // This frame's outputs are bound at the history slots for this entry.
    colour = textureLoad(historyDiffuseTex, px, 0).rgb;
  } else if (mode == GI_DEBUG_SPECULAR) {
    colour = textureLoad(historySpecularTex, px, 0).rgb;
  } else if (mode == GI_DEBUG_HISTORY) {
    colour = vec3f(clamp(textureLoad(historySpecularTex, px, 0).a / max(view.historyFrames, 1.0), 0.0, 1.0));
  } else if (mode == GI_DEBUG_REFLECTION_RAYS) {
    let s = giPixelAt(id.xy);
    if (!s.sky) {
      if (giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
        colour = select(vec3f(0.0, 0.35, 0.0), vec3f(0.0, 1.0, 0.0), textureLoad(reflectionTex, px, 0).a >= 0.0);
      } else {
        colour = vec3f(0.6, 0.0, 0.0);
      }
    }
  }
  textureStore(debugOut, px, vec4f(colour, 1.0));
}
`;
