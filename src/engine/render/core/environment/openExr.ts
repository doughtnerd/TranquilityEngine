/**
 * @internal An OpenEXR `.exr` panorama read (task D13a): a file of one image of scan lines, its red, green and blue
 * (or its luminance `Y` alone, as grey) half floats or floats, stored plain or compressed by RLE, ZIPS, ZIP, PIZ
 * (`exrPiz.ts`) or PXR24. Its image is its data window, as Babylon reads it
 * (`@babylonjs/core/Materials/Textures/Loaders/EXR`).
 *
 * **Refused by name:** B44, B44A, DWAA, DWAB and HTJ2K, tiles, deep images and files of several parts, none of which
 * Babylon reads; channels stored at a part of the size, and integer colours.
 *
 * A hostile file: every number read is checked against the file's length, and the image's sizes against
 * {@link checkSides}, before anything is made of them; a block's size is the header's and is at most
 * {@link BLOCK_MOST}; what a block unpacks to is stopped at that size; and the blocks
 * together hold no more than the file, so none is unpacked for many. Nothing is made of the whole image's size but
 * what `LightRows` keeps.
 *
 * ZIP is unpacked by the platform (`DecompressionStream`), as `core/png.ts` does.
 */
import { fromHalf } from "../../probeVolume/halfFloat";
import { unpackPiz } from "./exrPiz";
import { checkSides, panorama, panoramaRows, type LightImage } from "./lightImage";

const MAGIC = 20000630;
/** Bits of the version field: what the file is besides a plain image of scan lines. */
const LONG_NAMES = 0x400, TILED = 0x200, DEEP = 0x800, PARTS = 0x1000;
const UINT = 0, HALF = 1, FLOAT = 2;
/** By compression code: its name, and the rows of a block (0: not read here). */
const COMPRESSIONS: readonly (readonly [string, number])[] = [["none", 1], ["RLE", 1], ["ZIPS", 1], ["ZIP", 16], ["PIZ", 32], ["PXR24", 16], ["B44", 0], ["B44A", 0], ["DWAA", 0], ["DWAB", 0], ["HTJ2K", 0], ["HTJ2K", 0]];
const NONE = 0, RLE = 1, PIZ = 4, PXR24 = 5;
/** The most a block may hold unpacked: 32 rows of the largest width with 16 float channels. */
const BLOCK_MOST = 64 * 1024 * 1024;

interface Channel {
  readonly name: string;
  readonly type: number;
  readonly bytes: number;
  /** Bytes of a row before it, each texel's share: times the width. */
  readonly before: number;
}

interface Header {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly compression: number;
  readonly channels: readonly Channel[];
  /** Bytes of a texel of a row, all channels. */
  readonly stride: number;
  /** Where the table of the blocks starts. */
  readonly at: number;
}

/** Reads what the file says in turn, and never past its end. */
class Reader {
  at = 0;
  constructor(private readonly view: DataView) {}

  int(): number {
    return this.view.getInt32(this.take(4), true);
  }
  byte(): number {
    return this.view.getUint8(this.take(1));
  }
  /** A name: at most 255 characters and a 0. */
  name(): string {
    let text = "";
    for (let c = this.byte(); c !== 0; c = this.byte()) {
      if (text.length === 255) throw new Error("a name in its header doesn't end");
      text += String.fromCharCode(c);
    }
    return text;
  }
  /** The place of the next `count` bytes, and past them. */
  take(count: number): number {
    const at = this.at;
    if (count < 0 || at + count > this.view.byteLength) throw new Error("the file is cut short");
    this.at = at + count;
    return at;
  }
}

function channelsOf(read: Reader): Channel[] {
  const channels: Channel[] = [];
  let before = 0;
  for (let name = read.name(); name !== ""; name = read.name()) {
    const type = read.int();
    read.take(4); // whether it is perceptually linear, and three bytes of nothing
    const across = read.int(), down = read.int();
    if (type < 0 || type > FLOAT) throw new Error(`its channel ${name} is of a type there is none of (${type})`);
    if (across !== 1 || down !== 1) throw new Error(`its channel ${name} is stored at a part of the image's size, which isn't read`);
    const bytes = type === HALF ? 2 : 4;
    channels.push({ name, type, bytes, before });
    before += bytes;
  }
  return channels;
}

