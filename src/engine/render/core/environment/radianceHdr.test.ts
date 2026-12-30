// A Radiance file read (task D13a): the three ways a row is stored hold the same texels, and a hostile file is refused.
// That the texels are Babylon's is `src/engine/tests/environmentMaps.test.ts`'s.
import { describe, expect, it } from "vitest";
import { fromHalf } from "../../probeVolume/halfFloat";
import { readRadianceHdr } from "./radianceHdr";

const text = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const file = (size: string, texels: ArrayLike<number>, format = "FORMAT=32-bit_rle_rgbe\n"): Uint8Array =>
  Uint8Array.from([...text(`#?RADIANCE\n# a comment\nEXPOSURE=4\n${format}\n${size}\n`), ...Array.from(texels)]);

const WIDTH = 40, HEIGHT = 3;
/** Texels with runs in every channel: `[r, g, b, e]` each. */
const TEXELS = Array.from({ length: WIDTH * HEIGHT }, (_, i) => (i % WIDTH < 20 ? [200, 128, 7, 130] : [128 + (i % 100), i % 256, 255 - i, 120 + (i % 12)]));

/** A row a channel at a time, in runs of three and more. */
function channelRow(row: readonly number[][]): number[] {
  const out = [2, 2, row.length >> 8, row.length & 255];
  for (let c = 0; c < 4; c++) {
    for (let x = 0; x < row.length; ) {
      let run = 1;
      while (x + run < row.length && run < 127 && row[x + run]![c] === row[x]![c]) run++;
      if (run > 2) out.push(128 + run, row[x]![c]!);
      else {
        run = Math.min(5, row.length - x);
        out.push(run, ...row.slice(x, x + run).map((t) => t[c]!));
      }
      x += run;
    }
  }
  return out;
}

/** Runs of whole texels, as Radiance wrote before 1991, across rows; `longest` over 255 needs a second count. */
function texelRuns(texels: readonly number[][]): number[] {
  const out: number[] = [];
  for (let i = 0; i < texels.length; ) {
    let run = 1;
    while (i + run < texels.length && texels[i + run]!.every((v, c) => v === texels[i]![c])) run++;
    out.push(...texels[i]!);
    const more = run - 1;
    if (more > 0) out.push(1, 1, 1, more & 255);
    if (more > 255) out.push(1, 1, 1, more >> 8);
    i += run;
  }
  return out;
}

const rowsOf = <T>(list: readonly T[], width: number): T[][] => Array.from({ length: list.length / width }, (_, y) => list.slice(y * width, (y + 1) * width));
const lightOf = ([r, g, b, e]: readonly number[]): number[] => [r!, g!, b!].map((v) => (e === 0 ? 0 : v * 2 ** (e! - 136)));

function expectTexels(bytes: Uint8Array, texels: readonly number[][], width: number): void {
  const image = readRadianceHdr(bytes);
  expect([image.width, image.height]).toEqual([width, texels.length / width]);
  const got = image.levels[0]![0]!;
  texels.forEach((texel, i) => lightOf(texel).forEach((v, c) => expect(fromHalf(got[i * 4 + c]!)).toBe(v)));
}

describe("readRadianceHdr", () => {
  it("reads the same texels plain, by channel runs, and by runs of whole texels; the exposure is not applied", () => {
    const size = `-Y ${HEIGHT} +X ${WIDTH}`;
    expectTexels(file(size, TEXELS.flat()), TEXELS, WIDTH);
    expectTexels(file(size, rowsOf(TEXELS, WIDTH).flatMap(channelRow)), TEXELS, WIDTH);
    expectTexels(file(size, texelRuns(TEXELS)), TEXELS, WIDTH);
  });

  it("reads a run of whole texels past 255 and past its row, a narrow image, and an exponent of 0 as no light", () => {
    const flat = Array.from({ length: 900 }, () => [128, 64, 32, 129]);
    expectTexels(file("-Y 3 +X 300", texelRuns(flat)), flat, 300);
    const narrow = [[255, 0, 128, 0], [255, 0, 128, 136]];
    expectTexels(file("-Y 1 +X 2", narrow.flat()), narrow, 2);
  });

  it("refuses another format, another order of the rows and a header with no end, saying why", () => {
    const plain = TEXELS.flat();
    expect(() => readRadianceHdr(Uint8Array.from(text("not one")))).toThrow("header doesn't end");
    expect(() => readRadianceHdr(Uint8Array.from(text("GIF89a\n\n")))).toThrow("isn't a Radiance file");
    expect(() => readRadianceHdr(file(`-Y ${HEIGHT} +X ${WIDTH}`, plain, "FORMAT=32-bit_rle_xyze\n"))).toThrow("32-bit_rle_xyze");
    expect(() => readRadianceHdr(file(`+Y ${HEIGHT} +X ${WIDTH}`, plain))).toThrow("+Y 3 +X 40");
    expect(() => readRadianceHdr(new Uint8Array(200_000).fill(35).fill(63, 1, 2))).toThrow("header doesn't end");
  });

  it("refuses a hostile file: huge sizes, one that ends early anywhere, and runs that don't fit", () => {
    expect(() => readRadianceHdr(file("-Y 2 +X 99999999", []))).toThrow("larger than");
    expect(() => readRadianceHdr(file("-Y 99999999999999999999999 +X 8", []))).toThrow("larger than");
    expect(() => readRadianceHdr(file("-Y 0 +X 8", []))).toThrow("no size");
    // the largest it may say, of nothing: refused at the first row, and quickly
    expect(() => readRadianceHdr(file("-Y 32767 +X 32767", [2, 2, 127, 255]))).toThrow("cut short");
    for (const texels of [TEXELS.flat(), rowsOf(TEXELS, WIDTH).flatMap(channelRow), texelRuns(TEXELS)]) {
      const whole = file(`-Y ${HEIGHT} +X ${WIDTH}`, texels);
      for (let cut = 1; cut < whole.length; cut++) expect(() => readRadianceHdr(whole.subarray(0, whole.length - cut))).toThrow();
    }
    const row = (...bytes: number[]): Uint8Array => file("-Y 1 +X 8", [2, 2, 0, 8, ...bytes, ...new Array<number>(64).fill(1)]);
    expect(() => readRadianceHdr(row(128 + 9, 1))).toThrow("doesn't fit");
    expect(() => readRadianceHdr(row(9))).toThrow("doesn't fit");
    expect(() => readRadianceHdr(row(0))).toThrow("doesn't fit");
    expect(() => readRadianceHdr(file("-Y 1 +X 8", [2, 2, 0, 9]))).toThrow("another width");
    expect(() => readRadianceHdr(file("-Y 1 +X 8", Array.from({ length: 64 }, (_, i) => (i % 4 === 3 ? 0 : 1))))).toThrow("no end");
  });
});
