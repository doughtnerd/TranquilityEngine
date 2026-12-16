/**
 * The map table on the CPU (ADR 0782 §1, §3): a row a virtual map (`layout.ts`'s `MAP`), rewritten each frame from
 * `setMaps`. Rows `0 … sunLevels − 1` are the sun's levels (level `firstLevel + i`, table from `i × SUN_ENTRIES`); the
 * rows after are local maps, one a spot light and six a point light (`cubeFace` order), each with a local table of
 * `LOCAL_ENTRIES` after the sun's. A local light keeps its rows (and so its cached pages) while it stays in `setMaps`.
 *
 * Transient flags are rewritten every frame: `LIVE` on every map in use; `SCROLLED` on a sun level whose window moved
 * (the frame pass frees the pages that left it); `INVALIDATE` when the caller says the light changed, or on every map
 * when the frame's dirty boxes overflowed (`invalidateAll`). A light (or the sun) that leaves `setMaps` gets `RELEASE` for one frame, so the
 * frame pass frees its pages and clears its entries, and its rows are reused from the frame after.
 *
 * Nothing is allocated in a frame whose lights are the ones of the frame before. Internal: not public API.
 */
import { RangeAllocator, type Range } from "../gpuKernels/rangeAllocator";
import type { VsmLocalState, VsmMapsState } from "./index";
import { MAP, MAP_FLAGS, MAP_KIND, NONE } from "./layout";
import { coarseLevel, LOCAL_ENTRIES, LOCAL_MIPS, LOCAL_RANK_BASE, levelOrigin, levelTexel, POINT_FACES, SUN_ENTRIES } from "./pageMath";
import type { VsmPoolLayout } from "./pool";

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

  constructor(
    layout: VsmPoolLayout,
    private readonly firstLevel: number,
  ) {
    this.words = new Uint32Array(layout.maps * MAP.WORDS);
    this.ints = new Int32Array(this.words.buffer);
    this.floats = new Float32Array(this.words.buffer);
    this.sunLevels = layout.sunLevels;
    this.localRows = layout.maps - layout.sunLevels;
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
  update(state: VsmMapsState): void {
    this.frame++;
    // Rows released last frame are free from now (the frame pass has cleared their entries).
    for (let i = 0; i < this.releasing.length; i++) {
      const l = this.releasing[i]!;
      this.clearRows(l.rows.offset, l.rows.size);
      this.rows.release(l.rows);
      this.spare.push(l);
    }
    this.releasing.length = 0;
    this.writeSun(state);
    for (let i = 0; i < state.localCount; i++) this.writeLocal(state.locals[i]!);
    this.locals.forEach(this.sweep);
  }

  /** Releases a light that wasn't in this frame's `setMaps` (made once: `forEach` allocates no iterator). */
  private readonly sweep = (l: Local): void => {
    if (l.seen === this.frame) return;
    this.locals.delete(l.id);
    this.releaseRows(l);
  };

  private writeSun(state: VsmMapsState): void {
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
    const m = sun.toLight, c = state.centre;
    const cx = m[0]! * c[0]! + m[4]! * c[1]! + m[8]! * c[2]! + m[12]!;
    const cy = m[1]! * c[0]! + m[5]! * c[1]! + m[9]! * c[2]! + m[13]!;
    const last = this.firstLevel + this.sunLevels - 1;
    this.coarse = coarseLevel(state.shadowDistance, this.firstLevel, last);
    for (let i = 0; i < this.sunLevels; i++) {
      const at = i * MAP.WORDS;
      const level = this.firstLevel + i;
      const ox = levelOrigin(cx, level);
      const oy = levelOrigin(cy, level);
      const px = first ? ox : this.ints[at + MAP.ORIGIN_X]!;
      const py = first ? oy : this.ints[at + MAP.ORIGIN_Y]!;
      for (let k = 0; k < 16; k++) this.floats[at + MAP.TO_LIGHT + k] = m[k]!;
      this.words[at + MAP.KIND] = MAP_KIND.SUN;
      this.words[at + MAP.LEVEL] = level;
      this.words[at + MAP.TABLE] = i * SUN_ENTRIES;
      let flags = MAP_FLAGS.LIVE;
      if (px !== ox || py !== oy) flags |= MAP_FLAGS.SCROLLED;
      if (sun.invalidate) flags |= MAP_FLAGS.INVALIDATE;
      this.words[at + MAP.FLAGS] = flags;
      this.ints[at + MAP.ORIGIN_X] = ox;
      this.ints[at + MAP.ORIGIN_Y] = oy;
      this.ints[at + MAP.PREVIOUS_X] = px;
      this.ints[at + MAP.PREVIOUS_Y] = py;
      this.floats[at + MAP.TEXEL] = levelTexel(level);
      this.words[at + MAP.LIGHT] = NONE;
      this.words[at + MAP.MIPS] = 1;
      this.words[at + MAP.RANK_BASE] = level;
      this.floats[at + MAP.DEPTH_NEAR] = sun.depthNear;
      this.floats[at + MAP.DEPTH_FAR] = sun.depthFar;
    }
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
