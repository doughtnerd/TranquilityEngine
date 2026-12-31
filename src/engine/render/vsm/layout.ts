/**
 * Every GPU record of the virtual shadow maps (ADR 0782 §1–§4, §8), as 32-bit word offsets, strides and flag bits, and
 * the WGSL structs and constants generated from them, so the CPU side (`maps.ts`, `casters.ts`, `manage.ts`,
 * `counters.ts`), the kernels (`kernels/*.ts`) and wave 2's raster and projection read one definition. Renderer-neutral,
 * no Babylon. Internal: not public API.
 *
 * Contract written by the M4 lead before wave 1. A record's constants are word offsets (multiply by 4 for bytes);
 * `WORDS` is its stride. Every record is laid out so WGSL's own rules for a storage-buffer struct put each field at its
 * word (no hidden padding): `wgslStruct` (shared with `render/clusters/layout.ts`) checks that and throws otherwise.
 *
 * Indices: a **page-table entry** is global (a map's entries are `MAP.TABLE … + entries`, `pageMath.ts`'s `SUN_ENTRIES`
 * or `LOCAL_ENTRIES`); a **physical page** is a page of the static pool (`0 … staticPages − 1`) or of the composite pool
 * (`0 … compositePages − 1`); a **map** is a row of the map table (one sun clipmap level, one spot map, one point face).
 *
 * References: Sundial (MIT, `increasinglyHuman/poqpoq-sundial` at `124a4fd`) `src/core/wgsl.ts:76` (the toroidal page
 * table), `src/core/raster.ts:36-77` (a pair per (caster, page)); Unreal Engine's VSM documentation (page flags, the
 * static/dynamic split, stats).
 */
import { wgslStruct, wgslWordConstants, type GpuRecord, type RecordField } from "../clusters/layout";

// ---------------------------------------------------------------------------------------------------------------------
// Page table (one `array<VsmPageEntry>`, ranges per map from a `RangeAllocator`; ADR 0782 §1 "Page table entry").

/**
 * A page-table entry (`vec2u` as a struct):
 * - `STATIC` (atomic u32): the static pool's physical page (bits 0–15, `NO_PAGE` for none) and `ENTRY_FLAGS` (bits
 *   16–31). Atomic: invalidation boxes clear `VALID` and set `MOVER` from many invocations.
 * - `COMPOSITE` (u32): this frame's composite-pool page (static depth plus movers), or `NONE`. A receiver reads it when
 *   set, else the static page.
 */
export const PAGE_ENTRY = { WORDS: 2, STATIC: 0, COMPOSITE: 1 } as const;
/** The physical page bits of `PAGE_ENTRY.STATIC`. */
export const PAGE_MASK = 0xffff;
/** No physical page (`STATIC & PAGE_MASK`). */
export const NO_PAGE = 0xffff;
/** Most pages a pool can have (`PAGE_MASK` is the none value). */
export const MAX_POOL_PAGES = NO_PAGE;
/**
 * `PAGE_ENTRY.STATIC`'s flag bits.
 * - `ALLOCATED`: it owns a static page.
 * - `VALID`: the static page holds its still casters' depth (cleared by invalidation, a map's `INVALIDATE`, and when a
 *   page is newly allocated; set when it goes on the render list, which draws it the same frame).
 * - `RENDERED`: on this view's render list (drawn into the static pool now). Cleared by each view's update pass.
 * - `MINMAX`: its per-page min/max depth is current (wave 2's projection).
 * - `MOVER`: a mover's box touched it this frame; `MOVER_LAST`: last frame. Either composes it (ADR 0782 §3 step 3).
 * - `COARSE`: a cluster in the static page is coarser than its texel asks for, because the finer ones were not in memory
 *   (the render core's cluster casters): the page is drawn again when more of them are.
 */
