/**
 * Which renderer slots the views chose differently for since the last frame (ADR 0738, CPU pass 2): the mesh feature lists
 * a renderer again only when one of its views (or the casters) chose a different hidden bit, level or fade for it.
 *
 * Each frame compares the views' result arrays with copies of last frame's, slot by slot over typed arrays, and keeps the
 * copies. A renderer listed at some frame was listed again at every later frame its slot changed, so "unchanged since
 * last frame" is "unchanged since it was listed". That replaced a per-renderer comparison of every view's values against
 * a copy each renderer kept (the night city: 2 ms a frame over 2,000 renderers and up to 20 views, the most expensive
 * function of the frame by self time). Allocates only when a count of views or slots grows.
 *
 * Not public API.
 */
import type { VisibilityResult } from "../visibility/types";

/** One view's arrays as last frame had them. */
interface Copy {
  hidden: Uint8Array;
  levels: Uint8Array;
  fade: Float32Array;
}

const NO_U8 = new Uint8Array(0);
const NO_F32 = new Float32Array(0);

/** @internal The slots whose choice changed this frame. */
export class ViewChoices {
  private readonly copies: Copy[] = [];
  private casterLevels: Uint8Array = NO_U8;
  private casterFade: Float32Array = NO_F32;
  /** 1 where the slot's choice changed in some view (or the casters) this frame. */
  private changed: Uint8Array = NO_U8;
  private views = -1;
  /** Slots compared: past it, every slot counts as changed. */
  private slots = 0;

  /**
   * This frame's choices: `results` (a view's result, or null for a view without one) and the casters'. `fresh`: every
   * slot counts as changed (the slots were numbered anew).
   */
  update(results: readonly (VisibilityResult | null)[], casters: VisibilityResult | null, fresh: boolean): void {
    let n = casters ? casters.casterLevels.length : 0;
    for (let k = 0; k < results.length; k++) n = Math.max(n, results[k]?.levels.length ?? 0);
    let all = fresh || results.length !== this.views || n !== this.slots;
    this.views = results.length;
    this.slots = n;
    if (this.changed.length < n) this.changed = new Uint8Array(n);
    const changed = this.changed;
    changed.fill(all ? 1 : 0, 0, n);
    for (let k = 0; k < results.length; k++) {
      let c = this.copies[k];
      if (!c || c.levels.length < n) {
        c = this.copies[k] = { hidden: new Uint8Array(n), levels: new Uint8Array(n), fade: new Float32Array(n) };
        all = true;
      }
      const r = results[k];
      compareU8(c.hidden, r ? r.hidden : NO_U8, n, changed);
      compareU8(c.levels, r ? r.levels : NO_U8, n, changed);
      compareF32(c.fade, r ? r.fade : NO_F32, n, changed);
    }
    if (this.casterLevels.length < n) {
      this.casterLevels = new Uint8Array(n);
      this.casterFade = new Float32Array(n);
      all = true;
    }
    compareU8(this.casterLevels, casters ? casters.casterLevels : NO_U8, n, changed);
    compareF32(this.casterFade, casters ? casters.fade : NO_F32, n, changed);
    if (all) changed.fill(1, 0, n);
  }

  /** Whether the views (or the casters) chose for `slot` what they did last frame. */
  same(slot: number): boolean {
    return slot >= 0 && slot < this.slots && this.changed[slot] === 0;
  }
}

/** Marks in `changed` the slots below `n` where `source` (0 past its end) differs from `copy`, and copies it over. */
function compareU8(copy: Uint8Array, source: Uint8Array, n: number, changed: Uint8Array): void {
  const m = Math.min(n, source.length);
  for (let i = 0; i < m; i++) {
    const v = source[i]!;
    if (copy[i] !== v) {
      copy[i] = v;
      changed[i] = 1;
    }
  }
  for (let i = m; i < n; i++) {
    if (copy[i] !== 0) {
      copy[i] = 0;
      changed[i] = 1;
    }
  }
}

function compareF32(copy: Float32Array, source: Float32Array, n: number, changed: Uint8Array): void {
  const m = Math.min(n, source.length);
  for (let i = 0; i < m; i++) {
    const v = source[i]!;
    if (copy[i] !== v && !(v !== v && copy[i] !== copy[i])) {
      copy[i] = v;
      changed[i] = 1;
    }
  }
  for (let i = m; i < n; i++) {
    if (copy[i] !== 0) {
      copy[i] = 0;
      changed[i] = 1;
    }
  }
}
