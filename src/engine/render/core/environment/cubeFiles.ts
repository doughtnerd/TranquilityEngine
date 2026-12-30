/**
 * @internal The cubes an Environment's map may be (task D13a; ADR 0113), read as Babylon reads them:
 *
 * - **`.env`**, Babylon's own (`Misc/environmentTextureTools.js`): a manifest, then a PNG a face a level, light as RGBD
 *   (a colour raised to 1/2.2, over the divisor its alpha holds). **Each face's rows are bottom first**, the other way up
 *   from WebGPU's: the manifest's harmonics, projected before the faces were written, agree with them only so. Its cube
 *   is filtered already. The harmonics are not read: the core projects its own from the largest level, as of every map. A file
 *   whose levels stand for other roughnesses than the core's (`lodGenerationScale` not 0.8) gives its largest alone,
 *   which the core filters.
 * - **`.dds`** (`Misc/dds.js`): six faces, each with all its levels, of half floats or floats, or of 8 bits a channel
 *   read as linear light, as Babylon has it. With levels it is filtered already (`CreateFromPrefilteredData`); with one
 *   the core filters it.
 *
 * **Refused by name:** a `.env` of WebP images (nothing in the engine reads their alpha as it is stored: a canvas rounds
 * the colour under it), a block-compressed `.dds`, and one of any other format.
 *
 * A hostile file: every size is checked against the file's length, and a face's against {@link LARGEST_FACE}, before
 * anything is made of it.
 */
import { decodePng } from "../../../core/png";
import { fromHalf } from "../../probeVolume/halfFloat";
import { FACE_SIDE, LightRows, type LightImage } from "./lightImage";

/** The largest face of a cube that has its levels, which are kept as they are: 2,048 is 270 MB on the GPU. */
const LARGEST_FACE = 2048;
/** And of one that has not, which is averaged to {@link FACE_SIDE}. */
const LARGEST_FILE_FACE = 16384;
const SHORT = "the file is cut short";

/** The scale the levels of the core's cube are by, Babylon's own when a file gives none. */
const LEVEL_SCALE = 0.8;

const ENV_MAGIC = [0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36];
/** The most a manifest may be: a real one is 3 KB. */
const MANIFEST_MOST = 1024 * 1024;

/** An RGBD byte as linear light, before its divisor: Babylon encodes by a power of 2.2, not the sRGB curve. */
const RGBD = Float64Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);

interface Manifest {
  version?: unknown;
  width?: unknown;
  imageType?: unknown;
  specular?: { mipmaps?: unknown; lodGenerationScale?: unknown };
}

/**
 * One face of `side` texels read by `texel`, which writes the red, green and blue of the file's texel `i`; kept to
 * `most` a side. `upwards`: the file has the bottom row first.
 */
function faceOf(side: number, most: number, upwards: boolean, texel: (i: number, out: Float64Array) => void): Uint16Array {
  const rows = new LightRows(side, side, most, most), row = new Float64Array(side * 3), rgb = new Float64Array(3);
  for (let y = 0; y < side; y++) {
    const start = (upwards ? side - 1 - y : y) * side;
    for (let x = 0; x < side; x++) {
      texel(start + x, rgb);
      row.set(rgb, x * 3);
    }
    rows.push(row);
  }
  return rows.finish();
}

/** One PNG of a `.env`, `side` texels a side. */
async function rgbdFace(png: Uint8Array, side: number, most: number): Promise<Uint16Array> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  // its header's size, before it is decoded: a small file may say a large image
  if (png.length < 26 || view.getUint32(0) !== 0x89504e47) throw new Error("its images aren't PNG; only PNG ones are read (export it with image/png)");
  if (view.getUint32(16) !== side || view.getUint32(20) !== side) throw new Error("an image in it has another size than its level");
  const { data, channels, depth } = await decodePng(png);
  if (depth !== 8 || channels < 3) throw new Error("an image in it isn't RGBD");
  return faceOf(side, most, true, (i, out) => {
    const at = i * channels, divisor = channels === 4 ? data[at + 3]! / 255 : 1;
    for (let c = 0; c < 3; c++) out[c] = RGBD[data[at + c]!]! / divisor;
  });
}

/** Reads a `.env` file; throws with why when it can't. */
export async function readEnv(bytes: Uint8Array): Promise<LightImage> {
  if (bytes.length < 9 || ENV_MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("it isn't a Babylon environment file");
  const end = bytes.subarray(0, MANIFEST_MOST).indexOf(0, 8);
  if (end < 0) throw new Error("its manifest doesn't end");
  let manifest: Manifest | null;
  try {
    manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(8, end))) as Manifest | null;
  } catch {
    throw new Error("its manifest isn't JSON");
  }
  const version = manifest?.version, width = manifest?.width, images = manifest?.specular?.mipmaps;
  if (version !== 1 && version !== 2) throw new Error(`it is version ${String(version).slice(0, 20)} of the format; 1 and 2 are read`);
  if (typeof width !== "number" || !Number.isInteger(width) || width < 1 || width > LARGEST_FACE || (width & (width - 1)) !== 0) throw new Error(`its faces are not a power of two up to ${LARGEST_FACE} texels a side`);
  const count = Math.log2(width) + 1;
  if (!Array.isArray(images) || images.length !== count * 6) throw new Error("it doesn't have six images a level");
  const filtered = ((manifest!.specular!.lodGenerationScale as number) || LEVEL_SCALE) === LEVEL_SCALE;
  const kept = filtered ? count : 1, most = filtered ? LARGEST_FACE : FACE_SIDE;
  const levels: Uint16Array[][] = [];
  for (let level = 0; level < kept; level++) {
    const faces: Uint16Array[] = [];
    for (let face = 0; face < 6; face++) {
      const { position, length } = (images[level * 6 + face] ?? {}) as { position?: number; length?: number };
      if (!(Number.isInteger(position) && Number.isInteger(length) && position! >= 0 && length! > 0) || end + 1 + position! + length! > bytes.length) throw new Error(SHORT);
      faces.push(await rgbdFace(bytes.subarray(end + 1 + position!, end + 1 + position! + length!), width >> level, most));
    }
    levels.push(faces);
  }
  const side = filtered ? width : Math.min(width, most);
  return { width: side, height: side, levels };
}

