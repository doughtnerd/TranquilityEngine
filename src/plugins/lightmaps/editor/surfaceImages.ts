/**
 * The images a lightmap bake reads its surfaces' colours from (the meta pass, `metaPass.ts`; Unreal Lightmass exports
 * each material's diffuse and emissive the same way): a texture decoded once to linear light and kept as a mip chain,
 * sampled bilinearly, wrapping, at the level whose texels match the footprint of the lightmap texel reading it.
 *
 * Decoding is a port ({@link ImageDecoder}): PNGs decode anywhere (`core/png.ts`), other formats through the page's
 * `createImageBitmap` where there is one; the Node bake command passes a decoder for the rest. An image that can't be
 * decoded is white (its material's constant colour alone), with a problem saying so.
 */
import { srgbToLinear } from "../../../engine/core/colorSpace";
import { decodePng } from "../../../engine/core/png";

/** An image as RGBA8, row 0 at the top (the image's first row). */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
}

/** Decodes an encoded image (PNG, JPEG, WebP…) to RGBA8, or null when it can't. */
export type ImageDecoder = (bytes: Uint8Array, mimeType: string | null) => Promise<DecodedImage | null>;

/** The longest side an image is kept at: past the lightmap's texel density, finer detail averages away anyway. */
export const MAX_IMAGE_SIDE = 1024;

const PNG = [137, 80, 78, 71];
const isPng = (b: Uint8Array): boolean => PNG.every((v, i) => b[i] === v);

/** A PNG through `core/png.ts`, as RGBA8. */
async function pngRgba(bytes: Uint8Array): Promise<DecodedImage> {
  const png = await decodePng(bytes);
  const n = png.width * png.height, c = png.channels, shift = png.depth === 16 ? 8 : 0;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = (k: number) => png.data[i * c + k]! >> shift;
    const grey = c <= 2;
    out[i * 4] = v(0);
    out[i * 4 + 1] = grey ? v(0) : v(1);
    out[i * 4 + 2] = grey ? v(0) : v(2);
    out[i * 4 + 3] = c === 2 ? v(1) : c === 4 ? v(3) : 255;
  }
  return { width: png.width, height: png.height, data: out };
}

/** The decoder a bake uses by default: PNG anywhere, anything else where the page can decode images. */
export const defaultImageDecoder: ImageDecoder = async (bytes) => {
  if (isPng(bytes)) return pngRgba(bytes);
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const image = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  try {
    const k = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.width, image.height));
    const w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k));
    const context = new OffscreenCanvas(w, h).getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, w, h);
    return { width: w, height: h, data: context.getImageData(0, 0, w, h).data };
  } finally {
    image.close();
  }
};

/** One mip level: linear RGBA floats. */
interface Level {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

/**
 * A texture as a bake samples it: linear RGBA (colour sRGB-decoded when `srgb`; alpha as stored), a box-filtered mip
 * chain down to 1 × 1. V runs up the image (v = 0 its last row), as the renderer loads every texture (`invertY`).
 */
export class SurfaceTexture {
  private readonly levels: Level[] = [];

  constructor(image: DecodedImage, srgb: boolean) {
    const { width, height } = image;
    const data = new Float32Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      for (let c = 0; c < 3; c++) {
        const v = image.data[i * 4 + c]! / 255;
        data[i * 4 + c] = srgb ? srgbToLinear(v) : v;
      }
      data[i * 4 + 3] = image.data[i * 4 + 3]! / 255;
    }
    let level: Level = { width, height, data };
    // Down to at most MAX_IMAGE_SIDE by halvings first (a decoder that kept its size).
    while (Math.max(level.width, level.height) > MAX_IMAGE_SIDE) level = halve(level);
    this.levels.push(level);
    while (level.width > 1 || level.height > 1) this.levels.push((level = halve(level)));
  }

  /**
   * The finest level no larger than `maxSide` on either side, RGBA divided by the whole image's mean (a channel whose
   * mean is 0 stays 0), rows top first: the core's material texture (ADR 0807 §6), which multiplies constants that
   * already hold the mean.
   */
  relativeLevel(maxSide: number): { width: number; height: number; rgba: Float32Array } {
    const level = this.levels.find((l) => Math.max(l.width, l.height) <= maxSide) ?? this.levels[this.levels.length - 1]!;
    const mean = this.mean([0, 0, 0, 0]);
    const rgba = new Float32Array(level.data.length);
    for (let i = 0; i < rgba.length; i++) {
      const m = mean[i % 4]!;
      rgba[i] = m > 0 ? level.data[i]! / m : 0;
    }
    return { width: level.width, height: level.height, rgba };
  }

