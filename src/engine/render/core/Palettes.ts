/**
 * The skin palette arena (ADR 0827; `api-and-models.md` sections 3.3 and 11.4, task B8; layout revision 7's
 * `Capacities.palette_joints` and `skin_palette_ptr`, `docs/plans/2026-12-render-core-stages-rev7.md` §1.6 and §2;
 * the core's side is `native/render/crates/render-core/src/skin/mod.rs`). It is also the writer's `DrawablePalettes`
 * part (`DrawableParts.ts`), which the host makes and hands to `DrawableWriter`.
 *
 * **The arena.** The core holds one block of joints at `skin_palette_ptr()`: a joint is a row-major 3 × 4 matrix,
 * {@link PALETTE_JOINT_FLOATS} f32, as the animation module writes its skinning matrices and `SkinHost.writePalette`
 * takes them. **Joint 0 is the block's header**, never a palette's: its first word is the joints the block holds (a
 * `u32`), so a skinned drawable's `skin_palette` of 0 means no palette, and this side never writes past the block
 * whatever the last `frame_begin` did. The core gives every joint nothing wrote the identity (the bind pose).
 *
 * **Laying palettes out.** {@link Palettes.allocate} places a palette, a run of joints, and gives its offset in joints
 * (what a skinned drawable's `skin_palette` column holds, `MeshWriter.setSkin`); {@link Palettes.free} gives the run
 * back, to be reused by the next allocation that fits (first fit; neighbouring free runs merge, and the end of the
 * layout comes back when its last run goes). {@link Palettes.joints}, the end of the layout, is what the host writes in
 * `Capacities.palette_joints` before `frame_begin`; the core grows the block to it and never shrinks it.
 *
 * **The copy** (ruling R13): {@link Palettes.writePalette} copies a palette's joints into the block, from the animation
 * module's memory (a view of it, read only during the call), once a frame for each palette that changed. A palette of
 * one skeleton is one copy; a crowd's skeletons, which the animation module keeps in one block a fixed number of bones
 * apart, can be laid out as one run of that block's size and copied in **one** call, each skeleton's offset then being
 * the run's plus its instance's place in the block. The bytes copied are counted ({@link Palettes.copiedBytes}, the
 * design's `paletteBytes`); the copy's cost is measured by `palettes.bench.ts`, and the modules are linked only if it is
 * over 0.1 ms at p50.
 *
 * **When the block holds a palette.** A run laid out this frame lies past the block until the next `frame_begin` grows
 * it, and a caller writes a palette only when it changed (an idle character's once). So {@link Palettes.writePalette}
 * keeps what it could not copy in this side's own staging block (grown with the layout, never per frame) and answers
 * false; {@link Palettes.flush} copies it in once the block holds it. The host calls `flush` after each `frame_begin`;
 * until it does, the next `writePalette` of any palette flushes first.
 *
 * **The writer's part** ({@link Palettes.write}): a mesh renderer's row whose model mesh has skin data is drawn in its
 * bind pose, as today (no skeleton drives a mesh renderer), so its palette is none (0) and nothing is written. A
 * skinned drawable that is a core row names its palette's offset through `MeshWriter.setSkin`.
 *
 * **The memory rule.** The block's address moves when `frame_begin` grows it, and the memory's buffer when it grows:
 * each copy asks the address again (one call) and reads the header, and makes its view of the memory again only when
 * the buffer changed. Per frame it allocates nothing; laying a palette out may grow this side's own tables.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { CoreMemory } from "./CoreMemory";
import type { DrawablePalettes } from "./DrawableParts";
import type { MeshWriter } from "./MeshWriter";

/** Floats a joint takes in the arena: a row-major 3 × 4 matrix. */
export const PALETTE_JOINT_FLOATS = 12;

/** Joints at the block's start that are not a palette's (the header): the first offset {@link Palettes.allocate} gives. */
export const PALETTE_HEADER_JOINTS = 1;

/** The most joints the block may hold: its bytes fit a 32-bit address space (the core's `skin::MOST_JOINTS`). */
export const PALETTE_MOST_JOINTS = Math.floor(0xffff_ffff / (PALETTE_JOINT_FLOATS * 4));

const BYTES_PER_JOINT = PALETTE_JOINT_FLOATS * 4;

