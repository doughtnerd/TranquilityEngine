/**
 * The map table on the CPU (ADR 0782 §1, §3): a row a virtual map (`layout.ts`'s `MAP`), rewritten each frame from
 * `setMaps`. Rows `0 … sunLevels − 1` are the sun's levels (level `firstLevel + i`, table from `i × SUN_ENTRIES`); the
 * rows after are local maps, one a spot light and six a point light (`cubeFace` order), each with a local table of
 * `LOCAL_ENTRIES` after the sun's. A local light keeps its rows (and so its cached pages) while it stays in `setMaps`.
 *
 * **The sun's levels** (ADR 0782 §1 "A turning sun", "Depth range"; wave-3 task T20): each level keeps the light basis
 * it was drawn with (light z along the light from the world's origin, so a still sun keeps every page) until the light
 * has turned past its band (`bandAngle`: 0.05° at the first level, doubling a level); then it is drawn again in the new
 * basis, at most one level a frame (`bandLevel`: the furthest past its band, finest first on a tie). A light that turns
 * more than `SUN_JUMP_DEGREES` in a frame, a first frame, or the caller's `invalidate` re-bases every level at once. Each
 * level's depth range is the casters' box along its light plus a margin, made again when the casters outgrow it.
 *
 * **Render origin** (ADR 0786 §3.2, T17): casters and the camera are in render space (world − O). A level's light space
 * stays anchored in the world: its translation is `R·O − anchor` (doubles, then f32), the anchor `R·O` when the level
 * took its basis, so a rebase moves no page and no window (the light coordinate of a world point doesn't change) and
 * the numbers the shaders multiply stay small. A level whose anchor drifts past `ANCHOR_DRIFT` takes a new one (drawn
 * again), so light coordinates stay within a few kilometres at any distance from the world's origin.
 * (Sundial `PagedShadowCore.ts:345, 1871`, MIT.)
 *
 * Transient flags are rewritten every frame: `LIVE` on every map in use; `SCROLLED` on a sun level whose window moved
 * (the frame pass frees the pages that left it); `INVALIDATE` when the caller says the light changed, on a sun level
 * drawn in a new basis or depth range, or on every map when the frame's dirty boxes overflowed (`invalidateAll`). A light (or the sun) that leaves `setMaps` gets `RELEASE` for one frame, so the
 * frame pass frees its pages and clears its entries, and its rows are reused from the frame after.
 *
 * Nothing is allocated in a frame whose lights are the ones of the frame before. Internal: not public API.
 */
import { RangeAllocator, type Range } from "../gpuKernels/rangeAllocator";
import type { VsmLocalFace, VsmLocalState, VsmMapsState, VsmSunLevel } from "./index";
import { MAP, MAP_FLAGS, MAP_KIND, NONE } from "./layout";
import { bandLevel, coarseLevel, LOCAL_ENTRIES, LOCAL_MIPS, LOCAL_RANK_BASE, levelOrigin, levelTexel, POINT_FACES, SUN_ENTRIES, SUN_JUMP_DEGREES } from "./pageMath";
import type { VsmPoolLayout } from "./pool";

/** How far (m) a sun level's light space may sit from its anchor before it takes a new one (f32 step 0.5 mm there). */
const ANCHOR_DRIFT = 4096;
const AT_WORLD_ORIGIN = [0, 0, 0] as const;

/** A local light's rows. */
interface Local {
  id: number;
  kind: number;
  rows: Range;
  /** The frame it was last in `setMaps`. */
  seen: number;
  /** Position and range. */
  readonly sphere: Float32Array;
}

export class VsmMapTable {
  /** The rows, `MAP.WORDS` each (`layout.maps` of them), as `u32`, `i32` and `f32`. */
  readonly words: Uint32Array;
  private readonly ints: Int32Array;
  private readonly floats: Float32Array;
  private readonly sunLevels: number;
  private readonly localRows: number;
  private readonly locals = new Map<number, Local>();
  /** Locals released last frame (rows freed at the next `update`), and records to reuse. */
  private readonly releasing: Local[] = [];
  private readonly spare: Local[] = [];
  private readonly rows = new RangeAllocator();
  private frame = 0;
  private sunLive = false;
  private sunReleasing = false;
  /** The sun's coarse level this frame (`coarseLevel`), or `NONE` without a sun. */
  coarse = NONE;
  /** The light direction each sun level was drawn with (3 a level), last frame's, each level's turn, a depth range. */
  private readonly levelDirection: Float64Array;
  private readonly lastDirection = new Float64Array(3);
  private readonly turned: Float64Array;
  private readonly range = new Float64Array(2);
  /** Each sun level's anchor (3 a level): `R·O` when it took its basis or last re-anchored (light space, doubles). */
  private readonly anchor: Float64Array;

