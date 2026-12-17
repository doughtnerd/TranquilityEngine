/**
 * The pure page math of the virtual shadow maps (ADR 0782 §1–§3): clipmap levels and their snapping, the toroidal page
 * table, footprint to level and mip, cube faces, box to page span, the band rule, render ranks and LRU ages. In
 * TypeScript for the CPU (`maps.ts` places levels each frame) and mirrored into WGSL from the same constants by the
 * KSL text `PAGE_MATH` (the kernels include `PAGE_MATH.text("wgsl")`), so both run the same rules; the tests run the
 * KSL as JavaScript (`PAGE_MATH.js()`) against the same hand cases. Renderer-neutral. Internal: not public API.
 *
 * Contract written by the M4 lead before wave 1; T1 filled the bodies.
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
/** A point light's faces (+X, −X, −Y, +Y, +Z, −Z: Babylon's `PointLight.getShadowDirection` order, as 0711 draws them). */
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
/**
 * The coarse level is marked `COARSE_PAGES` × `COARSE_PAGES` around its window's centre (ADR 0782 §2 "Coarse pages"):
 * at least `COARSE_REACH` pages from the camera on every side, so its pages are `shadowDistance / COARSE_REACH` wide.
 */
export const COARSE_PAGES = 8;
export const COARSE_REACH = 3.5;
/** A local map's mip m has render rank `LOCAL_RANK_BASE + m` (a sun level k has rank k). */
export const LOCAL_RANK_BASE = 8;
/** Render ranks (`layout.ts`'s `RANKS`). */
export const RANK_COUNT = 32;
/** LRU age buckets (`layout.ts`'s `AGE_BUCKETS`). */
export const AGE_BUCKET_COUNT = 8;

/** A sun level's texel in metres. */
export function levelTexel(level: number): number {
  return 2 ** (level - LEVEL_TEXEL_SHIFT);
}

/** The finest sun level whose texel is at least `texel` metres (0 for none: every level). */
export function sunLevelForTexel(texel: number): number {
  if (!(texel > 0)) return 0;
  return Math.max(0, Math.ceil(Math.log2(texel) - 1e-9) + LEVEL_TEXEL_SHIFT);
}

/** A sun level's page width in metres. */
export function levelPageWidth(level: number): number {
  return 2 ** (level - LEVEL_PAGE_SHIFT);
}

/**
 * The page a level's window is centred on for a camera at light-space `coordinate` (one axis): whole pages, the nearest
 * (half up), so the camera stays within half a page of the window's centre and the window moves a page at a time.
 */
export function levelOrigin(coordinate: number, level: number): number {
  return Math.floor(coordinate / levelPageWidth(level) + 0.5);
}

/** A page's toroidal slot (one axis), 0…`PAGES − 1`, for any page number (negative too). */
export function slotOf(page: number): number {
  return page & (PAGES - 1);
}

/** The page in the window around `origin` (one axis) whose slot is `slot`. */
export function slotPage(slot: number, origin: number): number {
  const lo = origin - HALF_PAGES;
  return lo + ((slot - slotOf(lo)) & (PAGES - 1));
}

/** Whether `page` (one axis) is in the window around `origin`. */
export function inWindow(page: number, origin: number): boolean {
  return page >= origin - HALF_PAGES && page < origin + HALF_PAGES;
}

/** A sun page's entry in its level's table. */
export function sunEntry(pageX: number, pageY: number): number {
  return slotOf(pageY) * PAGES + slotOf(pageX);
}

/** The first page (one axis) a span from `lo` metres covers in a window around `origin`, clipped to the window. */
export function pageFirst(lo: number, pageWidth: number, origin: number): number {
  return Math.max(Math.floor(lo / pageWidth), origin - HALF_PAGES);
}

/** The last page (one axis) a span to `hi` metres covers, clipped to the window; below `pageFirst` when it misses. */
export function pageLast(hi: number, pageWidth: number, origin: number): number {
  return Math.min(Math.floor(hi / pageWidth), origin + HALF_PAGES - 1);
}

