// The page's decoder of the core frame's material textures (`decodeOnPage`): a texture's bytes are its file's (task FX8,
// finding P3). Node has no `createImageBitmap` and no canvas, so both are stood in for here: the bitmap holds the
// image's own bytes, and the canvas stores what is drawn into it multiplied by its alpha in 8 bits and divides on the way
// out, as a real 2D canvas does. That a real canvas does so, and that the core's picture then has the colour, is the
// browser case's (`tests/e2e/render-core-fx8.spec.ts`).
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { decodePng, encodePng, type PngImage } from "../../../core/png";
import type { TextureInfo } from "../../../scene/models";
import { decodeOnPage } from "./materialTextures";

interface Straight {
  readonly width: number;
  readonly height: number;
  /** RGBA8, straight alpha, the top row first. */
  readonly data: ArrayLike<number>;
}

/** What the platform's decoder makes of the next image. */
let platform: Straight | null;
/** How many images went through the bitmap path. */
let bitmaps: number;
let warn: MockInstance<typeof console.warn>;

/** A 2D canvas: drawn through a vertical flip, stored premultiplied in 8 bits, read back divided. */
class PremultiplyingCanvas {
  private flipped = false;
  private stored = new Uint8Array(0);
  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {}
  getContext(): unknown {
    const { width, height } = this;
    return {
      translate: () => {},
      scale: (_x: number, y: number) => (this.flipped = y < 0),
      drawImage: (bitmap: Straight) => {
        this.stored = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const from = (y * width + x) * 4, to = ((this.flipped ? height - 1 - y : y) * width + x) * 4, a = bitmap.data[from + 3]!;
            for (let c = 0; c < 3; c++) this.stored[to + c] = Math.round((bitmap.data[from + c]! * a) / 255);
            this.stored[to + 3] = a;
          }
        }
      },
      getImageData: () => {
        const data = new Uint8ClampedArray(this.stored);
        for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = data[i + 3] ? Math.round((data[i + c]! * 255) / data[i + 3]!) : 0;
        return { data };
      },
    };
  }
}

