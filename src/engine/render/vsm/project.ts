/**
 * The projection of the virtual shadow maps (ADR 0782 §5, wave-2 task T14): per view, after marking and the raster and
 * before the render pass, the sun's hard shadow of every pixel of the view's depth into a mask the lit materials read
 * (`contactShadowMaterial.ts`'s `lightShadow`). Renderer-neutral: a raw device, the core's buffers and the raster's
 * pools. Internal: not public API.
 *
 * Two compute passes a view:
 * 1. **Min/max** (Sundial `minmax.ts`): for each page drawn for this view (the render list, static pool) and each page
 *    composed (the compose list, composite pool), the min and max depth of every 4 × 4 texel block, into a buffer of
 *    `vec2f` per block of its pool (ADR 0782 §3; a storage buffer, not an `rg32float` texture: the projection reads it
 *    with plain indexing). One workgroup a page, dispatched directly over the lists' capacities, idle past their counts.
 * 2. **Projection**, one invocation a pixel of the internal viewport (8 × 8 workgroups): the world position from the
 *    view depth (marking's rays, `vsmForward`), the geometric normal from the neighbouring depths (the nearer of each
 *    pair of neighbours, so silhouettes don't bend it; the geometry pass's normal texture is optional, 0743), the sun
 *    level from the footprint (marking's rule, `vsmSunLevel`) and the first level from there whose page is allocated
 *    and valid (coarse pages are always resident, so a pixel inside `shadowDistance` always finds one; past every
 *    level it reads lit). The receiver moves along its normal by `normalBias` texels of that level plus the Light's
 *    `shadowNormalBias` metres, and compares one texel of depth closer (ADR 0782 §5 "Bias"). The page is the entry's
 *    composite page when this view composed it (checked against the compose list, so a stale index of an entry not
 *    requested this frame is never read), else its static page.
 *
 * **The hard filter** (`shadowQuality: "pcf"`, or a tier without soft shadows): a 3 × 3 PCF of bilinear compares as
 * 4 × 4 point loads with separable weights (1 − f, 1, 1, f) / 3 (Sundial's ruling 3), clamped inside the page so it
 * never reads a neighbour's texels, skipped where the 4 × 4 blocks under the taps are wholly nearer or farther than
 * the receiver.
 *
 * **SMRT** (`shadowQuality: "pcss"` where the tier has soft shadows; wave 3, T16; ADR 0782 §5): the tier's `sunRays`
 * rays from the receiver toward points on the sun's disc (a cone of `lightSize × shadowSoftness` degrees, at most
 * `VSM_MAX_CONE_DEGREES`; golden-angle spiral rotated by interleaved gradient noise that turns each frame, as 0688's
 * contact shadows), each marched in `sunSteps` steps spaced geometrically from two texels above the receiver to the
 * casters' nearest depth (`MAP.CASTERS_NEAR`), jittered per ray. A step reads one texel at the receiver's level, or
 * the first coarser level with a page, and blocks the ray where it is behind the stored depth by more than one texel.
 * Visibility is the share of rays not blocked. Pixels whose rays' reach lies in their page over blocks wholly behind
 * them skip the rays (lit). Every decision is a KSL rule in `rules.ts` (`vsmNoise`, `vsmRayOffset`, `vsmRayStep`,
 * `vsmRayBlocked`, …), tested as JavaScript. The ray and step counts are ADR 0782 §9's defaults: G0's spike S3 never
 * ran, so they are to be tuned on a GPU.
 *
 * The mask is `rgba8unorm` (r: the sun; for the debug views (T18, `babylon/virtualShadowDebugView.ts`), g the share of
 * SMRT rays that ran, b the level read (1 at the first, 0 for none), a the page's cache state and a hash of its physical
 * page (`rules.ts`'s `vsmDebugCode`); `r8unorm` has no storage form in WebGPU, ADR 0782 §5 names `vsmSun` `r8unorm`),
 * one per view at the view depth's size; pixels with no surface read 1 (r) and 0 (g, b, a).
 *
 * References: Sundial (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`) `src/core/minmax.ts:1-20`, ruling 3
 * (separable PCF); Unreal Engine's VSM documentation (normal bias in texels of the level read; SMRT's rays, samples per
 * ray and clamps, `r.Shadow.Virtual.SMRT.*`; Unreal's source was not read); Blender EEVEE's shadow tracing
 * (`eevee_shadow_tracing.bsl.hh`, GPL: the idea of rays and steps through the map only, nothing ported); Jimenez,
 * "Next Generation Post Processing in Call of Duty: Advanced Warfare" (SIGGRAPH 2014): interleaved gradient noise.
 */
