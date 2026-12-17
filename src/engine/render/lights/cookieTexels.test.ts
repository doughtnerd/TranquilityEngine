// ADR 0785 §2.2: a cookie's texels in the atlas, from a decoded image to every level of its slot.
import { describe, expect, it } from "vitest";
import { linearToSrgb, srgbToLinear } from "../../core/colorSpace";
import { COOKIE_BORDER, type CookieRect } from "./cookies";
import { cookieMipCount } from "./cookieAtlas";
import { cookieDecodeSize, cookieLevels, pointCookieSide, type CookieImage, type CookieLevel } from "./cookieTexels";

/** An image `width × height` whose texel (x, y) (rows top down) is `at(x, y)`'s RGBA bytes. */
const image = (width: number, height: number, at: (x: number, y: number) => [number, number, number, number]): CookieImage => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(at(x, y), (y * width + x) * 4);
  return { width, height, data };
};
const rect = (x: number, y: number, width: number, height: number): CookieRect => ({ x, y, width, height, mips: cookieMipCount(width, height) });
/** Level `l`'s texel at atlas texel (x, y) of that level, as RGBA bytes. */
const at = (l: CookieLevel, x: number, y: number): number[] => {
  const o = ((y - l.y) * l.width + (x - l.x)) * 4;
  return [...l.data.slice(o, o + 4)];
};

