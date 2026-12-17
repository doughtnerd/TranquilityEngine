/**
 * GI's material table (ADR 0784 §4, T24): one `GI_MATERIAL` row per field instance (`layout.ts`), the colours a field
 * hit is lit with: albedo, opacity, emitted radiance and flags. Implements `GiMaterialSource`; the Babylon side's feed
 * (`babylon/giMaterialFeed.ts`) writes it, GI's module uploads the rows that changed. Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * **Rows are instance rows.** A field instance whose `INSTANCE.MATERIAL` is `NONE` (every instance the feed makes) reads
 * the material row with its own number, so the table needs no allocator of its own and a renderer's rows come and go
 * with its instances. `MATERIAL` stays the indirection for rows shared later (an open question).
 *
 * **A row changes only when a value does**: `set` compares, so a sign that flickers costs its one row a frame and a
 * steady frame uploads nothing. No allocation per frame once the table has grown to the instance table's size.
 */
import type { GiMaterialSource } from "./index";
import { GI_MATERIAL, GI_MATERIAL_FLAGS } from "./layout";

/** GI's material rows. */
export class GiMaterialTable implements GiMaterialSource {
  capacity = 0;
  f32 = new Float32Array(0);
  u32 = new Uint32Array(0);
  changed = new Uint32Array(0);
  changedCount = 0;
  private marked = new Uint8Array(0);
  private readonly row = new Float32Array(GI_MATERIAL.WORDS);
  private readonly rowBits = new Uint32Array(this.row.buffer);

  constructor(capacity = 256) {
    this.grow(Math.max(1, capacity));
  }

  /**
   * Row `row`'s colours: linear albedo (3), opacity (1 opaque; a cutout's mean coverage) and emitted radiance (3, the
   * frame's light units). Returns whether the row changed. A row past the capacity grows the table (by doubling).
   */
  set(row: number, albedo: ArrayLike<number>, opacity: number, emission: ArrayLike<number>): boolean {
    if (row >= this.capacity) this.grow(Math.max(row + 1, this.capacity * 2));
    const r = this.row, bits = this.rowBits;
    const emits = emission[0]! > 0 || emission[1]! > 0 || emission[2]! > 0;
    for (let c = 0; c < 3; c++) {
      r[GI_MATERIAL.ALBEDO + c] = Math.max(0, albedo[c]!);
      r[GI_MATERIAL.EMISSIVE + c] = Math.max(0, emission[c]!);
    }
    r[GI_MATERIAL.OPACITY] = Math.min(1, Math.max(0, opacity));
    bits[GI_MATERIAL.FLAGS] = emits ? GI_MATERIAL_FLAGS.EMISSIVE : 0;
    const at = row * GI_MATERIAL.WORDS;
    let same = true;
    for (let w = 0; w < GI_MATERIAL.WORDS; w++) {
      if (this.u32[at + w] !== bits[w]) {
        same = false;
        break;
      }
    }
    if (same) return false;
    this.u32.set(bits, at);
    this.mark(row);
    return true;
  }

  /** Row `row` back to the default: white, opaque, emitting nothing (a row whose instance left). */
  reset(row: number): void {
    this.set(row, WHITE, 1, BLACK);
  }

  takeChanges(): void {
    for (let i = 0; i < this.changedCount; i++) this.marked[this.changed[i]!] = 0;
    this.changedCount = 0;
  }

  private mark(row: number): void {
    if (this.marked[row]) return;
    this.marked[row] = 1;
    this.changed[this.changedCount++] = row;
  }

  private grow(capacity: number): void {
    const f32 = new Float32Array(capacity * GI_MATERIAL.WORDS);
    const u32 = new Uint32Array(f32.buffer);
    f32.set(this.f32);
    const old = this.capacity;
    this.f32 = f32;
    this.u32 = u32;
    const changed = new Uint32Array(capacity);
    changed.set(this.changed.subarray(0, this.changedCount));
    this.changed = changed;
    const marked = new Uint8Array(capacity);
    marked.set(this.marked);
    this.marked = marked;
    this.capacity = capacity;
    // New rows start white and opaque, and are uploaded once like any other change.
    for (let row = old; row < capacity; row++) {
      const at = row * GI_MATERIAL.WORDS;
      f32[at + GI_MATERIAL.ALBEDO] = f32[at + GI_MATERIAL.ALBEDO + 1] = f32[at + GI_MATERIAL.ALBEDO + 2] = 1;
      f32[at + GI_MATERIAL.OPACITY] = 1;
      this.mark(row);
    }
  }
}

const WHITE = [1, 1, 1] as const;
const BLACK = [0, 0, 0] as const;
