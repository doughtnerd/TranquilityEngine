// The core frame's readers of an Environment's map (task D13a of milestone CM4) against Babylon's own, and the
// conventions both sides of them hold: which way a panorama faces, which way a cube's faces do, which way the studio
// room is lit from, which way a turn goes, and what a `.env` file's harmonics say of its own faces. The core's half of
// each is `render-core`'s (`src/passes/environment/mod.rs` says them; `tests/gpu_radiance.rs` and
// `tests/environment.rs` hold it to them): the formulas here are those, written again.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CubeMapToSphericalPolynomialTools } from "@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial.js";
import { PanoramaToCubeMapTools } from "@babylonjs/core/Misc/HighDynamicRange/panoramaToCubemap.js";
import { RGBE_ReadHeader, RGBE_ReadPixels } from "@babylonjs/core/Misc/HighDynamicRange/hdr.js";
import { Tools } from "@babylonjs/core/Misc/tools.js";
import { ReadExrDataAsync } from "@babylonjs/core/Materials/Textures/Loaders/exrTextureLoader.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { srgbToLinear } from "../core/colorSpace";
import { studioHdrUrl } from "../render/babylon/studioEnvironment";
import { environmentKind } from "../render/babylon/environmentRig";
import { environmentMapKind, readEnvironmentMap } from "../render/core/environment/environmentImage";
import type { LightImage } from "../render/core/environment/lightImage";
import { readEnv } from "../render/core/environment/cubeFiles";
import { readOpenExr } from "../render/core/environment/openExr";
import { readRadianceHdr } from "../render/core/environment/radianceHdr";
import { fromHalf, toHalf } from "../render/probeVolume/halfFloat";
import { studioRadiance } from "../render/studioRoom";
import { Assets } from "../scene/Assets";

type Vec = [number, number, number];
const file = (path: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url))));
const FIXTURES = "tools/render-core-frame/fixtures";

/** The core's directions: of a texel of a cube's face (s to the right and t down, -1 to 1), and of a panorama's place. */
const face = (f: number, s: number, t: number): Vec => ([[1, -t, -s], [-1, -t, s], [s, 1, t], [s, -1, -t], [s, -t, 1], [-s, -t, -1]] as Vec[])[f]!;
const unit = (v: readonly number[]): Vec => v.map((c) => c / Math.hypot(...v)) as Vec;
const place = ([x, y, z]: Vec): [number, number] => [0.5 + Math.atan2(x, z) / (2 * Math.PI), Math.acos(y) / Math.PI];
/** Babylon's faces in the core's order (`HDRCubeTexture`'s `_FacesMapping`). */
const BABYLON = ["right", "left", "up", "down", "front", "back"] as const;

const texelsOf = (image: LightImage): number[] => [...image.levels[0]![0]!].filter((_, i) => i % 4 !== 3).map(fromHalf);