  /** The finest level's size. */
  get width(): number {
    return this.levels[0]!.width;
  }

  get height(): number {
    return this.levels[0]!.height;
  }

  /** The whole image's mean (the last level). */
  mean(out: [number, number, number, number]): [number, number, number, number] {
    const d = this.levels[this.levels.length - 1]!.data;
    out[0] = d[0]!;
    out[1] = d[1]!;
    out[2] = d[2]!;
    out[3] = d[3]!;
    return out;
  }

  /**
   * Bilinear at UV (u, v), wrapping, on the level where one texel spans `footprint` finest-level texels (1 or less:
   * the finest), blended between the two nearest levels.
   */
  sample(u: number, v: number, footprint: number, out: [number, number, number, number]): [number, number, number, number] {
    const lod = Math.max(0, Math.min(this.levels.length - 1, Math.log2(Math.max(1, footprint))));
    const l0 = Math.floor(lod), t = lod - l0;
    bilinear(this.levels[l0]!, u, v, out);
    if (t > 0 && l0 + 1 < this.levels.length) {
      const o: [number, number, number, number] = [0, 0, 0, 0];
      bilinear(this.levels[l0 + 1]!, u, v, o);
      for (let c = 0; c < 4; c++) out[c] = out[c]! * (1 - t) + o[c]! * t;
    }
    return out;
  }
}

/** A level at half the size (each side rounded up), each texel the mean of the up to 2 × 2 it covers. */
function halve(l: Level): Level {
  const w = Math.max(1, Math.ceil(l.width / 2)), h = Math.max(1, Math.ceil(l.height / 2));
  const data = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let dy = 0; dy < 2; dy++) {
        const sy = y * 2 + dy;
        if (sy >= l.height) continue;
        for (let dx = 0; dx < 2; dx++) {
          const sx = x * 2 + dx;
          if (sx >= l.width) continue;
          for (let c = 0; c < 4; c++) data[(y * w + x) * 4 + c] += l.data[(sy * l.width + sx) * 4 + c]!;
          n++;
        }
      }
      for (let c = 0; c < 4; c++) data[(y * w + x) * 4 + c] /= n;
    }
  }
  return { width: w, height: h, data };
}

const wrap = (i: number, n: number): number => ((i % n) + n) % n;

function bilinear(l: Level, u: number, v: number, out: [number, number, number, number]): void {
  const x = u * l.width - 0.5, y = (1 - v) * l.height - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const a = wrap(x0, l.width), b = wrap(x0 + 1, l.width), c = wrap(y0, l.height), d = wrap(y0 + 1, l.height);
  for (let k = 0; k < 4; k++) {
    const p00 = l.data[(c * l.width + a) * 4 + k]!, p10 = l.data[(c * l.width + b) * 4 + k]!;
    const p01 = l.data[(d * l.width + a) * 4 + k]!, p11 = l.data[(d * l.width + b) * 4 + k]!;
    out[k] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
}

/** Where a texture's encoded bytes come from. */
export interface ImageRef {
  /** A key that names the image (its project path, or the object holding it). */
  readonly key: unknown;
  readonly load: () => Promise<Uint8Array>;
  readonly mimeType: string | null;
  /** How it's named in a problem. */
  readonly name: string;
}

/** A bake's decoded textures, each decoded once (`srgb` per use: colour maps are). */
export class SurfaceImages {
  private readonly cache = new Map<unknown, Map<boolean, Promise<SurfaceTexture | null>>>();

  constructor(
    private readonly decode: ImageDecoder,
    private readonly problems: string[],
  ) {}

  /** The texture `ref` names, or null when it can't be read or decoded (then it counts as white). */
  get(ref: ImageRef | null, srgb: boolean): Promise<SurfaceTexture | null> {
    if (!ref) return Promise.resolve(null);
    let byKey = this.cache.get(ref.key);
    if (!byKey) this.cache.set(ref.key, (byKey = new Map()));
    let p = byKey.get(srgb);
    if (!p) {
      p = ref
        .load()
        .then((bytes) => this.decode(bytes, ref.mimeType))
        .then(
          (image) => {
            if (!image) {
              this.problems.push(`Couldn't decode the texture ${ref.name} here, so the bake took its surfaces' colour without it.`);
              return null;
            }
            return new SurfaceTexture(image, srgb);
          },
          (err: unknown) => {
            this.problems.push(`Couldn't read the texture ${ref.name} (${err instanceof Error ? err.message : String(err)}), so the bake took its surfaces' colour without it.`);
            return null;
          },
        );
      byKey.set(srgb, p);
    }
    return p;
  }
}