function header(view: DataView): Header {
  const read = new Reader(view);
  if (view.byteLength < 8 || read.int() !== MAGIC) throw new Error("it isn't an OpenEXR file");
  const version = read.int();
  if ((version & 0xff) !== 2) throw new Error(`it is OpenEXR version ${version & 0xff}; only 2 is read`);
  if (version & TILED) throw new Error("it is stored in tiles; only scan lines are read");
  if (version & DEEP) throw new Error("it is a deep image, which isn't read");
  if (version & PARTS) throw new Error("it has several parts; only a file of one image is read");
  if (version & 0xffffff00 & ~LONG_NAMES) throw new Error("it uses a feature of OpenEXR that isn't read");
  let compression = -1, channels: Channel[] | null = null, box: readonly number[] | null = null;
  for (let name = read.name(); name !== ""; name = read.name()) {
    read.name(); // its type: the name says it for each read here
    const size = read.int(), at = read.take(size);
    if (name !== "channels" && name !== "compression" && name !== "dataWindow") continue;
    read.at = at;
    if (name === "channels") channels = channelsOf(read);
    else if (name === "compression") compression = read.byte();
    else box = [read.int(), read.int(), read.int(), read.int()];
    if (read.at > at + size) throw new Error(`its header's ${name} is longer than it says`);
    read.at = at + size;
  }
  if (!channels || !box || compression < 0) throw new Error("its header lacks the channels, the compression or the size");
  const width = box[2]! - box[0]! + 1, height = box[3]! - box[1]! + 1;
  checkSides(width, height);
  const known = COMPRESSIONS[compression];
  if (!known?.[1]) throw new Error(`it is compressed with ${known?.[0] ?? `method ${compression}`}, which isn't read; save it with ZIP`);
  const stride = channels.reduce((n, c) => n + c.bytes, 0);
  if (stride * width * known[1] > BLOCK_MOST) throw new Error("it has more channels than are read");
  return { width, height, top: box[1]!, compression, channels, stride, at: read.at };
}

/** The channels red, green and blue are read from. */
function colours(channels: readonly Channel[]): readonly Channel[] {
  const named = (name: string): Channel | undefined => channels.find((c) => c.name === name);
  const grey = named("Y"), rgb = [named("R"), named("G"), named("B")];
  const read = rgb.every((c) => c) ? (rgb as Channel[]) : rgb.every((c) => !c) && grey && !named("RY") ? [grey, grey, grey] : null;
  if (!read) throw new Error(`it has no R, G and B channels (it has ${channels.map((c) => c.name).join(", ").slice(0, 80) || "none"})`);
  for (const { name, type } of read) if (type !== HALF && type !== FLOAT) throw new Error(`its channel ${name} holds whole numbers, not light`);
  return read;
}

/** `packed` unpacked by the platform into exactly `size` bytes; throws when it holds more, less, or isn't zlib. */
async function inflate(packed: Uint8Array, size: number): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  const reader = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let at = 0;
  for (;;) {
    // (what the platform says of a broken block differs, and is nothing in some)
    const { done, value } = await reader.read().catch(() => Promise.reject(new Error("a block isn't zlib's, or is broken")));
    if (done) break;
    if (at + value.length > size) {
      void reader.cancel().catch(() => {});
      throw new Error("a block holds more than its rows");
    }
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error("a block holds less than its rows");
  return out;
}

/** OpenEXR's runs: a count below 0 is that many bytes as they are, else the next byte once more than the count. */
function runs(packed: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0, to = 0;
  while (at < packed.length) {
    const code = (packed[at++]! << 24) >> 24, count = code < 0 ? -code : code + 1;
    if (to + count > size) throw new Error("a block holds more than its rows");
    if (at + (code < 0 ? count : 1) > packed.length) throw new Error("the file is cut short");
    if (code < 0) out.set(packed.subarray(at, (at += count)), to);
    else out.fill(packed[at++]!, to, to + count);
    to += count;
  }
  if (to !== size) throw new Error("a block holds less than its rows");
  return out;
}