/**
 * The sun level whose texel matches a pixel's world `footprint` (metres), plus `bias`, clamped to the levels: the
 * coarsest level whose texel is no larger than the footprint, so a texel is ½–1 of the pixel (ADR 0782 §9's page
 * count). A footprint of 0 or less takes the first level.
 */
export function sunLevel(footprint: number, firstLevel: number, lastLevel: number, bias: number): number {
  if (!(footprint > 0)) return firstLevel;
  const level = Math.floor(Math.log2(footprint) + LEVEL_TEXEL_SHIFT + bias);
  return Math.min(Math.max(level, firstLevel), lastLevel);
}

/** Pages a side of a local map's mip. */
export function mipPages(mip: number): number {
  return PAGES >> mip;
}

/** A local map's entry for page (x, y) of `mip`. */
export function localEntry(mip: number, x: number, y: number): number {
  return MIP_START[mip]! + y * mipPages(mip) + x;
}

/** The mip of a local map's entry (its offset from the map's first entry). */
export function entryMip(entry: number): number {
  let mip = 0;
  while (mip < LOCAL_MIPS - 1 && entry >= MIP_START[mip + 1]!) mip++;
  return mip;
}

/**
 * The mip of a local map whose texel matches a pixel's `footprint` at clip w `w` (`texel` the map's mip-0 texel per
 * metre of w), plus `bias`, clamped to 0…`LOCAL_MIPS − 1`: the coarsest mip whose texel is no larger than the footprint.
 */
export function localMip(footprint: number, w: number, texel: number, bias: number): number {
  const t0 = texel * w;
  if (!(footprint > 0) || !(t0 > 0)) return 0;
  const mip = Math.floor(Math.log2(footprint / t0) + bias);
  return Math.min(Math.max(mip, 0), LOCAL_MIPS - 1);
}

/** The page (one axis) of an ndc coordinate in a mip `pages` wide, clamped to the map. */
export function ndcPage(ndc: number, pages: number): number {
  return Math.min(Math.max(Math.floor((ndc * 0.5 + 0.5) * pages), 0), pages - 1);
}

/** The cube face a direction from a point light falls in (`POINT_FACES` order); ties favour x, then y. */
export function cubeFace(dx: number, dy: number, dz: number): number {
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
  if (ax >= ay && ax >= az) return dx >= 0 ? 0 : 1;
  if (ay >= az) return dy >= 0 ? 3 : 2;
  return dz >= 0 ? 4 : 5;
}

/**
 * The coarse level: the first whose pages are at least `shadowDistance / COARSE_REACH` wide, clamped to the levels, so
 * the 8 × 8 pages around the window's centre reach `shadowDistance` from the camera (it is within half a page of the
 * centre). ADR 0782 §2 asks for `shadowDistance / 4`, which an 8 × 8 block can't cover once the camera is off-centre.
 */
export function coarseLevel(shadowDistance: number, firstLevel: number, lastLevel: number): number {
  const level = Math.ceil(LEVEL_PAGE_SHIFT + Math.log2(Math.max(shadowDistance, 1e-6) / COARSE_REACH));
  return Math.min(Math.max(level, firstLevel), lastLevel);
}

/** The angle in radians a level may turn before it is redrawn in a new basis: `BAND_DEGREES × 2^(level − firstLevel)`. */
export function bandAngle(level: number, firstLevel: number): number {
  return ((BAND_DEGREES * Math.PI) / 180) * 2 ** (level - firstLevel);
}

/** Whether a level drawn with light direction `a` must be redrawn for direction `b` (unit vectors). */
export function bandExceeded(ax: number, ay: number, az: number, bx: number, by: number, bz: number, level: number, firstLevel: number): boolean {
  const cos = Math.min(Math.max(ax * bx + ay * by + az * bz, -1), 1);
  return Math.acos(cos) > bandAngle(level, firstLevel);
}

