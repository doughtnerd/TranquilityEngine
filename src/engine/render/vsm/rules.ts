/**
 * The decisions the VSM kernels make, as KSL (ADR 0782 §2–§4), so they are compiled into every kernel
 * (`kernel.ts`'s `vsmKernel` includes `VSM_RULES.text("wgsl")`) and run as JavaScript by the tests
 * (`VSM_RULES.js()`): which pixels mark this frame, where a pixel is, which tiles a local light touches, what a page
 * table entry becomes at a frame's start, which list a requested entry goes to, where a page comes from, how a list's
 * dispatch is sized, what an invalidation box does to an entry, which casters a page takes, and the projection's SMRT
 * (wave 3, T16, ADR 0782 §5): the per-pixel noise that turns each frame (Jimenez's interleaved gradient noise, as
 * 0688's contact shadows), whether a pixel traces, where a ray meets the sun's disc (a golden-angle spiral), how far a
 * ray goes and where its steps fall (geometric spacing), when a step is blocked, how far the rays reach in texels, when
 * the min/max blocks show every ray lit, which rays are shot first and when they settle the pixel without the rest
 * (ADR 0821 gap 28), and the visibility; and what the projection writes for the debug views (T18):
 * the page's cache state and a hash of its physical page in one byte. `PAGE_MATH` comes first.
 * The kernels' WGSL (`marking.ts`, `manage.ts`, `invalidate.ts`, `cull.ts`) holds the plumbing (bindings, atomics,
 * loops over buffers) and calls these for every rule. Renderer-neutral. Internal: not public API.
 *
 * Words are `KU` and use `layout.ts`'s flags; list ids `LISTS`'; −1 is "none" for `KI` results.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { CASTER_FLAGS, CASTER_LEVELS, DIRTY_KIND, ENTRY_FLAGS, LISTS, MAP_KIND, NO_PAGE, NONE, PAIR_POOL } from "./layout";
import { LOCAL_NEAR, PAGE_MATH, PAGE_TEXELS } from "./pageMath";

const { ALLOCATED, VALID, RENDERED, MOVER, MOVER_LAST } = ENTRY_FLAGS;
const MOVERS = MOVER | MOVER_LAST;

/**
 * What the page a pixel read holds, for the `vsmCache` debug view (wave 3, T18; Unreal's "cached pages" view):
 * `CACHED` a static page kept from an earlier frame, `DRAWN` a static page drawn this frame, `COMPOSITE` a composite
 * page (movers over the static page, made every frame). 0: no page (the mask's alpha holds `vsmDebugCode`).
 */
export const VSM_CACHE = { NONE: 0, CACHED: 1, COMPOSITE: 2, DRAWN: 3 } as const;

/** Invocations a workgroup in every 1D kernel (`kernel.ts`'s `WORKGROUP`). */
const WORKGROUP = 64;
/** `maxComputeWorkgroupsPerDimension`'s guaranteed value. */
const MAX_GROUPS = 65535;

/**
 * A view's local-light mask (wave 4, T23; ADR 0782 §5 "up to 16 local lights' shadows, 4 bits each"): an `rg32uint`
 * texel holds slot `s`'s visibility in bits `4 (s mod 8)` of word `s / 8` as 0 (shadowed) … 15 (lit). The projection
 * packs (`vsmLocalPack`); the lit materials unpack (`vsmLocalUnpack`, `virtualShadowMaterial.ts`), so both read one
 * text. A slot the pixel's tile doesn't hold keeps 15.
 */
export const VSM_LOCAL_MASK: ShaderSource = shaderSource(/* KSL */ `
FN(KU, vsmLocalPack, KU word, KU nibble, KF visibility) {
  VAR(KU, shift) = 4u * (nibble % 8u);
  VAR(KU, q) = KU(round(clamp(visibility, 0.0, 1.0) * 15.0));
  return (word & ~(15u << shift)) | (q << shift);
}
FN(KF, vsmLocalUnpack, KU word, KU nibble) {
  return KF((word >> (4u * (nibble % 8u))) & 15u) / 15.0;
}
`);