/** Undoes what is done to a block before it is packed: each byte the difference from the last, the even ones first. */
function unfold(bytes: Uint8Array): Uint8Array {
  for (let i = 1; i < bytes.length; i++) bytes[i] = bytes[i - 1]! + bytes[i]! - 128;
  const out = new Uint8Array(bytes.length), half = (bytes.length + 1) >> 1;
  for (let i = 0; i < out.length; i++) out[i] = bytes[(i & 1 ? half : 0) + (i >> 1)]!;
  return out;
}

/** PXR24's rows: each channel's texels as the differences from the last one, a plane a byte, the highest first; a float keeps its upper 24 bits. */
async function pxr24(packed: Uint8Array, width: number, rows: number, channels: readonly Channel[], line: number): Promise<Uint8Array> {
  const planes = channels.map(({ type }) => (type === UINT ? 4 : type === HALF ? 2 : 3));
  const bytes = await inflate(packed, width * rows * planes.reduce((sum, n) => sum + n, 0)), out = new Uint8Array(line * rows);
  let at = 0;
  for (let y = 0; y < rows; y++) {
    channels.forEach((channel, c) => {
      const high = planes[c]!, size = channel.bytes;
      for (let x = 0, value = 0; x < width; x++, at++) {
        let by = 0;
        for (let p = 0; p < high; p++) by = (by << 8) | bytes[at + p * width]!;
        value = (value + (channel.type === FLOAT ? by << 8 : by)) | 0;
        for (let b = 0, to = y * line + channel.before * width + x * size; b < size; b++) out[to + b] = value >> (b * 8);
      }
      at += (high - 1) * width;
    });
  }
  return out;
}

/** Reads a `.exr` file; throws with why when it can't. */
export async function readOpenExr(bytes: Uint8Array): Promise<LightImage> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { width, height, top, compression, channels, stride, at: table } = header(view);
  const colour = colours(channels);
  const high = COMPRESSIONS[compression]![1], blocks = Math.ceil(height / high), line = stride * width;
  if (table + blocks * 8 > bytes.length) throw new Error("the file is cut short");
  const rows = panoramaRows(width, height), row = new Float32Array(width * 3);
  let held = table + blocks * 8;
  for (let b = 0; b < blocks; b++) {
    // the table is by row from the top, whichever way the blocks were written
    const at = Number(view.getBigUint64(table + b * 8, true));
    if (at < table + blocks * 8 || at + 8 > bytes.length) throw new Error("a block isn't in the file (it was not saved whole, or was cut short)");
    const y = b * high, count = Math.min(high, height - y), size = line * count;
    const length = view.getInt32(at + 4, true);
    if (view.getInt32(at, true) !== top + y) throw new Error("its blocks are not where it says");
    if (length < 0 || length > size || at + 8 + length > bytes.length || (held += 8 + length) > bytes.length) throw new Error("the file is cut short");
    let block = bytes.subarray(at + 8, at + 8 + length);
    // (a block that packing would make no smaller is stored as it is)
    if (length < size) {
      if (compression === NONE) throw new Error("a block holds less than its rows");
      if (compression === PIZ) block = unpackPiz(block, width, count, channels.map((c) => c.bytes / 2));
      else if (compression === PXR24) block = await pxr24(block, width, count, channels, line);
      else block = unfold(compression === RLE ? runs(block, size) : await inflate(block, size));
    }
    const data = new DataView(block.buffer, block.byteOffset, size);
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < 3; c++) {
        const { type, before } = colour[c]!, from = r * line + before * width;
        if (type === HALF) for (let x = 0; x < width; x++) row[x * 3 + c] = fromHalf(data.getUint16(from + x * 2, true));
        else for (let x = 0; x < width; x++) row[x * 3 + c] = data.getFloat32(from + x * 4, true);
      }
      rows.push(row);
    }
  }
  return panorama(rows);
}