/** See the file's header. */
export class Palettes implements DrawablePalettes {
  /** The end of the layout, in joints: the header, then every run laid out, live or free. */
  private top = PALETTE_HEADER_JOINTS;
  /** Joints of the live run starting at each offset (0: no live run starts there), indexed by offset. */
  private runs = new Uint32Array(64);
  /** The free runs below {@link top}, sorted by offset, none touching another: offsets and lengths, `free` of them. */
  private freeAt = new Uint32Array(16);
  private freeLength = new Uint32Array(16);
  private freeCount = 0;
  /** The memory as floats, over the buffer it was made over. */
  private floats: Float32Array = new Float32Array(0);
  /** Joints the block held at the last {@link locate}. */
  private held = 0;
  private copied = 0;
  /** What {@link writePalette} could not copy yet, placed as in the block (a run at `offset × 12` floats). */
  private staged = new Float32Array(0);
  /** Joints waiting in {@link staged} for the run starting at each offset (0: none), indexed by offset. */
  private waiting = new Uint32Array(64);
  /** The offsets with joints waiting, `waitingCount` of them. */
  private waitingAt = new Uint32Array(8);
  private waitingCount = 0;

  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
  ) {}

  /**
   * Joints the arena must hold (the end of the layout, the header's joint included): what the host writes in
   * `Capacities.palette_joints` before `frame_begin`. 0 while no palette is laid out.
   */
  get joints(): number {
    return this.top > PALETTE_HEADER_JOINTS ? this.top : 0;
  }

  /** Bytes {@link writePalette} has copied into the arena since this was made (the design's `paletteBytes`). */
  get copiedBytes(): number {
    return this.copied;
  }

  /**
   * The writer's part (`DrawablePalettes.write`): drawable `handle` of entity `owner` draws a model mesh with skin data
   * (`skinned`), or stopped drawing one. A mesh renderer draws its skinned model mesh in the bind pose (see the file's
   * header): no palette, nothing written.
   */
  write(handle: number, owner: number, skinned: boolean): void {
    void handle;
    void owner;
    void skinned;
    void this.meshes;
  }

  /**
   * Lays out a palette of `joints` joints (a whole number from 1) and returns its offset in joints (at least
   * {@link PALETTE_HEADER_JOINTS}: what a drawable's `skin_palette` names), or -1 when the layout would pass
   * {@link PALETTE_MOST_JOINTS}. The block holds it from the next `frame_begin` if it lies past the block now.
   */
  allocate(joints: number): number {
    if (!Number.isInteger(joints) || joints < 1) throw new RangeError(`[myco] a skin palette has a whole number of joints from 1, not ${joints}`);
    for (let i = 0; i < this.freeCount; i++) {
      const length = this.freeLength[i]!;
      if (length < joints) continue;
      const at = this.freeAt[i]!;
      if (length === joints) this.removeFree(i);
      else {
        this.freeAt[i] = at + joints;
        this.freeLength[i] = length - joints;
      }
      this.runs[at] = joints;
      return at;
    }
    const at = this.top;
    if (at + joints > PALETTE_MOST_JOINTS) return -1;
    this.top = at + joints;
    if (this.runs.length < this.top) {
      this.runs = grown(this.runs, this.top);
      this.waiting = grown(this.waiting, this.runs.length);
    }
    this.runs[at] = joints;
    return at;
  }

  /** Gives back the palette at `offset` (as {@link allocate} returned it): its joints are laid out again from now. */
  free(offset: number): void {
    const joints = this.runAt(offset);
    this.runs[offset] = 0;
    if (this.waiting[offset] !== 0) this.unstage(offset);
    let at = offset;
    let length = joints;
    // the free run before it and the one after it, if they touch, become one with it
    let i = 0;
    while (i < this.freeCount && this.freeAt[i]! < at) i++;
    if (i > 0 && this.freeAt[i - 1]! + this.freeLength[i - 1]! === at) {
      i--;
      at = this.freeAt[i]!;
      length += this.freeLength[i]!;
      this.removeFree(i);
    }
    if (i < this.freeCount && this.freeAt[i] === at + length) {
      length += this.freeLength[i]!;
      this.removeFree(i);
    }
    if (at + length === this.top) {
      this.top = at; // the layout's end comes back
      return;
    }
    this.insertFree(i, at, length);
  }

  /**
   * Copies `count` joints, {@link PALETTE_JOINT_FLOATS} floats each from `matrices` at float `from` (row-major 3 × 4;
   * may be a view of the animation module's memory, read only during the call), into the palette at `offset`, from its
   * first joint. True when copied into the arena; false while the arena does not hold the palette yet (it was laid out
   * this frame): the joints are kept and {@link flush} copies them in (see the file's header). A0: grows nothing; it
   * allocates nothing but the staging block, which grows only for a palette laid out past the arena.
   */
  writePalette(offset: number, matrices: ArrayLike<number>, from: number, count: number): boolean {
    const joints = this.runAt(offset);
    if (count > joints) throw new RangeError(`[myco] ${count} joints don't fit the skin palette at ${offset} (${joints} joints)`);
    if (this.waitingCount !== 0) this.flush();
    const base = this.locate();
    const n = count * PALETTE_JOINT_FLOATS;
    const whole = from === 0 && matrices.length === n && matrices instanceof Float32Array;
    if (base >= 0 && offset + count <= this.held) {
      const floats = this.floats;
      const to = base + offset * PALETTE_JOINT_FLOATS;
      if (whole) floats.set(matrices, to);
      else for (let k = 0; k < n; k++) floats[to + k] = matrices[from + k]!;
      this.copied += count * BYTES_PER_JOINT;
      // what was kept for it is older than this
      if (this.waiting[offset] !== 0) this.unstage(offset);
      return true;
    }
    const end = (offset + joints) * PALETTE_JOINT_FLOATS;
    if (this.staged.length < end) {
      const more = new Float32Array(Math.max(end, this.staged.length * 2));
      more.set(this.staged);
      this.staged = more;
    }
    const staged = this.staged;
    const to = offset * PALETTE_JOINT_FLOATS;
    if (whole) staged.set(matrices, to);
    else for (let k = 0; k < n; k++) staged[to + k] = matrices[from + k]!;
    if (this.waiting[offset] === 0) {
      if (this.waitingCount === this.waitingAt.length) this.waitingAt = grown(this.waitingAt, this.waitingCount + 1);
      this.waitingAt[this.waitingCount++] = offset;
    }
    this.waiting[offset] = Math.max(this.waiting[offset]!, count);
    return false;
  }

  /**
   * Copies what {@link writePalette} kept into the arena, for each palette the arena now holds. The host calls it after
   * each `frame_begin`. Nothing to do (the steady frame): one comparison.
   */
  flush(): void {
    if (this.waitingCount === 0) return;
    const base = this.locate();
    if (base < 0) return;
    const floats = this.floats;
    const staged = this.staged;
    let kept = 0;
    for (let i = 0; i < this.waitingCount; i++) {
      const offset = this.waitingAt[i]!;
      const joints = this.waiting[offset]!;
      if (offset + joints > this.held) {
        this.waitingAt[kept++] = offset;
        continue;
      }
      const from = offset * PALETTE_JOINT_FLOATS;
      const to = base + from;
      for (let k = 0, n = joints * PALETTE_JOINT_FLOATS; k < n; k++) floats[to + k] = staged[from + k]!;
      this.copied += joints * BYTES_PER_JOINT;
      this.waiting[offset] = 0;
    }
    this.waitingCount = kept;
  }

  /**
   * The arena's first float as an index of {@link floats} (made again if the memory's buffer changed), with the joints
   * it holds in {@link held}; -1 while the core has none.
   */
  private locate(): number {
    const memory = this.memory;
    memory.sync();
    const ptr = memory.call.skin_palette_ptr() >>> 0;
    if (ptr === 0) {
      this.held = 0;
      return -1;
    }
    const words = memory.u32;
    this.held = words[ptr >>> 2]!;
    if (this.floats.buffer !== words.buffer) this.floats = new Float32Array(words.buffer);
    return ptr >>> 2;
  }

  /** Drops what was kept for the run at `offset`. */
  private unstage(offset: number): void {
    this.waiting[offset] = 0;
    for (let i = 0; i < this.waitingCount; i++) {
      if (this.waitingAt[i] !== offset) continue;
      this.waitingAt[i] = this.waitingAt[--this.waitingCount]!;
      return;
    }
  }

  /** The joints of the live run at `offset`; throws for an offset no live run starts at. */
  private runAt(offset: number): number {
    const joints = Number.isInteger(offset) && offset >= PALETTE_HEADER_JOINTS && offset < this.top ? this.runs[offset]! : 0;
    if (joints === 0) throw new RangeError(`[myco] no skin palette is laid out at ${offset}`);
    return joints;
  }

  private removeFree(i: number): void {
    this.freeAt.copyWithin(i, i + 1, this.freeCount);
    this.freeLength.copyWithin(i, i + 1, this.freeCount);
    this.freeCount--;
  }

  private insertFree(i: number, at: number, length: number): void {
    if (this.freeCount === this.freeAt.length) {
      this.freeAt = grown(this.freeAt, this.freeCount + 1);
      this.freeLength = grown(this.freeLength, this.freeCount + 1);
    }
    this.freeAt.copyWithin(i + 1, i, this.freeCount);
    this.freeLength.copyWithin(i + 1, i, this.freeCount);
    this.freeAt[i] = at;
    this.freeLength[i] = length;
    this.freeCount++;
  }
}

/** `values` in an array at least `length` long (twice as long as it was, at least). */
function grown(values: Uint32Array, length: number): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(Math.max(length, values.length * 2));
  out.set(values);
  return out;
}
