// An OpenEXR file read (task D13a): every compression and type taken, against three.js's reader of the same bytes (a
// decoder written apart from this one, here to say that the test's own writer writes OpenEXR), and hostile files refused.
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { FloatType } from "three";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fromHalf, toHalf } from "../../probeVolume/halfFloat";
import { readOpenExr } from "./openExr";

type Kind = "uint" | "half" | "float";
interface Exr {
  width?: number;
  height?: number;
  /** The window's first texel, which isn't 0 in a cropped image. */
  corner?: readonly [number, number];
  channels?: Readonly<Record<string, Kind>>;
  compression?: number;
  version?: number;
  sampling?: number;
  /** The blocks are written last first. */
  backwards?: boolean;
  /** Every block's packed bytes, in place of its texels'. */
  packed?: Buffer;
  /** Texel (x, y)'s value of a channel. */
  value?: (channel: string, x: number, y: number) => number;
}

const RLE = 1, ZIPS = 2, ZIP = 3, PIZ = 4;
const value = (channel: string, x: number, y: number): number => (channel === "A" ? 1 : ((channel.charCodeAt(0) * 7 + x * 3 + (y >> 2) * 11) % 64) / 4);

/** A block as OpenEXR folds it before it packs it: the even bytes, then the odd, each the difference from the last. */
function fold(bytes: Buffer): Buffer {
  const out = Buffer.alloc(bytes.length), half = (bytes.length + 1) >> 1;
  bytes.forEach((b, i) => (out[(i & 1 ? half : 0) + (i >> 1)] = b));
  for (let i = out.length - 1; i > 0; i--) out[i] = out[i]! - out[i - 1]! + 128;
  return out;
}

function pack(bytes: Buffer, compression: number): Buffer {
  if (compression === 0) return bytes;
  const folded = fold(bytes);
  let packed: Buffer;
  if (compression === RLE) {
    const out: number[] = [];
    for (let i = 0; i < folded.length; ) {
      let run = 1;
      while (run < 128 && folded[i + run] === folded[i]) run++;
      if (run > 2) out.push(run - 1, folded[i]!);
      else {
        run = Math.min(100, folded.length - i);
        out.push(256 - run, ...folded.subarray(i, i + run));
      }
      i += run;
    }
    packed = Buffer.from(out);
  } else packed = deflateSync(folded);
  return packed.length < bytes.length ? packed : bytes;
}

function exr({ width = 23, height = 37, corner = [0, 0], channels = { A: "half", B: "half", G: "half", R: "half" }, compression = 0, version = 2, sampling = 1, backwards = false, packed: given, value: of = value }: Exr = {}): Buffer {
  const name = (s: string): Buffer => Buffer.from(`${s}\0`, "latin1");
  const ints = (...n: number[]): Buffer => Buffer.from(new Int32Array(n).buffer);
  const attribute = (n: string, type: string, data: Buffer): Buffer => Buffer.concat([name(n), name(type), ints(data.length), data]);
  const kinds: Kind[] = ["uint", "half", "float"], names = Object.keys(channels).sort();
  const box = ints(corner[0], corner[1], corner[0] + width - 1, corner[1] + height - 1);
  const head = Buffer.concat([
    ints(20000630, version),
    attribute("channels", "chlist", Buffer.concat([...names.map((n) => Buffer.concat([name(n), ints(kinds.indexOf(channels[n]!), 0, sampling, sampling)])), Buffer.from([0])])),
    attribute("compression", "compression", Buffer.from([compression])),
    attribute("dataWindow", "box2i", box),
    attribute("displayWindow", "box2i", box),
    attribute("lineOrder", "lineOrder", Buffer.from([backwards ? 1 : 0])),
    attribute("pixelAspectRatio", "float", Buffer.from(new Float32Array([1]).buffer)),
    attribute("screenWindowCenter", "v2f", ints(0, 0)),
    attribute("screenWindowWidth", "float", Buffer.from(new Float32Array([1]).buffer)),
    Buffer.from([0]),
  ]);
  const high = compression === PIZ ? 32 : compression === ZIP ? 16 : 1, blocks: Buffer[] = [];
  for (let top = 0; top < height; top += high) {
    const rows: Buffer[] = [];
    for (let y = top; y < Math.min(height, top + high); y++) {
      for (const n of names) {
        const v = Array.from({ length: width }, (_, x) => of(n, x, y));
        rows.push(channels[n] === "half" ? Buffer.from(new Uint16Array(v.map(toHalf)).buffer) : Buffer.from((channels[n] === "float" ? new Float32Array(v) : new Uint32Array(v)).buffer));
      }
    }
    const packed = given ?? pack(Buffer.concat(rows), compression);
    blocks.push(Buffer.concat([ints(corner[1] + top, packed.length), packed]));
  }
  const table = Buffer.alloc(blocks.length * 8), order = blocks.map((_, i) => (backwards ? blocks.length - 1 - i : i));
  let at = head.length + table.length;
  for (const i of order) {
    table.writeBigUInt64LE(BigInt(at), i * 8);
    at += blocks[i]!.length;
  }
  return Buffer.concat([head, table, ...order.map((i) => blocks[i]!)]);
}