  constructor(
    layout: VsmPoolLayout,
    private readonly firstLevel: number,
  ) {
    this.words = new Uint32Array(layout.maps * MAP.WORDS);
    this.ints = new Int32Array(this.words.buffer);
    this.floats = new Float32Array(this.words.buffer);
    this.sunLevels = layout.sunLevels;
    this.localRows = layout.maps - layout.sunLevels;
    this.levelDirection = new Float64Array(this.sunLevels * 3);
    this.turned = new Float64Array(this.sunLevels);
    this.anchor = new Float64Array(this.sunLevels * 3);
  }

  /** Every live map's pages are drawn again this frame (the dirty boxes overflowed); after `update`. */
  invalidateAll(): void {
    for (let at = MAP.FLAGS; at < this.words.length; at += MAP.WORDS) {
      if (this.words[at]! & MAP_FLAGS.LIVE) this.words[at] = this.words[at]! | MAP_FLAGS.INVALIDATE;
    }
  }

  /** Light `id`'s position (3) and range this frame (valid while `firstMap(id)` isn't `NONE`). */
  lightOf(id: number): Float32Array | null {
    return this.locals.get(id)?.sphere ?? null;
  }

  /** The first map row of light `id` this frame and its kind (`MAP_KIND`), or `NONE`. */
  firstMap(id: number): number {
    const l = this.locals.get(id);
    return l && l.seen === this.frame ? this.sunLevels + l.rows.offset : NONE;
  }

  kindOf(id: number): number {
    return this.locals.get(id)?.kind ?? MAP_KIND.SPOT;
  }

  /** Rewrites every row for `state`. */
  /** The frame's maps; `origin` is the render origin (world metres) `state`'s positions are relative to. */
  update(state: VsmMapsState, origin: ArrayLike<number> = AT_WORLD_ORIGIN): void {
    this.frame++;
    // Rows released last frame are free from now (the frame pass has cleared their entries).
    for (let i = 0; i < this.releasing.length; i++) {
      const l = this.releasing[i]!;
      this.clearRows(l.rows.offset, l.rows.size);
      this.rows.release(l.rows);
      this.spare.push(l);
    }
    this.releasing.length = 0;
    this.writeSun(state, origin);
    for (let i = 0; i < state.localCount; i++) this.writeLocal(state.locals[i]!);
    this.locals.forEach(this.sweep);
  }

  /** Releases a light that wasn't in this frame's `setMaps` (made once: `forEach` allocates no iterator). */
  private readonly sweep = (l: Local): void => {
    if (l.seen === this.frame) return;
    this.locals.delete(l.id);
    this.releaseRows(l);
  };

  /** Sun level `i`'s row into `out` (`VirtualShadows.sunLevel`); false without a live sun. */
  sunLevel(i: number, out: VsmSunLevel): boolean {
    if (!this.sunLive || i < 0 || i >= this.sunLevels) return false;
    const at = i * MAP.WORDS;
    out.map = i;
    out.table = this.words[at + MAP.TABLE]!;
    out.level = this.words[at + MAP.LEVEL]!;
    out.originX = this.ints[at + MAP.ORIGIN_X]!;
    out.originY = this.ints[at + MAP.ORIGIN_Y]!;
    out.depthNear = this.floats[at + MAP.DEPTH_NEAR]!;
    out.depthFar = this.floats[at + MAP.DEPTH_FAR]!;
    for (let k = 0; k < 16; k++) out.toLight[k] = this.floats[at + MAP.TO_LIGHT + k]!;
    return true;
  }

