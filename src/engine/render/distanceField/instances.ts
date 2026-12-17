/**
 * The global distance field's instance table (ADR 0784 §2): one `INSTANCE` row per instance in the field, what changed
 * since the field last read it, and which instances are moving. Fed by the render scene's proxies on the render thread
 * (wave 2's `babylon/distanceFieldFeed.ts`); read by the field through `FieldInstanceSource`. Renderer-neutral, no
 * Babylon. Internal: not public API.
 *
 * Still and moving (§2 "Moving objects", the rule 0741 and 0782 use for casters): no flag marks an object static. An
 * instance is still until its matrix changes, then moving until it has been unchanged for `STILL_FRAMES` frames.
 * - A still instance merges into the bricks' still content. One that is **added** or **removed** dirties its box; one
 *   that is **teleported** dirties its old and new box and stays still.
 * - One that **starts moving** dirties its old box (its still content must re-merge without it: from now on it is
 *   merged over the stash each frame) and joins the moving list.
 * - One that **settles** (still for `STILL_FRAMES` frames) leaves the moving list and dirties the box it settled in,
 *   which re-merges with it as still content.
 * - A moving instance that is removed or teleported dirties nothing: the still content never held it.
 *
 * Matrices are column-major 4 × 4 model-to-world (Babylon's and three.js's layout); the row stores the inverse as three
 * rows, the world box of the instance's local box, and the smallest and largest axis scale.
 *
 * No allocation per frame: the arrays grow by doubling only when rows or dirty boxes outgrow them.
 */
import type { FieldInstanceSource } from "./index";
import { INSTANCE, INSTANCE_FLAGS, NONE, STILL_FRAMES } from "./layout";

/** What an instance is in the field, besides its matrix. */
export interface FieldInstanceDesc {
  /** `INSTANCE_SOURCE`: the kind in the top bits and its index (a mesh's `FIELD_ENTRY` row). */
  readonly source: number;
  /** Its local box: min x, y, z, max x, y, z (its mesh field's box, or its shape's). */
  readonly localBox: ArrayLike<number>;
  /** 1 for opaque; under 1 for cutout and foliage. */
  readonly coverage: number;
  /** `INSTANCE_FLAGS.TWO_SIDED` and `CUTOUT` (`MOVING` is the table's). */
  readonly flags: number;
  /** Its row in GI's material table, or `NONE`. */
  readonly material: number;
}

/** The instance table; implements the field's `FieldInstanceSource`. */
export class FieldInstanceTable implements FieldInstanceSource {
  capacity = 0;
  f32 = new Float32Array(0);
  u32 = new Uint32Array(0);
  changed = new Uint32Array(0);
  changedCount = 0;
  dirtyBoxes = new Float32Array(6 * 16);
  dirtyBoxCount = 0;
  moving = new Uint32Array(0);
  movingCount = 0;

  /** Per row: its model-to-world matrix (the 12 words that aren't the last row, column-major). */
  private matrices = new Float32Array(0);
  /** Per row: its local box. */
  private localBoxes = new Float32Array(0);
  /** Per row: in use, marked changed, position in the moving list (or -1), frame of its last move. */
  private live = new Uint8Array(0);
  private changedMark = new Uint8Array(0);
  private movingAt = new Int32Array(0);
  private lastMove = new Int32Array(0);
  private free: number[] = [];
  private used = 0;
  private frame = 0;
  private readonly box = new Float32Array(6);

  constructor(capacity = 64) {
    this.grow(Math.max(1, capacity));
  }

  /** Rows in use. */
  get count(): number {
    return this.used - this.free.length;
  }

