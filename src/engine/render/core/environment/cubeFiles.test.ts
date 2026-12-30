// The cubes an Environment's map may be, read (task D13a): known texels, what counts as filtered already, and hostile
// files refused. That a real `.env` file reads as Babylon shows it is `src/engine/tests/environmentMaps.test.ts`'s.
import { describe, expect, it } from "vitest";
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

  it("refuses WebP images by name, and a file that isn't one", async () => {
    const webp = Uint8Array.from([..."RIFF____WEBPVP8L____________________"].map((c) => c.charCodeAt(0)));
    await expect(readEnv(await env({ image: async () => webp }))).rejects.toThrow("only PNG");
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
    expect(() => readDds(dds({ code: code("DXT5") >>> 0, texel: halves }))).toThrow("DXT5");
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