  /** Face `face` of light `id`'s maps this frame into `out` (`VirtualShadows.localFace`); false without it. */
  localFace(id: number, face: number, out: VsmLocalFace): boolean {
    const l = this.locals.get(id);
    if (!l || l.seen !== this.frame || face < 0 || face >= l.rows.size) return false;
    const row = this.sunLevels + l.rows.offset + face, at = row * MAP.WORDS;
    out.map = row;
    out.table = this.words[at + MAP.TABLE]!;
    out.texel = this.floats[at + MAP.TEXEL]!;
    for (let k = 0; k < 16; k++) out.toClip[k] = this.floats[at + MAP.TO_LIGHT + k]!;
    return true;
  }

  private writeSun(state: VsmMapsState, origin: ArrayLike<number>): void {
    const sun = state.sun;
    if (!sun) {
      this.coarse = NONE;
      if (this.sunLive) {
        this.sunLive = false;
        this.sunReleasing = true;
        for (let i = 0; i < this.sunLevels; i++) this.words[i * MAP.WORDS + MAP.FLAGS] = MAP_FLAGS.RELEASE;
      } else if (this.sunReleasing) {
        this.sunReleasing = false;
        this.clearRows(-this.sunLevels, this.sunLevels);
      }
      return;
    }
    const first = !this.sunLive;
    this.sunLive = true;
    this.sunReleasing = false;
    const d = sun.direction;
    const len = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
    const dx = d[0]! / len, dy = d[1]! / len, dz = d[2]! / len;
    // A jump, a first frame or a change the caller names: every level in the new basis at once.
    const last = this.lastDirection;
    const jumped = !first && angleBetween(dx, dy, dz, last[0]!, last[1]!, last[2]!) > JUMP;
    last[0] = dx;
    last[1] = dy;
    last[2] = dz;
    const everything = first || jumped || sun.invalidate;
    const basis = this.levelDirection, turned = this.turned;
    for (let i = 0; i < this.sunLevels; i++) turned[i] = everything ? 0 : angleBetween(dx, dy, dz, basis[i * 3]!, basis[i * 3 + 1]!, basis[i * 3 + 2]!);
    const rebase = everything ? -1 : bandLevel(turned, this.sunLevels, this.firstLevel);
    const c = state.centre;
    const lastLevel = this.firstLevel + this.sunLevels - 1;
    this.coarse = coarseLevel(state.shadowDistance, this.firstLevel, lastLevel);
    for (let i = 0; i < this.sunLevels; i++) {
      const at = i * MAP.WORDS;
      const level = this.firstLevel + i;
      let invalidate = everything;
      if (everything || i === rebase) {
        basis[i * 3] = dx;
        basis[i * 3 + 1] = dy;
        basis[i * 3 + 2] = dz;
        lightBasis(dx, dy, dz, this.floats, at + MAP.TO_LIGHT);
        this.setAnchor(i, at + MAP.TO_LIGHT, origin);
        invalidate = true;
      }
      const m = at + MAP.TO_LIGHT;
      if (!this.placeLight(i, m, origin)) {
        this.setAnchor(i, m, origin);
        this.placeLight(i, m, origin);
        invalidate = true;
      }
      // The level's depth range: the casters' along its light, made again (and the level drawn again) when they
      // outgrow it, shrink well inside it (ADR 0786 §2.4: casters stream out), or the basis is new (0782 §1 "Depth range").
      depthRange(sun.bounds, this.floats, m, this.range);
      if (invalidate || outsideRange(this.range, this.floats[at + MAP.DEPTH_NEAR]!, this.floats[at + MAP.DEPTH_FAR]!)) {
        this.floats[at + MAP.DEPTH_NEAR] = this.range[0]! - DEPTH_MARGIN;
        this.floats[at + MAP.DEPTH_FAR] = this.range[1]! + DEPTH_MARGIN;
        invalidate = true;
      }
      this.floats[at + MAP.CASTERS_NEAR] = this.range[0]!;
      const f = this.floats;
      const cx = f[m]! * c[0]! + f[m + 4]! * c[1]! + f[m + 8]! * c[2]! + f[m + 12]!;
      const cy = f[m + 1]! * c[0]! + f[m + 5]! * c[1]! + f[m + 9]! * c[2]! + f[m + 13]!;
      const ox = levelOrigin(cx, level);
      const oy = levelOrigin(cy, level);
      const px = first ? ox : this.ints[at + MAP.ORIGIN_X]!;
      const py = first ? oy : this.ints[at + MAP.ORIGIN_Y]!;
      this.words[at + MAP.KIND] = MAP_KIND.SUN;
      this.words[at + MAP.LEVEL] = level;
      this.words[at + MAP.TABLE] = i * SUN_ENTRIES;
      let flags = MAP_FLAGS.LIVE;
      if (px !== ox || py !== oy) flags |= MAP_FLAGS.SCROLLED;
      if (invalidate) flags |= MAP_FLAGS.INVALIDATE;
      this.words[at + MAP.FLAGS] = flags;
      this.ints[at + MAP.ORIGIN_X] = ox;
      this.ints[at + MAP.ORIGIN_Y] = oy;
      this.ints[at + MAP.PREVIOUS_X] = px;
      this.ints[at + MAP.PREVIOUS_Y] = py;
      this.floats[at + MAP.TEXEL] = levelTexel(level);
      this.words[at + MAP.LIGHT] = NONE;
      this.words[at + MAP.MIPS] = 1;
      this.words[at + MAP.RANK_BASE] = level;
    }
  }