/** Reads texel `i` of a `.dds` level that starts at a byte of the file. */
type Texel = (view: DataView, at: number, i: number, out: Float64Array) => void;

const halves: Texel = (view, at, i, out) => {
  for (let c = 0; c < 3; c++) out[c] = fromHalf(view.getUint16(at + i * 8 + c * 2, true));
};
const floats: Texel = (view, at, i, out) => {
  for (let c = 0; c < 3; c++) out[c] = view.getFloat32(at + i * 16 + c * 4, true);
};
/** 8 bits a channel, `bytes` a texel, red, green and blue at these of them. */
const eights = (bytes: number, places: readonly number[]): Texel => (view, at, i, out) => {
  for (let c = 0; c < 3; c++) out[c] = view.getUint8(at + i * bytes + places[c]!) / 255;
};

/** How a `.dds` file's texels are read, where they start, and how many bytes one is. */
function ddsTexels(view: DataView): { texel: Texel; bytes: number; at: number } {
  const start = view.getUint32(4, true) + 4, flags = view.getUint32(80, true), code = view.getUint32(84, true);
  if (start !== 128) throw new Error("its header isn't a DDS file's");
  if (flags & 0x4) {
    if (code === 113) return { texel: halves, bytes: 8, at: start };
    if (code === 116) return { texel: floats, bytes: 16, at: start };
    if (code === 0x30315844) {
      if (view.byteLength < start + 20) throw new Error(SHORT);
      const format = view.getUint32(128, true);
      if (format === 10) return { texel: halves, bytes: 8, at: start + 20 };
      if (format === 2) return { texel: floats, bytes: 16, at: start + 20 };
      if (format === 88) return { texel: eights(4, [2, 1, 0]), bytes: 4, at: start + 20 };
      throw new Error(`its texels are DXGI format ${format}, which isn't read; save it as 16-bit float RGBA`);
    }
    const name = String.fromCharCode(code & 255, (code >> 8) & 255, (code >> 16) & 255, code >>> 24);
    throw new Error(`its texels are ${/^\w{4}$/.test(name) ? name : `format ${code}`}, which isn't read; save it as 16-bit float RGBA`);
  }
  const bits = view.getUint32(88, true);
  // the byte of a texel each colour's mask names
  const places = [92, 96, 100].map((at) => [0xff, 0xff00, 0xff0000, 0xff000000].indexOf(view.getUint32(at, true)));
  if (!(flags & 0x40) || (bits !== 24 && bits !== 32) || places.some((p) => p < 0 || p >= bits / 8)) throw new Error("its texels are neither floats nor 8-bit colours, which isn't read; save it as 16-bit float RGBA");
  return { texel: eights(bits / 8, places), bytes: bits / 8, at: start };
}

/** Reads a `.dds` file; throws with why when it can't. */
export function readDds(bytes: Uint8Array): LightImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 128 || view.getUint32(0, true) !== 0x20534444) throw new Error("it isn't a DDS file");
  const { texel, bytes: size, at: start } = ddsTexels(view);
  const height = view.getUint32(12, true), side = view.getUint32(16, true);
  if (!(view.getUint32(112, true) & 0x200)) throw new Error("it isn't a cube");
  const count = view.getUint32(8, true) & 0x20000 ? Math.max(1, view.getUint32(28, true)) : 1;
  const largest = count > 1 ? LARGEST_FACE : LARGEST_FILE_FACE;
  if (side !== height || side < 1 || side > largest) throw new Error(`its faces are ${side} × ${height}; only square ones up to ${largest} texels a side are read`);
  if (count > Math.log2(side) + 1) throw new Error("it says more levels than its faces have");
  let whole = 0;
  for (let level = 0; level < count; level++) whole += Math.max(1, side >> level) ** 2 * size;
  if (start + whole * 6 > bytes.length) throw new Error(SHORT);
  const most = count > 1 ? LARGEST_FACE : FACE_SIDE;
  const levels: Uint16Array[][] = Array.from({ length: count }, () => []);
  let at = start;
  for (let face = 0; face < 6; face++) {
    for (let level = 0; level < count; level++) {
      const across = Math.max(1, side >> level), from = at;
      levels[level]!.push(faceOf(across, most, false, (i, out) => texel(view, from, i, out)));
      at += across * across * size;
    }
  }
  const kept = Math.min(side, most);
  return { width: kept, height: kept, levels };
}