interface Piz {
  /** The first byte used of the map of words, the last, and the bytes. */
  used?: readonly [number, number, readonly number[]];
  /** The first symbol and the last, which is the run. */
  symbols?: readonly [number, number];
  /** Each symbol's length of code, 6 bits each, and each code, as digits. */
  lengths?: string;
  codes?: string;
  /** What is added to the length said of the Huffman data, in bytes, and of its codes, in bits. */
  longer?: number;
  bits?: number;
}
const six = (...lengths: number[]): string => lengths.map((n) => n.toString(2).padStart(6, "0")).join("");
/** The run symbol's code, "1", as often as it takes to say `count` more. */
const more = (count: number): string => ("1" + "1".repeat(8)).repeat(Math.floor(count / 255)) + "1" + (count % 255).toString(2).padStart(8, "0");
const PIXELS = 64 * 32 * 3;

/** One PIZ block by hand, for 64 × 32 texels of three half channels: as it stands, all of them word 0, twice in codes of one bit. */
function piz({ used = [0, 0, [0]], symbols = [0, 1], lengths = six(1, 1), codes = `0${more(PIXELS - 1)}`, longer = 0, bits = 0 }: Piz = {}): Buffer {
  const bytes = (digits: string): Buffer => Buffer.from((digits.match(/.{1,8}/g) ?? []).map((d) => parseInt(d.padEnd(8, "0"), 2)));
  const ints = (...n: number[]): Buffer => Buffer.from(new Int32Array(n).buffer);
  const table = bytes(lengths), data = Buffer.concat([ints(...symbols, table.length, codes.length + bits, 0), table, bytes(codes)]);
  return Buffer.concat([Buffer.from(new Uint16Array([used[0], used[1]]).buffer), Buffer.from(used[2]), ints(data.length + longer), data]);
}
const pizFile = (block: Piz): Buffer => exr({ width: 64, height: 32, channels: { B: "half", G: "half", R: "half" }, compression: PIZ, packed: piz(block) });

/** The red, green and blue three.js reads, rows top first. */
function threes(bytes: Buffer, width: number, height: number): number[] {
  const loader = new EXRLoader().setDataType(FloatType);
  const { data } = loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer) as unknown as { data: Float32Array };
  const out: number[] = [];
  for (let y = height - 1; y >= 0; y--) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) out.push(data[(y * width + x) * 4 + c]!);
  return out;
}

async function read(bytes: Uint8Array): Promise<number[]> {
  const image = await readOpenExr(bytes);
  return [...image.levels[0]![0]!].filter((_, i) => i % 4 !== 3).map(fromHalf);
}

