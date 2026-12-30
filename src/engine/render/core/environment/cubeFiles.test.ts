// The cubes an Environment's map may be, read (task D13a): known texels, what counts as filtered already, and hostile
// files refused. That a real `.env` file reads as Babylon shows it is `src/engine/tests/environmentMaps.test.ts`'s.
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodePng } from "../../../core/png";
import { fromHalf, toHalf } from "../../probeVolume/halfFloat";
import { readDds, readEnv } from "./cubeFiles";

/** RGBD texels by face and level: red says the face, green the level, and the divisor is a half. */
const rgbd = (level: number, face: number): number[] => [40 * (face + 1), 50 * level + 5, 255, 128];
const linear = (v: number, d: number): number => (v / 255) ** 2.2 / (d / 255);

interface Env {
  width?: number;
  manifest?: Record<string, unknown>;
  specular?: Record<string, unknown>;
  image?: (level: number, face: number, side: number) => Promise<Uint8Array>;
  images?: (list: { position: number; length: number }[]) => unknown;
}
const solid = (side: number, texel: readonly number[]): Promise<Uint8Array> => encodePng({ width: side, height: side, channels: 4, depth: 8, data: Uint8Array.from({ length: side * side * 4 }, (_, i) => texel[i % 4]!) });

async function env({ width = 4, manifest = {}, specular = {}, image = (level, face, side) => solid(side, rgbd(level, face)), images = (list) => list }: Env = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], list: { position: number; length: number }[] = [];
  let position = 0;
  for (let level = 0; width >> level > 0; level++) {
    for (let face = 0; face < 6; face++) {
      const png = await image(level, face, width >> level);
      parts.push(png);
      list.push({ position, length: png.length });
      position += png.length;
    }
  }
  const text = JSON.stringify({ version: 2, width, imageType: "image/png", specular: { mipmaps: images(list), lodGenerationScale: 0.8, ...specular }, ...manifest });
  return Uint8Array.from([0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36, ...new TextEncoder().encode(text), 0, ...parts.flatMap((p) => [...p])]);
}

afterEach(() => vi.unstubAllGlobals());

