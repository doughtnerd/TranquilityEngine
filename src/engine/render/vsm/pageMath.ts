/**
 * The pure page math of the virtual shadow maps (ADR 0782 §1–§3): clipmap levels and their snapping, the toroidal page
 * table, footprint to level and mip, cube faces, box to page span, the band rule, render ranks and LRU ages. In
 * TypeScript for the CPU (`maps.ts` places levels each frame) and mirrored into WGSL from the same constants by the
 * KSL text `PAGE_MATH` (the kernels include `PAGE_MATH.text("wgsl")`), so both run the same rules; the tests run the
 * KSL as JavaScript (`PAGE_MATH.js()`) against the same hand cases. Renderer-neutral. Internal: not public API.
 *
 * Contract written by the M4 lead before wave 1; T1 fills the bodies.
 *
 * **Conventions.**
 * - A sun level k is a `VIRTUAL_TEXELS`-wide square of half-width 2^k metres: its texel is 2^(k − 13) m and its page
 *   2^(k − 6) m. Its pages are numbered in light space (x and y in metres across the light, `layout.ts`'s
 *   `MAP.TO_LIGHT`) as `floor(coordinate / pageWidth)`, so a page is anchored to the world. The level's window is the
 *   `PAGES` pages `origin − 64 … origin + 63` on each axis; a page's table slot is its number modulo `PAGES` (toroidal,
 *   Sundial `wgsl.ts:76`), so a page keeps its slot as the window scrolls past it.
 * - A local map (spot, or one point face) has `LOCAL_MIPS` mips; mip m has `PAGES >> m` pages a side, numbered from ndc
 *   −1 at 0 to +1 at the last, x right and y up (as the sun's). Its entries are `MIP_START[m] + y × (PAGES >> m) + x`.
 * - Page y grows with light-space y (up) in both; the raster (wave 2) flips into texture rows.
 *
 * References: Sundial (MIT, `124a4fd`) `wgsl.ts:76` (toroidal slots), `kernels.ts:678-707` (level from the footprint),
 * `PagedShadowCore.ts:345, 1871` (the band rule); Unreal's VSM documentation (clipmap levels, mips, coarse pages).
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Texels a page has a side. */
export const PAGE_TEXELS = 128;
/** Texels a virtual map (a sun level, a local map's mip 0) has a side. */
export const VIRTUAL_TEXELS = 16384;
/** Pages a virtual map has a side at mip 0 (`VIRTUAL_TEXELS / PAGE_TEXELS`). */
export const PAGES = 128;
/** Half a level's window, in pages. */
export const HALF_PAGES = 64;
/** Page-table entries of a sun level. */
export const SUN_ENTRIES = PAGES * PAGES;
/** Mips of a local map: 128 pages a side down to one. */
export const LOCAL_MIPS = 8;
/** Each mip's first entry in a local map's table, and (last) the table's length. */
export const MIP_START: readonly number[] = Object.freeze([0, 16384, 20480, 21504, 21760, 21824, 21840, 21844, 21845]);
/** Page-table entries of a local map (a spot, or one point face). */
export const LOCAL_ENTRIES = 21845;
/** A point light's faces (+X, −X, +Y, −Y, +Z, −Z: Babylon's `getShadowDirection` order, as 0711 draws them). */
export const POINT_FACES = 6;
/** A level k's texel is 2^(k − `LEVEL_TEXEL_SHIFT`) metres (its half-width 2^k over 2^13 texels). */
export const LEVEL_TEXEL_SHIFT = 13;
/** A level k's page is 2^(k − `LEVEL_PAGE_SHIFT`) metres. */
export const LEVEL_PAGE_SHIFT = 6;
/** The sun's default levels: 4 m half-width with 0.5 mm texels up to 32 km with 4 m texels (ADR 0782 §1). */
export const FIRST_LEVEL = 2;
export const LAST_LEVEL = 15;
/** Frames a page stays resident unrequested before it may be reclaimed (Sundial `kernels.ts:41`). */
export const EVICT_FRAMES = 30;
/** The finest level's band: it keeps its light basis until the light turns past this many degrees (doubling a level). */
export const BAND_DEGREES = 0.05;
/** The coarse level is marked `COARSE_PAGES` × `COARSE_PAGES` around the camera (ADR 0782 §2 "Coarse pages"). */
export const COARSE_PAGES = 8;
/** A local map's mip m has render rank `LOCAL_RANK_BASE + m` (a sun level k has rank k). */
export const LOCAL_RANK_BASE = 8;
/** Render ranks (`layout.ts`'s `RANKS`). */
export const RANK_COUNT = 32;
/** LRU age buckets (`layout.ts`'s `AGE_BUCKETS`). */
export const AGE_BUCKET_COUNT = 8;

