/**
 * A small PNG codec (ADR 0689 §2, 0690 §6): the terrain keeps 16-bit greyscale heightmaps and RGBA8 splat maps in pngs,
 * and lightmaps their RGBD and direction atlases, which must stay unpremultiplied (a canvas would premultiply them).
 * Browsers decode pngs to 8 bits per channel, which would throw away a heightmap's precision, so the terrain reads and
 * writes them itself. The zlib stream goes through the platform's `CompressionStream` / `DecompressionStream`
 * ("deflate" is zlib), present in browsers and Node, so no dependency is needed.
 *
 * Reads every non-interlaced colour type and depth: grey, grey + alpha, RGB and RGBA at 8 or 16 bits as they are stored;
 * 1, 2 and 4-bit greys spread to 0 to 255; a palette's colours looked up, with their alpha when the file gives them one
 * (`tRNS`). The colour a grey or RGB image calls transparent is told, not applied ({@link PngImage.transparent}).
 * Interlaced images are refused with a message. Samples are the file's own: the chunks about colour (`gAMA`, `cHRM`,
 * `sRGB`, `iCCP`, `cICP`, `sBIT`) are ignored, and so are the chunks' checksums. Writes greyscale or RGBA at 8 or 16
 * bits. Pure apart from the streams; renderer-neutral.
 */

export interface PngImage {
  readonly width: number;
  readonly height: number;
  /** 1 grey, 2 grey + alpha, 3 RGB, 4 RGBA. */
  readonly channels: 1 | 2 | 3 | 4;
  readonly depth: 8 | 16;
  /** Row-major samples, channels interleaved: a Uint16Array at 16 bits (host order), else a Uint8Array. */
  readonly data: Uint8Array | Uint16Array;
  /**
   * The one colour a grey or RGB file calls fully transparent (its `tRNS` chunk; every other is opaque), as samples of
   * {@link data}: a texel is transparent when all its channels are these. Absent: none. {@link encodePng} doesn't write it.
   */
  readonly transparent?: readonly number[];
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, 1 | 2 | 3 | 4 | undefined> = { 0: 1, 4: 2, 2: 3, 6: 4 };
const COLOR_TYPE: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };
const GREY = 0, RGB = 2, PALETTE = 3;

const isPng = (bytes: Uint8Array): boolean => bytes.length >= 8 && SIGNATURE.every((b, i) => bytes[i] === b);
const chunkType = (bytes: Uint8Array, at: number): string => String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * Whether `bytes` are a PNG file that can hold transparency: an alpha channel, or a `tRNS` chunk. Read from its chunks
 * before the image data, decoding nothing; false for any other file.
 */
export function pngHasAlpha(bytes: Uint8Array): boolean {
  if (!isPng(bytes)) return false;
  const view = viewOf(bytes);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = chunkType(bytes, at);
    if (type === "IHDR" && (bytes[at + 17] === 4 || bytes[at + 17] === 6)) return true;
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
  }
  return false;
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** Samples of `depth` bits (1, 2, 4 or 8), packed high bit first in rows of whole bytes, one a byte. */
function unpack(packed: Uint8Array, width: number, height: number, depth: number): Uint8Array {
  if (depth === 8) return packed;
  const out = new Uint8Array(width * height);
  const stride = Math.ceil((width * depth) / 8), mask = (1 << depth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = x * depth;
      out[y * width + x] = (packed[y * stride + (bit >> 3)]! >> (8 - depth - (bit & 7))) & mask;
    }
  }
  return out;
}

/** The colours of `indices`: RGB, or RGBA when the file gives the palette alphas. One past the palette is opaque black, as browsers draw it. */
function lookUp(indices: Uint8Array, palette: Uint8Array, alphas: Uint8Array | null): { channels: 3 | 4; data: Uint8Array } {
  const channels = alphas ? 4 : 3;
  const data = new Uint8Array(indices.length * channels);
  for (let i = 0, o = 0; i < indices.length; i++, o += channels) {
    const index = indices[i]!, from = index * 3;
    data[o] = palette[from] ?? 0;
    data[o + 1] = palette[from + 1] ?? 0;
    data[o + 2] = palette[from + 2] ?? 0;
    if (alphas) data[o + 3] = alphas[index] ?? 255; // the chunk may stop at the last colour that isn't opaque
  }
  return { channels, data };
}