/** The red of a panorama at a place, blended between its four texels. */
function blended(image: { width: number; height: number; red: (x: number, y: number) => number }, [u, v]: [number, number]): number {
  const { width, height, red } = image, x = u * width - 0.5, y = Math.min(height - 1, Math.max(0, v * height - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, across = (i: number): number => (i + width) % width, down = Math.min(height - 1, y0 + 1);
  const at = (r: number): number => red(across(x0), r) * (1 - fx) + red(across(x0 + 1), r) * fx;
  return at(y0) * (1 - fy) + at(down) * fy;
}

afterEach(() => {
  Assets.clearSources();
  vi.unstubAllGlobals();
});

describe("the readers of an Environment's map", () => {
  it("read environment3d's .hdr and .exr as Babylon does, texel for texel, and alike", async () => {
    const hdr = file(`${FIXTURES}/environment3d/env/room.hdr`), exr = file(`${FIXTURES}/environmentexr3d/env/room.exr`);
    const info = RGBE_ReadHeader(hdr), theirs = RGBE_ReadPixels(hdr, info), ours = readRadianceHdr(hdr);
    expect([ours.width, ours.height]).toEqual([info.width, info.height]);
    expect(texelsOf(ours)).toEqual([...theirs]);
    expect((await readOpenExr(exr)).levels[0]![0]).toEqual(ours.levels[0]![0]);
    const { data } = await ReadExrDataAsync(exr.buffer.slice(exr.byteOffset, exr.byteOffset + exr.length) as ArrayBuffer);
    // (Babylon keeps an .exr's rows bottom first)
    const { width, height } = info, turned = Array.from({ length: height }, (_, y) => [...data!.subarray((height - 1 - y) * width * 4, (height - y) * width * 4)]).flat();
    expect(texelsOf(ours)).toEqual(turned.filter((_, i) => i % 4 !== 3));
  });

  // The files of fixtures/exr were written by OpenEXR's own library (3.5.5, from Python): smooth light with noise and a
  // lamp of 900, in blocks that end in a part of one. The PIZ float one has more than 2^14 words, whose wavelet is
  // another; the mixed ones have A, B and R in halves, G in floats and whole numbers "id".
  it("read OpenEXR's own PIZ and PXR24 files as Babylon does, texel for texel, in halves and floats", async () => {
    // Babylon's PXR24 has its inflate from a script it loads
    vi.spyOn(Tools, "LoadScriptAsync").mockResolvedValue(undefined);
    vi.stubGlobal("fflate", { unzlibSync: (packed: Uint8Array) => new Uint8Array(inflateSync(packed)) });
    for (const name of ["piz-half", "piz-float", "pxr24-half", "pxr24-float"]) {
      const bytes = file(`src/engine/tests/fixtures/exr/${name}.exr`), ours = await readOpenExr(bytes);
      const { data, width, height } = await ReadExrDataAsync(bytes.slice().buffer);
      expect([ours.width, ours.height], name).toEqual([width, height]);
      const theirs = Array.from({ length: height }, (_, y) => [...data!.subarray((height - 1 - y) * width * 4, (height - y) * width * 4)]).flat();
      expect(Math.max(...theirs), name).toBeGreaterThan(2000); // (the lamp: a reader that gave up gives nothing)
      expect([...ours.levels[0]![0]!], name).toEqual(theirs.map(toHalf));
    }
  });

  it("read PIZ and PXR24 of mixed channels, which Babylon reads wrong, as the same image in ZIP", async () => {
    const read = async (name: string): Promise<number[]> => texelsOf(await readOpenExr(file(`src/engine/tests/fixtures/exr/${name}.exr`)));
    const zip = await read("zip-mixed"), pxr24 = await read("pxr24-mixed");
    expect(Math.max(...zip)).toBeGreaterThan(2000);
    expect(await read("piz-mixed")).toEqual(zip);
    // (a float loses its lowest byte in PXR24: at most a half's last place, once it is one)
    pxr24.forEach((v, i) => (i % 3 === 1 ? expect(Math.abs(v - zip[i]!)).toBeLessThanOrEqual(zip[i]! * 2 ** -10) : expect(v).toBe(zip[i])));
  });

  it("refuse a PIZ or PXR24 file cut short anywhere, and one with other bytes in it reads or is refused with a reason", async () => {
    let seed = 1;
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    for (const name of ["piz-half", "piz-float", "pxr24-half", "piz-mixed", "pxr24-mixed"]) {
      const whole = file(`src/engine/tests/fixtures/exr/${name}.exr`), { width, height } = await readOpenExr(whole);
      for (let i = 0; i < 40; i++) await expect(readOpenExr(whole.subarray(0, i ? next(whole.length) : whole.length - 1)), name).rejects.toThrow();
      let refused = 0;
      for (let i = 0; i < 250; i++) {
        const bytes = whole.slice(), at = 350 + next(whole.length - 350);
        // (the heads of the blocks and of their codes are few bytes of many: half of the changes are near them)
        bytes[i & 1 ? at : 350 + next(400)] = next(256);
        try {
          const read = await readOpenExr(bytes);
          expect([read.width, read.height]).toEqual([width, height]);
        } catch (err) {
          refused++;
          expect((err as Error).message, name).toMatch(/^(the file is cut short|a block|its blocks|its |it )|inflat|decompress|incorrect|invalid/i);
          expect(err, name).not.toBeInstanceOf(RangeError);
        }
      }
      expect(refused, name).toBeGreaterThan(0);
    }
  });

  it("take the kinds of file today's engine takes", () => {
    for (const name of ["a.hdr", "a.EXR", "a.png", "a.jpg", "a.jpeg", "a.env", "a.dds", "a.cubemap.json", "a.sky.json", "a.hdr?v=1", "a.webp", "a.ktx2", "hdr", ""]) {
      const kind = environmentMapKind(name), theirs = environmentKind(name);
      expect(kind === "env" || kind === "dds" ? "cube" : kind, name).toBe(theirs);
    }
  });

  it("read a PNG or JPEG panorama by the sRGB curve, its rows top first, and six images as faces in the core's order", async () => {
    const image = (width: number, height: number, first: number) => ({ width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 0 : first + Math.floor(i / 4) * 10)) });
    Assets.addSource(Assets.fromObject({ "c.cubemap.json": { format: "myco.cubemap@1", px: "px.png", nx: "nx.png", py: "py.png", ny: "ny.png", pz: "pz.png", nz: "nz.png" }, "odd.cubemap.json": { px: "px.png", nx: "nx.png", py: "py.png", ny: "ny.png", pz: "pz.png", nz: "wide.png" } }));
    const near = (got: readonly number[], bytes: readonly number[]): void => got.forEach((v, i) => expect(v).toBeCloseTo(srgbToLinear(bytes[i]! / 255), 3));
    // the decoder gives rows bottom first: the file's top row is the last two
    const pano = await readEnvironmentMap("sky.png", async () => image(2, 2, 100));
    near(texelsOf(pano), [120, 120, 120, 130, 130, 130, 100, 100, 100, 110, 110, 110]);
    const order = ["px.png", "nx.png", "py.png", "ny.png", "pz.png", "nz.png"];
    const decode = async (path: string) => image(path === "wide.png" ? 3 : 2, 2, order.indexOf(path) * 40);
    const cube = await readEnvironmentMap("c.cubemap.json", decode);
    expect([cube.width, cube.height, cube.levels.length, cube.levels[0]!.length]).toEqual([2, 2, 1, 6]);
    cube.levels[0]!.forEach((texels, f) => near([...texels].filter((_, i) => i % 4 === 0).map(fromHalf), [f * 40 + 20, f * 40 + 30, f * 40, f * 40 + 10]));
    await expect(readEnvironmentMap("odd.cubemap.json", decode)).rejects.toThrow("wide.png is 3 × 2");
  });
});

