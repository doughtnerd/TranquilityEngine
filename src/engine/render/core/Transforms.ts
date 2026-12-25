/**
 * A drawable's transform columns from the ECS (ADR 0827, ADR 0786; `api-and-models.md` sections 3.3 and 11.4, task
 * B12 "ECS to columns: origin-relative f32, transform dirty"). It is the writer's `DrawableTransforms` part
 * (`DrawableParts.ts`), which the host makes and hands to `DrawableWriter`.
 *
 * **Two ways in.** {@link Transforms.writeWorld} takes the entity's world matrix in doubles (`LocalToWorld`, world
 * space): the frame's render origin ({@link Transforms.setOrigin}) is subtracted from the translation in doubles and
 * the result rounded to `f32` once, as the core's `world` column stores it (group `TRANSFORM`), so a drawable a
 * thousand kilometres out is as exact as one at the origin (`core/renderOrigin.ts`'s `toRenderMatrix` is the same
 * maths). {@link Transforms.write}, the part the writer calls (the mesh feature's matrix, already relative to the
 * render origin the feature used), writes the matrix as given.
 *
 * **Dirty only when changed.** Each row keeps the matrix it was last given, in doubles, with the handle it was given
 * for. A write whose 16 numbers equal the kept ones, for the same handle, writes nothing: the row is not marked in
 * group `TRANSFORM` and does not enter the table's log, so a still drawable costs the core nothing. A row freed and
 * made again has a new generation, so its handle differs and its first write always lands.
 *
 * **A move of the origin** rewrites, once, every row whose matrix came through {@link Transforms.writeWorld} (the kept
 * doubles less the new origin); a write after it with the same doubles then writes nothing. Rows written through
 * {@link Transforms.write} are left alone: their matrix is relative to an origin this object does not know, and the
 * mesh feature writes them again itself when its origin moves. A row the core freed since (its generation moved on) is
 * forgotten, neither written nor counted as a stale write.
 *
 * **Per call** nothing is allocated, but when a handle names a row past the rows kept so far (the kept rows grow, by
 * at least doubling, as the core's table does). Per-frame state is in typed arrays.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { DRAWABLE } from "./abi";
import type { CoreMemory } from "./CoreMemory";
import type { DrawableTransforms } from "./DrawableParts";
import { HANDLE_INDEX_MASK, type MeshWriter } from "./MeshWriter";

/** A handle's generation is the bits above its row (as `MeshWriter`'s). */
const GENERATION_SHIFT = 22;
/** `kind` of a row whose matrix came through `writeWorld`: world space, rewritten when the origin moves. */
const WORLD = 1;
/** `kind` of a row whose matrix came through `write`: already origin-relative, left alone when the origin moves. */
const RELATIVE = 2;

/** See the file's header. */
export class Transforms implements DrawableTransforms {
  /** The frame's render origin, world space. */
  private readonly origin = new Float64Array(3);
  /** The matrix each row was last given (16 doubles a row, at `row × 16`): world space or origin-relative, by `kind`. */
  private kept = new Float64Array(0);
  /** The handle each row's kept matrix was given for; 0: none. */
  private held = new Uint32Array(0);
  /** By row: {@link WORLD}, {@link RELATIVE}, or 0 for none. */
  private kind = new Uint8Array(0);
  /** The origin-relative matrix being written, in doubles (rounded to `f32` by the column's store). */
  private readonly relative = new Float64Array(16);

  constructor(
    private readonly memory: CoreMemory,
    private readonly meshes: MeshWriter,
  ) {}

  /**
   * The writer's part (`DrawableTransforms.write`): drawable `handle`'s transform this frame, `world` 16 numbers from
   * `from`, column-major, left-handed, relative to the frame's render origin, of entity `entity`: written as given,
   * unless it equals what the row was last given.
   */
  write(handle: number, entity: number, world: ArrayLike<number>, from: number): void {
    void entity;
    const row = this.meshes.rowOf(handle);
    if (row === 0) return;
    if (row >= this.held.length) this.grow(row);
    const kept = this.kept;
    const at = row << 4;
    if (this.held[row] === handle && this.kind[row] === RELATIVE && same(kept, at, world, from)) return;
    for (let i = 0; i < 16; i++) kept[at + i] = world[from + i]!;
    this.held[row] = handle;
    this.kind[row] = RELATIVE;
    this.meshes.setWorld(handle, world, from);
  }