/** Decode a png file's bytes. Throws with a message for a file that isn't a png this codec reads. */
export async function decodePng(bytes: Uint8Array): Promise<PngImage> {
  if (!isPng(bytes)) throw new Error("not a PNG file");
  const view = viewOf(bytes);
  let width = 0, height = 0, depth = 0, colorType = -1, interlace = 0;
  let palette: Uint8Array | null = null, trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = chunkType(bytes, at);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = bytes[at + 16]!;
      colorType = bytes[at + 17]!;
      interlace = bytes[at + 20]!;
    } else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  /** The samples a texel has in the file: a palette image has one, its index. */
  const channels = colorType === PALETTE ? 1 : CHANNELS[colorType];
  if (!channels) throw new Error("unknown PNG colour type");
  const packed = depth === 1 || depth === 2 || depth === 4;
  if (!(depth === 8 || (depth === 16 && colorType !== PALETTE) || (packed && channels === 1))) throw new Error(`a PNG of colour type ${colorType} has no ${depth}-bit samples`);
  if (colorType === PALETTE && !palette) throw new Error("the PNG has no palette");
  if (interlace) throw new Error("interlaced PNGs aren't supported");
  if (!(width > 0 && height > 0)) throw new Error("the PNG has no pixels");
  const compressed = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let k = 0;
  for (const d of idat) (compressed.set(d, k), (k += d.length));
  const raw = await pipe(compressed, new DecompressionStream("deflate"));
  const bpp = Math.max(1, (channels * depth) / 8);
  const stride = Math.ceil((width * channels * depth) / 8);
  if (raw.length < height * (stride + 1)) throw new Error("the PNG's image data is cut short");
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1, dst = y * stride, prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? pixels[dst + x - bpp]! : 0;
      const b = y > 0 ? pixels[prev + x]! : 0;
      const c = x >= bpp && y > 0 ? pixels[prev + x - bpp]! : 0;
      const v = raw[src + x]!;
      let out: number;
      switch (filter) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + b; break;
        case 3: out = v + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          out = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`unknown PNG filter ${filter}`);
      }
      pixels[dst + x] = out & 0xff;
    }
  }
  if (colorType === PALETTE) return { width, height, depth: 8, ...lookUp(unpack(pixels, width, height, depth), palette!, trns) };
  /** What spreads a packed grey to 0 to 255 (whole: 255, 85 or 17). */
  const spread = packed ? 255 / ((1 << depth) - 1) : 1;
  let transparent: { transparent?: readonly number[] } = {};
  if (trns && (colorType === GREY || colorType === RGB) && trns.length >= channels * 2) {
    // stored as 16 bits whatever the depth, of which the image's own count
    const mask = 2 ** depth - 1;
    transparent = { transparent: Array.from({ length: channels }, (_, c) => (((trns[c * 2]! << 8) | trns[c * 2 + 1]!) & mask) * spread) };
  }
  if (depth === 16) {
    const samples = new Uint16Array(width * height * channels);
    for (let i = 0; i < samples.length; i++) samples[i] = (pixels[i * 2]! << 8) | pixels[i * 2 + 1]!;
    return { width, height, channels, depth, data: samples, ...transparent };
  }
  const samples = unpack(pixels, width, height, depth);
  if (packed) for (let i = 0; i < samples.length; i++) samples[i]! *= spread;
  return { width, height, channels, depth: 8, data: samples, ...transparent };
}

/** Encode an image as png bytes (filter "up" on every row but the first, which is plain). */
export async function encodePng(image: PngImage): Promise<Uint8Array> {
  const { width, height, channels, depth, data } = image;
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  if (data.length < width * height * channels) throw new Error("the image has fewer samples than its size needs");
  const bytes = new Uint8Array(height * stride);
  if (depth === 16) for (let i = 0; i < width * height * channels; i++) (bytes[i * 2] = data[i]! >> 8), (bytes[i * 2 + 1] = data[i]! & 0xff);
  else bytes.set(data.subarray(0, width * height * channels) as Uint8Array);
  const filtered = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1), src = y * stride;
    filtered[dst] = y === 0 ? 0 : 2;
    for (let x = 0; x < stride; x++) filtered[dst + 1 + x] = y === 0 ? bytes[src + x]! : (bytes[src + x]! - bytes[src - stride + x]!) & 0xff;
  }
  const compressed = await pipe(filtered, new CompressionStream("deflate"));
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = depth;
  ihdr[9] = COLOR_TYPE[channels]!;
  const chunks: [string, Uint8Array][] = [["IHDR", ihdr], ["IDAT", compressed], ["IEND", new Uint8Array(0)]];
  const out = new Uint8Array(8 + chunks.reduce((n, [, d]) => n + 12 + d.length, 0));
  out.set(SIGNATURE, 0);
  const ov = new DataView(out.buffer);
  let at = 8;
  for (const [type, d] of chunks) {
    ov.setUint32(at, d.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(d, at + 8);
    ov.setUint32(at + 8 + d.length, crc32(out, at + 4, at + 8 + d.length));
    at += 12 + d.length;
  }
  return out;
}
