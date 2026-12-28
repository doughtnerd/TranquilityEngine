// The PNG codec (`png.ts`): what it writes it reads back; the kinds of file it does not write (palettes, packed greys, a
// transparent colour, the row filters it doesn't use) are read from files made here, chunk by chunk, with Node's zlib.
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodePng, encodePng, pngHasAlpha, type PngImage } from "./png";

const GREY = 0, RGB = 2, PALETTE = 3, GREY_ALPHA = 4, RGBA = 6;

const chunk = (type: string, data: ArrayLike<number>): Uint8Array => {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(Array.from(data), 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
const joined = (parts: ArrayLike<number>[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => Array.from(p)));

interface File {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  /** Each row as it is stored: its filter's number, then its bytes. */
  rows: number[][];
  before?: Uint8Array[];
  interlace?: number;
}
function file({ width, height, depth, colorType, rows, before = [], interlace = 0 }: File): Uint8Array {
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([depth, colorType, 0, 0, interlace], 8);
  return joined([[137, 80, 78, 71, 13, 10, 26, 10], chunk("IHDR", header), ...before, chunk("IDAT", deflateSync(Uint8Array.from(rows.flat()))), chunk("IEND", [])]);
}

/** Samples of `depth` bits packed high bit first, as a row. */
function packed(samples: number[], depth: number): number[] {
  const out = new Array<number>(Math.ceil((samples.length * depth) / 8)).fill(0);
  samples.forEach((v, x) => (out[(x * depth) >> 3]! |= v << (8 - depth - ((x * depth) & 7))));
  return out;
}

describe("the PNG codec", () => {
  it("reads back every kind of image it writes, 16 bits as 16 bits", async () => {
    for (const depth of [8, 16] as const) {
      for (const channels of [1, 2, 3, 4] as const) {
        const n = 5 * 3 * channels, most = depth === 16 ? 65535 : 255;
        const samples = Array.from({ length: n }, (_, i) => (i * 2477 + 91) % (most + 1));
        const data = depth === 16 ? Uint16Array.from(samples) : Uint8Array.from(samples);
        const image: PngImage = { width: 5, height: 3, channels, depth, data };
        expect(await decodePng(await encodePng(image)), `${channels} channels, ${depth} bits`).toEqual(image);
      }
    }
  });

  it("keeps the colour under any alpha", async () => {
    const texels = Uint8Array.of(200, 100, 50, 0, 200, 100, 50, 1);
    expect((await decodePng(await encodePng({ width: 2, height: 1, channels: 4, depth: 8, data: texels }))).data).toEqual(texels);
  });

  it("undoes each row filter", async () => {
    // rows of three greys: 10 20 30 five times over, each row stored by another filter
    const rows = [[0, 10, 20, 30], [1, 10, 10, 10], [2, 0, 0, 0], [3, 5, 5, 5], [4, 0, 0, 0]];
    const { data } = await decodePng(file({ width: 3, height: 5, depth: 8, colorType: GREY, rows }));
    expect([...data]).toEqual(Array.from({ length: 5 }, () => [10, 20, 30]).flat());
    await expect(decodePng(file({ width: 1, height: 1, depth: 8, colorType: GREY, rows: [[5, 0]] }))).rejects.toThrow("filter 5");
  });

  it("spreads 1, 2 and 4-bit greys to 0 to 255, each row from a byte of its own", async () => {
    for (const depth of [1, 2, 4]) {
      const most = 2 ** depth - 1, width = 11;
      const samples = [0, 1].map((y) => Array.from({ length: width }, (_, x) => (x * 5 + y) & most));
      const image = await decodePng(file({ width, height: 2, depth, colorType: GREY, rows: samples.map((r) => [0, ...packed(r, depth)]) }));
      expect(image, `${depth} bits`).toEqual({ width, height: 2, channels: 1, depth: 8, data: Uint8Array.from(samples.flat(), (v) => (v * 255) / most) });
    }
    // filters work on whole bytes of packed samples
    const up = await decodePng(file({ width: 4, height: 2, depth: 2, colorType: GREY, rows: [[0, 0b00011011], [2, 0b00000001]] }));
    expect([...up.data]).toEqual([0, 85, 170, 255, 0, 85, 255, 0]);
  });

  it("looks a palette's colours up at every depth, with their alphas when the file has them", async () => {
    const colours = [[200, 100, 50], [1, 2, 3], [40, 50, 60]];
    const palette = chunk("PLTE", colours.flat()), alphas = chunk("tRNS", [0, 128]);
    for (const depth of [2, 4, 8]) {
      const indices = [[0, 1, 2, 0, 1], [2, 2, 1, 0, 0]];
      const common = { width: 5, height: 2, depth, colorType: PALETTE, rows: indices.map((r) => [0, ...packed(r, depth)]) };
      expect(await decodePng(file({ ...common, before: [palette] })), `${depth} bits`).toEqual({ width: 5, height: 2, channels: 3, depth: 8, data: Uint8Array.from(indices.flat().flatMap((i) => colours[i]!)) });
      // the third colour's alpha is not listed: opaque; the first keeps its colour with none
      expect(await decodePng(file({ ...common, before: [palette, alphas] })), `${depth} bits`).toEqual({ width: 5, height: 2, channels: 4, depth: 8, data: Uint8Array.from(indices.flat().flatMap((i) => [...colours[i]!, [0, 128, 255][i]!])) });
    }
    // an index past the palette
    const past = file({ width: 1, height: 1, depth: 8, colorType: PALETTE, rows: [[0, 9]], before: [palette, alphas] });
    expect([...(await decodePng(past)).data]).toEqual([0, 0, 0, 255]);
  });

  it("tells the colour a grey or RGB file calls transparent in the samples' own scale, and leaves the samples", async () => {
    const rgb = await decodePng(file({ width: 1, height: 1, depth: 8, colorType: RGB, rows: [[0, 200, 100, 50]], before: [chunk("tRNS", [0, 200, 0, 100, 0, 50])] }));
    expect(rgb).toEqual({ width: 1, height: 1, channels: 3, depth: 8, data: Uint8Array.of(200, 100, 50), transparent: [200, 100, 50] });
    const deep = await decodePng(file({ width: 1, height: 1, depth: 16, colorType: GREY, rows: [[0, 0x12, 0x34]], before: [chunk("tRNS", [0x12, 0x34])] }));
    expect(deep).toEqual({ width: 1, height: 1, channels: 1, depth: 16, data: Uint16Array.of(0x1234), transparent: [0x1234] });
    const small = await decodePng(file({ width: 1, height: 1, depth: 2, colorType: GREY, rows: [[0, 0b10000000]], before: [chunk("tRNS", [0, 2])] }));
    expect([small.data[0], small.transparent]).toEqual([170, [170]]);
  });

  it("gives the samples as they are stored, whatever the file says of its colour", async () => {
    const common = { width: 1, height: 1, depth: 8, colorType: RGBA, rows: [[0, 200, 100, 50, 7]] };
    const plain = await decodePng(file(common));
    for (const about of [chunk("gAMA", [0, 1, 0x86, 0xa0]), chunk("sRGB", [0]), chunk("iCCP", [0x78, 0, 0, ...deflateSync(Uint8Array.of(1, 2, 3))]), chunk("sBIT", [5, 6, 5, 8])]) {
      expect(await decodePng(file({ ...common, before: [about] }))).toEqual(plain);
    }
  });

  it("refuses what it can't read with a message", async () => {
    const one = { width: 1, height: 1, depth: 8, colorType: RGBA, rows: [[0, 1, 2, 3, 4]] };
    await expect(decodePng(Uint8Array.of(1, 2, 3))).rejects.toThrow("not a PNG file");
    await expect(decodePng(file({ ...one, interlace: 1 }))).rejects.toThrow("interlaced");
    await expect(decodePng(file({ ...one, colorType: PALETTE }))).rejects.toThrow("no palette");
    await expect(decodePng(file({ ...one, colorType: 5 }))).rejects.toThrow("colour type");
    await expect(decodePng(file({ ...one, depth: 4 }))).rejects.toThrow("4-bit");
    await expect(decodePng(file({ ...one, height: 2 }))).rejects.toThrow("cut short");
    await expect(decodePng(file({ ...one, width: 0 }))).rejects.toThrow("no pixels");
  });

  it("says whether a file can hold transparency without decoding it", () => {
    const has = (colorType: number, before: Uint8Array[] = []): boolean => pngHasAlpha(file({ width: 1, height: 1, depth: 8, colorType, rows: [[9]], before }));
    expect([GREY, RGB, PALETTE, GREY_ALPHA, RGBA].map((t) => has(t))).toEqual([false, false, false, true, true]);
    const alphas = chunk("tRNS", [0, 0]);
    expect([GREY, RGB, PALETTE].map((t) => has(t, [chunk("gAMA", [0, 0, 0, 0]), chunk("PLTE", [0, 0, 0]), alphas]))).toEqual([true, true, true]);
    expect(pngHasAlpha(Uint8Array.of(0xff, 0xd8, 0xff))).toBe(false);
    // cut short in a chunk
    expect(pngHasAlpha(file({ width: 1, height: 1, depth: 8, colorType: RGB, rows: [[9]] }).subarray(0, 38))).toBe(false);
  });
});