  /** Adds a still instance with model-to-world `matrix` (16 numbers, column-major); returns its row. */
  add(matrix: ArrayLike<number>, desc: FieldInstanceDesc): number {
    let row = this.free.pop();
    if (row === undefined) {
      if (this.used === this.capacity) this.grow(this.capacity * 2);
      row = this.used++;
    }
    this.live[row] = 1;
    this.movingAt[row] = -1;
    for (let k = 0; k < 6; k++) this.localBoxes[row * 6 + k] = desc.localBox[k]!;
    const at = row * INSTANCE.WORDS;
    this.u32[at + INSTANCE.SOURCE] = desc.source;
    this.f32[at + INSTANCE.COVERAGE] = desc.coverage;
    this.u32[at + INSTANCE.FLAGS] = desc.flags & ~INSTANCE_FLAGS.MOVING;
    this.u32[at + INSTANCE.MATERIAL] = desc.material;
    this.storeMatrix(row, matrix);
    this.writeRow(row);
    this.dirtyRowBox(row);
    return row;
  }

  /** Removes `row`'s instance. */
  remove(row: number): void {
    if (!this.live[row]) return;
    if (this.movingAt[row]! >= 0) this.leaveMoving(row);
    else this.dirtyRowBox(row);
    this.live[row] = 0;
    const at = row * INSTANCE.WORDS;
    this.u32[at + INSTANCE.SOURCE] = 0; // INSTANCE_SOURCE.NONE: the kernels skip it
    this.u32[at + INSTANCE.FLAGS] = 0;
    this.u32[at + INSTANCE.MATERIAL] = NONE;
    this.markChanged(row);
    this.free.push(row);
  }

  /**
   * `row`'s new model-to-world matrix. Unchanged: nothing happens. `teleport`: a jump, not motion (a still instance
   * stays still, its old and new boxes re-merge). Otherwise it is moving from this frame.
   */
  setMatrix(row: number, matrix: ArrayLike<number>, teleport = false): void {
    if (!this.live[row] || this.sameMatrix(row, matrix)) return;
    const moving = this.movingAt[row]! >= 0;
    if (!moving) this.dirtyRowBox(row); // its old box: teleported away, or from now on merged as a mover
    this.storeMatrix(row, matrix);
    if (!teleport) {
      this.lastMove[row] = this.frame;
      if (!moving) this.joinMoving(row);
    }
    this.writeRow(row);
    if (teleport && !moving) this.dirtyRowBox(row); // its new box
  }