  /**
   * The frame's render origin in world space (x, y, z, doubles), before the frame's first transform write. When it
   * differs from the last, every row written through {@link writeWorld} is written again relative to it, once (ADR
   * 0786's rebase). Any time after a `plan`, as a write; the origin starts at (0, 0, 0).
   */
  setOrigin(origin: ArrayLike<number>): void {
    const o = this.origin;
    const x = origin[0]!, y = origin[1]!, z = origin[2]!;
    if (x === o[0] && y === o[1] && z === o[2]) return;
    o[0] = x;
    o[1] = y;
    o[2] = z;
    // Opens the write window (and takes the tables' views) before the generations are read: no row, nothing counted.
    this.meshes.rowOf(0);
    this.memory.sync();
    const gen = this.memory.views(DRAWABLE).gen;
    const held = this.held, kind = this.kind;
    const rows = held.length < gen.length ? held.length : gen.length;
    for (let row = 1; row < rows; row++) {
      if (kind[row] !== WORLD) continue;
      const handle = held[row]!;
      if (gen[row] !== handle >>> GENERATION_SHIFT) {
        // freed by the core since: forget it
        held[row] = 0;
        kind[row] = 0;
        continue;
      }
      this.put(handle, row << 4);
    }
    for (let row = rows; row < held.length; row++) {
      held[row] = 0;
      kind[row] = 0;
    }
  }

  /**
   * Drawable `handle`'s transform from its entity's world matrix in doubles (`LocalToWorld`: 16 numbers from `from`,
   * column-major, world space, not origin-relative): the origin is subtracted in doubles and the matrix written as
   * `f32` into `world` (group `TRANSFORM`), unless it equals what the row was last given. A stale or null handle
   * writes nothing, as every writer's.
   */
  writeWorld(handle: number, localToWorld: Float64Array, from: number): void {
    const row = this.meshes.rowOf(handle);
    if (row === 0) return;
    if (row >= this.held.length) this.grow(row);
    const kept = this.kept;
    const at = row << 4;
    if (this.held[row] === handle && this.kind[row] === WORLD && same(kept, at, localToWorld, from)) return;
    for (let i = 0; i < 16; i++) kept[at + i] = localToWorld[from + i]!;
    this.held[row] = handle;
    this.kind[row] = WORLD;
    this.put(handle, at);
  }

  /** Writes the kept world matrix at `at` less the origin, subtracted in doubles, into `handle`'s `world` column. */
  private put(handle: number, at: number): void {
    const kept = this.kept, r = this.relative, o = this.origin;
    for (let i = 0; i < 12; i++) r[i] = kept[at + i]!;
    r[12] = kept[at + 12]! - o[0]!;
    r[13] = kept[at + 13]! - o[1]!;
    r[14] = kept[at + 14]! - o[2]!;
    r[15] = kept[at + 15]!;
    this.meshes.setWorld(handle, r, 0);
  }

  /** The kept rows reach `row`: at least double, and at least the core's table. Allocates; not on a steady frame. */
  private grow(row: number): void {
    let rows = this.held.length * 2;
    if (rows <= row) rows = row + 1;
    const table = this.memory.capacity(DRAWABLE.id);
    if (rows < table) rows = table;
    if (rows > HANDLE_INDEX_MASK + 1) rows = HANDLE_INDEX_MASK + 1;
    const kept = new Float64Array(rows << 4);
    kept.set(this.kept);
    const held = new Uint32Array(rows);
    held.set(this.held);
    const kind = new Uint8Array(rows);
    kind.set(this.kind);
    this.kept = kept;
    this.held = held;
    this.kind = kind;
  }
}

/** Whether the 16 numbers of `m` from `from` equal `kept`'s from `at`. */
function same(kept: Float64Array, at: number, m: ArrayLike<number>, from: number): boolean {
  for (let i = 0; i < 16; i++) if (kept[at + i] !== m[from + i]) return false;
  return true;
}