  /** Level `i`'s anchor: the render origin `O` through its basis (at `m`), in doubles. */
  private setAnchor(i: number, m: number, o: ArrayLike<number>): void {
    const f = this.floats;
    for (let r = 0; r < 3; r++) this.anchor[i * 3 + r] = f[m + r]! * o[0]! + f[m + 4 + r]! * o[1]! + f[m + 8 + r]! * o[2]!;
  }

  /** Level `i`'s translation `R·O − anchor` into its matrix at `m`; false when it drifted past `ANCHOR_DRIFT`. */
  private placeLight(i: number, m: number, o: ArrayLike<number>): boolean {
    const f = this.floats;
    for (let r = 0; r < 3; r++) {
      const t = f[m + r]! * o[0]! + f[m + 4 + r]! * o[1]! + f[m + 8 + r]! * o[2]! - this.anchor[i * 3 + r]!;
      if (Math.abs(t) > ANCHOR_DRIFT) return false;
      f[m + 12 + r] = t;
    }
    return true;
  }

  private writeLocal(light: VsmLocalState): void {
    const kind = light.kind === "point" ? MAP_KIND.POINT : MAP_KIND.SPOT;
    let l = this.locals.get(light.id);
    if (l && l.kind !== kind) {
      this.locals.delete(light.id);
      this.releaseRows(l);
      l = undefined;
    }
    if (!l) {
      const faces = kind === MAP_KIND.POINT ? POINT_FACES : 1;
      const rows = this.rows.allocate(faces);
      if (rows.offset + rows.size > this.localRows) {
        this.rows.release(rows);
        return; // no room: the light reads no virtual map this frame
      }
      l = this.spare.pop() ?? { id: 0, kind: 0, rows, seen: 0, sphere: new Float32Array(4) };
      l.id = light.id;
      l.kind = kind;
      l.rows = rows;
      this.locals.set(light.id, l);
    }
    l.seen = this.frame;
    const flags = MAP_FLAGS.LIVE | (light.invalidate ? MAP_FLAGS.INVALIDATE : 0);
    l.sphere[0] = light.position[0]!;
    l.sphere[1] = light.position[1]!;
    l.sphere[2] = light.position[2]!;
    l.sphere[3] = light.range;
    for (let f = 0; f < l.rows.size; f++) {
      const row = l.rows.offset + f;
      const at = (this.sunLevels + row) * MAP.WORDS;
      for (let k = 0; k < 16; k++) this.floats[at + MAP.TO_LIGHT + k] = light.toClip[f * 16 + k]!;
      this.words[at + MAP.KIND] = kind;
      this.words[at + MAP.LEVEL] = 0;
      this.words[at + MAP.TABLE] = this.sunLevels * SUN_ENTRIES + row * LOCAL_ENTRIES;
      this.words[at + MAP.FLAGS] = flags;
      this.ints[at + MAP.ORIGIN_X] = this.ints[at + MAP.ORIGIN_Y] = 0;
      this.ints[at + MAP.PREVIOUS_X] = this.ints[at + MAP.PREVIOUS_Y] = 0;
      this.floats[at + MAP.TEXEL] = light.texel;
      this.words[at + MAP.LIGHT] = light.id;
      this.words[at + MAP.MIPS] = LOCAL_MIPS;
      this.words[at + MAP.RANK_BASE] = LOCAL_RANK_BASE;
      this.floats[at + MAP.DEPTH_NEAR] = 0;
      this.floats[at + MAP.DEPTH_FAR] = light.range;
    }
  }