  /** `row`'s source, coverage, flags or material changed (a mesh field became resident, a material changed). */
  setDesc(row: number, desc: Omit<FieldInstanceDesc, "localBox"> & { readonly localBox?: ArrayLike<number> }): void {
    if (!this.live[row]) return;
    const moving = this.movingAt[row]! >= 0;
    if (!moving) this.dirtyRowBox(row);
    if (desc.localBox) for (let k = 0; k < 6; k++) this.localBoxes[row * 6 + k] = desc.localBox[k]!;
    const at = row * INSTANCE.WORDS;
    this.u32[at + INSTANCE.SOURCE] = desc.source;
    this.f32[at + INSTANCE.COVERAGE] = desc.coverage;
    this.u32[at + INSTANCE.FLAGS] = (desc.flags & ~INSTANCE_FLAGS.MOVING) | (moving ? INSTANCE_FLAGS.MOVING : 0);
    this.u32[at + INSTANCE.MATERIAL] = desc.material;
    this.writeRow(row);
    if (!moving) this.dirtyRowBox(row);
  }

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) m (new − old; ADR 0786 §3.2): every row's matrix and box move by
   * the opposite, as the space did. Not a move: no instance becomes a mover and no box goes dirty, since the field's
   * clipmaps move with the space (`MergeSchedule.rebase`). The rows are marked changed (uploaded again); dirty boxes
   * not yet taken move too.
   */
  rebase(dx: number, dy: number, dz: number): void {
    if (dx === 0 && dy === 0 && dz === 0) return;
    for (let row = 0; row < this.used; row++) {
      if (!this.live[row]) continue;
      const at = row * 12 + 9;
      this.matrices[at] -= dx;
      this.matrices[at + 1] -= dy;
      this.matrices[at + 2] -= dz;
      this.writeRow(row);
    }
    for (let i = 0; i < this.dirtyBoxCount; i++) {
      const b = this.dirtyBoxes, at = i * 6;
      b[at] -= dx; b[at + 1] -= dy; b[at + 2] -= dz; b[at + 3] -= dx; b[at + 4] -= dy; b[at + 5] -= dz;
    }
  }

  /** Ends the frame: an instance unchanged for `STILL_FRAMES` frames settles (still again, its box dirty). */
  endFrame(): void {
    for (let i = this.movingCount - 1; i >= 0; i--) {
      const row = this.moving[i]!;
      if (this.frame - this.lastMove[row]! >= STILL_FRAMES) {
        this.leaveMoving(row);
        this.writeRow(row);
        this.dirtyRowBox(row);
      }
    }
    this.frame++;
  }

  takeChanges(): void {
    for (let i = 0; i < this.changedCount; i++) this.changedMark[this.changed[i]!] = 0;
    this.changedCount = 0;
    this.dirtyBoxCount = 0;
  }

  /** Whether `row` is moving. */
  isMoving(row: number): boolean {
    return this.movingAt[row]! >= 0;
  }

  /** `row`'s world box into `out` (min xyz, max xyz). */
  worldBox(row: number, out: Float32Array | number[]): void {
    const at = row * INSTANCE.WORDS;
    for (let a = 0; a < 3; a++) {
      out[a] = this.f32[at + INSTANCE.BOX_MIN + a]!;
      out[a + 3] = this.f32[at + INSTANCE.BOX_MAX + a]!;
    }
  }

  private joinMoving(row: number): void {
    this.movingAt[row] = this.movingCount;
    this.moving[this.movingCount++] = row;
  }

  private leaveMoving(row: number): void {
    const i = this.movingAt[row]!;
    const last = this.moving[--this.movingCount]!;
    this.moving[i] = last;
    this.movingAt[last] = i;
    this.movingAt[row] = -1;
  }

  private sameMatrix(row: number, m: ArrayLike<number>): boolean {
    const s = this.matrices, at = row * 12;
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) if (s[at + c * 3 + r] !== Math.fround(m[c * 4 + r]!)) return false;
    return true;
  }

  private storeMatrix(row: number, m: ArrayLike<number>): void {
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) this.matrices[row * 12 + c * 3 + r] = m[c * 4 + r]!;
  }

  /** Writes `row`'s inverse matrix, world box and scales from its matrix and local box, its MOVING flag, and marks it. */
  private writeRow(row: number): void {
    const m = this.matrices, o = row * 12;
    // Columns: x axis (0..2), y axis (3..5), z axis (6..8), translation (9..11).
    const a = m[o]!, b = m[o + 3]!, c = m[o + 6]!, tx = m[o + 9]!;
    const d = m[o + 1]!, e = m[o + 4]!, f = m[o + 7]!, ty = m[o + 10]!;
    const g = m[o + 2]!, h = m[o + 5]!, i = m[o + 8]!, tz = m[o + 11]!;
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
    const det = a * A + b * B + c * C;
    const k = det !== 0 ? 1 / det : 0;
    // The inverse's 3 × 3 rows (adjugate over the determinant), then its translation −R⁻¹ t.
    const r00 = A * k, r01 = (c * h - b * i) * k, r02 = (b * f - c * e) * k;
    const r10 = B * k, r11 = (a * i - c * g) * k, r12 = (c * d - a * f) * k;
    const r20 = C * k, r21 = (b * g - a * h) * k, r22 = (a * e - b * d) * k;
    const F = this.f32, at = row * INSTANCE.WORDS + INSTANCE.WORLD_TO_LOCAL;
    F[at] = r00; F[at + 1] = r01; F[at + 2] = r02; F[at + 3] = -(r00 * tx + r01 * ty + r02 * tz);
    F[at + 4] = r10; F[at + 5] = r11; F[at + 6] = r12; F[at + 7] = -(r10 * tx + r11 * ty + r12 * tz);
    F[at + 8] = r20; F[at + 9] = r21; F[at + 10] = r22; F[at + 11] = -(r20 * tx + r21 * ty + r22 * tz);
    // The world box: the local box's centre through the matrix, its half-size through |R|.
    const lb = this.localBoxes, l = row * 6;
    const cx = (lb[l]! + lb[l + 3]!) / 2, cy = (lb[l + 1]! + lb[l + 4]!) / 2, cz = (lb[l + 2]! + lb[l + 5]!) / 2;
    const hx = (lb[l + 3]! - lb[l]!) / 2, hy = (lb[l + 4]! - lb[l + 1]!) / 2, hz = (lb[l + 5]! - lb[l + 2]!) / 2;
    const base = row * INSTANCE.WORDS;
    const wx = a * cx + b * cy + c * cz + tx, wy = d * cx + e * cy + f * cz + ty, wz = g * cx + h * cy + i * cz + tz;
    const ex = Math.abs(a) * hx + Math.abs(b) * hy + Math.abs(c) * hz, ey = Math.abs(d) * hx + Math.abs(e) * hy + Math.abs(f) * hz, ez = Math.abs(g) * hx + Math.abs(h) * hy + Math.abs(i) * hz;
    F[base + INSTANCE.BOX_MIN] = wx - ex;
    F[base + INSTANCE.BOX_MIN + 1] = wy - ey;
    F[base + INSTANCE.BOX_MIN + 2] = wz - ez;
    F[base + INSTANCE.BOX_MAX] = wx + ex;
    F[base + INSTANCE.BOX_MAX + 1] = wy + ey;
    F[base + INSTANCE.BOX_MAX + 2] = wz + ez;
    const sx = Math.hypot(a, d, g), sy = Math.hypot(b, e, h), sz = Math.hypot(c, f, i);
    F[base + INSTANCE.SCALE_MIN] = Math.min(sx, sy, sz);
    F[base + INSTANCE.SCALE_MAX] = Math.max(sx, sy, sz);
    const flags = this.u32[base + INSTANCE.FLAGS]! & ~INSTANCE_FLAGS.MOVING;
    this.u32[base + INSTANCE.FLAGS] = flags | (this.movingAt[row]! >= 0 ? INSTANCE_FLAGS.MOVING : 0);
    this.markChanged(row);
  }

  private markChanged(row: number): void {
    if (this.changedMark[row]) return;
    this.changedMark[row] = 1;
    this.changed[this.changedCount++] = row;
  }

  /** Adds `row`'s current world box to the dirty boxes. */
  private dirtyRowBox(row: number): void {
    this.worldBox(row, this.box);
    if ((this.dirtyBoxCount + 1) * 6 > this.dirtyBoxes.length) {
      const next = new Float32Array(this.dirtyBoxes.length * 2);
      next.set(this.dirtyBoxes);
      this.dirtyBoxes = next;
    }
    this.dirtyBoxes.set(this.box, this.dirtyBoxCount * 6);
    this.dirtyBoxCount++;
  }

  private grow(capacity: number): void {
    const buffer = new ArrayBuffer(capacity * INSTANCE.WORDS * 4);
    const f32 = new Float32Array(buffer);
    f32.set(this.f32);
    this.f32 = f32;
    this.u32 = new Uint32Array(buffer);
    const grow = <T extends Float32Array | Uint32Array | Uint8Array | Int32Array>(a: T, n: number): T => {
      const out = new (a.constructor as new (n: number) => T)(n);
      out.set(a);
      return out;
    };
    this.changed = grow(this.changed, capacity);
    this.moving = grow(this.moving, capacity);
    this.matrices = grow(this.matrices, capacity * 12);
    this.localBoxes = grow(this.localBoxes, capacity * 6);
    this.live = grow(this.live, capacity);
    this.changedMark = grow(this.changedMark, capacity);
    this.movingAt = grow(this.movingAt, capacity);
    this.lastMove = grow(this.lastMove, capacity);
    this.capacity = capacity;
  }
}