beforeEach(() => {
  platform = null;
  bitmaps = 0;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("OffscreenCanvas", PremultiplyingCanvas);
  vi.stubGlobal("createImageBitmap", async () => {
    bitmaps++;
    if (platform === null) throw new Error("the platform can't read it");
    return { ...platform, close: () => {} };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const png = (width: number, height: number, channels: PngImage["channels"], data: number[], depth: 8 | 16 = 8): Promise<Uint8Array> =>
  encodePng({ width, height, channels, depth, data: depth === 16 ? Uint16Array.from(data) : Uint8Array.from(data) });

/** `file` with a chunk of `type` before its image data (its CRC left 0: no decoder here reads it). */
function withChunk(file: Uint8Array, type: string, data: number[]): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  return Uint8Array.from([...file.subarray(0, 33), ...chunk, ...file.subarray(33)]);
}

let next = 0;
/** A model's texture stored in the model file, under a name no other test has (its warning is said once a name). */
const model = (bytes: Uint8Array, path = `models/t${next++}`): TextureInfo => ({ image: null, src: null, bytes, path });
const bytesOf = async (texture: TextureInfo): Promise<number[]> => [...(await decodeOnPage(texture)).data];

describe("a texture's bytes are its file's (P3)", () => {
  it("keeps the colour of a PNG's texels whatever their alpha", async () => {
    const texels = [200, 100, 50, 0, 200, 100, 50, 1, 7, 8, 9, 128];
    const file = await png(3, 1, 4, texels);
    // the platform's decoder has the same bytes: it is the canvas after it that loses them
    platform = { width: 3, height: 1, data: (await decodePng(file)).data };
    expect(await decodeOnPage(model(file))).toEqual({ width: 3, height: 1, data: Uint8Array.from(texels) });
    expect(bitmaps).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("gives the rows bottom first, an even and an odd number of them", async () => {
    const row = (n: number) => [n, n + 1, n + 2, n + 3, n + 4, n + 5, n + 6, n + 7];
    expect(await bytesOf(model(await png(2, 2, 4, [...row(0), ...row(10)])))).toEqual([...row(10), ...row(0)]);
    expect(await bytesOf(model(await png(2, 3, 4, [...row(0), ...row(10), ...row(20)])))).toEqual([...row(20), ...row(10), ...row(0)]);
    // grey with alpha goes another way than RGBA
    expect(await bytesOf(model(await png(1, 2, 2, [40, 0, 90, 7])))).toEqual([90, 90, 90, 7, 40, 40, 40, 0]);
  });

  it("takes the high byte of 16 bits a channel", async () => {
    expect(await bytesOf(model(await png(1, 1, 4, [0xc8ff, 0x6400, 0x3280, 0x00ff], 16)))).toEqual([0xc8, 0x64, 0x32, 0]);
  });

  it("clears the texels of a tRNS colour alone, and keeps their colour", async () => {
    const rgb = withChunk(await png(2, 1, 3, [200, 100, 50, 200, 100, 51]), "tRNS", [0, 200, 0, 100, 0, 50]);
    expect(await bytesOf(model(rgb))).toEqual([200, 100, 50, 0, 200, 100, 51, 255]);
    // 16 bits are compared whole: a sample with the same high byte is not the colour
    const grey = withChunk(await png(2, 1, 1, [0x1234, 0x1235], 16), "tRNS", [0x12, 0x34]);
    expect(await bytesOf(model(grey))).toEqual([0x12, 0x12, 0x12, 0, 0x12, 0x12, 0x12, 255]);
  });

  it("leaves a PNG with no alpha, and any other opaque image, to the platform, saying nothing", async () => {
    platform = { width: 1, height: 2, data: [200, 100, 50, 255, 1, 2, 3, 255] };
    const flipped = [1, 2, 3, 255, 200, 100, 50, 255];
    expect(await bytesOf(model(await png(1, 2, 3, [200, 100, 50, 1, 2, 3])))).toEqual(flipped);
    expect(await bytesOf(model(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)))).toEqual(flipped);
    expect(await bytesOf({ image: {}, src: null, path: "models/decoded" } as TextureInfo)).toEqual(flipped);
    expect(bitmaps).toBe(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it("says once, by the texture's name, that another image's colour under its transparency was rounded", async () => {
    platform = { width: 1, height: 1, data: [200, 100, 50, 3] };
    const webp = model(new TextEncoder().encode("RIFF....WEBP"), "models/leaf.webp");
    await decodeOnPage(webp);
    await decodeOnPage(webp);
    const said = warn.mock.calls.map((c) => String(c[0]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("models/leaf.webp");
    expect(said[0]).toContain("a PNG keeps it");
  });

  it("falls back to the platform for a PNG its own codec refuses, and says why", async () => {
    platform = { width: 1, height: 1, data: [200, 100, 50, 0] };
    const interlaced = await png(1, 1, 4, [200, 100, 50, 0]);
    interlaced[28] = 1;
    expect(await bytesOf(model(interlaced, "models/adam7.png"))).toEqual([0, 0, 0, 0]);
    expect(String(warn.mock.calls[0]![0])).toMatch(/models\/adam7\.png.*interlaced/);
    // bytes after the end of the image's stream: a browser reads such a file
    const junk = new Uint8Array(deflateSync(Uint8Array.of(0, 1, 2, 3, 0)).length + 1);
    junk.set(deflateSync(Uint8Array.of(0, 1, 2, 3, 0)));
    const file = await png(1, 1, 4, [1, 2, 3, 0]);
    const head = file.subarray(0, 33), end = file.subarray(file.length - 12);
    const idat = withChunk(Uint8Array.from([...head, ...end]), "IDAT", [...junk]);
    platform = { width: 1, height: 1, data: [1, 2, 3, 255] };
    expect(await bytesOf(model(idat))).toEqual([1, 2, 3, 255]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