/**
 * A sun that turns more than this many degrees in one frame has jumped (a cut, a script): every level is redrawn in the
 * new basis at once (ADR 0782 §1 "A turning sun"). A moon sweeping 1° a second turns 0.017° a frame at 60 fps.
 */
export const SUN_JUMP_DEGREES = 1;

/**
 * The sun level to redraw in a new basis this frame (ADR 0782 §1: at most one a frame, finest first), from each level's
 * turn since it was drawn (`turned[i]` radians for level `firstLevel + i`, `levels` of them): of the levels past their
 * band, the one furthest past it (its turn over its band), the finest on a tie, so a fast turn can't keep the finest
 * level taking every frame while coarser ones fall ever further behind. Its index, or −1 when every level is in its band.
 */
export function bandLevel(turned: ArrayLike<number>, levels: number, firstLevel: number): number {
  let pick = -1;
  let most = 1;
  for (let i = 0; i < levels; i++) {
    const over = turned[i]! / bandAngle(firstLevel + i, firstLevel);
    if (over > most) {
      most = over;
      pick = i;
    }
  }
  return pick;
}

/**
 * A local map's near plane, metres from the light (ADR 0711's `LOCAL_SHADOW_NEAR`): casters nearer than it don't shadow.
 * Its far plane is the light's range.
 */
export const LOCAL_NEAR = 0.05;

/** A point face's frustum angle in radians (90°): six faces tile the sphere. */
export const POINT_FACE_ANGLE = Math.PI / 2;

/**
 * A local map's mip-0 texel per metre of clip w (`VsmLocalState.texel`, `MAP.TEXEL`): `2 tan(angle / 2) / 16,384` for a
 * square frustum `angle` radians wide (ADR 0782 §1 "Spot lights"; a point face is 90°).
 */
export function localTexel(angle: number): number {
  return (2 * Math.tan(angle / 2)) / VIRTUAL_TEXELS;
}

/**
 * A local light's pose, as `spotClip` and `pointClip` read it (and `VsmLocalMaps.pose`): world position, a spot's
 * direction (any length; a point light's is unused), a spot's full cone angle (radians), and the range (metres, the
 * map's far plane). A typed array, so a per-frame caller boxes no number.
 */
export const LOCAL_POSE = { WORDS: 8, X: 0, Y: 1, Z: 2, DX: 3, DY: 4, DZ: 5, ANGLE: 6, RANGE: 7 } as const;

/** A local map's frame as `localClip` reads it: forward x, y, z, up x, y, z, then the frustum's full angle (radians). */
const FRAME_WORDS = 7;

/**
 * Each point face's frame (`FRAME_WORDS` each, `POINT_FACES` order, `cubeFace`'s): forward (along the face's axis), up,
 * 90°; right is up × forward. Any orthonormal frame works (the raster culls nothing); these keep world y up on the side
 * faces.
 */
const FACE_FRAMES = new Float64Array([
  1, 0, 0, 0, 1, 0, POINT_FACE_ANGLE,
  -1, 0, 0, 0, 1, 0, POINT_FACE_ANGLE,
  0, -1, 0, 0, 0, 1, POINT_FACE_ANGLE,
  0, 1, 0, 0, 0, -1, POINT_FACE_ANGLE,
  0, 0, 1, 0, 1, 0, POINT_FACE_ANGLE,
  0, 0, -1, 0, 1, 0, POINT_FACE_ANGLE,
]);

/** `spotClip`'s frame, made each call. */
const SPOT_FRAME = new Float64Array(FRAME_WORDS);

/**
 * World to clip of a local map, column-major into `out[at … at + 15]` (`VsmLocalState.toClip`, `MAP.TO_LIGHT`): a square
 * perspective frustum from `pose`'s position (`LOCAL_POSE`) along `frame[f …]`'s unit forward, with its unit up
 * orthogonal to it and its full angle (`FRAME_WORDS`); ndc x and y in −1…1 span the map (x right, y up seen from the
 * light) and depth runs 0 at `near` to 1 at the pose's range (WebGPU's range; the raster writes it, `raster.ts`). w is
 * the distance along forward.
 */