describe("readEnv", () => {
  it("reads each face of each level, as light over its divisor", async () => {
    const image = await readEnv(await env());
    expect([image.width, image.height, image.levels.length]).toEqual([4, 4, 3]);
    for (let level = 0; level < 3; level++) {
      for (let face = 0; face < 6; face++) {
        const texels = [...image.levels[level]![face]!].map(fromHalf), [r, g, b, d] = rgbd(level, face);
        expect(texels).toHaveLength((4 >> level) ** 2 * 4);
        [linear(r!, d!), linear(g!, d!), linear(b!, d!), 1].forEach((v, c) => expect(texels[c]! / v).toBeCloseTo(1, 2));
      }
    }
  });

  it("reads a face's rows bottom first", async () => {
    const rows = await readEnv(await env({ width: 2, image: (level, _, side) => (level ? solid(1, [0, 0, 0, 255]) : encodePng({ width: side, height: side, channels: 4, depth: 8, data: Uint8Array.of(51, 0, 0, 255, 102, 0, 0, 255, 153, 0, 0, 255, 204, 0, 0, 255) })) }));
    const reds = [0, 4, 8, 12].map((i) => fromHalf(rows.levels[0]![0]![i]!));
    [153, 204, 51, 102].forEach((v, i) => expect(reds[i]! / linear(v, 255)).toBeCloseTo(1, 2));
  });

  it("gives the largest level alone when the file's levels stand for other roughnesses, for the core to filter", async () => {
    const image = await readEnv(await env({ specular: { lodGenerationScale: 0.5 } }));
    expect([image.width, image.levels.length, image.levels[0]!.length]).toEqual([4, 1, 6]);
    expect((await readEnv(await env({ specular: { lodGenerationScale: undefined }, manifest: { version: 1 } }))).levels).toHaveLength(3);
  });

  /**
   * The platform's decoder and its WebGL, for images whose bytes past the head are their one texel. A 2D canvas is not
   * given: it would round the colour under an alpha. What they do is the browser's (the laptop's check is theirs).
   */
  function platform(decoded: (side: number) => number = (side) => side, lost = false): { opened: number; closed: number; textures: number; bitmaps: number } {
    const seen = { opened: 0, closed: 0, textures: 0, bitmaps: 0 };
    vi.stubGlobal("createImageBitmap", async (blob: Blob, options: ImageBitmapOptions) => {
      expect([blob.type, options]).toEqual(["image/webp", { premultiplyAlpha: "none", colorSpaceConversion: "none" }]);
      const bytes = new Uint8Array(await blob.arrayBuffer()), side = decoded((bytes[21]! & 63) + 1);
      seen.bitmaps++;
      return { width: side, height: side, texel: bytes.subarray(25, 29), close: () => seen.bitmaps-- };
    });
    vi.stubGlobal("OffscreenCanvas", class {
      getContext(kind: string): unknown {
        if (kind !== "webgl2") return null;
        seen.opened++;
        let bound: { texel: Uint8Array } | null = null;
        return {
          NO_ERROR: 0, getError: () => (lost ? 0x9242 : 0), createFramebuffer: () => ({}), bindFramebuffer: () => {}, bindTexture: () => {}, framebufferTexture2D: () => {},
          createTexture: () => ++seen.textures,
          deleteTexture: () => seen.textures--,
          texImage2D: (...given: unknown[]) => (bound = given[5] as typeof bound),
          readPixels: (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) => out.forEach((_, i) => (out[i] = bound!.texel[i % 4]!)),
          getExtension: () => ({ loseContext: () => seen.closed++ }),
        };
      }
    });
    return seen;
  }
  /** A WebP of `side` texels by its head: lossless (29 bytes), or as an extended or a lossy file says it. */
  const webp = (side: number, texel: readonly number[], kind: "VP8L" | "VP8X" | "VP8 " = "VP8L"): Uint8Array => {
    const bytes = new Uint8Array(30), view = new DataView(bytes.buffer), size = side - 1;
    bytes.set([..."RIFF____WEBP"].map((c) => c.charCodeAt(0)));
    bytes.set([...kind].map((c) => c.charCodeAt(0)), 12);
    if (kind === "VP8L") view.setUint32(21, size | (size << 14), true);
    else if (kind === "VP8X") bytes.set([size & 255, size >> 8, 0, size & 255, size >> 8, 0], 24);
    else view.setUint32(26, side | (side << 16), true);
    if (kind === "VP8L") bytes.set(texel, 25);
    return bytes.subarray(0, kind === "VP8L" ? 29 : 30);
  };

  it("reads WebP images as the same ones in PNG, by the platform's decoder, and lets its context go", async () => {
    const seen = platform();
    expect(await readEnv(await env({ image: async (level, face, side) => webp(side, rgbd(level, face)) }))).toEqual(await readEnv(await env()));
    expect(seen).toEqual({ opened: 1, closed: 1, textures: 0, bitmaps: 0 });
  });

  it("refuses a WebP by the size its head says before it is decoded, one decoded to another, one its context was lost under, and one where there is no WebGL", async () => {
    const seen = platform();
    for (const kind of ["VP8L", "VP8X", "VP8 "] as const) await expect(readEnv(await env({ image: async () => webp(5000, [0, 0, 0, 0], kind) })), kind).rejects.toThrow("another size than its level");
    expect(seen.opened).toBe(0);
    const other = platform(() => 3);
    await expect(readEnv(await env({ image: async (level, face, side) => webp(side, rgbd(level, face)) }))).rejects.toThrow("another size than its level");
    expect(other.closed).toBe(1);
    platform(undefined, true);
    await expect(readEnv(await env({ image: async (level, face, side) => webp(side, rgbd(level, face)) }))).rejects.toThrow("could not be read back");
    vi.stubGlobal("OffscreenCanvas", class { getContext(): null { return null; } });
    await expect(readEnv(await env({ image: async (level, face, side) => webp(side, rgbd(level, face)) }))).rejects.toThrow("export it with image/png");
  });

  it("refuses images of another kind by name, and a file that isn't one", async () => {
    const riff = (kind: string): Uint8Array => Uint8Array.from([...`RIFF____${kind}____________________`].map((c) => c.charCodeAt(0)));
    for (const other of ["WAVEfmt ", "WEBPJUNK"]) await expect(readEnv(await env({ image: async () => riff(other) }))).rejects.toThrow("neither PNG nor WebP");
    await expect(readEnv(await env({ image: async () => webp(1, [0, 0, 0, 0], "VP8X").subarray(0, 28) }))).rejects.toThrow("neither PNG nor WebP");
    await expect(readEnv(new Uint8Array(64))).rejects.toThrow("isn't a Babylon environment file");
    await expect(readEnv(await env({ manifest: { version: 3 } }))).rejects.toThrow("version 3");
  });

  it("refuses a hostile file: huge or odd sizes, images outside it or of another size, and one that ends early", async () => {
    for (const width of [3, 0, -4, 2 ** 30, 1e300, "4", null]) await expect(readEnv(await env({ manifest: { width } })), String(width)).rejects.toThrow("power of two");
    await expect(readEnv(await env({ images: (l) => l.slice(1) }))).rejects.toThrow("six images a level");
    for (const bad of [{ position: -1, length: 9 }, { position: 0, length: 2 ** 40 }, { position: 2 ** 52, length: 9 }, { position: 0.5, length: 9 }, { position: 0 }, null, 7]) {
      await expect(readEnv(await env({ images: (l) => [bad, ...l.slice(1)] })), JSON.stringify(bad)).rejects.toThrow("cut short");
    }
    // a PNG that says a million texels a side is refused by its header, not decoded
    const huge = await solid(4, [1, 2, 3, 4]);
    new DataView(huge.buffer, huge.byteOffset).setUint32(16, 1_000_000);
    await expect(readEnv(await env({ image: async () => huge }))).rejects.toThrow("another size than its level");
    const whole = await env();
    for (let cut = 1; cut < whole.length; cut += 37) await expect(readEnv(whole.subarray(0, whole.length - cut)), `${cut} short`).rejects.toThrow();
    await expect(readEnv(Uint8Array.from([...whole.subarray(0, 8), 123, 0]))).rejects.toThrow("isn't JSON");
  });
});