describe("readOpenExr", () => {
  it("reads what was written, and what three.js reads, plain and by RLE, ZIPS and ZIP, in halves and floats", async () => {
    for (const compression of [0, RLE, ZIPS, ZIP]) {
      for (const kind of ["half", "float"] as const) {
        const bytes = exr({ compression, channels: { B: kind, G: kind, R: kind } });
        const expected = Array.from({ length: 23 * 37 * 3 }, (_, i) => value("RGB"[i % 3]!, Math.floor(i / 3) % 23, Math.floor(i / 69)));
        expect(threes(bytes, 23, 37), `three.js, ${compression} ${kind}`).toEqual(expected);
        expect(await read(bytes), `${compression} ${kind}`).toEqual(expected);
      }
    }
  });

  it("reads mixed and further channels, blocks that would not pack, rows written last first, and a cropped window", async () => {
    // noise does not pack: such a block is stored as it is
    let seed = 1;
    const noise = Array.from({ length: 23 * 37 * 4 }, () => fromHalf(((seed = (seed * 48271) % 2147483647) % 0x7bff) & 0x7fff));
    const names = "ABGR", of = (c: string, x: number, y: number): number => noise[(y * 23 + x) * 4 + names.indexOf(c)]!;
    const expected = Array.from({ length: 23 * 37 * 3 }, (_, i) => of("RGB"[i % 3]!, Math.floor(i / 3) % 23, Math.floor(i / 69)));
    expect(await read(exr({ compression: ZIP, value: of }))).toEqual(expected);
    const mixed = { A: "half", B: "float", G: "half", "N.id": "uint", R: "float", Z: "float" } as const;
    const plain = await read(exr());
    expect(await read(exr({ compression: ZIP, channels: mixed }))).toEqual(plain);
    expect(await read(exr({ compression: ZIP, backwards: true }))).toEqual(plain);
    expect(await read(exr({ compression: ZIP, corner: [-7, 300] }))).toEqual(plain);
  });

  it("reads luminance alone as grey", async () => {
    const got = await read(exr({ channels: { Y: "half" }, width: 4, height: 1 }));
    expect(got).toEqual([0, 1, 2, 3].flatMap((x) => new Array<number>(3).fill(value("Y", x, 0))));
  });

  it("refuses what it doesn't read, by name", async () => {
    const cases: [Exr, string][] = [
      ...(["B44", "B44A", "DWAA", "DWAB", "HTJ2K"] as const).map((n, i): [Exr, string] => [{ compression: 6 + i }, n]),
      [{ compression: 77 }, "method 77"],
      [{ version: 2 | 0x200 }, "tiles"],
      [{ version: 2 | 0x800 }, "deep"],
      [{ version: 2 | 0x1000 }, "several parts"],
      [{ version: 3 }, "version 3"],
      [{ channels: { R: "half", G: "half" } }, "no R, G and B channels (it has G, R)"],
      [{ channels: { R: "uint", G: "uint", B: "uint" } }, "whole numbers"],
      [{ sampling: 2 }, "a part of the image's size"],
    ];
    for (const [file, why] of cases) await expect(readOpenExr(exr(file)), why).rejects.toThrow(why);
    await expect(readOpenExr(new Uint8Array(4))).rejects.toThrow("isn't an OpenEXR file");
  });

  it("refuses a PIZ block whose map, code or lengths aren't what they say (OpenEXR's own files are read in environmentMaps.test.ts)", async () => {
    // the mean of the first channel's wavelet is word 1, and every difference is 0: its texels are all 2^-24
    const one = pizFile({ used: [0, 0, [3]], symbols: [0, 2], lengths: six(2, 2, 1), codes: `0100${more(PIXELS - 2)}` });
    expect(await read(one)).toEqual(threes(one, 64, 32));
    expect((await read(one)).slice(0, 3)).toEqual([0, 0, 2 ** -24]);
    expect(await read(pizFile({}))).toEqual(new Array<number>(PIXELS).fill(0));
    const zeros = "0".repeat(PIXELS);
    const cases: [Piz, string, string][] = [
      [{ codes: more(PIXELS) }, "code is broken", "a run of nothing"],
      [{ lengths: six(1, 62), codes: zeros }, "code is broken", "more symbols without a code than there are"],
      [{ lengths: six(2, 1), codes: "0".repeat(PIXELS * 2) }, "code is broken", "half of a pair of codes"],
      [{ symbols: [0, 2], lengths: six(1, 1, 1), codes: zeros }, "code is broken", "three codes of one bit"],
      [{ symbols: [0, 65537], lengths: six(1) + (six(63) + "1".repeat(8)).repeat(251) + six(63) + (65536 - 251 * 261 - 6).toString(2).padStart(8, "0") + six(1), codes: zeros }, "code is broken", "a symbol past the last"],
      [{ lengths: six(1, 0), codes: "1".repeat(PIXELS) }, "code is broken", "a code there is none of"],
      [{ bits: 80 }, "cut short", "codes past the end"],
      [{ bits: -3 }, "cut short", "a run's length past the codes' end"],
      [{ longer: 1 }, "cut short", "data past the block's end"],
      [{ longer: -(1 << 20) }, "cut short", "a length below 0"],
      [{ longer: 13 - piz().length }, "cut short", "no room for the code's head"],
      [{ codes: `0${more(PIXELS - 1)}0` }, "more than its rows", "a word too many"],
      [{ codes: `0${more(PIXELS)}` }, "more than its rows", "a run too long"],
      [{ codes: `0${more(PIXELS - 2)}` }, "less than its rows", "a word too few"],
      [{ used: [8192, 8192, [0]] }, "code is broken", "a word past the last"],
      [{ used: [0, 8191, []] }, "cut short", "a map past the block's end"],
    ];
    for (const [block, why, what] of cases) await expect(readOpenExr(pizFile(block)), what).rejects.toThrow(why);
  });

  it("refuses a hostile file: huge sizes, one that ends early anywhere, blocks elsewhere, and blocks that hold more", async () => {
    for (const compression of [0, RLE, ZIPS, ZIP]) {
      const whole = exr({ compression, width: 9, height: 18 });
      for (let cut = 1; cut < whole.length; cut += 7) await expect(readOpenExr(whole.subarray(0, whole.length - cut)), `${compression}, ${cut} short`).rejects.toThrow();
    }
    const window = (bytes: Buffer): number => bytes.indexOf("dataWindow\0box2i\0") + 17 + 4;
    const sized = (width: number, height: number, compression = ZIP): Buffer => {
      const bytes = exr({ compression });
      bytes.writeInt32LE(width - 1, window(bytes) + 8);
      bytes.writeInt32LE(height - 1, window(bytes) + 12);
      return bytes;
    };
    await expect(readOpenExr(sized(2 ** 31 - 1, 2))).rejects.toThrow("larger than");
    await expect(readOpenExr(sized(-5, 2))).rejects.toThrow("no size");
    await expect(readOpenExr(sized(32767, 32767))).rejects.toThrow("cut short");
    // a block of fewer texels than the header says, and of more
    await expect(readOpenExr(sized(24, 37))).rejects.toThrow("less than its rows");
    await expect(readOpenExr(sized(22, 37))).rejects.toThrow("more than its rows");
    await expect(readOpenExr(sized(24, 37, RLE))).rejects.toThrow("less than its rows");
    await expect(readOpenExr(sized(22, 37, RLE))).rejects.toThrow("more than its rows");
    // a table whose entries name one block for all, and an attribute longer than the file
    const same = exr({ width: 64, height: 64, compression: ZIPS }), table = tableAt(same);
    for (let i = 1; i < 64; i++) same.copy(same, table + i * 8, table, table + 8);
    await expect(readOpenExr(same)).rejects.toThrow("not where it says");
    const long = exr();
    long.writeInt32LE(2 ** 31 - 1, window(long) - 4);
    await expect(readOpenExr(long)).rejects.toThrow("cut short");
    long.writeInt32LE(-8, window(long) - 4);
    await expect(readOpenExr(long)).rejects.toThrow("cut short");
    // blocks laid over each other, each of which holds the next ones' heads: 16 KB of rows said to be in 1 KB
    const rows = 64, over = exr({ width: rows, height: rows, channels: { B: "half", G: "half", R: "half" } }), first = tableAt(over) + rows * 8;
    for (let y = 0; y < rows; y++) {
      over.writeBigUInt64LE(BigInt(first + y * 8), tableAt(over) + y * 8);
      over.writeInt32LE(y, first + y * 8);
      over.writeInt32LE(rows * 6, first + y * 8 + 4);
    }
    await expect(readOpenExr(over.subarray(0, first + rows * 8 + rows * 6))).rejects.toThrow("cut short");
    // a bomb: a small block that unpacks to megabytes is stopped at its rows
    const bomb = exr({ compression: ZIPS, width: 8192, height: 1, value: () => 1 }), start = Number(bomb.readBigUInt64LE(tableAt(bomb))) + 8;
    const packed = deflateSync(Buffer.alloc(1 << 24));
    const made = Buffer.concat([bomb.subarray(0, start), packed]);
    made.writeInt32LE(packed.length, start - 4);
    await expect(readOpenExr(made)).rejects.toThrow("more than its rows");
  });
});

/** Where the table of the blocks starts: after the header's last attribute (a float) and its end. */
function tableAt(bytes: Buffer): number {
  return bytes.indexOf("screenWindowWidth\0") + 18 + 6 + 4 + 4 + 1;
}