export function localClip(pose: ArrayLike<number>, frame: ArrayLike<number>, f: number, near: number, out: Float32Array | number[], at: number): void {
  const px = pose[LOCAL_POSE.X]!, py = pose[LOCAL_POSE.Y]!, pz = pose[LOCAL_POSE.Z]!, far = pose[LOCAL_POSE.RANGE]!;
  const fx = frame[f]!, fy = frame[f + 1]!, fz = frame[f + 2]!, ux = frame[f + 3]!, uy = frame[f + 4]!, uz = frame[f + 5]!;
  // right = up × forward.
  const rx = uy * fz - uz * fy, ry = uz * fx - ux * fz, rz = ux * fy - uy * fx;
  const s = 1 / Math.tan(frame[f + 6]! / 2);
  const a = far / Math.max(far - near, 1e-6);
  const r0 = -(rx * px + ry * py + rz * pz), u0 = -(ux * px + uy * py + uz * pz), f0 = -(fx * px + fy * py + fz * pz);
  // Rows: x = s·right, y = s·up, z = a·(forward − near), w = forward (each as world · axis − pos · axis).
  out[at] = s * rx;
  out[at + 4] = s * ry;
  out[at + 8] = s * rz;
  out[at + 12] = s * r0;
  out[at + 1] = s * ux;
  out[at + 5] = s * uy;
  out[at + 9] = s * uz;
  out[at + 13] = s * u0;
  out[at + 2] = a * fx;
  out[at + 6] = a * fy;
  out[at + 10] = a * fz;
  out[at + 14] = a * (f0 - near);
  out[at + 3] = fx;
  out[at + 7] = fy;
  out[at + 11] = fz;
  out[at + 15] = f0;
}

/**
 * A spot light's map (`localClip`) from `pose` (`LOCAL_POSE`), its frustum the cone's square: the pose's angle the
 * cone's full angle (clamped short of 0 and π). Up is world y, or z when the light points nearly straight up or down.
 */
export function spotClip(pose: ArrayLike<number>, near: number, out: Float32Array | number[], at: number): void {
  const dx = pose[LOCAL_POSE.DX]!, dy = pose[LOCAL_POSE.DY]!, dz = pose[LOCAL_POSE.DZ]!;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  const fx = dx / len, fy = dy / len, fz = dz / len;
  // up' = the world's up with its forward part removed, normalised.
  let ux = 0, uy = 1, uz = 0;
  if (Math.abs(fy) > 0.999) ((uy = 0), (uz = 1));
  const along = ux * fx + uy * fy + uz * fz;
  ux -= along * fx;
  uy -= along * fy;
  uz -= along * fz;
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
  const m = SPOT_FRAME;
  m[0] = fx;
  m[1] = fy;
  m[2] = fz;
  m[3] = ux / ul;
  m[4] = uy / ul;
  m[5] = uz / ul;
  m[6] = Math.min(Math.max(pose[LOCAL_POSE.ANGLE]!, 1e-3), Math.PI - 1e-3);
  localClip(pose, m, 0, near, out, at);
}

/** A point light's six face maps (`localClip`, 90° each) from `pose`'s position and range, in `POINT_FACES` order, into `out[at … at + 95]`. */
export function pointClip(pose: ArrayLike<number>, near: number, out: Float32Array | number[], at: number): void {
  for (let f = 0; f < POINT_FACES; f++) localClip(pose, FACE_FRAMES, f * FRAME_WORDS, near, out, at + f * 16);
}

/**
 * Where the world box at `b[o…]` lies in a local map whose world to clip is `m` (column-major): `out` gets its ndc
 * rectangle (x0, y0, x1, y1) clamped to the map, then the least and greatest clip w of its part in front of the light;
 * false when no part of it is in front, within the range and inside the map. The CPU mirror of the KSL rule
 * `vsmLocalBounds` below, which marking's invalidation uses: corners in front, and where the box's edges
 * cross w = `LOCAL_FRONT`. Allocates nothing.
 */
