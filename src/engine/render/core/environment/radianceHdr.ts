/**
 * @internal A Radiance `.hdr` panorama read (task D13a), as Babylon's reader has it
 * (`@babylonjs/core/Misc/HighDynamicRange/hdr.js`), whose texels these are: a red, green and blue byte times
 * 2^(exponent − 136), an exponent of 0 being no light. The scan lines may be run-length encoded a channel at a time
 * (the format since 1991), plain, or in the runs of whole texels Radiance wrote before (which Babylon reads as texels).
 *
 * Read as Babylon does: only `32-bit_rle_rgbe`, and only an image stored from its top left (`-Y h +X w`). The header's
 * `EXPOSURE` is not applied, there or here: a map is as bright as its texels.
 *
 * A hostile file: the header is looked for in its first 64 KB; its size is checked before anything is made, and nothing
 * is made of that size (a row, and the image {@link LightRows} keeps); a file that ends early, a run past its row and a
 * row of another width are refused.
 */
import { checkSides, panorama, panoramaRows, type LightImage } from "./lightImage";

const HEADER_MOST = 65536;
/** What is read of a line: none that matters is longer. */
const LINE_MOST = 1024;
const SHORT = "the image is cut short";

/** 2^(exponent − 136) by the exponent byte, 0 for 0. */
const UNIT = Float64Array.from({ length: 256 }, (_, e) => (e === 0 ? 0 : 2 ** (e - 136)));

/** The size and where the texels start. */
function header(bytes: Uint8Array): { width: number; height: number; at: number } {
  let at = 0;
  const line = (): string => {
    const start = at, most = Math.min(bytes.length, HEADER_MOST);
    while (at < most && bytes[at] !== 10) at++;
    if (at >= most) throw new Error("the header doesn't end");
    const text = String.fromCharCode(...bytes.subarray(start, Math.min(at, start + LINE_MOST)));
    at++;
    return text.replace(/\r$/, "");
  };
  if (!line().startsWith("#?")) throw new Error("it isn't a Radiance file");
  let format = "";
  for (let text = line(); text !== ""; text = line()) if (text.startsWith("FORMAT=")) format = text.slice(7);
  if (format !== "32-bit_rle_rgbe") throw new Error(`its format is ${format || "not said"}; only 32-bit_rle_rgbe is read`);
  const text = line(), size = /^-Y +(\d+) +\+X +(\d+) *$/.exec(text);
  if (!size) throw new Error(`its image is stored as "${text.slice(0, 40)}"; only -Y height +X width is read`);
  const width = Number(size[2]), height = Number(size[1]);
  checkSides(width, height);
  return { width, height, at };
}

/** Reads a `.hdr` file; throws with why when it can't. */
export function readRadianceHdr(bytes: Uint8Array): LightImage {
  const { width, height, at: start } = header(bytes);
  const rows = panoramaRows(width, height);
  const texels = new Uint8Array(width * 4), row = new Float32Array(width * 3);
  let at = start;

  /** A row whose channels are encoded one after the other. */
  const channels = (): void => {
    for (let c = 0; c < 4; c++) {
      for (let x = 0; x < width; ) {
        if (at + 2 > bytes.length) throw new Error(SHORT);
        const code = bytes[at++]!, run = code > 128, count = run ? code - 128 : code;
        if (count === 0 || count > width - x) throw new Error("a run doesn't fit its row");
        if (!run && at + count > bytes.length) throw new Error(SHORT);
        for (let i = 0; i < count; i++, x++) texels[x * 4 + c] = run ? bytes[at]! : bytes[at++]!;
        if (run) at++;
      }
    }
  };

  // A run of whole texels: (1, 1, 1, n) is the texel before n times more, and one straight after it 256 times as many.
  // It may go past its row's end, so what is left of it is kept.
  let left = 0, shift = 0;
  const last = new Uint8Array(4);
  const plain = (): void => {
    for (let x = 0; x < width; ) {
      if (left > 0) {
        left--;
        texels.set(last, x++ * 4);
        continue;
      }
      if (at + 4 > bytes.length) throw new Error(SHORT);
      const r = bytes[at]!, g = bytes[at + 1]!, b = bytes[at + 2]!, e = bytes[at + 3]!;
      at += 4;
      if (r === 1 && g === 1 && b === 1) {
        if (shift > 16) throw new Error("a run has no end");
        left = e * 2 ** shift;
        shift += 8;
        continue;
      }
      shift = 0;
      last[0] = r;
      last[1] = g;
      last[2] = b;
      last[3] = e;
      texels.set(last, x++ * 4);
    }
  };

  for (let y = 0; y < height; y++) {
    if (left === 0 && width >= 8 && bytes[at] === 2 && bytes[at + 1] === 2 && bytes[at + 2]! < 128) {
      if (((bytes[at + 2]! << 8) | bytes[at + 3]!) !== width) throw new Error("a row has another width than the image");
      at += 4;
      channels();
    } else plain();
    for (let x = 0, i = 0, o = 0; x < width; x++, i += 4, o += 3) {
      const unit = UNIT[texels[i + 3]!]!;
      row[o] = texels[i]! * unit;
      row[o + 1] = texels[i + 1]! * unit;
      row[o + 2] = texels[i + 2]! * unit;
    }
    rows.push(row);
  }
  return panorama(rows);
}