describe("the conventions of an Environment's map", () => {
  it("a panorama's middle is +Z, a quarter of its width right of it +X, its top +Y: Babylon's cube of one bright place", () => {
    const width = 128, height = 64, side = 32;
    for (const [x, y, way] of [[64, 32, [0, 0, 1]], [96, 32, [1, 0, 0]], [32, 32, [-1, 0, 0]], [0, 32, [0, 0, -1]], [64, 2, [0, 1, 0]], [64, 61, [0, -1, 0]], [80, 16, null]] as const) {
      const light = new Float32Array(width * height * 3), pole = y < 4 || y > height - 4;
      for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        const dx = Math.min(Math.abs(i - x), width - Math.abs(i - x));
        if (Math.abs(j - y) <= 3 && (pole || dx <= 3)) light.fill(1, (j * width + i) * 3, (j * width + i + 1) * 3);
      }
      const cube = PanoramaToCubeMapTools.ConvertPanoramaToCubemap(light, width, height, side);
      const to: Vec = [0, 0, 0];
      for (let f = 0; f < 6; f++) for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
        const d = unit(face(f, ((i + 0.5) / side) * 2 - 1, ((j + 0.5) / side) * 2 - 1)), v = (cube[BABYLON[f]!] as Float32Array)[(j * side + i) * 3]!;
        for (let c = 0; c < 3; c++) to[c]! += d[c]! * v;
      }
      const seen = unit(to), at = place(seen);
      if (way) way.forEach((c, i) => expect(Math.abs(seen[i]! - c), `${x}, ${y}: ${seen}`).toBeLessThan(0.12));
      // where the core looks in that direction is the place that is bright
      else expect([Math.abs(at[0] - x / width) < 0.02, Math.abs(at[1] - y / height) < 0.03], `${at}`).toEqual([true, true]);
    }
  });

  it("each texel of each face looks where Babylon's does", () => {
    const hdr = file(`${FIXTURES}/environment3d/env/room.hdr`), info = RGBE_ReadHeader(hdr), light = RGBE_ReadPixels(hdr, info), side = 16;
    const cube = PanoramaToCubeMapTools.ConvertPanoramaToCubemap(light, info.width, info.height, side);
    let off = 0, sum = 0;
    for (let f = 0; f < 6; f++) for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
      // Babylon looks from a texel's corner, not its middle, and takes one texel, up and to the right of the nearest
      const [u, v] = place(unit(face(f, (i / side) * 2 - 1, (j / side) * 2 - 1)));
      const x = Math.min(info.width - 1, Math.round(u * info.width)), y = Math.max(0, Math.round(v * info.height) - 1);
      const theirs = (cube[BABYLON[f]!] as Float32Array)[(j * side + i) * 3]!;
      off += Math.abs(light[(y * info.width + x) * 3]! - theirs);
      sum += theirs;
    }
    expect(off / sum).toBeLessThan(0.02);
  });

  it("the studio room is lit from the left of what studioRoom.ts says, as Babylon shows it", async () => {
    let made: Blob | null = null;
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => ((made = blob as Blob), "blob:studio"));
    studioHdrUrl();
    const image = readRadianceHdr(new Uint8Array(await made!.arrayBuffer())), texels = image.levels[0]![0]!;
    const red = (x: number, y: number): number => fromHalf(texels[(y * image.width + x) * 4]!);
    let mirrored = 0, straight = 0, sum = 0;
    for (let f = 0; f < 6; f++) for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
      const d = unit(face(f, ((i + 0.5) / 16) * 2 - 1, ((j + 0.5) / 16) * 2 - 1)), v = blended({ ...image, red }, place(d));
      mirrored += Math.abs(v - studioRadiance(-d[0], d[1], d[2])[0]);
      straight += Math.abs(v - studioRadiance(...d)[0]);
      sum += v;
    }
    expect(mirrored / sum).toBeLessThan(0.01);
    expect(straight / sum).toBeGreaterThan(0.3);
  });

  it("a turn of 90 degrees shows at world +X what the map has at +Z, as Babylon turns its cube", () => {
    for (const degrees of [90, 70, -35]) {
      const angle = (degrees * Math.PI) / 180, cos = Math.cos(angle), sin = Math.sin(angle);
      // `environmentRig.ts` hands the cube minus the angle; the shader multiplies the direction by the cube's matrix
      const matrix = Matrix.RotationY(-angle);
      for (const [x, y, z] of [[1, 0, 0], [0.3, -0.5, 0.8]] as Vec[]) {
        const theirs = Vector3.TransformNormal(new Vector3(x, y, z), matrix), ours = [x * cos - z * sin, y, x * sin + z * cos];
        [theirs.x, theirs.y, theirs.z].forEach((c, i) => expect(c).toBeCloseTo(ours[i]!, 6));
      }
      // world +X (1, 0, 0) looks at (cos, 0, sin): the panorama's middle
      if (degrees === 90) expect(place([cos, 0, sin])[0]).toBeCloseTo(0.5, 9);
    }
  });

  it("a .env file's own harmonics are the light of the faces read from it: the faces' order, which way up they are, and their light", async () => {
    const bytes = file("samples/techdemo/scenes/main.probes/tavern.env");
    const { irradiance: theirs } = JSON.parse(new TextDecoder().decode(bytes.subarray(8, bytes.indexOf(0, 8)))) as { irradiance: Record<string, Vec> };
    const { width, levels } = await readEnv(bytes);
    expect([width, levels.length]).toEqual([512, 10]);
    // projected by Babylon's own code, whose faces are laid out as WebGPU's
    const [right, left, up, down, front, back] = levels[1]!.map((texels) => Float32Array.from(texels, fromHalf));
    const ours = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({ right: right!, left: left!, up: up!, down: down!, front: front!, back: back!, size: width / 2, format: 5, type: 1, gammaSpace: false })!;
    // of a light of 22: a face the wrong way up or in another's place is out by 0.2 or more in several of them
    for (const k of ["x", "y", "z", "xx", "yy", "zz", "yz", "zx", "xy"] as const) ours[k].asArray().forEach((v, c) => expect(Math.abs(v - theirs[k]![c]!), `${k}, ${c}`).toBeLessThan(0.015));
  });
});