export function localRect(m: ArrayLike<number>, b: ArrayLike<number>, o: number, out: Float64Array): boolean {
  let x0 = 1e30, y0 = 1e30, x1 = -1e30, y1 = -1e30, w0 = Infinity, w1 = -Infinity;
  let inRange = false;
  for (let c = 0; c < 8; c++) {
    const px = b[o + (c & 1 ? 3 : 0)]!, py = b[o + (c & 2 ? 4 : 1)]!, pz = b[o + (c & 4 ? 5 : 2)]!;
    const cx = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!;
    const cy = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!;
    const cz = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
    const cw = m[3]! * px + m[7]! * py + m[11]! * pz + m[15]!;
    const front = cw > LOCAL_FRONT_W;
    if (front) {
      const x = cx / cw, y = cy / cw;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      if (cw < w0) w0 = cw;
      if (cw > w1) w1 = cw;
    }
    if (cz <= cw) inRange = true;
    for (let bit = 1; bit < 8; bit *= 2) {
      if (c & bit) continue;
      const d = c + bit;
      const qx = b[o + (d & 1 ? 3 : 0)]!, qy = b[o + (d & 2 ? 4 : 1)]!, qz = b[o + (d & 4 ? 5 : 2)]!;
      const qw = m[3]! * qx + m[7]! * qy + m[11]! * qz + m[15]!;
      if (front === qw > LOCAL_FRONT_W) continue;
      const t = (LOCAL_FRONT_W - cw) / (qw - cw);
      const ex = cx + (m[0]! * qx + m[4]! * qy + m[8]! * qz + m[12]! - cx) * t;
      const ey = cy + (m[1]! * qx + m[5]! * qy + m[9]! * qz + m[13]! - cy) * t;
      const ew = cw + (qw - cw) * t;
      const x = ex / ew, y = ey / ew;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      if (ew < w0) w0 = ew;
      if (ew > w1) w1 = ew;
    }
  }
  x0 = Math.max(x0, -1);
  y0 = Math.max(y0, -1);
  x1 = Math.min(x1, 1);
  y1 = Math.min(y1, 1);
  out[0] = x0;
  out[1] = y0;
  out[2] = x1;
  out[3] = y1;
  out[4] = w0;
  out[5] = w1;
  return inRange && x0 <= x1 && y0 <= y1;
}

/**
 * World to clip for page (`px`, `py`) of `mip` of a local map whose world to clip is `m` (column-major), into
 * `out[at…]`: the face's projection with the page's ndc square scaled to fill x and y −1…1 (y up, as the pools), depth
 * the map's own z/w (0 at `LOCAL_NEAR`, 1 at the range), or 1 − z/w with reversed depth.
 */
export function localPageMatrix(m: ArrayLike<number>, mip: number, px: number, py: number, reverse: boolean, out: Float32Array, at: number): void {
  const pages = mipPages(mip), cx = 2 * px + 1 - pages, cy = 2 * py + 1 - pages;
  for (let c = 0; c < 4; c++) {
    const x = m[c * 4]!, y = m[c * 4 + 1]!, z = m[c * 4 + 2]!, w = m[c * 4 + 3]!;
    out[at + c * 4] = pages * x - cx * w;
    out[at + c * 4 + 1] = pages * y - cy * w;
    out[at + c * 4 + 2] = reverse ? w - z : z;
    out[at + c * 4 + 3] = w;
  }
}

/** A page's render rank (0 finest … `RANK_COUNT − 1` coarsest): its map's rank base plus its mip, clamped. */
export function rankOf(rankBase: number, mip: number): number {
  return Math.min(rankBase + mip, RANK_COUNT - 1);
}