const notBuilt = (): never => {
  throw new Error("vsm page math: not built yet (ADR 0782 wave 1, T1)");
};

/** A sun level's texel in metres. */
export function levelTexel(level: number): number {
  return notBuilt();
}

/** A sun level's page width in metres. */
export function levelPageWidth(level: number): number {
  return notBuilt();
}

/** The page a level's window is centred on for a camera at light-space `coordinate` (one axis): whole pages, rounded. */
export function levelOrigin(coordinate: number, level: number): number {
  return notBuilt();
}

/** A page's toroidal slot (one axis), 0…`PAGES − 1`, for any page number. */
export function slotOf(page: number): number {
  return notBuilt();
}

/** The page in the window around `origin` (one axis) whose slot is `slot`. */
export function slotPage(slot: number, origin: number): number {
  return notBuilt();
}

/** Whether `page` (one axis) is in the window around `origin`. */
export function inWindow(page: number, origin: number): boolean {
  return notBuilt();
}

/** A sun page's entry in its level's table. */
export function sunEntry(pageX: number, pageY: number): number {
  return notBuilt();
}

/** The first page (one axis) a span from `lo` metres covers in a window around `origin`, clipped to the window. */
export function pageFirst(lo: number, pageWidth: number, origin: number): number {
  return notBuilt();
}

/** The last page (one axis) a span to `hi` metres covers, clipped to the window; below `pageFirst` when it misses. */
export function pageLast(hi: number, pageWidth: number, origin: number): number {
  return notBuilt();
}

/** The sun level whose texel matches a pixel's world `footprint` (metres), plus `bias`, clamped to the levels. */
export function sunLevel(footprint: number, firstLevel: number, lastLevel: number, bias: number): number {
  return notBuilt();
}

/** Pages a side of a local map's mip. */
export function mipPages(mip: number): number {
  return notBuilt();
}

/** A local map's entry for page (x, y) of `mip`. */
export function localEntry(mip: number, x: number, y: number): number {
  return notBuilt();
}

/** The mip of a local map's entry (its offset from the map's first entry). */
export function entryMip(entry: number): number {
  return notBuilt();
}

/**
 * The mip of a local map whose texel matches a pixel's `footprint` at clip w `w` (`texel` the map's mip-0 texel per
 * metre of w), plus `bias`, clamped to 0…`LOCAL_MIPS − 1`.
 */
export function localMip(footprint: number, w: number, texel: number, bias: number): number {
  return notBuilt();
}

/** The page (one axis) of an ndc coordinate in a mip `pages` wide, clamped to the map. */
export function ndcPage(ndc: number, pages: number): number {
  return notBuilt();
}

/** The cube face (0 +X, 1 −X, 2 +Y, 3 −Y, 4 +Z, 5 −Z) a direction from a point light falls in; ties favour x, then y. */
export function cubeFace(dx: number, dy: number, dz: number): number {
  return notBuilt();
}

/** The coarse level: the first whose pages are at least `shadowDistance / 4` wide, clamped to the levels. */
export function coarseLevel(shadowDistance: number, firstLevel: number, lastLevel: number): number {
  return notBuilt();
}

/** The angle in radians a level may turn before it is redrawn in a new basis: `BAND_DEGREES × 2^(level − firstLevel)`. */
export function bandAngle(level: number, firstLevel: number): number {
  return notBuilt();
}

/** Whether a level drawn with light direction `a` must be redrawn for direction `b` (unit vectors). */
export function bandExceeded(ax: number, ay: number, az: number, bx: number, by: number, bz: number, level: number, firstLevel: number): boolean {
  return notBuilt();
}

/** A page's render rank (0 finest … `RANK_COUNT − 1` coarsest): its map's rank base plus its mip, clamped. */
export function rankOf(rankBase: number, mip: number): number {
  return notBuilt();
}

/**
 * A resident page's LRU bucket after `age` frames unrequested: −1 when younger than `evictFrames` (not reclaimable),
 * else 0 (oldest, `evictFrames × 2^7` and more) … `AGE_BUCKET_COUNT − 1` (just reclaimable).
 */
export function ageBucket(age: number, evictFrames: number): number {
  return notBuilt();
}

/** The same rules in KSL (`vsm…` functions), for the kernels' WGSL and the tests' JavaScript. */
export const PAGE_MATH: ShaderSource = shaderSource(/* KSL */ `
`);