/**
 * A local light's maps (wave 4, T23) and their lookups, one text for marking, the projection and the forward lookup
 * (`receiver.ts`, ADR 0782 §5 "Forward lookups"). Needs `PAGE_MATH`.
 * - `vsmLocalMap`: the map row holding world offset `d` from the light (a spot's one map, or a point light's face,
 *   `cubeFace` order). `vsmLocalTexel`: a mip's texel at clip w.
 * - `vsmLocalReaches`: whether a light record (`layout.ts`'s `LIGHT`) shadows a point at offset `d`: it has maps this
 *   frame (`firstMap` not `NONE`) and the point is within its range. Otherwise the light is lit, never black.
 * - `vsmLocalPageTexel`: where ndc point `ndc` falls in its page (`vsmNdcPage`'s `x`, `y`) of mip `mip`, in texels from
 *   the page's top-left (the pool's rows run down, ndc y up).
 * - `vsmBilinear`: a 2 × 2 compare's visibility: the four texels' lit (1) or shadowed (0) as x (0, 0), y (1, 0),
 *   z (0, 1), w (1, 1), weighted by the fraction `f` past the first.
 */
export const VSM_LOCAL_MAPS: ShaderSource = shaderSource(/* KSL */ `
FN(KI, vsmLocalMap, KI firstMap, KI kind, KV3 d) {
  return select(firstMap, firstMap + vsmCubeFace(d), kind == ${MAP_KIND.POINT});
}
FN(KF, vsmLocalTexel, KF texel, KF w, KI mip) {
  return texel * w * exp2(KF(mip));
}
FN(KB, vsmLocalReaches, KU firstMap, KV3 d, KF range) {
  return firstMap != ${NONE}u && dot(d, d) <= range * range;
}
FN(KV2, vsmLocalPageTexel, KV2 ndc, KI mip, KI x, KI y) {
  VAR(KV2, uv) = (ndc * 0.5 + 0.5) * KF(vsmMipPages(mip)) - KV2(KF(x), KF(y));
  return KV2(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0;
}
FN(KF, vsmBilinear, KV4 lit, KV2 f) {
  return mix(mix(lit.x, lit.y, f.x), mix(lit.z, lit.w, f.x), f.y);
}
`);