/**
 * A resident page's LRU bucket after `age` frames unrequested: −1 when younger than `evictFrames` (not reclaimable),
 * else 0 (oldest, `evictFrames × 2^7` and more) … `AGE_BUCKET_COUNT − 1` (just reclaimable).
 */
export function ageBucket(age: number, evictFrames: number): number {
  if (age < evictFrames) return -1;
  const doublings = Math.floor(Math.log2(age / evictFrames));
  return AGE_BUCKET_COUNT - 1 - Math.min(doublings, AGE_BUCKET_COUNT - 1);
}

/** A box corner counts as in front of a local map's light past this clip w (metres); edges are clipped there. */
const LOCAL_FRONT = "1.0e-4";
/** `LOCAL_FRONT` as a number, for `localRect`. */
const LOCAL_FRONT_W = 1.0e-4;

/**
 * The same rules in KSL, for the kernels (`PAGE_MATH.text("wgsl")`) and the tests (`PAGE_MATH.js()`). Integers are
 * `KI` (page numbers may be negative); `vsmMipStart(m)` is `MIP_START[m]` in closed form, `(4^8 − 4^(8 − m)) / 3`.
 *
 * `vsmLocalBounds(c0, c1, c2, c3, lo, hi)` (wave 4, T22): where a world box lies in a local map whose world-to-clip
 * columns are `c0…c3` (`localClip`), as an ndc rectangle (x0, y0, x1, y1) clamped to the map, or the empty
 * (1, 1, −1, −1) when no part of the box is in front of the light, within its range and inside the frustum's sides. The
 * part behind the light is clipped away (its edges cut at w = 10⁻⁴), so a box beside or behind a point face, or behind a
 * spot, touches none of its pages, where taking the whole map would redraw (or compose) every page of it each time.
 */
