// ADR 0785 §2.2: a render texture's cookie, copied into its atlas slot on the GPU. The copy's KSL runs here as JavaScript
// over a render texture held as an image, and must write what the CPU upload (`cookieLevels`) writes for that image.
import { describe, expect, it } from "vitest";
import { linearToSrgb } from "../../core/colorSpace";
import { cookieMipCount } from "./cookieAtlas";
import { COOKIE_COPY, COOKIE_COPY_FLOATS, cookieCopySize, writeCookieCopy, type CookieCopySource } from "./cookieCopy";
import { cookieLevels, type CookieImage, type CookieProjection } from "./cookieTexels";
import type { CookieRect } from "./cookies";

/** A smooth image, `colour(u, v)` with `v` down the rows (0–1 each), RGBA8 sRGB. */
function image(width: number, height: number, colour: (u: number, v: number) => [number, number, number, number]): CookieImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = colour((x + 0.5) / width, (y + 0.5) / height);
      for (let k = 0; k < 4; k++) data[(y * width + x) * 4 + k] = Math.round(Math.min(1, Math.max(0, c[k]!)) * 255);
    }
  }
  return { width, height, data };
}

/** A texture unit over `img` (rows first in memory top-down, as `topRowFirst`): bilinear, clamped, or repeating across. */
function sampler(img: CookieImage, wrapX: boolean) {
  const at = (x: number, y: number, k: number): number => {
    const xi = wrapX ? ((x % img.width) + img.width) % img.width : Math.min(img.width - 1, Math.max(0, x));
    const yi = Math.min(img.height - 1, Math.max(0, y));
    return img.data[(yi * img.width + xi) * 4 + k]! / 255;
  };
  return (uv: number[]): number[] => {
    const fx = uv[0]! * img.width - 0.5, fy = uv[1]! * img.height - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const out = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      out[k] = (at(x0, y0, k) * (1 - tx) + at(x0 + 1, y0, k) * tx) * (1 - ty) + (at(x0, y0 + 1, k) * (1 - tx) + at(x0 + 1, y0 + 1, k) * tx) * ty;
    }
    return out;
  };
}

const vec4 = (p: Float32Array, i: number): number[] => [p[i * 4]!, p[i * 4 + 1]!, p[i * 4 + 2]!, p[i * 4 + 3]!];

/** Every level the GPU copy draws, as `cookieLevels` gives them: atlas texels at the level, RGBA8 sRGB. */
function gpuLevels(img: CookieImage, projection: CookieProjection, rect: CookieRect) {
  const copy = COOKIE_COPY.js({ textures: { cookieSource: sampler(img, false), cookieWrap: sampler(img, true) } }).fn("mycoCookieCopy");
  const source: CookieCopySource = { width: img.width, height: img.height, srgb: true, topRowFirst: true };
  const params = new Float32Array(COOKIE_COPY_FLOATS);
  const area = [0, 0, 0, 0];
  const levels = [];
  for (let level = 0; level < rect.mips; level++) {
    if (!writeCookieCopy(rect, level, projection, source, params, 0, area)) break;
    const [x, y, width, height] = area as [number, number, number, number];
    const data = new Uint8Array(width * height * 4);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const rgb = copy([x + i + 0.5, y + j + 0.5], vec4(params, 0), vec4(params, 1), vec4(params, 2), vec4(params, 3), vec4(params, 4), vec4(params, 5), vec4(params, 6)) as number[];
        for (let k = 0; k < 3; k++) data[(j * width + i) * 4 + k] = Math.round(linearToSrgb(rgb[k]!) * 255);
        data[(j * width + i) * 4 + 3] = 255;
      }
    }
    levels.push({ level, x, y, width, height, data });
  }
  return levels;
}

/** The largest and the mean byte difference between two levels' texels. */
function difference(a: Uint8Array, b: Uint8Array): { most: number; mean: number } {
  let most = 0, sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    most = Math.max(most, d);
    sum += d;
  }
  return { most, mean: sum / a.length };
}

const rectFor = (projection: CookieProjection, img: CookieImage, x: number, y: number, side?: number): CookieRect => {
  const size = [0, 0];
  cookieCopySize(projection, img.width, img.height, size);
  const width = side ?? size[0]!, height = side ?? size[1]!;
  return { x, y, width, height, mips: cookieMipCount(width, height) };
};

