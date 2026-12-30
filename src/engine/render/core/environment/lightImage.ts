/**
 * @internal An environment's map as the core's texture table takes it (task D13a of milestone CM4): light as four half
 * floats a texel, a panorama or the six faces of a cube. Every reader of a map's file (`radianceHdr.ts`, `openExr.ts`,
 * `cubeFiles.ts`) gives its rows to a {@link LightRows}, so none holds the file's image: a reader's memory is a row, and
 * the image kept is no larger than what the core reads of it.
 *
 * **The conventions** are the core's (`render-core/src/passes/environment/mod.rs`): a panorama's rows go top first
 * (+Y), its middle is +Z and a quarter of its width to the right of that is +X; a cube's faces are +X, -X, +Y, -Y, +Z,
 * -Z, each as WebGPU lays it out, rows top first.
 */
import { toHalf } from "../../probeVolume/halfFloat";

/** A map, decoded. */
export interface LightImage {
  readonly width: number;
  readonly height: number;
  /**
   * By level, then by layer: 1 layer (a panorama) or 6 (a cube), each `width >> level` by `height >> level` texels of
   * RGBA half floats (alpha 1), rows top first. One level: the core makes the others, and filters by GGX. More: the
   * file's own, a cube filtered already, by Babylon's levels (`lodGenerationScale` 0.8), which the core binds as it is.
   */
  readonly levels: readonly (readonly Uint16Array[])[];
}

/**
 * The largest panorama kept, and the largest unfiltered face. The core's cube is 256 texels a face, 1,024 round the
 * horizon: these are twice and four times as fine, so the average it takes of them is the file's own.
 */
export const PANORAMA_WIDTH = 2048, PANORAMA_HEIGHT = 1024, FACE_SIDE = 1024;

/** The largest side a file's image may say it has: Radiance's own limit, which every reader here keeps. */
export const LARGEST_SIDE = 32767;

/** A half float's largest number: no texel is brighter (its light would be infinite once averaged). */
const BRIGHTEST = 65504;
const HALF_ONE = 0x3c00;

/** Throws when a file says an image of a size no image has, or none that is read here. */
export function checkSides(width: number, height: number): void {
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)) throw new Error("the image has no size");
  if (width > LARGEST_SIDE || height > LARGEST_SIDE) throw new Error(`${width} × ${height} is larger than an environment map can be (${LARGEST_SIDE})`);
}

/**
 * Takes an image's rows, top first, and keeps them no larger than `mostWide` × `mostHigh`: a larger image is averaged
 * by area (each texel kept is the mean of exactly the file's texels it covers, in part where it covers them in part),
 * in linear light, so a small bright lamp keeps its energy. The rows are red, green and blue in turn; light that is not
 * a number, or below 0, is none.
 */
export class LightRows {
  readonly width: number;
  readonly height: number;
  private readonly texels: Uint16Array;
  /** The row being averaged. */
  private readonly sum: Float64Array;
  private taken = 0;
  private made = 0;

  constructor(
    private readonly fileWidth: number,
    private readonly fileHeight: number,
    mostWide: number,
    mostHigh: number,
  ) {
    checkSides(fileWidth, fileHeight);
    this.width = Math.min(fileWidth, mostWide);
    this.height = Math.min(fileHeight, mostHigh);
    this.texels = new Uint16Array(this.width * this.height * 4);
    this.sum = new Float64Array(this.width * 3);
  }

  /** The next row of the file: `3 × fileWidth` numbers. */
  push(row: ArrayLike<number>): void {
    // In units of 1 / (kept × file) of the image's height, a file's row is `height` high and a kept one `fileHeight`.
    const { height, fileHeight } = this;
    const top = this.taken++ * height, bottom = top + height, edge = (this.made + 1) * fileHeight;
    if (bottom < edge) return this.add(row, height);
    this.add(row, edge - top);
    this.keep();
    if (bottom > edge) this.add(row, bottom - edge);
  }

  /** The texels kept; throws when the file gave fewer rows than it said. */
  finish(): Uint16Array {
    if (this.taken !== this.fileHeight) throw new Error("the image is cut short");
    return this.texels;
  }

  private add(row: ArrayLike<number>, share: number): void {
    const { width, fileWidth, sum } = this;
    for (let x = 0, i = 0, to = 0, left = fileWidth; x < fileWidth; x++, i += 3) {
      const r = light(row[i]!) * share, g = light(row[i + 1]!) * share, b = light(row[i + 2]!) * share;
      const here = width < left ? width : left, rest = width - here;
      sum[to]! += r * here;
      sum[to + 1]! += g * here;
      sum[to + 2]! += b * here;
      left -= here;
      if (left > 0) continue;
      to += 3;
      left = fileWidth - rest;
      if (rest === 0) continue;
      sum[to]! += r * rest;
      sum[to + 1]! += g * rest;
      sum[to + 2]! += b * rest;
    }
  }

  private keep(): void {
    const { width, sum, texels } = this, area = this.fileWidth * this.fileHeight;
    for (let x = 0, i = 0, o = this.made++ * width * 4; x < width; x++, i += 3, o += 4) {
      texels[o] = toHalf(sum[i]! / area);
      texels[o + 1] = toHalf(sum[i + 1]! / area);
      texels[o + 2] = toHalf(sum[i + 2]! / area);
      texels[o + 3] = HALF_ONE;
    }
    sum.fill(0);
  }
}

/** A number of a file as light. */
const light = (v: number): number => (v > 0 ? (v < BRIGHTEST ? v : BRIGHTEST) : 0);

/** The rows of a panorama of `width` × `height`. */
export const panoramaRows = (width: number, height: number): LightRows => new LightRows(width, height, PANORAMA_WIDTH, PANORAMA_HEIGHT);

/** The panorama `rows` took. */
export const panorama = (rows: LightRows): LightImage => ({ width: rows.width, height: rows.height, levels: [[rows.finish()]] });