export const VSM_RULES: ShaderSource = shaderSource(
  PAGE_MATH,
  VSM_LOCAL_MASK,
  VSM_LOCAL_MAPS,
  /* KSL */ `
FN(KB, vsmMarked, KI x, KI y, KI frame, KI stride) {
  if (stride <= 1) {
    return true;
  }
  VAR(KI, o) = frame & 3;
  VAR(KI, dx) = (o ^ (o >> 1)) & 1;
  VAR(KI, dy) = o >> 1;
  return (x & 1) == dx && (y & 1) == dy;
}
FN(KB, vsmIsSurface, KF z, KF far) {
  return z > 0.0 && z < far;
}
// A texel's ndc along one axis of the viewport. Rows count up from the bottom of the view (ADR 0810): Babylon's WebGPU
// render targets, the view depth among them, store the image Y-flipped (WebGL's texture convention).
FN(KF, vsmPixelNdc, KF p, KF origin, KF size) {
  return 2.0 * (p + 0.5 - origin) / size - 1.0;
}
FN(KF, vsmForward, KF z, KF ndc, KV4 k) {
  return z * (k.x + k.y * ndc) + k.z + k.w * ndc;
}
FN(KF, vsmFootprint, KF z, KF footprint, KF base) {
  return z * footprint + base;
}
// ADR 0812: volumetric fog's froxels. The view depth at slice coordinate w of a grid of \`slices\` from \`start\` to \`end\`
// (\`volumetricGrid.ts\`'s \`sliceDepth\`, Unreal's distribution with scale \`distribution\`), and a froxel's width at
// depth z: its column's share of the view across, from \`vsmForward\`'s x terms (\`k\`). \`vsmSliceScale\` is the grid's
// part of the depth, the same for every slice, so a walk down a column works it out once (\`vsmSliceAt\`).
FN(KF, vsmSliceScale, KF slices, KF start, KF end, KF distribution) {
  return (exp2(slices / distribution) - 1.0) / max(end - start, 1e-6);
}
FN(KF, vsmSliceAt, KF w, KF start, KF distribution, KF scale) {
  return start + (exp2(w / distribution) - 1.0) / scale;
}
FN(KF, vsmSliceDepth, KF w, KF slices, KF start, KF end, KF distribution) {
  return vsmSliceAt(w, start, distribution, vsmSliceScale(slices, start, end, distribution));
}
FN(KF, vsmFroxelFootprint, KF z, KV4 k, KF columns) {
  return 2.0 * abs(z * k.y + k.w) / max(columns, 1.0);
}
FN(KB, vsmTileHit, KV4 rect, KV4 tile, KF near, KF far, KF depthMin, KF depthMax) {
  if (rect.x >= tile.z || rect.z <= tile.x || rect.y >= tile.w || rect.w <= tile.y) {
    return false;
  }
  return far >= depthMin && near <= depthMax;
}
FN(KI, vsmCoarseOffset, KI lane, KI axis) {
  return select(lane & 7, lane >> 3, axis == 1) - 4;
}
FN(KU, vsmAfterFrame, KU word, KB invalidate) {
  VAR(KU, w) = word & ~${RENDERED | MOVERS}u;
  if ((word & ${MOVER}u) != 0u) {
    w = w | ${MOVER_LAST}u;
  }
  if (invalidate) {
    w = w & ~${VALID}u;
  }
  return w;
}
FN(KB, vsmScrolledOut, KI slot, KI origin, KI previous) {
  return vsmSlotPage(slot, origin) != vsmSlotPage(slot, previous);
}
FN(KI, vsmEntryList, KU word) {
  if ((word & ${ALLOCATED}u) == 0u) {
    return ${LISTS.NEED};
  }
  if ((word & ${VALID | RENDERED}u) == 0u) {
    return ${LISTS.DRAW};
  }
  return -1;
}
FN(KB, vsmComposes, KU word) {
  return (word & ${MOVERS}u) != 0u;
}
FN(KB, vsmComposable, KU word) {
  return (word & ${ALLOCATED | VALID}u) == ${ALLOCATED | VALID}u;
}
FN(KI, vsmTakeFree, KI i, KI free) {
  return select(-1, free - 1 - i, i < free);
}
FN(KI, vsmTakeReclaim, KI i, KI free, KI reclaim) {
  VAR(KI, j) = i - free;
  return select(-1, j, j >= 0 && j < reclaim);
}
FN(KU, vsmAllocated, KU word, KU page) {
  return (word & ${MOVERS}u) | ${ALLOCATED}u | page;
}
FN(KU, vsmEvicted, KU word) {
  return (word & ${MOVERS}u) | ${NO_PAGE}u;
}
FN(KU, vsmFreeAfter, KU free, KU need) {
  return free - min(free, need);
}
FN(KI, vsmRenderRank, KI kind, KI rankBase, KI index) {
  if (kind == ${MAP_KIND.SUN}) {
    return vsmRankOf(rankBase, 0);
  }
  return vsmRankOf(rankBase, vsmEntryMip(index));
}
FN(KB, vsmRenderTaken, KU position, KU pagesPerFrame) {
  return position < pagesPerFrame;
}
FN(KU, vsmGroupsX, KU n) {
  VAR(KU, g) = (n + ${WORKGROUP - 1}u) / ${WORKGROUP}u;
  return min(g, ${MAX_GROUPS}u);
}
FN(KU, vsmGroupsY, KU n) {
  VAR(KU, x) = vsmGroupsX(n);
  if (x == 0u) {
    return 1u;
  }
  return ((n + ${WORKGROUP - 1}u) / ${WORKGROUP}u + x - 1u) / x;
}
FN(KU, vsmDirtyKeep, KU kind) {
  return select(~${VALID}u, 4294967295u, kind == ${DIRTY_KIND.MOVER}u);
}
FN(KU, vsmDirtyAdd, KU kind) {
  return select(0u, ${MOVER}u, kind == ${DIRTY_KIND.MOVER}u);
}
FN(KI, vsmClusterPairSlot, KU x, KU y, KU rendered, KU stillFirst, KU stillCount, KU movingFirst, KU movingCount) {
  if (y < rendered) {
    if (x >= stillCount) {
      return -1;
    }
    return KI(stillFirst + x);
  }
  if (x >= movingCount) {
    return -1;
  }
  return KI(movingFirst + x);
}
FN(KU, vsmClusterPairPool, KU y, KU rendered) {
  return select(${PAIR_POOL.COMPOSITE}u, ${PAIR_POOL.STATIC}u, y < rendered);
}
FN(KI, vsmClusterPairAt, KU pool, KU at, KU capacity) {
  VAR(KU, room) = capacity / 2u;
  if (at >= room) {
    return -1;
  }
  if (pool == ${PAIR_POOL.STATIC}u) {
    return KI(at);
  }
  return KI(room + at);
}
FN(KU, vsmClusterPairDrawn, KU reserved, KU capacity) {
  return min(reserved, capacity / 2u);
}
FN(KU, vsmClusterPairGroups, KU still, KU moving) {
  return vsmGroupsX(max(still, moving));
}
FN(KU, vsmClusterPairRows, KU rendered, KU composed, KU still, KU moving) {
  if (moving > 0u && composed > 0u) {
    return min(rendered + composed, ${MAX_GROUPS}u);
  }
  if (still > 0u) {
    return min(rendered, ${MAX_GROUPS}u);
  }
  return 0u;
}
FN(KB, vsmCasterTakes, KU flags, KU pool) {
  VAR(KU, need) = ${CASTER_FLAGS.LIVE | CASTER_FLAGS.CASTS}u;
  if ((flags & need) != need || (flags & ${CASTER_FLAGS.HIDDEN}u) != 0u) {
    return false;
  }
  return ((flags & ${CASTER_FLAGS.MOVER}u) != 0u) == (pool == ${PAIR_POOL.COMPOSITE}u);
}
FN(KB, vsmLevelTakes, KU levels, KU kind, KU level) {
  if (kind != ${MAP_KIND.SUN}u) {
    return (levels & ${CASTER_LEVELS.SUN_ALONE}u) == 0u;
  }
  VAR(KU, past) = (levels >> ${CASTER_LEVELS.PAST_SHIFT}u) & ${CASTER_LEVELS.MASK}u;
  return level >= (levels & ${CASTER_LEVELS.MASK}u) && (past == 0u || level < past);
}
FN(KU, vsmUnfilled, KU word) {
  return word & ~${VALID | RENDERED}u;
}
// How many texels of its page a caster's shadow may be off by, when its surface is off by \`error\` metres somewhere in a
// sphere: across a sun level, whose texels are all \`texel\` metres; in mip \`mip\` of a local map (columns \`c0\` to \`c3\`,
// \`texel\` metres a metre of clip w), at the sphere's least w and the least cosine of the angles its points are seen at,
// no angle past the map's corner, for a perspective stretches what is off its axis.
FN(KF, vsmErrorTexels, KV4 c0, KV4 c1, KV4 c2, KV4 c3, KU kind, KF texel, KI mip, KV3 centre, KF radius, KF error) {
  if (kind == ${MAP_KIND.SUN}u) {
    return error / texel;
  }
  VAR(KV4, p) = c0 * centre.x + c1 * centre.y + c2 * centre.z + c3;
  VAR(KF, scale2) = c0.x * c0.x + c1.x * c1.x + c2.x * c2.x;
  VAR(KF, beside2) = (p.x * p.x + p.y * p.y) / scale2;
  VAR(KF, far2) = p.w * p.w + beside2;
  VAR(KF, tangent2) = far2 - radius * radius;
  VAR(KF, cosine) = 1.0 / sqrt(1.0 + 2.0 / scale2);
  if (tangent2 > 0.0) {
    cosine = max(cosine, (p.w * sqrt(tangent2) - sqrt(beside2) * radius) / far2);
  }
  return error / (texel * exp2(KF(mip)) * max(p.w - radius, ${LOCAL_NEAR}) * cosine);
}
FN(KB, vsmBigEnough, KV3 lo, KV3 hi, KV3 eye, KF minSize) {
  if (minSize <= 0.0) {
    return true;
  }
  VAR(KV3, extent) = (hi - lo) * 0.5;
  VAR(KV3, away) = lo + extent - eye;
  return dot(extent, extent) >= minSize * minSize * dot(away, away);
}
FN(KB, vsmOverlaps, KV4 a, KV4 b) {
  return a.x < b.z && b.x < a.z && a.y < b.w && b.y < a.w;
}
FN(KF, vsmNoise, KF x, KF y, KU frame) {
  VAR(KF, f) = KF(frame % 64u) * 5.588238;
  return fract(52.9829189 * fract(0.06711056 * (x + f) + 0.00583715 * (y + f)));
}
FN(KB, vsmTraces, KU rays, KF tanHalf) {
  return rays > 0u && tanHalf > 0.0;
}
FN(KV2, vsmRayOffset, KU ray, KU rays, KF noise, KF tanHalf) {
  VAR(KF, r) = sqrt((KF(ray) + 0.5) / KF(rays)) * tanHalf;
  VAR(KF, a) = 6.2831853 * noise + KF(ray) * 2.3999632;
  return KV2(cos(a), sin(a)) * r;
}
FN(KF, vsmRayLength, KF height, KF shortest) {
  return max(height, shortest);
}
FN(KF, vsmRayStep, KU k, KU steps, KF jitter, KF shortest, KF longest) {
  VAR(KF, t) = (KF(k) + jitter) / KF(steps);
  return shortest * pow(longest / shortest, t);
}
FN(KB, vsmRayBlocked, KF rayDepth, KF stored) {
  return rayDepth > stored;
}
FN(KF, vsmRayReach, KF tanHalf, KF longest, KF texel) {
  return tanHalf * longest / texel;
}
FN(KB, vsmRaysClear, KF receiver, KF nearest) {
  return receiver <= nearest;
}
FN(KF, vsmRaysLit, KU blocked, KU rays) {
  return 1.0 - KF(blocked) / KF(max(rays, 1u));
}
// Adaptive ray count (ADR 0821 gap 28): the rays shot first; the rest follow only where these disagree.
FN(KU, vsmRayProbes, KU rays) {
  if (rays >= 8u) {
    return 3u;
  }
  if (rays >= 4u) {
    return 2u;
  }
  return rays;
}
// The k-th ray shot is the spiral's ray from the rim inward, so the probes lie on the disc's edge.
FN(KU, vsmRayOrder, KU k, KU rays) {
  return rays - min(k, rays - 1u) - 1u;
}
// Whether the rays shot so far (the probes, all lit or all blocked) settle the pixel without the rest.
FN(KB, vsmRaysSettled, KU shot, KU blocked, KU rays) {
  return shot == vsmRayProbes(rays) && shot < rays && (blocked == 0u || blocked == shot);
}
FN(KF, vsmLocalTanHalf, KF radius, KF distance, KF widest) {
  if (radius <= 0.0 || distance <= 0.0) {
    return 0.0;
  }
  return min(radius / distance, widest);
}
FN(KF, vsmLocalRayLength, KF distance, KF near, KF shortest) {
  return max(distance - near, shortest);
}
FN(KU, vsmCacheState, KU word, KB composite) {
  if (composite) {
    return ${VSM_CACHE.COMPOSITE}u;
  }
  if ((word & ${RENDERED}u) != 0u) {
    return ${VSM_CACHE.DRAWN}u;
  }
  return ${VSM_CACHE.CACHED}u;
}
FN(KU, vsmDebugCode, KU state, KU page) {
  return state | (((page * 37u) % 64u) << 2u);
}
`,
);