interface Dds {
  side?: number;
  height?: number;
  levels?: number;
  code?: number;
  dxgi?: number;
  masks?: readonly number[];
  bits?: number;
  cube?: boolean;
  /** Bytes of texel `i` of a level of a face. */
  texel: (face: number, level: number, i: number) => Uint8Array;
}

function dds({ side = 4, height = side, levels = 3, code = 0, dxgi = 0, masks = [], bits = 0, cube = true, texel }: Dds): Uint8Array {
  const head = new Uint32Array(32);
  head.set([0x20534444, 124, levels > 1 ? 0x20000 : 0, height, side]);
  head[7] = levels;
  head[20] = code ? 0x4 : 0x40;
  head[21] = code;
  head[22] = bits;
  head.set(masks, 23);
  head[28] = cube ? 0xfe00 : 0;
  const parts: Uint8Array[] = [new Uint8Array(head.buffer)];
  if (dxgi) parts.push(new Uint8Array(new Uint32Array([dxgi, 3, 4, 1, 0]).buffer));
  for (let face = 0; face < 6; face++) for (let level = 0; level < levels; level++) for (let i = 0; i < Math.max(1, side >> level) ** 2; i++) parts.push(texel(face, level, i));
  return new Uint8Array(Buffer.concat(parts));
}
/** Light by face, level and texel, in halves exactly. */
const texelOf = (face: number, level: number, i: number): number[] => [face + 0.5, level * 16, i, 1];
const halves = (face: number, level: number, i: number): Uint8Array => new Uint8Array(new Uint16Array(texelOf(face, level, i).map(toHalf)).buffer);
const floats = (face: number, level: number, i: number): Uint8Array => new Uint8Array(new Float32Array(texelOf(face, level, i)).buffer);
const DX10 = 0x30315844;