export const ENTRY_FLAGS = { ALLOCATED: 1 << 16, VALID: 1 << 17, RENDERED: 1 << 18, MINMAX: 1 << 19, MOVER: 1 << 20, MOVER_LAST: 1 << 21, COARSE: 1 << 22 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Map table (a row per map, written by the CPU when it changes: every frame for the sun's levels).

/**
 * A virtual map: one sun clipmap level, one spot map, one point-light face.
 * - `TO_LIGHT` (mat4x4f, column-major): sun: world to light space, x and y in metres across the light, z in metres
 *   along it (the level's pages are `levelPageWidth(level)` wide in x and y); spot and point face: world to clip
 *   (perspective, the map's square frustum), so ndc x and y in −1…1 span the map.
 * - `KIND` (`MAP_KIND`), `LEVEL` (sun: clipmap level k; point: face 0–5, `pageMath.ts`'s `cubeFace` order; spot: 0).
 * - `TABLE`: its first page-table entry. `FLAGS`: `MAP_FLAGS`.
 * - `ORIGIN_X`, `ORIGIN_Y` (i32): sun only, the page at the window's centre (`levelOrigin`); the window is
 *   `ORIGIN − 64 … ORIGIN + 63` pages. `PREVIOUS_X`, `PREVIOUS_Y`: last frame's, for the scroll (`slotPage`).
 * - `TEXEL` (f32): sun: the level's texel in metres (`levelTexel`); local: mip 0's texel per metre of clip w
 *   (`2 tan(angle / 2) / VIRTUAL_TEXELS`).
 * - `LIGHT`: local maps: the light's slot record in the view (`LIGHT`), NONE for the sun.
 * - `MIPS`: 1 for a sun level, `LOCAL_MIPS` for a local map. `RANK_BASE`: the render order's rank of its mip 0 (`rankOf`).
 * - `DEPTH_NEAR`, `DEPTH_FAR` (f32): sun: the light-space z range the raster maps to depth 0…1 (the caster table's
 *   extent plus a margin, ADR 0782 §1); local: unused (the clip matrix has it).
 * - `CASTERS_NEAR` (f32): sun: the casters' nearest light-space z this frame, without the margin: SMRT's rays stop
 *   there (nothing nearer the light can block them; wave 3, T16). Local: unused.
 */
export const MAP = {
  WORDS: 32,
  TO_LIGHT: 0,
  KIND: 16,
  LEVEL: 17,
  TABLE: 18,
  FLAGS: 19,
  ORIGIN_X: 20,
  ORIGIN_Y: 21,
  PREVIOUS_X: 22,
  PREVIOUS_Y: 23,
  TEXEL: 24,
  LIGHT: 25,
  MIPS: 26,
  RANK_BASE: 27,
  DEPTH_NEAR: 28,
  DEPTH_FAR: 29,
  CASTERS_NEAR: 30,
  PAD1: 31,
} as const;
/** `MAP.KIND`. */
export const MAP_KIND = { SUN: 0, SPOT: 1, POINT: 2 } as const;
/**
 * `MAP.FLAGS`.
 * - `LIVE`: the row is in use (kernels skip others).
 * - `INVALIDATE`: every page of the map is invalid this frame (the light moved, turned or changed range or angle).
 * - `SCROLLED`: a sun level whose window moved since last frame; entries whose page left the window are released.
 * - `RELEASE`: the map's light is gone: this frame releases every page it owns and clears its entries; the next frame
 *   the row is free and its table range may be reused.
 */
export const MAP_FLAGS = { LIVE: 1, INVALIDATE: 2, SCROLLED: 4, RELEASE: 8 } as const;

/**
 * A shadowed local light in a view (one of the view's `MAX_SLOTS`, at `params.firstLight + slot`):
 * - `POSITION` (vec3f), `RANGE` (f32): world position and range.
 * - `RECT` (vec4f): its screen rectangle in the view's depth texels (x0, y0, x1, y1, inclusive-exclusive).
 * - `DEPTH_MIN`, `DEPTH_MAX` (f32): its view-depth range.
 * - `FIRST_MAP`: its map (spot) or its face 0's (point; faces follow), `NONE` when it has no maps this frame. `KIND`:
 *   `MAP_KIND.SPOT` or `POINT`.
 * - `SOFTNESS` (f32): SMRT's sphere radius in metres (the Light's `sourceRadius × shadowSoftness / 0.3`); 0 takes the
 *   hard filter (wave 4, T23). `NORMAL_BIAS` (f32): the Light's `shadowNormalBias`, metres.
 */
export const LIGHT = { WORDS: 16, POSITION: 0, RANGE: 3, RECT: 4, DEPTH_MIN: 8, DEPTH_MAX: 9, FIRST_MAP: 10, KIND: 11, SOFTNESS: 12, NORMAL_BIAS: 13, PAD0: 14, PAD1: 15 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// Casters (a row per caster instance, uploaded when it changes; ADR 0782 §4).

/**
 * A caster instance.
 * - `WORLD` (mat4x4f): model to world (column-major).
 * - `BOX_MIN`, `BOX_MAX` (vec3f): its world box.
 * - `BIN`: the bin its pairs go to (one per geometry for opaque casters, per geometry and material for cutout ones).
 * - `FLAGS`: `CASTER_FLAGS`. `GEOMETRY`, `MATERIAL`, `VERSION`: the feed's ids (wave 2 reads them in the raster).
 * - `MIN_LEVEL`: the finest sun level it draws into (0: every level; local lights' maps ignore it). An HLOD proxy casts
 *   into the coarse levels only, those whose texel is at least its error (ADR 0786 §2.4 "Shadows"). Its bits past the
 *   first eight (`CASTER_LEVELS`) are a caster's that stands for a range of levels, as one patch size of a terrain does.
 *
 * Its previous box is the CPU's (`casters.ts` uploads old and new boxes as `DIRTY` items): the kernels never need it.
 */
export const CASTER = { WORDS: 28, WORLD: 0, BOX_MIN: 16, BIN: 19, BOX_MAX: 20, FLAGS: 23, GEOMETRY: 24, MATERIAL: 25, VERSION: 26, MIN_LEVEL: 27 } as const;
/**
 * `CASTER.FLAGS`.
 * - `LIVE`: the row is in use. `CASTS`: it casts (rows that don't are skipped).
 * - `CUTOUT`: drawn with its material's alpha test (its bin knows the material).
 * - `MOVER`: drawn over cached pages into the composite pool, never into the static pool (ADR 0782 §3, 0741's rule).
 * - `MIRRORED`: negative determinant (its bin's winding). `HIDDEN`: not drawn this frame (material not ready).
 * - `CLUSTERS`: drawn by its clusters, cut to each page (the render core's; `GEOMETRY` is its hierarchy's first node).
 */
export const CASTER_FLAGS = { LIVE: 1, CASTS: 2, CUTOUT: 4, MOVER: 8, MIRRORED: 16, HIDDEN: 32, CLUSTERS: 64 } as const;

/**
 * `CASTER.MIN_LEVEL`'s bits: the finest sun level (`MASK`), from bit `PAST_SHIFT` on the first sun level it no longer
 * draws into (0: none, it draws into every coarser one), and `SUN_ALONE`: no local light's map takes it.
 */
export const CASTER_LEVELS = { MASK: 0xff, PAST_SHIFT: 8, SUN_ALONE: 0x10000 } as const;

/**
 * An invalidation box (ADR 0782 §3 step 1), uploaded each frame by `casters.ts`: a still caster's old and new boxes when
 * it came, went or changed (`STILL`: clears `VALID` under it), every mover's box this frame (`MOVER`: sets `MOVER`).
 */
export const DIRTY = { WORDS: 8, BOX_MIN: 0, KIND: 3, BOX_MAX: 4, PAD: 7 } as const;
/** `DIRTY.KIND`. */
export const DIRTY_KIND = { STILL: 0, MOVER: 1 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// The pool's pages (ADR 0782 §3), lists, buckets, pairs, bins, arguments, counters (GPU only).

/** A static pool page: the global entry that owns it (`NONE`: free) and the frame it was last requested. */
export const PHYSICAL = { WORDS: 2, OWNER: 0, USED: 1 } as const;

/**
 * A list's header: its count (atomic; past `CAPACITY` items are counted in `DROPPED` and not written), the indirect
 * dispatch arguments of the pass that drains it (`DISPATCH_X/Y/Z`, byte offset 4, written by `ARM` into the `dispatch` buffer, the headers' twin that indirect dispatches read), its capacity, and
 * `FIRST`, where its items start in their buffer (item lists share `items`, page lists share `pages`).
 */
export const LIST = { WORDS: 8, COUNT: 0, DISPATCH_X: 1, DISPATCH_Y: 2, DISPATCH_Z: 3, CAPACITY: 4, DROPPED: 5, FIRST: 6, PAD: 7 } as const;
/**
 * The lists (headers in the lists buffer, in this order; items each in their own buffer):
 * - `NEED`: requested entries without a page (allocation drains it). `DRAW`: entries to draw (newly allocated, or
 *   requested and invalid), unordered. `MOVERS`: requested entries with a mover in them this frame or last.
 * - `RENDER`: `DRAW` ordered coarsest first and cut at `pagesPerFrame` (the raster clears and draws these).
 * - `COMPOSE`: entries given a composite page (the raster copies their static depth and draws movers over it).
 * - `PAIRS`: culled pairs before binning. `RECLAIM`: static pages unrequested for `EVICT_FRAMES`, oldest first.
 * - `FREE`: free static pages (a stack; `COUNT` its height).
 * - `CULL`: no items; its dispatch arguments are the pair culling's (casters across, render and compose items down).
 *
 * Each view's `RESET` empties every list but `FREE` (its count carries from frame to frame).
 */
export const LISTS = { NEED: 0, DRAW: 1, MOVERS: 2, RENDER: 3, COMPOSE: 4, PAIRS: 5, RECLAIM: 6, FREE: 7, CULL: 8, CULL_MOVERS: 9, COUNT: 10 } as const;
/** A list item: a page-table entry and its map. */
export const ITEM = { WORDS: 2, ENTRY: 0, MAP: 1 } as const;
/** A bucket of a counting sort (render ranks, LRU ages): items counted, its first slot after the prefix sum, the scatter cursor. */
export const BUCKET = { WORDS: 4, COUNT: 0, START: 1, CURSOR: 2, PAD: 3 } as const;
/** Render ranks: 0 finest (sun level 0 / local mip 0) … `RANKS − 1` coarsest; the render list takes coarsest first. */
export const RANKS = 32;
/** LRU age buckets (`ageBucket` in `pageMath.ts`): bucket 0 the oldest. */
export const AGE_BUCKETS = 8;

/**
 * A pair: one caster drawn into one page (ADR 0782 §4). `ENTRY` and `MAP` say which page; `POOL` which pool
 * (`PAIR_POOL`): the raster places the triangle in that pool's physical page (the entry's `STATIC` or `COMPOSITE`).
 */
export const PAIR = { WORDS: 4, CASTER: 0, ENTRY: 1, MAP: 2, POOL: 3 } as const;
/** `PAIR.POOL`. */
export const PAIR_POOL = { STATIC: 0, COMPOSITE: 1 } as const;

/**
 * A bin: one indexed draw (a geometry, and for cutout casters a material). `COUNT`, `START`, `CURSOR` as the counting
 * sort's; `INDEX_COUNT`, `FIRST_INDEX`, `BASE_VERTEX` (i32) the geometry's draw, written by the CPU when the bin is set.
 * The raster's vertex shader reads pair `START + instance_index` (no `indirect-first-instance`, ADR 0782 Context).
 */
export const BIN = { WORDS: 8, COUNT: 0, START: 1, CURSOR: 2, INDEX_COUNT: 3, FIRST_INDEX: 4, BASE_VERTEX: 5, PAD0: 6, PAD1: 7 } as const;
/** `drawIndexedIndirect`'s arguments, one record per bin. */
export const DRAW_ARGS = { WORDS: 5, INDEX_COUNT: 0, INSTANCE_COUNT: 1, FIRST_INDEX: 2, BASE_VERTEX: 3, FIRST_INSTANCE: 4 } as const;
/**
 * The cluster pairs' header (ADR 0782 §4 "The cluster path", wave-5 task T25; `clusterPairs.ts`), one for the device,
 * written by `CLUSTER_PREP` for each view:
 * - `STILL_FIRST`, `STILL_COUNT`, `MOVING_FIRST`, `MOVING_COUNT`: the visible-cluster slots of the view's opaque shadow
 *   bins in the cluster pipeline (ADR 0781), still casters' and movers'.
 * - `RENDERED`, `COMPOSED`: the view's render and compose lists' lengths (the pairs' items down).
 * - `STATIC`, `COMPOSITE` (atomic): pairs reserved in each pool's half of the pair buffer; `DROPPED` (atomic): pairs past
 *   a half's room. `CAPACITY`: the whole buffer's pairs (each pool has half).
 */
export const CLUSTER_PAIRS = { WORDS: 12, STILL_FIRST: 0, STILL_COUNT: 1, MOVING_FIRST: 2, MOVING_COUNT: 3, RENDERED: 4, COMPOSED: 5, STATIC: 6, COMPOSITE: 7, DROPPED: 8, CAPACITY: 9, PAD0: 10, PAD1: 11 } as const;
/**
 * The cluster pairs' per-view parameters (a uniform slot of `PARAMS.SLOT_BYTES` a view): the word in the cluster
 * pipeline's argument buffer where the view's still and moving opaque shadow bins' `drawIndirect` arguments start
 * (`NONE`: no such bin), and the pair capacity.
 */
export const CLUSTER_PAIR_PARAMS = { WORDS: 4, STILL_ARGS: 0, MOVING_ARGS: 1, CAPACITY: 2, PAD: 3 } as const;
/** `drawIndirect`'s arguments for the clear and compose quads (6 vertices an instance, an instance a page). */
export const QUAD_ARGS = { WORDS: 4, VERTEX_COUNT: 0, INSTANCE_COUNT: 1, FIRST_VERTEX: 2, FIRST_INSTANCE: 3 } as const;
/** The quads' records in the quad-arguments buffer. */
export const QUADS = { CLEAR: 0, COMPOSE: 1, COUNT: 2 } as const;
/** Vertices of one page's quad. */
export const QUAD_VERTICES = 6;

/**
 * The frame's counters (ADR 0782 §8), summed over its views and read back a few frames late (`counters.ts`).
 * `LOD_BIAS` is the pool-pressure offset's f32 bits (wave 3, T20); the rest are atomic counts.
 */
export const COUNTERS = {
  WORDS: 12,
  REQUESTED: 0,
  RESIDENT: 1,
  ALLOCATED: 2,
  DRAWN: 3,
  COMPOSED: 4,
  INVALIDATED: 5,
  EVICTED: 6,
  FAILURES: 7,
  PAIRS: 8,
  PAIRS_DROPPED: 9,
  PENDING: 10,
  LOD_BIAS: 11,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Parameters (one 256-byte uniform slot per view, and one for the frame's own passes).

/**
 * The parameters of a pass (a `VsmParams` uniform, one `SLOT_BYTES` slot a view, then the frame's slot):
 * - `TO_WORLD` (mat4x4f): the view's forward space (view space with z the linear depth the geometry pass wrote, as
 *   `lights/contactShadowMarch.ts`) to world.
 * - `RAY_X`, `RAY_Y` (vec4f): forward-space x and y from a depth z and an ndc coordinate n: `z·(k0 + k1·n) + k2 + k3·n`
 *   (`contactShadowMarch.ts`'s `csRayX`/`csRayY`; perspective, orthographic, off-centre alike).
 * - `EYE` (vec4f): the eye's world position. `VIEWPORT` (vec4u): the internal viewport in depth texels (x, y, w, h).
 * - `DEPTH_WIDTH`, `DEPTH_HEIGHT`: the depth texture's size (ndc spans the viewport, not the texture).
 * - `FOOTPRINT`, `FOOTPRINT_BASE` (f32): a pixel's world footprint at depth z is `z·FOOTPRINT + FOOTPRINT_BASE`
 *   (perspective θ and 0; orthographic 0 and the texel), at the upscaling mode's scale (ADR 0782 §2).
 * - `FAR` (f32): a depth at or past it is no surface (the cleared value). `SUN_BIAS`, `LOCAL_BIAS` (f32): `lodBias`.
 * - `FRAME`, `STRIDE` (1 or 2), `VIEW` (the view's index; the frame's slot has `NONE`).
 * - `SUN_MAP` (first sun level's map, `NONE` without a sun), `SUN_LEVELS`, `COARSE_LEVEL` (offset from `SUN_MAP`).
 * - `MAPS`, `ENTRIES`: map rows and page-table entries in use. `LIGHTS`, `FIRST_LIGHT`: the view's local slots.
 * - `TILES_X`, `TILES_Y`: the viewport's 8 × 8 tiles.
 * - `PAGES_PER_FRAME`, `STATIC_PAGES`, `COMPOSITE_PAGES`, `EVICT_FRAMES`.
 * - `MOVERS`: the movers in `moverIds` (ADR 0794: the compose pages' culling walks them, not every caster).
 * - `CASTERS`, `DIRTY`, `BINS`, `PAIR_CAPACITY`, `MIN_SIZE` (f32, ADR 0710's size rule, 0 for none), `ROW_ENTRIES`
 *   (the update pass's 2D dispatch: entries a map row covers).
 * - `PRESSURE_BIAS` (f32): the pool-pressure offset already in `SUN_BIAS` and `LOCAL_BIAS` (ADR 0782 §3 step 4, T20);
 *   `FINISH` stores it in the counters' `LOD_BIAS`, so a frame's counters say what bias it ran with.
 * - `FROXEL_COLUMNS`, `FROXEL_ROWS` (0: none), `FROXEL_SLICES`, `FROXEL_START`, `FROXEL_END`, `FROXEL_DISTRIBUTION`
 *   (f32): the view's volumetric fog grid, whose froxels mark the sun's pages (ADR 0812, `VsmViewState.froxels`).
 * - `PAD…`: the slot's rest (a slot is 512 bytes, a multiple of the 256-byte dynamic-offset alignment).
 */
export const PARAMS = {
  WORDS: 128,
  SLOT_BYTES: 512,
  TO_WORLD: 0,
  RAY_X: 16,
  RAY_Y: 20,
  EYE: 24,
  VIEWPORT: 28,
  DEPTH_WIDTH: 32,
  DEPTH_HEIGHT: 33,
  FOOTPRINT: 34,
  FOOTPRINT_BASE: 35,
  FAR: 36,
  SUN_BIAS: 37,
  LOCAL_BIAS: 38,
  FRAME: 39,
  STRIDE: 40,
  VIEW: 41,
  SUN_MAP: 42,
  SUN_LEVELS: 43,
  COARSE_LEVEL: 44,
  MAPS: 45,
  ENTRIES: 46,
  LIGHTS: 47,
  FIRST_LIGHT: 48,
  TILES_X: 49,
  TILES_Y: 50,
  PAGES_PER_FRAME: 51,
  STATIC_PAGES: 52,
  COMPOSITE_PAGES: 53,
  EVICT_FRAMES: 54,
  CASTERS: 55,
  DIRTY: 56,
  BINS: 57,
  PAIR_CAPACITY: 58,
  MIN_SIZE: 59,
  ROW_ENTRIES: 60,
  PRESSURE_BIAS: 61,
  MOVERS: 62,
  PAD2: 63,
  FROXEL_COLUMNS: 64,
  FROXEL_ROWS: 65,
  FROXEL_SLICES: 66,
  FROXEL_START: 67,
  FROXEL_END: 68,
  FROXEL_DISTRIBUTION: 69,
  PAD3: 70,
  PAD4: 71,
  /** The slot's padding after `PAD4`: 14 vec4s, words 72–127. */
  PAD_REST: 72,
} as const;

/** The params slot's padding vec4s after `PAD4` (`PARAMS.PAD_REST`, four words each). */
const PARAM_PADS = (PARAMS.WORDS - PARAMS.PAD_REST) / 4;

/** "No index" in any record. */
export const NONE = 0xffffffff;
/** Local lights a view shadows through virtual maps (ADR 0782 §7): a tile's light mask is one u32. */
export const MAX_SLOTS = 16;
/** A marking tile's side in pixels (ADR 0782 §2, 8 × 8). */
export const TILE = 8;

// ---------------------------------------------------------------------------------------------------------------------
// Records as WGSL.

const u32 = (name: string, word: number, atomic = false): RecordField => ({ name, word, type: "u32", atomic });
const i32 = (name: string, word: number): RecordField => ({ name, word, type: "i32" });
const f32 = (name: string, word: number): RecordField => ({ name, word, type: "f32" });

/** Every record, as its WGSL struct is generated. */
export const RECORDS: readonly GpuRecord[] = [
  { name: "VsmPageEntry", words: PAGE_ENTRY.WORDS, fields: [u32("staticPage", PAGE_ENTRY.STATIC, true), u32("composite", PAGE_ENTRY.COMPOSITE)] },
  {
    name: "VsmMap",
    words: MAP.WORDS,
    fields: [
      { name: "toLight", word: MAP.TO_LIGHT, type: "mat4x4f" },
      u32("kind", MAP.KIND),
      u32("level", MAP.LEVEL),
      u32("table", MAP.TABLE),
      u32("flags", MAP.FLAGS),
      i32("originX", MAP.ORIGIN_X),
      i32("originY", MAP.ORIGIN_Y),
      i32("previousX", MAP.PREVIOUS_X),
      i32("previousY", MAP.PREVIOUS_Y),
      f32("texel", MAP.TEXEL),
      u32("light", MAP.LIGHT),
      u32("mips", MAP.MIPS),
      u32("rankBase", MAP.RANK_BASE),
      f32("depthNear", MAP.DEPTH_NEAR),
      f32("depthFar", MAP.DEPTH_FAR),
      f32("castersNear", MAP.CASTERS_NEAR),
      u32("pad1", MAP.PAD1),
    ],
  },
  {
    name: "VsmLight",
    words: LIGHT.WORDS,
    fields: [
      { name: "position", word: LIGHT.POSITION, type: "vec3f" },
      f32("range", LIGHT.RANGE),
      { name: "rect", word: LIGHT.RECT, type: "vec4f" },
      f32("depthMin", LIGHT.DEPTH_MIN),
      f32("depthMax", LIGHT.DEPTH_MAX),
      u32("firstMap", LIGHT.FIRST_MAP),
      u32("kind", LIGHT.KIND),
      f32("softness", LIGHT.SOFTNESS),
      f32("normalBias", LIGHT.NORMAL_BIAS),
      u32("pad0", LIGHT.PAD0),
      u32("pad1", LIGHT.PAD1),
    ],
  },
  {
    name: "VsmCaster",
    words: CASTER.WORDS,
    fields: [
      { name: "world", word: CASTER.WORLD, type: "mat4x4f" },
      { name: "boxMin", word: CASTER.BOX_MIN, type: "vec3f" },
      u32("bin", CASTER.BIN),
      { name: "boxMax", word: CASTER.BOX_MAX, type: "vec3f" },
      u32("flags", CASTER.FLAGS),
      u32("geometry", CASTER.GEOMETRY),
      u32("material", CASTER.MATERIAL),
      u32("version", CASTER.VERSION),
      u32("minLevel", CASTER.MIN_LEVEL),
    ],
  },
  {
    name: "VsmDirty",
    words: DIRTY.WORDS,
    fields: [{ name: "boxMin", word: DIRTY.BOX_MIN, type: "vec3f" }, u32("kind", DIRTY.KIND), { name: "boxMax", word: DIRTY.BOX_MAX, type: "vec3f" }, u32("pad", DIRTY.PAD)],
  },
  { name: "VsmPhysical", words: PHYSICAL.WORDS, fields: [u32("owner", PHYSICAL.OWNER), u32("used", PHYSICAL.USED)] },
  {
    name: "VsmList",
    words: LIST.WORDS,
    fields: [u32("count", LIST.COUNT, true), u32("dispatchX", LIST.DISPATCH_X), u32("dispatchY", LIST.DISPATCH_Y), u32("dispatchZ", LIST.DISPATCH_Z), u32("capacity", LIST.CAPACITY), u32("dropped", LIST.DROPPED, true), u32("first", LIST.FIRST), u32("pad", LIST.PAD)],
  },
  { name: "VsmItem", words: ITEM.WORDS, fields: [u32("entry", ITEM.ENTRY), u32("map", ITEM.MAP)] },
  { name: "VsmBucket", words: BUCKET.WORDS, fields: [u32("count", BUCKET.COUNT, true), u32("start", BUCKET.START), u32("cursor", BUCKET.CURSOR, true), u32("pad", BUCKET.PAD)] },
  { name: "VsmPair", words: PAIR.WORDS, fields: [u32("caster", PAIR.CASTER), u32("entry", PAIR.ENTRY), u32("map", PAIR.MAP), u32("pool", PAIR.POOL)] },
  {
    name: "VsmBin",
    words: BIN.WORDS,
    fields: [u32("count", BIN.COUNT, true), u32("start", BIN.START), u32("cursor", BIN.CURSOR, true), u32("indexCount", BIN.INDEX_COUNT), u32("firstIndex", BIN.FIRST_INDEX), i32("baseVertex", BIN.BASE_VERTEX), u32("pad0", BIN.PAD0), u32("pad1", BIN.PAD1)],
  },
  {
    name: "VsmDrawArgs",
    words: DRAW_ARGS.WORDS,
    fields: [u32("indexCount", DRAW_ARGS.INDEX_COUNT), u32("instanceCount", DRAW_ARGS.INSTANCE_COUNT), u32("firstIndex", DRAW_ARGS.FIRST_INDEX), i32("baseVertex", DRAW_ARGS.BASE_VERTEX), u32("firstInstance", DRAW_ARGS.FIRST_INSTANCE)],
  },
  {
    name: "VsmClusterPairs",
    words: CLUSTER_PAIRS.WORDS,
    fields: [
      u32("stillFirst", CLUSTER_PAIRS.STILL_FIRST),
      u32("stillCount", CLUSTER_PAIRS.STILL_COUNT),
      u32("movingFirst", CLUSTER_PAIRS.MOVING_FIRST),
      u32("movingCount", CLUSTER_PAIRS.MOVING_COUNT),
      u32("rendered", CLUSTER_PAIRS.RENDERED),
      u32("composed", CLUSTER_PAIRS.COMPOSED),
      u32("staticPairs", CLUSTER_PAIRS.STATIC, true),
      u32("compositePairs", CLUSTER_PAIRS.COMPOSITE, true),
      u32("dropped", CLUSTER_PAIRS.DROPPED, true),
      u32("capacity", CLUSTER_PAIRS.CAPACITY),
      u32("pad0", CLUSTER_PAIRS.PAD0),
      u32("pad1", CLUSTER_PAIRS.PAD1),
    ],
  },
  {
    name: "VsmClusterPairParams",
    words: CLUSTER_PAIR_PARAMS.WORDS,
    fields: [u32("stillArgs", CLUSTER_PAIR_PARAMS.STILL_ARGS), u32("movingArgs", CLUSTER_PAIR_PARAMS.MOVING_ARGS), u32("capacity", CLUSTER_PAIR_PARAMS.CAPACITY), u32("pad", CLUSTER_PAIR_PARAMS.PAD)],
  },
  {
    name: "VsmQuadArgs",
    words: QUAD_ARGS.WORDS,
    fields: [u32("vertexCount", QUAD_ARGS.VERTEX_COUNT), u32("instanceCount", QUAD_ARGS.INSTANCE_COUNT), u32("firstVertex", QUAD_ARGS.FIRST_VERTEX), u32("firstInstance", QUAD_ARGS.FIRST_INSTANCE)],
  },
  {
    name: "VsmCounters",
    words: COUNTERS.WORDS,
    fields: [
      u32("requested", COUNTERS.REQUESTED, true),
      u32("resident", COUNTERS.RESIDENT, true),
      u32("allocated", COUNTERS.ALLOCATED, true),
      u32("drawn", COUNTERS.DRAWN, true),
      u32("composed", COUNTERS.COMPOSED, true),
      u32("invalidated", COUNTERS.INVALIDATED, true),
      u32("evicted", COUNTERS.EVICTED, true),
      u32("failures", COUNTERS.FAILURES, true),
      u32("pairs", COUNTERS.PAIRS, true),
      u32("pairsDropped", COUNTERS.PAIRS_DROPPED, true),
      u32("pending", COUNTERS.PENDING, true),
      f32("lodBias", COUNTERS.LOD_BIAS),
    ],
  },
  {
    name: "VsmParams",
    words: PARAMS.WORDS,
    fields: [
      { name: "toWorld", word: PARAMS.TO_WORLD, type: "mat4x4f" },
      { name: "rayX", word: PARAMS.RAY_X, type: "vec4f" },
      { name: "rayY", word: PARAMS.RAY_Y, type: "vec4f" },
      { name: "eye", word: PARAMS.EYE, type: "vec4f" },
      { name: "viewport", word: PARAMS.VIEWPORT, type: "vec4u" },
      u32("depthWidth", PARAMS.DEPTH_WIDTH),
      u32("depthHeight", PARAMS.DEPTH_HEIGHT),
      f32("footprint", PARAMS.FOOTPRINT),
      f32("footprintBase", PARAMS.FOOTPRINT_BASE),
      f32("far", PARAMS.FAR),
      f32("sunBias", PARAMS.SUN_BIAS),
      f32("localBias", PARAMS.LOCAL_BIAS),
      u32("frame", PARAMS.FRAME),
      u32("stride", PARAMS.STRIDE),
      u32("view", PARAMS.VIEW),
      u32("sunMap", PARAMS.SUN_MAP),
      u32("sunLevels", PARAMS.SUN_LEVELS),
      u32("coarseLevel", PARAMS.COARSE_LEVEL),
      u32("maps", PARAMS.MAPS),
      u32("entries", PARAMS.ENTRIES),
      u32("lights", PARAMS.LIGHTS),
      u32("firstLight", PARAMS.FIRST_LIGHT),
      u32("tilesX", PARAMS.TILES_X),
      u32("tilesY", PARAMS.TILES_Y),
      u32("pagesPerFrame", PARAMS.PAGES_PER_FRAME),
      u32("staticPages", PARAMS.STATIC_PAGES),
      u32("compositePages", PARAMS.COMPOSITE_PAGES),
      u32("evictFrames", PARAMS.EVICT_FRAMES),
      u32("casters", PARAMS.CASTERS),
      u32("dirty", PARAMS.DIRTY),
      u32("bins", PARAMS.BINS),
      u32("pairCapacity", PARAMS.PAIR_CAPACITY),
      f32("minSize", PARAMS.MIN_SIZE),
      u32("rowEntries", PARAMS.ROW_ENTRIES),
      f32("pressureBias", PARAMS.PRESSURE_BIAS),
      u32("movers", PARAMS.MOVERS),
      u32("pad2", PARAMS.PAD2),
      u32("froxelColumns", PARAMS.FROXEL_COLUMNS),
      u32("froxelRows", PARAMS.FROXEL_ROWS),
      u32("froxelSlices", PARAMS.FROXEL_SLICES),
      f32("froxelStart", PARAMS.FROXEL_START),
      f32("froxelEnd", PARAMS.FROXEL_END),
      f32("froxelDistribution", PARAMS.FROXEL_DISTRIBUTION),
      u32("pad3", PARAMS.PAD3),
      u32("pad4", PARAMS.PAD4),
      { name: "padRest", word: PARAMS.PAD_REST, type: `array<vec4u, ${PARAM_PADS}>` },
    ],
  },
];

/** The WGSL constants every VSM shader shares, beside the records' word offsets. */
const CONSTANTS: readonly (readonly [string, number])[] = [
  ["VSM_NONE", NONE],
  ["VSM_PAGE_MASK", PAGE_MASK],
  ["VSM_NO_PAGE", NO_PAGE],
  ["VSM_ALLOCATED", ENTRY_FLAGS.ALLOCATED],
  ["VSM_VALID", ENTRY_FLAGS.VALID],
  ["VSM_RENDERED", ENTRY_FLAGS.RENDERED],
  ["VSM_MINMAX", ENTRY_FLAGS.MINMAX],
  ["VSM_MOVER", ENTRY_FLAGS.MOVER],
  ["VSM_MOVER_LAST", ENTRY_FLAGS.MOVER_LAST],
  ["VSM_COARSE", ENTRY_FLAGS.COARSE],
  ["VSM_MAP_SUN", MAP_KIND.SUN],
  ["VSM_MAP_SPOT", MAP_KIND.SPOT],
  ["VSM_MAP_POINT", MAP_KIND.POINT],
  ["VSM_MAP_LIVE", MAP_FLAGS.LIVE],
  ["VSM_MAP_INVALIDATE", MAP_FLAGS.INVALIDATE],
  ["VSM_MAP_SCROLLED", MAP_FLAGS.SCROLLED],
  ["VSM_MAP_RELEASE", MAP_FLAGS.RELEASE],
  ["VSM_CASTER_LIVE", CASTER_FLAGS.LIVE],
  ["VSM_CASTER_CASTS", CASTER_FLAGS.CASTS],
  ["VSM_CASTER_CUTOUT", CASTER_FLAGS.CUTOUT],
  ["VSM_CASTER_MOVER", CASTER_FLAGS.MOVER],
  ["VSM_CASTER_MIRRORED", CASTER_FLAGS.MIRRORED],
  ["VSM_CASTER_HIDDEN", CASTER_FLAGS.HIDDEN],
  ["VSM_CASTER_CLUSTERS", CASTER_FLAGS.CLUSTERS],
  ["VSM_DIRTY_STILL", DIRTY_KIND.STILL],
  ["VSM_DIRTY_MOVER", DIRTY_KIND.MOVER],
  ["VSM_POOL_STATIC", PAIR_POOL.STATIC],
  ["VSM_POOL_COMPOSITE", PAIR_POOL.COMPOSITE],
  ["VSM_LIST_NEED", LISTS.NEED],
  ["VSM_LIST_DRAW", LISTS.DRAW],
  ["VSM_LIST_MOVERS", LISTS.MOVERS],
  ["VSM_LIST_RENDER", LISTS.RENDER],
  ["VSM_LIST_COMPOSE", LISTS.COMPOSE],
  ["VSM_LIST_PAIRS", LISTS.PAIRS],
  ["VSM_LIST_RECLAIM", LISTS.RECLAIM],
  ["VSM_LIST_FREE", LISTS.FREE],
  ["VSM_LIST_CULL", LISTS.CULL],
  ["VSM_LIST_CULL_MOVERS", LISTS.CULL_MOVERS],
  ["VSM_LISTS", LISTS.COUNT],
  ["VSM_RANKS", RANKS],
  ["VSM_AGE_BUCKETS", AGE_BUCKETS],
  ["VSM_QUAD_CLEAR", QUADS.CLEAR],
  ["VSM_QUAD_COMPOSE", QUADS.COMPOSE],
  ["VSM_QUAD_VERTICES", QUAD_VERTICES],
  ["VSM_MAX_SLOTS", MAX_SLOTS],
  ["VSM_TILE", TILE],
];

let prelude: string | null = null;

/**
 * The WGSL every VSM kernel starts with: each record's struct, its atomic form where it has atomic fields (named
 * `…Atomic`), its word constants (`VSM_PAGE_ENTRY_WORDS`…), and the shared constants (`VSM_NONE`, flags, list
 * indices). Generated once.
 */
export function vsmWgsl(): string {
  prelude ??= [
    ...RECORDS.flatMap((r) => [wgslStruct(r), ...(r.fields.some((f) => f.atomic) ? [wgslStruct(r, true)] : []), wgslWordConstants(r)]),
    ...CONSTANTS.map(([name, value]) => `const ${name}: u32 = 0x${(value >>> 0).toString(16)}u;`),
  ].join("\n\n");
  return prelude;
}