import type { ShadowFilter } from "../lights/lightRules";
import type { VirtualShadowTier } from "../lights/virtualShadowRules";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { VirtualShadows, VsmViewId } from "./index";
import { vsmWgsl } from "./layout";
import { PAGE_TEXELS } from "./pageMath";
import type { VsmRaster } from "./raster";
import { VSM_RULES } from "./rules";

/** What one view's projection reads (the same view packing as `VsmViewState`). */
export interface VsmProjectView {
  /** The view depth (linear view z, `far` where nothing was drawn): a `texture_2d<f32>` view, unfilterable. */
  readonly depth: unknown;
  readonly depthWidth: number;
  readonly depthHeight: number;
  /** The internal viewport in depth texels: x, y, width, height (y down). */
  readonly viewport: ArrayLike<number>;
  /** View to world, with z along the view (column-major). */
  readonly toWorld: ArrayLike<number>;
  /** `contactShadowMarch.ts`'s rays: x = (z·(k.x + k.y·ndc) + k.z + k.w·ndc), likewise y. */
  readonly rayX: ArrayLike<number>;
  readonly rayY: ArrayLike<number>;
  readonly far: number;
  /** Metres a pixel spans per metre of view depth, and at depth 0 (the marking's footprint). */
  readonly footprint: number;
  readonly footprintBase: number;
}

/** The sun's settings for the projection (`VirtualShadowRequest`'s). */
export interface VsmProjectSun {
  /** The Light's `shadowNormalBias`, metres. */
  readonly normalBias: number;
  /** `pcss` traces SMRT rays (the tier's `sunRays` × `sunSteps`); `pcf` is the hard 3 × 3 filter. */
  readonly filter: ShadowFilter;
  /** The sun's cone in degrees (`lightSize × shadowSoftness`, ADR 0688); 0 is a hard shadow. */
  readonly softness: number;
  /** The frame's number: the rays' noise turns each frame, for the upscaler's accumulation to resolve. */
  readonly frame: number;
}