describe("cookieLevels (ADR 0785 §2.2)", () => {
  // Four quadrants of the image: top left red, top right green, bottom left blue, bottom right white.
  const quads = image(8, 8, (x, y) => (y < 4 ? (x < 4 ? [255, 0, 0, 255] : [0, 255, 0, 255]) : x < 4 ? [0, 0, 255, 255] : [255, 255, 255, 255]));

  it("writes level 0 over the slot (the rectangle and its border), rows bottom to top with the image's top row at v = 1", () => {
    const r = rect(20, 36, 8, 8);
    const [l0] = cookieLevels(quads, "spot", r);
    expect([l0!.level, l0!.x, l0!.y, l0!.width, l0!.height]).toEqual([0, 20 - COOKIE_BORDER, 36 - COOKIE_BORDER, 8 + 2 * COOKIE_BORDER, 8 + 2 * COOKIE_BORDER]);
    expect(at(l0!, 20, 43)).toEqual([255, 0, 0, 255]); // top left of the image: u 0, v 1
    expect(at(l0!, 27, 43)).toEqual([0, 255, 0, 255]);
    expect(at(l0!, 20, 36)).toEqual([0, 0, 255, 255]); // bottom left: v 0
    expect(at(l0!, 27, 36)).toEqual([255, 255, 255, 255]);
  });

  it("clamps a spot cookie's border to its edge", () => {
    const [l0] = cookieLevels(quads, "spot", rect(8, 8, 8, 8));
    expect(at(l0!, 8 - COOKIE_BORDER, 8)).toEqual(at(l0!, 8, 8));
    expect(at(l0!, 15 + COOKIE_BORDER, 15 + COOKIE_BORDER)).toEqual(at(l0!, 15, 15));
  });

  it("wraps a directional cookie's border (it tiles)", () => {
    const [l0] = cookieLevels(quads, "directional", rect(8, 8, 8, 8));
    expect(at(l0!, 7, 8)).toEqual(at(l0!, 15, 8)); // left of the first column: the last column
    expect(at(l0!, 16, 15)).toEqual(at(l0!, 8, 15));
    expect(at(l0!, 8, 7)).toEqual(at(l0!, 8, 15)); // below the bottom row: the top row
    expect(at(l0!, 7, 8)).not.toEqual(at(l0!, 8, 8));
  });

  it("folds a point cookie's border as the octahedral map continues (mirrored, the other coordinate flipped)", () => {
    const stripes = image(16, 8, (x, y) => [x * 16, y * 32, 128, 255]);
    const [l0] = cookieLevels(stripes, "point", rect(8, 8, 8, 8));
    for (let j = 0; j < 8; j++) {
      expect(at(l0!, 7, 8 + j)).toEqual(at(l0!, 8, 8 + 7 - j)); // across the left side
      expect(at(l0!, 16, 8 + j)).toEqual(at(l0!, 15, 8 + 7 - j)); // across the right side
      expect(at(l0!, 8 + j, 7)).toEqual(at(l0!, 8 + 7 - j, 8)); // across the bottom
    }
  });

  it("draws a point light's 2D cookie as an equirectangular panorama: up at the top of the octahedral square, +X on its right", () => {
    // Top row white, else black; the half at longitude ≥ 0 (+X side) red, the other green, in the rows between.
    const pano = image(16, 8, (x, y) => (y === 0 ? [255, 255, 255, 255] : x >= 8 ? [255, 0, 0, 255] : [0, 255, 0, 255]));
    const [l0] = cookieLevels(pano, "point", rect(8, 8, 8, 8));
    expect(at(l0!, 11, 15)[1]).toBeGreaterThan(200); // near +Y: the top row's white
    expect(at(l0!, 11, 15)[2]).toBeGreaterThan(200);
    expect(at(l0!, 15, 11)).toEqual([255, 0, 0, 255]); // near +X: red
    expect(at(l0!, 8, 11)).toEqual([0, 255, 0, 255]); // near −X: green
  });

  describe("a point light's cube, laid out in one image (Unity's importer layouts, by aspect ratio)", () => {
    type RGBA = [number, number, number, number];
    // +X red, −X green, +Y blue, −Y white, +Z yellow, −Z cyan.
    const COLOURS: RGBA[] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255], [255, 255, 0, 255], [0, 255, 255, 255]];
    /** An image of `columns × rows` faces of `f` texels, face i at `cells[i]`; `paint` may override a face's texels. */
    const cube = (columns: number, rows: number, cells: [number, number][], f = 4, paint?: (face: number, x: number, y: number) => RGBA | null) =>
      image(columns * f, rows * f, (x, y) => {
        const i = cells.findIndex(([c, r]) => c === Math.floor(x / f) && r === Math.floor(y / f));
        return i < 0 ? [0, 0, 0, 255] : (paint?.(i, x % f, y % f) ?? COLOURS[i]!);
      });
    const CROSS_H: [number, number][] = [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [3, 1]];
    /** Each axis's place on the 16-texel octahedral square at (8, 8): its centre +Z, its edges' middles ±X and ±Y, a corner −Z. */
    const expectAxes = (l0: CookieLevel) => {
      expect(at(l0, 16, 16)).toEqual(COLOURS[4]); // +Z
      expect(at(l0, 23, 16)).toEqual(COLOURS[0]); // +X
      expect(at(l0, 8, 16)).toEqual(COLOURS[1]); // −X
      expect(at(l0, 16, 23)).toEqual(COLOURS[2]); // +Y
      expect(at(l0, 16, 8)).toEqual(COLOURS[3]); // −Y
      expect(at(l0, 8, 8)).toEqual(COLOURS[5]); // −Z
    };

    it("reads a horizontal cross, a vertical cross and six-face strips, each face where the octahedral map puts its axis", () => {
      expectAxes(cookieLevels(cube(4, 3, CROSS_H), "point", rect(8, 8, 16, 16))[0]!);
      expectAxes(cookieLevels(cube(3, 4, [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [1, 3]]), "point", rect(8, 8, 16, 16))[0]!);
      expectAxes(cookieLevels(cube(6, 1, [0, 1, 2, 3, 4, 5].map((i) => [i, 0])), "point", rect(8, 8, 16, 16))[0]!);
      expectAxes(cookieLevels(cube(1, 6, [0, 1, 2, 3, 4, 5].map((i) => [0, i])), "point", rect(8, 8, 16, 16))[0]!);
    });

    it("reads each face as seen from inside, +Y up: +Z's right half toward +X; a vertical cross's −Z turned half a turn", () => {
      // +Z: its image's right half red, left half green.
      const split = cube(4, 3, CROSS_H, 8, (i, x) => (i === 4 ? (x >= 4 ? [255, 0, 0, 255] : [0, 255, 0, 255]) : null));
      const [l0] = cookieLevels(split, "point", rect(8, 8, 32, 32));
      expect(at(l0!, 26, 24)).toEqual([255, 0, 0, 255]); // a little toward +X from +Z
      expect(at(l0!, 21, 24)).toEqual([0, 255, 0, 255]);
      // −Z in a vertical cross, stored upside down: its image's bottom half (cyan) is the face's top (+Y side).
      const turned = cube(3, 4, [[2, 1], [0, 1], [1, 0], [1, 2], [1, 1], [1, 3]], 8, (i, _x, y) => (i === 5 ? (y >= 4 ? [0, 255, 255, 255] : [0, 0, 0, 255]) : null));
      const [t0] = cookieLevels(turned, "point", rect(8, 8, 32, 32));
      expect(at(t0!, 8, 39)[2]).toBeGreaterThan(at(t0!, 8, 8)[2]!); // −Z toward +Y (top left) cyan, toward −Y black
    });

    it("sizes the octahedral square at twice a cube's face (a panorama's height), and decodes cubes in whole faces", () => {
      expect(pointCookieSide(1536, 256)).toBe(512);
      expect(pointCookieSide(512, 384)).toBe(256);
      expect(pointCookieSide(1024, 512)).toBe(512);
      const out = [0, 0];
      cookieDecodeSize(6000, 1000, 1024, out);
      expect(out).toEqual([3072, 512]); // faces of 512, the ratio exact
      cookieDecodeSize(400, 300, 1024, out);
      expect(out).toEqual([400, 300]);
      cookieDecodeSize(4000, 1000, 1024, out);
      expect(out).toEqual([1024, 256]); // not a cube layout: fit to 1024
    });
  });

  it("bakes rgb × a in, linear, and writes alpha 1", () => {
    const half = image(4, 4, () => [255, 255, 255, 128]);
    const clear = image(4, 4, () => [255, 0, 0, 0]);
    const [h] = cookieLevels(half, "spot", rect(4, 4, 4, 4));
    const [c] = cookieLevels(clear, "spot", rect(4, 4, 4, 4));
    const expected = Math.round(linearToSrgb(128 / 255) * 255);
    expect(at(h!, 5, 5)).toEqual([expected, expected, expected, 255]);
    expect(at(c!, 5, 5)).toEqual([0, 0, 0, 255]);
  });

  it("averages a box over each texel when the cookie shrinks to its rectangle", () => {
    const checker = image(8, 8, (x, y) => ((x + y) & 1 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const [l0] = cookieLevels(checker, "spot", rect(4, 4, 4, 4));
    const mid = Math.round(linearToSrgb(0.5) * 255);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) expect(Math.abs(at(l0!, 4 + i, 4 + j)[0]! - mid)).toBeLessThanOrEqual(1);
  });

  it("writes each level down to the rectangle's last mip, only texels wholly inside the slot, each the linear mean of the four under it", () => {
    const noise = image(16, 16, (x, y) => [(x * 37 + y * 11) % 256, (x * 5 + y * 71) % 256, (x * y * 13) % 256, 255]);
    const r = rect(13, 9, 16, 16); // the slot starts at odd texels (9, 5): its first level-1 texel is half outside
    const levels = cookieLevels(noise, "spot", r);
    expect(levels.map((l) => l.level)).toEqual([0, 1, 2]);
    expect(r.mips).toBe(3);
    const sx = r.x - COOKIE_BORDER, sy = r.y - COOKIE_BORDER, sw = r.width + 2 * COOKIE_BORDER, sh = r.height + 2 * COOKIE_BORDER;
    for (const l of levels) {
      const step = 1 << l.level;
      expect(l.x * step).toBeGreaterThanOrEqual(sx);
      expect(l.y * step).toBeGreaterThanOrEqual(sy);
      expect((l.x + l.width) * step).toBeLessThanOrEqual(sx + sw);
      expect((l.y + l.height) * step).toBeLessThanOrEqual(sy + sh);
      expect(l.data.length).toBe(l.width * l.height * 4);
    }
    expect(levels[1]!.x).toBe(Math.ceil(sx / 2));
    const lin = (b: number) => srgbToLinear(b / 255);
    for (let k = 1; k < levels.length; k++) {
      const l = levels[k]!, p = levels[k - 1]!;
      for (let y = l.y; y < l.y + l.height; y++) {
        for (let x = l.x; x < l.x + l.width; x++) {
          for (let c = 0; c < 3; c++) {
            const mean = (lin(at(p, 2 * x, 2 * y)[c]!) + lin(at(p, 2 * x + 1, 2 * y)[c]!) + lin(at(p, 2 * x, 2 * y + 1)[c]!) + lin(at(p, 2 * x + 1, 2 * y + 1)[c]!)) / 4;
            // From the bytes of the level above, a step of rounding each.
            expect(Math.abs(at(l, x, y)[c]! - Math.round(linearToSrgb(mean) * 255))).toBeLessThanOrEqual(2);
          }
          expect(at(l, x, y)[3]).toBe(255);
        }
      }
    }
  });

  it("prefilters an area light's levels with a Gaussian (the binomial [1 3 3 1] / 8 over 4 × 4), clamped to the slot", () => {
    // Left half black, right half white, on 16 texels at a slot aligned to level 1's grid.
    const halves = image(16, 16, (x) => (x < 8 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const r = rect(16, 16, 16, 16);
    const box = cookieLevels(halves, "spot", r)[1]!;
    const gauss = cookieLevels(halves, "area", r)[1]!;
    const lin = (l: CookieLevel, x: number, y: number): number => srgbToLinear(at(l, x, y)[0]! / 255);
    // Level 1 texel 11 covers level-0 texels 22–23 (rectangle texels 6–7, black): the box keeps it black; the Gaussian
    // reaches texel 24 (white) with weight 1/8.
    expect(lin(box, 11, 12)).toBe(0);
    expect(lin(gauss, 11, 12)).toBeCloseTo(1 / 8, 2);
    expect(lin(gauss, 12, 12)).toBeCloseTo(7 / 8, 2);
    // Far from the edge both are flat; the border clamps (as a spot's).
    expect(lin(gauss, 9, 12)).toBe(0);
    expect(lin(gauss, 14, 12)).toBeCloseTo(1, 2);
    const [l0] = cookieLevels(halves, "area", r);
    expect(at(l0!, 16 - COOKIE_BORDER, 20)).toEqual(at(l0!, 16, 20));
  });
});
