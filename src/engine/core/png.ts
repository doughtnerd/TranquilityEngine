/**
 * A small PNG codec (ADR 0689 §2, 0690 §6): the terrain keeps 16-bit greyscale heightmaps and RGBA8 splat maps in pngs,
 * and lightmaps their RGBD and direction atlases, which must stay unpremultiplied (a canvas would premultiply them).
 * Browsers decode pngs to 8 bits per channel, which would throw away a heightmap's precision, so the terrain reads and
 * writes them itself. The zlib stream goes through the platform's `CompressionStream` / `DecompressionStream`
 * ("deflate" is zlib), present in browsers and Node, so no dependency is needed.
 *
 * Reads non-interlaced greyscale, grey + alpha, RGB and RGBA at 8 or 16 bits (palette and sub-byte images are refused
 * with a message); writes greyscale or RGBA at 8 or 16 bits. Pure apart from the streams; renderer-neutral.
 */

export interface PngImage {
  readonly width: number;
  readonly height: number;
  /** 1 grey, 2 grey + alpha, 3 RGB, 4 RGBA. */
  readonly channels: 1 | 2 | 3 | 4;
  readonly depth: 8 | 16;
  /** Row-major samples, channels interleaved: a Uint16Array at 16 bits (host order), else a Uint8Array. */
  readonly data: Uint8Array | Uint16Array;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, 1 | 2 | 3 | 4 | undefined> = { 0: 1, 4: 2, 2: 3, 6: 4 };
const COLOR_TYPE: Record<number, number> = { 1: 0, 2: 4, 3: 2, 4: 6 };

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

/** Decode a png file's bytes. Throws with a message for a file that isn't a png this codec reads. */
export async function decodePng(bytes: Uint8Array): Promise<PngImage> {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b)) throw new Error("not a PNG file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, depth = 0, colorType = -1, interlace = 0;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = bytes[at + 16]!;
      colorType = bytes[at + 17]!;
      interlace = bytes[at + 20]!;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  const channels = CHANNELS[colorType];
  if (!channels) throw new Error(colorType === 3 ? "palette PNGs aren't supported (save it as greyscale or RGB)" : "unknown PNG colour type");
  if (depth !== 8 && depth !== 16) throw new Error(`${depth}-bit PNGs aren't supported (8 or 16 bits per channel)`);
  if (interlace) throw new Error("interlaced PNGs aren't supported");
  if (!(width > 0 && height > 0)) throw new Error("the PNG has no pixels");
  const compressed = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let k = 0;
  for (const d of idat) (compressed.set(d, k), (k += d.length));
  const raw = await pipe(compressed, new DecompressionStream("deflate"));
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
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
  if (depth === 8) return { width, height, channels, depth, data: pixels };
  const samples = new Uint16Array(width * height * channels);
  for (let i = 0; i < samples.length; i++) samples[i] = (pixels[i * 2]! << 8) | pixels[i * 2 + 1]!;
  return { width, height, channels, depth, data: samples };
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