export const PAGE_MATH: ShaderSource = shaderSource(/* KSL */ `
FN(KF, vsmLevelTexel, KI level) {
  return exp2(KF(level - ${LEVEL_TEXEL_SHIFT}));
}
FN(KF, vsmLevelPageWidth, KI level) {
  return exp2(KF(level - ${LEVEL_PAGE_SHIFT}));
}
FN(KI, vsmLevelOrigin, KF coord, KI level) {
  return KI(floor(coord / vsmLevelPageWidth(level) + 0.5));
}
FN(KI, vsmSlotOf, KI page) {
  return page & ${PAGES - 1};
}
FN(KI, vsmSlotPage, KI slot, KI origin) {
  VAR(KI, lo) = origin - ${HALF_PAGES};
  return lo + ((slot - vsmSlotOf(lo)) & ${PAGES - 1});
}
FN(KB, vsmInWindow, KI page, KI origin) {
  return page >= origin - ${HALF_PAGES} && page < origin + ${HALF_PAGES};
}
FN(KI, vsmSunEntry, KI x, KI y) {
  return vsmSlotOf(y) * ${PAGES} + vsmSlotOf(x);
}
FN(KI, vsmPageFirst, KF lo, KF width, KI origin) {
  return max(KI(floor(lo / width)), origin - ${HALF_PAGES});
}
FN(KI, vsmPageLast, KF hi, KF width, KI origin) {
  return min(KI(floor(hi / width)), origin + ${HALF_PAGES - 1});
}
FN(KI, vsmSunLevel, KF footprint, KI firstLevel, KI lastLevel, KF bias) {
  if (footprint <= 0.0) {
    return firstLevel;
  }
  VAR(KF, level) = floor(log2(footprint) + ${LEVEL_TEXEL_SHIFT}.0 + bias);
  return KI(clamp(level, KF(firstLevel), KF(lastLevel)));
}
FN(KI, vsmMipPages, KI mip) {
  return ${PAGES} >> KU(mip);
}
FN(KI, vsmMipStart, KI mip) {
  return (65536 - (1 << KU(2 * (8 - mip)))) / 3;
}
FN(KI, vsmLocalEntry, KI mip, KI x, KI y) {
  return vsmMipStart(mip) + y * vsmMipPages(mip) + x;
}
FN(KI, vsmEntryMip, KI entry) {
  VAR(KI, mip) = 0;
  for (VAR(KI, m) = 1; m < ${LOCAL_MIPS}; m++) {
    if (entry >= vsmMipStart(m)) {
      mip = m;
    }
  }
  return mip;
}
FN(KI, vsmLocalMip, KF footprint, KF w, KF texel, KF bias) {
  VAR(KF, t0) = texel * w;
  if (footprint <= 0.0 || t0 <= 0.0) {
    return 0;
  }
  return KI(clamp(floor(log2(footprint / t0) + bias), 0.0, ${LOCAL_MIPS - 1}.0));
}
FN(KI, vsmNdcPage, KF ndc, KI pages) {
  return KI(clamp(floor((ndc * 0.5 + 0.5) * KF(pages)), 0.0, KF(pages - 1)));
}
FN(KI, vsmCubeFace, KV3 d) {
  VAR(KV3, a) = abs(d);
  if (a.x >= a.y && a.x >= a.z) {
    return select(1, 0, d.x >= 0.0);
  }
  if (a.y >= a.z) {
    return select(2, 3, d.y >= 0.0);
  }
  return select(5, 4, d.z >= 0.0);
}
FN(KV4, vsmClipPoint, KV4 c0, KV4 c1, KV4 c2, KV4 c3, KV3 lo, KV3 hi, KI corner) {
  VAR(KV3, p) = KV3(select(lo.x, hi.x, (corner & 1) != 0), select(lo.y, hi.y, (corner & 2) != 0), select(lo.z, hi.z, (corner & 4) != 0));
  return c0 * p.x + c1 * p.y + c2 * p.z + c3;
}
FN(KV4, vsmClipGrow, KV4 r, KV4 p) {
  VAR(KF, x) = p.x / p.w;
  VAR(KF, y) = p.y / p.w;
  return KV4(min(r.x, x), min(r.y, y), max(r.z, x), max(r.w, y));
}
FN(KV4, vsmLocalBounds, KV4 c0, KV4 c1, KV4 c2, KV4 c3, KV3 lo, KV3 hi) {
  VAR(KV4, r) = KV4(1.0e30, 1.0e30, -1.0e30, -1.0e30);
  VAR(KB, inRange) = false;
  for (VAR(KI, c) = 0; c < 8; c++) {
    VAR(KV4, p) = vsmClipPoint(c0, c1, c2, c3, lo, hi, c);
    VAR(KB, front) = p.w > ${LOCAL_FRONT};
    if (front) {
      r = vsmClipGrow(r, p);
    }
    if (p.z <= p.w) {
      inRange = true;
    }
    for (VAR(KI, b) = 1; b < 8; b = b * 2) {
      if ((c & b) == 0) {
        VAR(KV4, q) = vsmClipPoint(c0, c1, c2, c3, lo, hi, c + b);
        if (front != (q.w > ${LOCAL_FRONT})) {
          r = vsmClipGrow(r, mix(p, q, (${LOCAL_FRONT} - p.w) / (q.w - p.w)));
        }
      }
    }
  }
  r = KV4(max(r.x, -1.0), max(r.y, -1.0), min(r.z, 1.0), min(r.w, 1.0));
  if (!inRange || r.x > r.z || r.y > r.w) {
    return KV4(1.0, 1.0, -1.0, -1.0);
  }
  return r;
}
FN(KI, vsmRankOf, KI rankBase, KI mip) {
  return min(rankBase + mip, ${RANK_COUNT - 1});
}
FN(KI, vsmAgeBucket, KI age, KI evictFrames) {
  if (age < evictFrames) {
    return -1;
  }
  VAR(KI, doublings) = KI(floor(log2(KF(age) / KF(evictFrames))));
  return ${AGE_BUCKET_COUNT - 1} - min(doublings, ${AGE_BUCKET_COUNT - 1});
}
`);