  /** `l`'s rows get `RELEASE` this frame and are freed at the next `update`. */
  private releaseRows(l: Local): void {
    for (let f = 0; f < l.rows.size; f++) this.words[(this.sunLevels + l.rows.offset + f) * MAP.WORDS + MAP.FLAGS] = MAP_FLAGS.RELEASE;
    this.releasing.push(l);
  }

  /** Clears `count` local rows from `row` (negative: the sun's rows, counted from the end of the sun's). */
  private clearRows(row: number, count: number): void {
    const start = (this.sunLevels + row) * MAP.WORDS;
    this.words.fill(0, start, start + count * MAP.WORDS);
  }
}

/** `SUN_JUMP_DEGREES` in radians. */
const JUMP = (SUN_JUMP_DEGREES * Math.PI) / 180;
/** Light-space metres past the casters' depth range before a level's range is made again. */
const DEPTH_MARGIN = 64;

/**
 * Light-space metres of room past the margin, at either end, before a level's range is made again smaller (ADR 0786
 * §2.4): casters that went (a cell streamed out, an HLOD proxy hidden) give back depth precision, while casters moving
 * about within it don't redraw the level.
 */
const DEPTH_SHRINK = 3 * DEPTH_MARGIN;

/** Whether casters' range `r` (min, max) needs a level's range `near…far` made again: outside it, or well inside. */
function outsideRange(r: Float64Array, near: number, far: number): boolean {
  if (r[0]! < near || r[1]! > far) return true;
  return r[0]! - DEPTH_MARGIN - near > DEPTH_SHRINK || far - (r[1]! + DEPTH_MARGIN) > DEPTH_SHRINK;
}

/** The angle in radians between unit vectors a and b. */
function angleBetween(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.acos(Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz)));
}

/**
 * World to light space for light direction f (unit), written column-major into `out` from `at`: x and y across the
 * light, z along it, from the world's origin (so a still sun keeps every page). Up is world y, or z when the light is
 * near vertical.
 */
function lightBasis(fx: number, fy: number, fz: number, out: Float32Array, at: number): void {
  let ux = 0, uy = 1, uz = 0;
  if (Math.abs(fy) > 0.999) ((ux = 0), (uy = 0), (uz = 1));
  // right = up × f, up' = f × right.
  let rx = uy * fz - uz * fy, ry = uz * fx - ux * fz, rz = ux * fy - uy * fx;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  const vx = fy * rz - fz * ry, vy = fz * rx - fx * rz, vz = fx * ry - fy * rx;
  out.fill(0, at, at + 16);
  out[at] = rx;
  out[at + 4] = ry;
  out[at + 8] = rz;
  out[at + 1] = vx;
  out[at + 5] = vy;
  out[at + 9] = vz;
  out[at + 2] = fx;
  out[at + 6] = fy;
  out[at + 10] = fz;
  out[at + 15] = 1;
}

/** The light-space z range (min, max) of world box `b` through the matrix at `m[at…]` into `out`; ±1024 m when empty. */
function depthRange(b: ArrayLike<number>, m: Float32Array, at: number, out: Float64Array): void {
  if (!(b[0]! <= b[3]!)) {
    out[0] = -1024;
    out[1] = 1024;
    return;
  }
  let lo = Infinity, hi = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? b[3]! : b[0]!, y = c & 2 ? b[4]! : b[1]!, z = c & 4 ? b[5]! : b[2]!;
    const lz = m[at + 2]! * x + m[at + 6]! * y + m[at + 10]! * z + m[at + 14]!;
    lo = Math.min(lo, lz);
    hi = Math.max(hi, lz);
  }
  out[0] = lo;
  out[1] = hi;
}