/** A view's mask: `rgba8unorm`, r the sun; g, b and a for the debug views (the head of this file). */
export interface VsmMask {
  readonly texture: unknown;
  readonly view: unknown;
  readonly width: number;
  readonly height: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface ComputeDevice extends GpuDevice {
  createTexture(d: any): any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** GPUTextureUsage. */
const TEXTURE = { TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08 } as const;
/** GPUBufferUsage. */
const BUFFER = { UNIFORM: 0x40, COPY_DST: 0x08, STORAGE: 0x80 } as const;
const COMPUTE = 0x4;
/** A view's uniform slot. */
const SLOT_BYTES = 256;
/** `VsmProjectParams`'s words. */
const PARAM_WORDS = 48;
/** Texels a min/max block has a side. */
const BLOCK = 4;
/** Blocks a page has a side. */
const PAGE_BLOCKS = PAGE_TEXELS / BLOCK;
/** Texels of normal offset per level texel (Unreal's `r.Shadow.Virtual.NormalBias`). */
export const VSM_NORMAL_BIAS = 0.5;
/**
 * The widest sun cone SMRT traces, in degrees (Unreal clamps SMRT's ray angle too, `r.Shadow.Virtual.SMRT.*`): a
 * Light's `shadowSoftness` past it would spread rays over more pages than a frame can afford. To tune on a GPU.
 */
export const VSM_MAX_CONE_DEGREES = 10;
/** The rays' reach in texels past which the min/max skip isn't tried (it would read too many blocks). */
const SKIP_REACH = 12;

const PARAMS_WGSL = /* wgsl */ `
struct VsmProjectParams {
  toWorld: mat4x4f,
  rayX: vec4f,
  rayY: vec4f,
  viewport: vec4u,
  far: f32,
  footprint: f32,
  footprintBase: f32,
  sunBias: f32,
  sunMap: u32,
  sunLevels: u32,
  normalBias: f32,
  lightBias: f32,
  staticColumns: u32,
  compositeColumns: u32,
  staticPages: u32,
  compositePages: u32,
  eye: vec4f,
  rays: u32,
  steps: u32,
  tanHalf: f32,
  frame: u32,
}
`;

/** Shared by both kernels: the pages' block indices. */
const BLOCKS_WGSL = /* wgsl */ `
/** Block (bx, by) of physical page \`page\`: pages in order, each ${PAGE_BLOCKS} × ${PAGE_BLOCKS} blocks row by row. */
fn vsmBlock(page: u32, bx: u32, by: u32) -> u32 {
  return page * ${PAGE_BLOCKS * PAGE_BLOCKS}u + by * ${PAGE_BLOCKS}u + bx;
}

fn vsmPoolOrigin(page: u32, columns: u32) -> vec2u {
  return vec2u(page % columns, page / columns) * ${PAGE_TEXELS}u;
}
`;

const MINMAX_WGSL = [
  vsmWgsl(),
  PARAMS_WGSL,
  `@group(0) @binding(0) var<uniform> params: VsmProjectParams;
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(4) var<storage, read_write> staticMinMax: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> compositeMinMax: array<vec2f>;
@group(0) @binding(6) var staticPool: texture_depth_2d;
@group(0) @binding(7) var compositePool: texture_depth_2d;`,
  BLOCKS_WGSL,
  `
/** One workgroup a page: y 0 the render list's (static pool), y 1 the compose list's (composite pool, page = index). */
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let composite = group.y == 1u;
  let l = select(VSM_LIST_RENDER, VSM_LIST_COMPOSE, composite);
  if (group.x >= lists[l].count) { return; }
  var page = group.x;
  var columns = params.compositeColumns;
  if (!composite) {
    page = pageTable[items[lists[l].first + group.x].entry].staticPage & VSM_PAGE_MASK;
    columns = params.staticColumns;
  }
  let origin = vsmPoolOrigin(page, columns);
  for (var b = lane; b < ${PAGE_BLOCKS * PAGE_BLOCKS}u; b += 64u) {
    let bx = b % ${PAGE_BLOCKS}u;
    let by = b / ${PAGE_BLOCKS}u;
    var lo = 1.0;
    var hi = 0.0;
    for (var t = 0u; t < ${BLOCK * BLOCK}u; t++) {
      let at = origin + vec2u(bx * ${BLOCK}u + (t & ${BLOCK - 1}u), by * ${BLOCK}u + t / ${BLOCK}u);
      var d = 0.0;
      if (composite) { d = textureLoad(compositePool, at, 0); } else { d = textureLoad(staticPool, at, 0); }
      lo = min(lo, d);
      hi = max(hi, d);
    }
    if (composite) { compositeMinMax[vsmBlock(page, bx, by)] = vec2f(lo, hi); } else { staticMinMax[vsmBlock(page, bx, by)] = vec2f(lo, hi); }
  }
}
`,
].join("\n\n");

const PROJECT_WGSL = [
  vsmWgsl(),
  VSM_RULES.text("wgsl"),
  PARAMS_WGSL,
  `@group(0) @binding(0) var<uniform> params: VsmProjectParams;
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(4) var<storage, read> maps: array<VsmMap>;
@group(0) @binding(5) var<storage, read> staticMinMax: array<vec2f>;
@group(0) @binding(6) var<storage, read> compositeMinMax: array<vec2f>;
@group(0) @binding(7) var staticPool: texture_depth_2d;
@group(0) @binding(8) var compositePool: texture_depth_2d;
@group(1) @binding(0) var depth: texture_2d<f32>;
@group(1) @binding(1) var mask: texture_storage_2d<rgba8unorm, write>;`,
  BLOCKS_WGSL,
  `
/** The view position of pixel (px, py) at view depth z (marking's rays). */
fn vsmViewPosition(px: f32, py: f32, z: f32) -> vec3f {
  let size = vec2f(f32(params.viewport.z), f32(params.viewport.w));
  let nx = vsmPixelNdc(px, f32(params.viewport.x), size.x, false);
  let ny = vsmPixelNdc(py, f32(params.viewport.y), size.y, true);
  return vec3f(vsmForward(z, nx, params.rayX), vsmForward(z, ny, params.rayY), z);
}

/** Depth at (x, y), or 0 outside the viewport (no surface). */
fn vsmDepthAt(x: i32, y: i32) -> f32 {
  let v = vec4i(params.viewport);
  if (x < v.x || y < v.y || x >= v.x + v.z || y >= v.y + v.w) { return 0.0; }
  return textureLoad(depth, vec2i(x, y), 0).r;
}

/** The neighbour along one axis nearer in depth to z (a surface's own), as a view-space difference toward +axis. */
fn vsmTangent(c: vec3f, z: f32, x: i32, y: i32, dx: i32, dy: i32) -> vec3f {
  let za = vsmDepthAt(x + dx, y + dy);
  let zb = vsmDepthAt(x - dx, y - dy);
  let okA = vsmIsSurface(za, params.far);
  let okB = vsmIsSurface(zb, params.far);
  if (okA && (!okB || abs(za - z) <= abs(zb - z))) {
    return vsmViewPosition(f32(x + dx), f32(y + dy), za) - c;
  }
  if (okB) { return c - vsmViewPosition(f32(x - dx), f32(y - dy), zb); }
  return vec3f(0.0);
}

struct VsmLookup {
  /** The page's texel origin in its pool, and the physical page. */
  origin: vec2u,
  page: u32,
  composite: bool,
  /** The point in the page: texels (x right, y down), and its depth (one texel of depth nearer: the bias). */
  texel: vec2f,
  depth: f32,
  /** The level read and its map row. */
  level: i32,
  map: u32,
  /** The entry's static word (its flags, for the debug views' cache state). */
  word: u32,
}

/** The first sun level and the last. */
fn vsmFirstLevel() -> i32 {
  return i32(maps[params.sunMap].level);
}

/** Level k's page under world point w (map row m), when allocated and valid: fills o. */
fn vsmSunPageAt(k: i32, w: vec3f, o: ptr<function, VsmLookup>) -> bool {
  let m = params.sunMap + u32(k - vsmFirstLevel());
  let texel = vsmLevelTexel(k);
  let p = maps[m].toLight * vec4f(w, 1.0);
  let width = vsmLevelPageWidth(k);
  let x = i32(floor(p.x / width));
  let y = i32(floor(p.y / width));
  if (!vsmInWindow(x, maps[m].originX) || !vsmInWindow(y, maps[m].originY)) { return false; }
  let entry = maps[m].table + u32(vsmSunEntry(x, y));
  let word = pageTable[entry].staticPage;
  if ((word & (VSM_ALLOCATED | VSM_VALID)) != (VSM_ALLOCATED | VSM_VALID)) { return false; }
  let c = pageTable[entry].composite;
  let composite = c != VSM_NO_PAGE && c < lists[VSM_LIST_COMPOSE].count && items[lists[VSM_LIST_COMPOSE].first + c].entry == entry;
  (*o).composite = composite;
  if (composite) {
    (*o).page = c;
    (*o).origin = vsmPoolOrigin(c, params.compositeColumns);
  } else {
    (*o).page = word & VSM_PAGE_MASK;
    (*o).origin = vsmPoolOrigin((*o).page, params.staticColumns);
  }
  let uv = p.xy / width - vec2f(f32(x), f32(y));
  (*o).texel = vec2f(uv.x, 1.0 - uv.y) * ${PAGE_TEXELS}.0;
  let range = maps[m].depthFar - maps[m].depthNear;
  (*o).depth = (p.z - maps[m].depthNear) / range - texel / range;
  (*o).level = k;
  (*o).map = m;
  (*o).word = word;
  return true;
}

/**
 * The page the receiver reads: from the footprint's level, walking coarser to the first page there is (the coarse
 * pages are always resident), its world point moved along the normal by \`normalBias\` texels of that level plus the
 * Light's \`shadowNormalBias\` metres (\`biased\`). False past every level (it reads lit).
 */
fn vsmSunLookup(world: vec3f, normal: vec3f, footprint: f32, biased: ptr<function, vec3f>, found: ptr<function, bool>) -> VsmLookup {
  var o: VsmLookup;
  *found = false;
  if (params.sunLevels == 0u) { return o; }
  let first = vsmFirstLevel();
  let last = first + i32(params.sunLevels) - 1;
  var k = vsmSunLevel(footprint, first, last, params.sunBias);
  loop {
    if (k > last) { return o; }
    let w = world + normal * (params.normalBias * vsmLevelTexel(k) + params.lightBias);
    if (vsmSunPageAt(k, w, &o)) {
      *biased = w;
      *found = true;
      return o;
    }
    k += 1;
  }
  return o;
}

/** The stored depth under a ray point at level k or the first coarser level with a page; false past every level. */
fn vsmRayLookup(k0: i32, w: vec3f, q: ptr<function, VsmLookup>) -> bool {
  let last = vsmFirstLevel() + i32(params.sunLevels) - 1;
  for (var k = k0; k <= last; k++) {
    if (vsmSunPageAt(k, w, q)) { return true; }
  }
  return false;
}

fn vsmPoolDepth(o: VsmLookup, t: vec2i) -> f32 {
  let at = vec2i(o.origin) + clamp(t, vec2i(0), vec2i(${PAGE_TEXELS - 1}));
  if (o.composite) { return textureLoad(compositePool, at, 0); }
  return textureLoad(staticPool, at, 0);
}

/** The blocks' min and max depth under texels lo…hi of the page (clamped). */
fn vsmBlocksRange(o: VsmLookup, lo: vec2i, hi: vec2i) -> vec2f {
  let a = vec2u(clamp(lo, vec2i(0), vec2i(${PAGE_TEXELS - 1}))) / ${BLOCK}u;
  let b = vec2u(clamp(hi, vec2i(0), vec2i(${PAGE_TEXELS - 1}))) / ${BLOCK}u;
  var r = vec2f(1.0, 0.0);
  for (var by = a.y; by <= b.y; by++) {
    for (var bx = a.x; bx <= b.x; bx++) {
      var m = vec2f(0.0, 1.0);
      if (o.composite) { m = compositeMinMax[vsmBlock(o.page, bx, by)]; } else { m = staticMinMax[vsmBlock(o.page, bx, by)]; }
      r = vec2f(min(r.x, m.x), max(r.y, m.y));
    }
  }
  return r;
}

/** A 3 × 3 PCF of bilinear compares: 4 × 4 point loads, separable weights (1 − f, 1, 1, f) / 3. */
fn vsmPcf(o: VsmLookup) -> f32 {
  let t = o.texel - 0.5;
  let base = vec2i(floor(t)) - vec2i(1);
  let f = t - floor(t);
  let range = vsmBlocksRange(o, base, base + vec2i(3));
  if (o.depth <= range.x) { return 1.0; }
  if (o.depth > range.y) { return 0.0; }
  let wx = array<f32, 4>(1.0 - f.x, 1.0, 1.0, f.x);
  let wy = array<f32, 4>(1.0 - f.y, 1.0, 1.0, f.y);
  var sum = 0.0;
  for (var j = 0; j < 4; j++) {
    var row = 0.0;
    for (var i = 0; i < 4; i++) {
      row += wx[i] * select(0.0, 1.0, o.depth <= vsmPoolDepth(o, base + vec2i(i, j)));
    }
    sum += wy[j] * row;
  }
  return sum / 9.0;
}

/**
 * SMRT (ADR 0782 §5): \`params.rays\` rays from the receiver (at \`biased\`, read at \`o\`) toward points on the sun's
 * disc, each marched in \`params.steps\` steps from two texels above the receiver to the casters' nearest depth, spaced
 * geometrically and jittered; a ray is blocked where a step is behind the stored depth (by more than the one texel of
 * \`depth\`'s bias). Each step reads the receiver's level, or the first coarser level with a page. Skipped (lit, no rays)
 * where the 4 × 4 blocks under the rays' reach in the receiver's page are all behind the receiver. Returns the
 * visibility and the rays that ran.
 */
fn vsmSmrt(o: VsmLookup, biased: vec3f, px: f32, py: f32) -> vec2f {
  let m = o.map;
  let texel = vsmLevelTexel(o.level);
  let p = maps[m].toLight * vec4f(biased, 1.0);
  let shortest = 2.0 * texel;
  let longest = vsmRayLength(p.z - maps[m].castersNear, shortest);
  let reach = i32(ceil(vsmRayReach(params.tanHalf, longest, texel)));
  let c = vec2i(floor(o.texel));
  if (reach <= ${SKIP_REACH} && all(c - vec2i(reach) >= vec2i(0)) && all(c + vec2i(reach) <= vec2i(${PAGE_TEXELS - 1}))) {
    let range = vsmBlocksRange(o, c - vec2i(reach), c + vec2i(reach));
    if (vsmRaysClear(o.depth, range.x)) { return vec2f(1.0, 0.0); }
  }
  // World directions from the receiver's level's basis: light x, y across, z along the light (toward it is −z).
  let basis = mat3x3f(maps[m].toLight[0].xyz, maps[m].toLight[1].xyz, maps[m].toLight[2].xyz);
  let toWorld = transpose(basis);
  let noise = vsmNoise(px, py, params.frame);
  let jitter = vsmNoise(py, px, params.frame + 17u);
  var blocked = 0u;
  for (var r = 0u; r < params.rays; r++) {
    let offset = vsmRayOffset(r, params.rays, noise, params.tanHalf);
    let direction = toWorld * vec3f(offset.x, offset.y, -1.0);
    let j = fract(jitter + f32(r) * 0.618034);
    for (var s = 0u; s < params.steps; s++) {
      let w = biased + direction * vsmRayStep(s, params.steps, j, shortest, longest);
      var q: VsmLookup;
      if (vsmRayLookup(o.level, w, &q) && vsmRayBlocked(q.depth, vsmPoolDepth(q, vec2i(floor(q.texel))))) {
        blocked += 1u;
        break;
      }
    }
  }
  return vec2f(vsmRaysLit(blocked, params.rays), 1.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.viewport.z || id.y >= params.viewport.w) { return; }
  let px = i32(params.viewport.x + id.x);
  let py = i32(params.viewport.y + id.y);
  let z = textureLoad(depth, vec2i(px, py), 0).r;
  var sun = 1.0;
  var ran = 0.0;
  var level = 0.0;
  var code = 0.0;
  if (vsmIsSurface(z, params.far)) {
    let c = vsmViewPosition(f32(px), f32(py), z);
    let world = (params.toWorld * vec4f(c, 1.0)).xyz;
    var n = cross(vsmTangent(c, z, px, py, 0, 1), vsmTangent(c, z, px, py, 1, 0));
    var normal = vec3f(0.0);
    if (dot(n, n) > 0.0) {
      // Toward the eye, in world space (toWorld has no scale, so it turns directions as it turns points).
      n = normalize((params.toWorld * vec4f(n, 0.0)).xyz);
      normal = select(n, -n, dot(n, params.eye.xyz - world) < 0.0);
    }
    var found = false;
    var biased = world;
    let o = vsmSunLookup(world, normal, vsmFootprint(z, params.footprint, params.footprintBase), &biased, &found);
    if (found) {
      if (vsmTraces(params.rays, params.tanHalf)) {
        let traced = vsmSmrt(o, biased, f32(px), f32(py));
        sun = traced.x;
        ran = traced.y;
      } else {
        sun = vsmPcf(o);
      }
      level = f32(o.level - vsmFirstLevel() + 1) / 255.0;
      code = f32(vsmDebugCode(vsmCacheState(o.word, o.composite), o.page)) / 255.0;
    }
  }
  // g: the share of the rays that ran (the vsmRays debug view; 0 where the filter is hard or the min/max skipped them).
  // b: the level read, from 1 at the first (0: no page); a: its cache state and page hash (vsmDebugCode). The debug
  // views read them (virtualShadowDebugView.ts); the lit materials read only r.
  textureStore(mask, vec2i(px, py), vec4f(sun, ran, level, code));
}
`,
].join("\n\n");

/** One view's state. */
interface View {
  slot: number;
  mask: VsmMask | null;
  depth: unknown;
  group: unknown;
}

/** One device's projection (see the head of this file). */
export class VsmProjection {
  readonly compiled: Promise<string[]>;
  private readonly device: ComputeDevice;
  private readonly params: GpuBuffer;
  private readonly words = new ArrayBuffer(PARAM_WORDS * 4);
  private readonly f = new Float32Array(this.words);
  private readonly u = new Uint32Array(this.words);
  private readonly minmax: { pipeline: unknown; group: unknown };
  private readonly project: { pipeline: unknown; group: unknown; viewLayout: unknown };
  private readonly views: View[] = [];
  private readonly minmaxGroups: number;
  private readonly offsets: number[][];

  constructor(
    device: GpuDevice,
    private readonly shadows: VirtualShadows,
    private readonly raster: VsmRaster,
    private readonly options: { readonly tier: VirtualShadowTier; readonly views: number },
  ) {
    const d = (this.device = device as ComputeDevice);
    const tier = options.tier;
    this.params = d.createBuffer({ label: "vsm project", size: Math.max(1, options.views) * SLOT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.offsets = Array.from({ length: Math.max(1, options.views) }, (_, v) => [v * SLOT_BYTES]);
    const blocks = (pages: number) => Math.max(1, pages) * PAGE_BLOCKS * PAGE_BLOCKS * 8;
    const staticMinMax = d.createBuffer({ label: "vsm static min max", size: blocks(tier.staticPages), usage: BUFFER.STORAGE });
    const compositeMinMax = d.createBuffer({ label: "vsm composite min max", size: blocks(tier.compositePages), usage: BUFFER.STORAGE });
    this.minmaxGroups = Math.max(tier.pagesPerFrame, tier.compositePages);
    const errors: Promise<string[]>[] = [];
    const module = (label: string, code: string) => {
      const m = d.createShaderModule({ label, code });
      if (typeof m.getCompilationInfo === "function") {
        errors.push(m.getCompilationInfo().then((i: { messages: { type: string; message: string; lineNum: number }[] }) => i.messages.filter((x) => x.type === "error").map((x) => `${label} ${x.lineNum}: ${x.message}`)));
      }
      return m;
    };
    const uniform = { binding: 0, visibility: COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_WORDS * 4 } };
    const read = (binding: number) => ({ binding, visibility: COMPUTE, buffer: { type: "read-only-storage" } });
    const write = (binding: number) => ({ binding, visibility: COMPUTE, buffer: { type: "storage" } });
    const pool = (binding: number) => ({ binding, visibility: COMPUTE, texture: { sampleType: "depth" } });
    const b = shadows.buffers;
    const at = (binding: number, buffer: GpuBuffer, size?: number) => ({ binding, resource: size ? { buffer, size } : { buffer } });

    const minmaxLayout = d.createBindGroupLayout!({ entries: [uniform, read(1), read(2), read(3), write(4), write(5), pool(6), pool(7)] });
    this.minmax = {
      pipeline: d.createComputePipeline({ label: "vsm min max", layout: d.createPipelineLayout!({ bindGroupLayouts: [minmaxLayout] }), compute: { module: module("vsm min max", MINMAX_WGSL), entryPoint: "main" } }),
      group: d.createBindGroup({
        label: "vsm min max",
        layout: minmaxLayout,
        entries: [at(0, this.params, PARAM_WORDS * 4), at(1, b.lists), at(2, b.items), at(3, b.pageTable), at(4, staticMinMax), at(5, compositeMinMax), { binding: 6, resource: raster.staticPool.view }, { binding: 7, resource: raster.compositePool.view }],
      }),
    };
    const projectLayout = d.createBindGroupLayout!({ entries: [uniform, read(1), read(2), read(3), read(4), read(5), read(6), pool(7), pool(8)] });
    const viewLayout = d.createBindGroupLayout!({
      entries: [
        { binding: 0, visibility: COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 1, visibility: COMPUTE, storageTexture: { access: "write-only", format: "rgba8unorm" } },
      ],
    });
    this.project = {
      pipeline: d.createComputePipeline({ label: "vsm project", layout: d.createPipelineLayout!({ bindGroupLayouts: [projectLayout, viewLayout] }), compute: { module: module("vsm project", PROJECT_WGSL), entryPoint: "main" } }),
      group: d.createBindGroup({
        label: "vsm project",
        layout: projectLayout,
        entries: [
          at(0, this.params, PARAM_WORDS * 4),
          at(1, b.lists),
          at(2, b.items),
          at(3, b.pageTable),
          at(4, b.maps),
          at(5, staticMinMax),
          at(6, compositeMinMax),
          { binding: 7, resource: raster.staticPool.view },
          { binding: 8, resource: raster.compositePool.view },
        ],
      }),
      viewLayout,
    };
    this.compiled = Promise.all(errors).then((e) => e.flat());
    this.buffers = [this.params, staticMinMax, compositeMinMax];
  }

  private readonly buffers: GpuBuffer[];

  /**
   * View `view`'s mask, made (or made again) at `width` × `height` (the view depth's size). Its contents are this
   * frame's after `encode`.
   */
  mask(view: VsmViewId, width: number, height: number): VsmMask {
    const v = this.view(view);
    if (v.mask && v.mask.width === width && v.mask.height === height) return v.mask;
    (v.mask?.texture as { destroy(): void } | undefined)?.destroy();
    const texture = this.device.createTexture({ label: "vsm mask", size: [width, height], format: "rgba8unorm", usage: TEXTURE.STORAGE_BINDING | TEXTURE.TEXTURE_BINDING });
    v.mask = { texture, view: texture.createView({ label: "vsm mask" }), width, height };
    v.group = null;
    return v.mask;
  }

  /**
   * Records view `view`'s min/max and projection on `encoder`, after its raster (`VsmRaster.encode`). `state` is the
   * same view packing as its marking; `sun` the sun's settings. The mask must be made (`mask`) at the depth's size.
   */
  encode(encoder: GpuEncoder, view: VsmViewId, state: VsmProjectView, sun: VsmProjectSun): void {
    const v = this.view(view);
    const mask = v.mask;
    if (!mask) return;
    if (v.depth !== state.depth || !v.group) {
      v.depth = state.depth;
      v.group = this.device.createBindGroup({
        label: "vsm project view",
        layout: this.project.viewLayout,
        entries: [
          { binding: 0, resource: state.depth },
          { binding: 1, resource: mask.view },
        ],
      });
    }
    this.write(v.slot, state, sun);
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.minmax.pipeline);
    pass.setBindGroup(0, this.minmax.group, this.offsets[v.slot]);
    pass.dispatchWorkgroups(this.minmaxGroups, 2);
    pass.setPipeline(this.project.pipeline);
    pass.setBindGroup(0, this.project.group, this.offsets[v.slot]);
    pass.setBindGroup(1, v.group);
    pass.dispatchWorkgroups(Math.ceil(state.viewport[2]! / 8), Math.ceil(state.viewport[3]! / 8));
    pass.end();
  }

  /** Forgets view `view` (its mask is destroyed). */
  removeView(view: VsmViewId): void {
    const v = this.views[view];
    if (!v) return;
    (v.mask?.texture as { destroy(): void } | undefined)?.destroy();
    v.mask = null;
    v.group = null;
    v.depth = null;
  }

  dispose(): void {
    for (let i = 0; i < this.views.length; i++) this.removeView(i);
    for (const b of this.buffers) b.destroy();
  }

  private view(view: VsmViewId): View {
    let v = this.views[view];
    if (!v) {
      v = { slot: Math.min(view, this.offsets.length - 1), mask: null, depth: null, group: null };
      this.views[view] = v;
    }
    return v;
  }

  private write(slot: number, s: VsmProjectView, sun: VsmProjectSun): void {
    const f = this.f, u = this.u, tier = this.options.tier;
    for (let i = 0; i < 16; i++) f[i] = s.toWorld[i]!;
    for (let i = 0; i < 4; i++) {
      f[16 + i] = s.rayX[i]!;
      f[20 + i] = s.rayY[i]!;
      u[24 + i] = s.viewport[i]!;
    }
    f[28] = s.far;
    f[29] = s.footprint;
    f[30] = s.footprintBase;
    f[31] = tier.lodBias + this.shadows.lodBias; // marking's bias, pool pressure included
    u[32] = 0; // The sun's levels are the map table's first rows (`maps.ts`).
    u[33] = tier.lastLevel - tier.firstLevel + 1;
    f[34] = VSM_NORMAL_BIAS;
    f[35] = sun.normalBias;
    u[36] = this.raster.staticPool.columns;
    u[37] = this.raster.compositePool.columns;
    u[38] = tier.staticPages;
    u[39] = tier.compositePages;
    // The eye: toWorld's translation.
    f[40] = s.toWorld[12]!;
    f[41] = s.toWorld[13]!;
    f[42] = s.toWorld[14]!;
    f[43] = 1;
    // SMRT where the Light asks for soft shadows (`pcss` already folds in the tier's `softShadows`) and has a cone.
    const cone = sun.filter === "pcss" ? Math.min(Math.max(sun.softness, 0), VSM_MAX_CONE_DEGREES) : 0;
    u[44] = cone > 0 ? tier.sunRays : 0;
    u[45] = tier.sunSteps;
    f[46] = Math.tan((cone * Math.PI) / 360);
    u[47] = sun.frame >>> 0;
    this.device.queue.writeBuffer(this.params, slot * SLOT_BYTES, this.words);
  }
}
