/**
 * The IES atlas (ADR 0783 §2, T11): every IES profile the many-lights pass shades, one row of `IES_SPOT_SAMPLES` relative
 * intensities each (`iesSpotRow`), in one array the pass uploads as a storage buffer (a light's `LIGHT.IES` is its row).
 * Renderer-neutral: no GPU here; the owner uploads `data` when `dirty` says so. Internal.
 *
 * - Values are quantised to 8 bits as Babylon's profile texture holds them (`babylon/iesTextures.ts`), so a light shaded
 *   by the pass matches the same light shaded by Babylon (`manyLights/lightEval.ts` interpolates them as its bilinear
 *   sampler does).
 * - Rows are shared by key (the profile's asset path) and counted: `acquire` hands the same row to every light of one
 *   profile, `release` frees it when the last lets go, and a freed row is reused first.
 * - The array doubles when full; `version` counts the replacements (a new GPU buffer), and the rows changed since the
 *   last upload are `dirtyFirst … dirtyLast` (`markUploaded` clears them). Nothing is allocated but on a new profile.
 */
import { IES_SPOT_SAMPLES, iesSpotRow, type IesProfile } from "./ies";

interface Row {
  index: number;
  users: number;
}

export class IesAtlas {
  private values: Float32Array;
  private readonly rows = new Map<string, Row>();
  private readonly free: number[] = [];
  private top = 0;
  private replaced = 0;
  private first = Infinity;
  private last = -1;
  private readonly scratch = new Float32Array(IES_SPOT_SAMPLES);

  constructor(initialRows = 8) {
    this.values = new Float32Array(Math.max(1, initialRows) * IES_SPOT_SAMPLES);
  }

  /** Every row, `IES_SPOT_SAMPLES` floats each (the whole array is replaced when it grows: see `version`). */
  get data(): Float32Array {
    return this.values;
  }

  /** Rows the array holds. */
  get capacity(): number {
    return this.values.length / IES_SPOT_SAMPLES;
  }

  /** Counts the array's replacements. */
  get version(): number {
    return this.replaced;
  }

  /** Whether rows changed since `markUploaded`. */
  get dirty(): boolean {
    return this.last >= 0;
  }

  /** The first and last rows changed since `markUploaded` (meaningful while `dirty`). */
  get dirtyFirst(): number {
    return this.first;
  }

  get dirtyLast(): number {
    return this.last;
  }

  markUploaded(): void {
    this.first = Infinity;
    this.last = -1;
  }

  /** The row of `key`'s profile, made from `profile` the first time; each call is one more user. */
  acquire(key: string, profile: IesProfile): number {
    const known = this.rows.get(key);
    if (known) {
      known.users++;
      return known.index;
    }
    const index = this.free.length > 0 ? this.free.pop()! : this.top++;
    if (index >= this.capacity) {
      const grown = new Float32Array(this.values.length * 2);
      grown.set(this.values);
      this.values = grown;
      this.replaced++;
      this.first = 0;
      this.last = Math.max(this.last, this.top - 1);
    }
    iesSpotRow(profile, this.scratch);
    const at = index * IES_SPOT_SAMPLES;
    for (let i = 0; i < IES_SPOT_SAMPLES; i++) this.values[at + i] = Math.round(Math.min(1, Math.max(0, this.scratch[i]!)) * 255) / 255;
    this.rows.set(key, { index, users: 1 });
    this.first = Math.min(this.first, index);
    this.last = Math.max(this.last, index);
    return index;
  }

  /** One user of `key`'s row lets go; the row is freed when none is left. */
  release(key: string): void {
    const row = this.rows.get(key);
    if (!row || --row.users > 0) return;
    this.rows.delete(key);
    this.free.push(row.index);
  }
}