describe("readDds", () => {
  it("reads halves and floats, each face with its levels in turn, under either header", () => {
    for (const file of [{ code: 113, texel: halves }, { code: 116, texel: floats }, { code: DX10, dxgi: 10, texel: halves }, { code: DX10, dxgi: 2, texel: floats }]) {
      const image = readDds(dds(file));
      expect([image.width, image.levels.length]).toEqual([4, 3]);
      for (let face = 0; face < 6; face++) {
        for (let level = 0; level < 3; level++) {
          const texels = [...image.levels[level]![face]!].map(fromHalf);
          expect(texels).toEqual(Array.from({ length: (4 >> level) ** 2 }, (_, i) => texelOf(face, level, i)).flat());
        }
      }
    }
  });

  it("reads 8 bits a channel by their masks, as linear light", () => {
    const texel = (): Uint8Array => Uint8Array.of(51, 102, 255);
    const bgr = readDds(dds({ bits: 24, masks: [0xff0000, 0xff00, 0xff], levels: 1, texel }));
    expect([...bgr.levels[0]![0]!.subarray(0, 4)].map(fromHalf)).toEqual([255, 102, 51, 255].map((v) => fromHalf(toHalf(v / 255))));
    const x = readDds(dds({ code: DX10, dxgi: 88, levels: 1, texel: () => Uint8Array.of(51, 102, 255, 0) }));
    expect(x.levels[0]![0]).toEqual(bgr.levels[0]![0]);
  });

  it("reads DXT1, DXT3 and DXT5 blocks, whose colours are two of 5, 6 and 5 bits and those between, as linear light", () => {
    // each block's rows say index 0, 1, 2, 3; a face of 8, then of 4, 2 and 1, whose blocks are whole ones
    const block = (a: number, b: number): Uint8Array => Uint8Array.of(a & 255, a >> 8, b & 255, b >> 8, 0x00, 0x55, 0xaa, 0xff);
    const red = 31 << 11, green = 63 << 5, blue = 31, alpha = new Uint8Array(8).fill(0x77);
    const at = (bytes: Uint8Array, level: number, face: number, texel: number): number[] => [...readDds(bytes).levels[level]![face]!.subarray(texel * 4, texel * 4 + 3)].map(fromHalf);
    const near = (got: number[], want: number[]): void => want.forEach((v, c) => expect(got[c], `${got}`).toBeCloseTo(v, 3));
    const blocksOf = [4, 1, 1, 1], count = (level: number, i: number): boolean => i < blocksOf[level]!;
    const name = (s: string): number => [...s].reduce((n, c, i) => n + c.charCodeAt(0) * 2 ** (i * 8), 0);
    for (const [kind, four] of [["DXT1", true], ["DXT1", false], ["DXT3", false], ["DXT5", false]] as const) {
      // the second block across is blue and green; `four`: the first colour is the higher number
      const texel = (face: number, level: number, i: number): Uint8Array => {
        if (!count(level, i)) return new Uint8Array(0);
        const pair = i === 1 ? ([green, blue] as const) : ([red, face === 5 ? green : 0] as const), colour = four ? block(...pair) : block(pair[1], pair[0]);
        return kind === "DXT1" ? colour : Uint8Array.from([...alpha, ...colour]);
      };
      const file = dds({ side: 8, levels: 4, code: name(kind), texel }), [first, second] = four ? [1, 0] : [0, 1];
      near(at(file, 0, 0, 0), [first, 0, 0]);
      near(at(file, 0, 0, 8), [second, 0, 0]);
      near(at(file, 0, 0, 4 + 8), four ? [0, 0, 1] : [0, 1, 0]);
      near(at(file, 0, 5, 0), four ? [1, 0, 0] : [0, 1, 0]);
      // between: thirds, and in a DXT1 whose first colour is not the higher the middle and black
      const middle = kind === "DXT1" && !four;
      near(at(file, 0, 0, 16), [middle ? 0.5 : four ? 2 / 3 : 1 / 3, 0, 0]);
      near(at(file, 0, 0, 24), [middle ? 0 : four ? 1 / 3 : 2 / 3, 0, 0]);
      near(at(file, 2, 0, 2), [second, 0, 0]);
      near(at(file, 3, 5, 0), four ? [1, 0, 0] : [0, 1, 0]);
      expect(() => readDds(file.subarray(0, file.length - 1))).toThrow("cut short");
    }
  });

  it("averages a cube without levels to 1,024 a side, for the core to filter", () => {
    const row = new Uint8Array(new Uint16Array([1, 2, 3, 1].map(toHalf)).buffer);
    const side = 1100, head = dds({ side: 4, levels: 1, code: 113, texel: () => row }).subarray(0, 128);
    const file = new Uint8Array(128 + side * side * 6 * 8);
    file.set(head);
    new DataView(file.buffer).setUint32(12, side, true);
    new DataView(file.buffer).setUint32(16, side, true);
    for (let i = 128; i < file.length; i += 8) file.set(row, i);
    const image = readDds(file);
    expect([image.width, image.height, image.levels.length]).toEqual([1024, 1024, 1]);
    const last = image.levels[0]![5]!;
    expect([...last.subarray(last.length - 4)].map(fromHalf)).toEqual([1, 2, 3, 1]);
  });

  it("refuses what it doesn't read, by name, and a hostile file", () => {
    const code = (s: string): number => s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24);
    for (const name of ["DXT2", "DXT4", "ATI2"]) expect(() => readDds(dds({ code: code(name) >>> 0, texel: halves }))).toThrow(name);
    expect(() => readDds(dds({ code: DX10, dxgi: 95, texel: halves }))).toThrow("DXGI format 95");
    expect(() => readDds(dds({ bits: 16, masks: [0xf800, 0x7e0, 0x1f], texel: halves }))).toThrow("neither floats nor 8-bit");
    expect(() => readDds(dds({ code: 113, cube: false, texel: halves }))).toThrow("isn't a cube");
    expect(() => readDds(new Uint8Array(200))).toThrow("isn't a DDS file");
    const whole = dds({ code: 113, texel: halves });
    expect(() => readDds(whole.subarray(0, whole.length - 1))).toThrow("cut short");
    expect(() => readDds(whole.subarray(0, 60))).toThrow("isn't a DDS file");
    const edited = (at: number, v: number): Uint8Array => {
      const copy = whole.slice();
      new DataView(copy.buffer).setUint32(at, v, true);
      return copy;
    };
    expect(() => readDds(edited(28, 0xffffffff))).toThrow("more levels");
    expect(() => readDds(edited(4, 0xfffffff0))).toThrow("header");
    expect(() => readDds(edited(16, 0x80000000))).toThrow("only square ones");
    expect(() => readDds(dds({ side: 0, levels: 1, code: 113, texel: halves }))).toThrow("only square ones");
    const large = edited(16, 2048);
    new DataView(large.buffer).setUint32(12, 2048, true);
    expect(() => readDds(large)).toThrow("cut short");
  });
});