const smooth = (u: number, v: number): [number, number, number, number] => [0.2 + 0.6 * u, 0.8 - 0.5 * v, 0.3 + 0.4 * u * v, 1];
/** Periodic across, so a tiled or panorama cookie has no seam. */
const periodic = (u: number, v: number): [number, number, number, number] => [0.5 + 0.3 * Math.sin(2 * Math.PI * u), 0.5 + 0.3 * Math.cos(2 * Math.PI * u), 0.3 + 0.5 * v, 1];

describe("render-texture cookies: the GPU copy into the atlas (ADR 0785 §2.2)", () => {
  it("draws each level over the same texels the upload writes, wholly inside the slot, and nowhere else", () => {
    const img = image(64, 64, smooth);
    for (const rect of [rectFor("spot", img, 4, 4), rectFor("spot", img, 76, 140, 32), { x: 13, y: 7, width: 16, height: 64, mips: cookieMipCount(16, 64) }]) {
      const cpu = cookieLevels(img, "spot", rect);
      const gpu = gpuLevels(img, "spot", rect);
      expect(gpu.map((l) => [l.level, l.x, l.y, l.width, l.height])).toEqual(cpu.map((l) => [l.level, l.x, l.y, l.width, l.height]));
    }
  });

  it("a spot's levels, its border clamped, match the upload's for the same image (same size, and shrunk to half)", () => {
    const img = image(64, 64, smooth);
    for (const rect of [rectFor("spot", img, 4, 4), rectFor("spot", img, 76, 140, 32)]) {
      const cpu = cookieLevels(img, "spot", rect), gpu = gpuLevels(img, "spot", rect);
      for (let l = 0; l < cpu.length; l++) {
        const d = difference(gpu[l]!.data, cpu[l]!.data);
        expect(d.most, `level ${l}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it("a directional cookie's border wraps (it tiles), as the upload's does", () => {
    const img = image(32, 32, (u, v) => periodic(u, v * 0.999));
    const rect = rectFor("directional", img, 4, 4);
    const cpu = cookieLevels(img, "directional", rect), gpu = gpuLevels(img, "directional", rect);
    // Level 0's left border repeats the rectangle's right edge.
    const l0 = gpu[0]!, w = l0.width;
    const texel = (i: number, j: number) => Array.from(l0.data.subarray((j * w + i) * 4, (j * w + i) * 4 + 3));
    expect(texel(0, 10)).toEqual(texel(32, 10)); // border column 0 is rectangle column 28 (32 + 4 − 4 … wrapped)
    for (let l = 0; l < cpu.length; l++) expect(difference(gpu[l]!.data, cpu[l]!.data).most, `level ${l}`).toBeLessThanOrEqual(3);
  });

  it("a point light's panorama is drawn octahedral, folded at the border, as the upload draws it", () => {
    const img = image(64, 32, periodic);
    const rect = rectFor("point", img, 4, 4);
    expect([rect.width, rect.height]).toEqual([32, 32]);
    const cpu = cookieLevels(img, "point", rect), gpu = gpuLevels(img, "point", rect);
    for (let l = 0; l < cpu.length; l++) {
      const d = difference(gpu[l]!.data, cpu[l]!.data);
      // Level 0 takes the upload's 2 × 2 samples a texel; a coarser level fewer than the upload's means of means, where the
      // panorama pinches (the poles) they part a little.
      expect(d.most, `level ${l}`).toBeLessThanOrEqual(l === 0 ? 3 : 8);
      expect(d.mean, `level ${l}`).toBeLessThan(1);
    }
  });

  it("a point light's cube laid out as a cross (4 : 3) is read face by face, as the upload reads it", () => {
    // Each face its own colour: a wrong face shows as a large difference.
    const faces = [[1, 0.2, 0.2], [0.2, 1, 0.2], [0.2, 0.2, 1], [1, 1, 0.2], [0.2, 1, 1], [1, 0.2, 1]];
    const cross: [number, number][] = [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [3, 1]];
    const img = image(64, 48, (u, v) => {
      const c = Math.floor(u * 4), r = Math.floor(v * 3);
      const f = cross.findIndex(([fc, fr]) => fc === c && fr === r);
      const rgb = f >= 0 ? faces[f]! : [0, 0, 0];
      return [rgb[0]!, rgb[1]!, rgb[2]!, 1];
    });
    const rect = rectFor("point", img, 4, 4);
    expect([rect.width, rect.height]).toEqual([32, 32]);
    const cpu = cookieLevels(img, "point", rect), gpu = gpuLevels(img, "point", rect);
    const d = difference(gpu[0]!.data, cpu[0]!.data);
    expect(d.mean).toBeLessThan(4); // texels on a face's edge blend differently; every other texel matches
  });

  it("multiplies by alpha and decodes sRGB before averaging (an LDR render texture), clamping an HDR one to the atlas's range", () => {
    const img = image(16, 16, () => [1, 0.5, 0.25, 0.5]);
    const rect = rectFor("spot", img, 4, 4);
    const cpu = cookieLevels(img, "spot", rect), gpu = gpuLevels(img, "spot", rect);
    expect(difference(gpu[0]!.data, cpu[0]!.data).most).toBeLessThanOrEqual(1);
    // HDR: linear values above 1 are clamped to 1 (the atlas is 8 bits a channel).
    const copy = COOKIE_COPY.js({ textures: { cookieSource: () => [4, 2, 0.5, 1], cookieWrap: () => [4, 2, 0.5, 1] } }).fn("mycoCookieCopy");
    const params = new Float32Array(COOKIE_COPY_FLOATS);
    writeCookieCopy(rect, 0, "spot", { width: 16, height: 16, srgb: false, topRowFirst: true }, params, 0, [0, 0, 0, 0]);
    const rgb = copy([8.5, 8.5], vec4(params, 0), vec4(params, 1), vec4(params, 2), vec4(params, 3), vec4(params, 4), vec4(params, 5), vec4(params, 6)) as number[];
    expect(rgb).toEqual([1, 1, 0.5]);
  });

  it("reads rows bottom first when the render texture's first row is its bottom", () => {
    const img = image(16, 16, smooth);
    const flipped: CookieImage = { width: 16, height: 16, data: new Uint8Array(img.data.length) };
    for (let y = 0; y < 16; y++) (flipped.data as Uint8Array).set(img.data.subarray(y * 64, y * 64 + 64), (15 - y) * 64);
    const rect = rectFor("spot", img, 4, 4);
    const copy = COOKIE_COPY.js({ textures: { cookieSource: sampler(flipped, false), cookieWrap: sampler(flipped, true) } }).fn("mycoCookieCopy");
    const params = new Float32Array(COOKIE_COPY_FLOATS);
    writeCookieCopy(rect, 0, "spot", { width: 16, height: 16, srgb: true, topRowFirst: false }, params, 0, [0, 0, 0, 0]);
    const cpu = cookieLevels(img, "spot", rect)[0]!;
    const rgb = copy([10.5, 12.5], vec4(params, 0), vec4(params, 1), vec4(params, 2), vec4(params, 3), vec4(params, 4), vec4(params, 5), vec4(params, 6)) as number[];
    const o = ((12 - cpu.y) * cpu.width + (10 - cpu.x)) * 4;
    expect(Math.abs(Math.round(linearToSrgb(rgb[0]!) * 255) - cpu.data[o]!)).toBeLessThanOrEqual(1);
    expect(Math.abs(Math.round(linearToSrgb(rgb[1]!) * 255) - cpu.data[o + 1]!)).toBeLessThanOrEqual(1);
  });

  it("is valid WGSL and GLSL text (the KSL translates, its textures declared or left to the caller)", () => {
    const wgsl = COOKIE_COPY.text("wgsl", { declarations: "omit" });
    expect(wgsl).toMatch(/fn mycoCookieCopy\(frag: vec2f/);
    expect(wgsl).toMatch(/textureSampleLevel\(cookieWrap, cookieWrapSampler/);
    expect(wgsl).not.toMatch(/var cookieSource/);
    const glsl = COOKIE_COPY.text("glsl");
    expect(glsl).toMatch(/vec3 mycoCookieCopy\(vec2 frag/);
    expect(glsl).toMatch(/uniform sampler2D cookieSource;/);
    expect(glsl).toMatch(/atan\(d\.x, d\.z\)/);
  });
});
