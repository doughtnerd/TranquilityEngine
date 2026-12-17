// ADR 0782 §1–§3: the page math against hand cases (snapping, toroidal wrap, levels, mips, faces, spans, bands, ranks,
// ages), each case run through the TypeScript and through the KSL mirror the kernels compile (as JavaScript), so the
// CPU and the GPU agree.
import { describe, expect, it } from "vitest";
import {
  ageBucket,
  bandAngle,
  bandExceeded,
  bandLevel,
  COARSE_PAGES,
  coarseLevel,
  cubeFace,
  entryMip,
  HALF_PAGES,
  inWindow,
  levelOrigin,
  levelPageWidth,
  levelTexel,
  LOCAL_ENTRIES,
  localEntry,
  localMip,
  MIP_START,
  mipPages,
  ndcPage,
  PAGE_MATH,
  PAGES,
  pageFirst,
  pageLast,
  rankOf,
  slotOf,
  slotPage,
  SUN_ENTRIES,
  sunEntry,
  sunLevel,
  VIRTUAL_TEXELS,
} from "./pageMath";

const ksl = PAGE_MATH.js();
const k = (name: string) => ksl.fn(name) as (...a: unknown[]) => number | boolean;

/** Runs `cases` through the TypeScript `ts` and the KSL function `name`, expecting `want` from both. */
function both(ts: (...a: number[]) => number | boolean, name: string, cases: readonly (readonly [args: readonly number[], want: number | boolean])[]): void {
  const fn = k(name);
  for (const [args, want] of cases) {
    expect(ts(...args), `${ts.name}(${args.join(", ")})`).toBe(want);
    expect(fn(...args), `${name}(${args.join(", ")})`).toBe(want);
  }
}

describe("VSM page math (ADR 0782 §1)", () => {
  it("sizes levels: a 16k square of half-width 2^k m, texels 2^(k−13) m, pages 2^(k−6) m", () => {
    expect(levelTexel(2)).toBe(1 / 2048); // 0.5 mm, the finest default level
    expect(levelTexel(15)).toBe(4); // 32 km half-width, 4 m texels
    expect(levelPageWidth(2)).toBe(1 / 16);
    expect(levelPageWidth(12)).toBe(64);
    for (const level of [0, 2, 7, 15, 20]) {
      expect(levelPageWidth(level) * HALF_PAGES).toBe(2 ** level);
      expect(levelTexel(level) * VIRTUAL_TEXELS).toBe(2 * 2 ** level);
      expect(k("vsmLevelTexel")(level)).toBe(levelTexel(level));
      expect(k("vsmLevelPageWidth")(level)).toBe(levelPageWidth(level));
    }
  });

  it("snaps a level's centre to whole pages, half up, so the window steps a page at a time", () => {
    both(levelOrigin, "vsmLevelOrigin", [
      [[0, 2], 0],
      [[0.031, 2], 0], // 0.496 pages
      [[0.032, 2], 1], // 0.512 pages
      [[-0.031, 2], 0],
      [[-0.032, 2], -1],
      [[1000.5, 12], 16], // 15.63 pages of 64 m
      [[-1000.5, 12], -16],
    ]);
  });

  it("wraps page numbers toroidally into slots, negative pages too", () => {
    both(slotOf, "vsmSlotOf", [
      [[0], 0],
      [[127], 127],
      [[128], 0],
      [[-1], 127],
      [[-128], 0],
      [[-129], 127],
      [[1000], 1000 % 128],
    ]);
  });

  it("finds the page a slot holds in a window, and keeps every slot's page but the strip a scroll exposes", () => {
    both(slotPage, "vsmSlotPage", [
      [[0, 0], 0],
      [[127, 0], -1],
      [[64, 0], -64],
      [[63, 0], 63],
      [[73, 10], 73],
      [[74, 10], -54],
    ]);
    for (const [from, to] of [
      [0, 1],
      [0, 3],
      [-200, -199],
      [5, 2],
    ] as const) {
      let changed = 0;
      for (let slot = 0; slot < PAGES; slot++) {
        const page = slotPage(slot, to);
        expect(inWindow(page, to)).toBe(true);
        expect(slotOf(page)).toBe(slot);
        if (page !== slotPage(slot, from)) changed++;
      }
      expect(changed).toBe(Math.abs(to - from));
    }
  });

  it("knows the window: origin − 64 … origin + 63", () => {
    both((p, o) => inWindow(p, o), "vsmInWindow", [
      [[-64, 0], true],
      [[63, 0], true],
      [[64, 0], false],
      [[-65, 0], false],
      [[136, 73], true],
      [[137, 73], false],
    ]);
  });

  it("puts a sun page at its slots' entry", () => {
    both(sunEntry, "vsmSunEntry", [
      [[0, 0], 0],
      [[1, 2], 257],
      [[-1, -1], SUN_ENTRIES - 1],
      [[128, 129], 128],
    ]);
  });

  it("spans a box's pages, clipped to the window, and misses one outside it", () => {
    both(pageFirst, "vsmPageFirst", [
      [[0.1, 1 / 16, 0], 1],
      [[-100, 1 / 16, 0], -64],
      [[-0.01, 1 / 16, 0], -1],
      [[10, 1 / 16, 0], 160],
    ]);
    both(pageLast, "vsmPageLast", [
      [[0.3, 1 / 16, 0], 4],
      [[100, 1 / 16, 0], 63],
      [[11, 1 / 16, 0], 63],
      [[-5, 1 / 16, 0], -64 - 16],
    ]);
    expect(pageFirst(10, 1 / 16, 0)).toBeGreaterThan(pageLast(11, 1 / 16, 0));
  });

  it("picks the coarsest level whose texel is no larger than the footprint, with the bias, clamped", () => {
    const t5 = levelTexel(5);
    both(sunLevel, "vsmSunLevel", [
      [[t5, 2, 15, 0], 5],
      [[t5 * 1.99, 2, 15, 0], 5],
      [[t5 * 0.99, 2, 15, 0], 4],
      [[t5, 2, 15, 1], 6],
      [[t5, 2, 15, -1], 4],
      [[t5 * 1.2, 2, 15, 0.5], 5],
      [[t5 * 1.5, 2, 15, 0.5], 6],
      [[1e-9, 2, 15, 0], 2],
      [[1e9, 2, 15, 0], 15],
      [[0, 2, 15, 0], 2],
      [[-1, 2, 15, 0], 2],
    ]);
    // 1440p Quality (θ ≈ 1.2e-3): a pixel 10 m away is 12 mm, so level 6 (7.8 mm texels, 1 m pages).
    expect(sunLevel(10 * 1.2e-3, 2, 15, 0)).toBe(6);
  });

  it("lays out a local map's 8 mips in 21,845 entries", () => {
    expect(MIP_START).toEqual([0, 16384, 20480, 21504, 21760, 21824, 21840, 21844, 21845]);
    expect(LOCAL_ENTRIES).toBe(MIP_START[8]);
    for (let m = 0; m <= 8; m++) expect(k("vsmMipStart")(m)).toBe(MIP_START[m]);
    for (let m = 0; m < 8; m++) {
      expect(mipPages(m)).toBe(128 >> m);
      expect(k("vsmMipPages")(m)).toBe(128 >> m);
      expect(MIP_START[m + 1]! - MIP_START[m]!).toBe(mipPages(m) ** 2);
    }
    both(localEntry, "vsmLocalEntry", [
      [[0, 0, 0], 0],
      [[0, 127, 127], 16383],
      [[1, 0, 0], 16384],
      [[1, 63, 1], 16384 + 64 + 63],
      [[7, 0, 0], LOCAL_ENTRIES - 1],
    ]);
    both(entryMip, "vsmEntryMip", [
      [[0], 0],
      [[16383], 0],
      [[16384], 1],
      [[20479], 1],
      [[20480], 2],
      [[21843], 6],
      [[21844], 7],
    ]);
  });

  it("picks a local mip from the footprint at the pixel's distance, with the bias, clamped", () => {
    const texel = 2 / VIRTUAL_TEXELS; // a 90° face: 2 tan(45°) / 16384
    const t10 = texel * 10;
    both(localMip, "vsmLocalMip", [
      [[t10, 10, texel, 0], 0],
      [[t10 * 0.5, 10, texel, 0], 0],
      [[t10 * 2, 10, texel, 0], 1],
      [[t10 * 4.1, 10, texel, 0], 2],
      [[t10 * 1000, 10, texel, 0], 7],
      [[t10 * 2, 10, texel, 1], 2],
      [[t10 * 2, 10, texel, -1], 0],
      [[0, 10, texel, 0], 0],
      [[t10, 0, texel, 0], 0],
    ]);
  });

  it("maps ndc to pages, clamped to the map", () => {
    both(ndcPage, "vsmNdcPage", [
      [[-1, 128], 0],
      [[1, 128], 127],
      [[0, 128], 64],
      [[-0.0001, 128], 63],
      [[0.99, 1], 0],
      [[-3, 16], 0],
      [[3, 16], 15],
    ]);
  });

  it("picks point faces in Babylon's order (+X, −X, −Y, +Y, +Z, −Z), ties to x then y", () => {
    const fn = k("vsmCubeFace");
    const cases: readonly (readonly [readonly [number, number, number], number])[] = [
      [[1, 0, 0], 0],
      [[-1, 0, 0], 1],
      [[0, -1, 0], 2],
      [[0, 1, 0], 3],
      [[0, 0, 1], 4],
      [[0, 0, -1], 5],
      [[1, 1, 0], 0],
      [[0, 1, 1], 3],
      [[-1, 1, 1], 1],
      [[0.2, -0.9, 0.3], 2],
      [[0.2, 0.3, -0.9], 5],
    ];
    for (const [d, want] of cases) {
      expect(cubeFace(d[0], d[1], d[2])).toBe(want);
      expect(fn([...d])).toBe(want);
    }
  });

  it("finds the coarse level: 8 × 8 pages around the window's centre reach shadowDistance from the camera", () => {
    expect(coarseLevel(200, 2, 15)).toBe(12); // 64 m pages, 0.5 m texels
    expect(coarseLevel(50, 2, 15)).toBe(10); // 16 m pages
    expect(coarseLevel(30, 2, 15)).toBe(10); // 8 m pages would reach only 28 m
    expect(coarseLevel(0.001, 2, 15)).toBe(2);
    expect(coarseLevel(1e7, 2, 15)).toBe(15);
    for (const d of [10, 30, 50, 120, 200, 1000]) {
      const level = coarseLevel(d, 2, 15);
      const width = levelPageWidth(level);
      // The camera is within half a page of the centre page's start; the block is pages origin − 4 … origin + 3.
      for (const camera of [-0.5 * width + 1e-9, 0, 0.49 * width, 1234.5]) {
        const origin = levelOrigin(camera, level);
        expect(camera - (origin - COARSE_PAGES / 2) * width, `${d} m`).toBeGreaterThanOrEqual(d);
        expect((origin + COARSE_PAGES / 2) * width - camera, `${d} m`).toBeGreaterThanOrEqual(d);
      }
    }
  });

  it("doubles the band a level may turn each level up (0.05° at the first)", () => {
    const degree = Math.PI / 180;
    expect(bandAngle(2, 2)).toBeCloseTo(0.05 * degree, 12);
    expect(bandAngle(4, 2)).toBeCloseTo(0.2 * degree, 12);
    const turned = (deg: number) => [Math.sin(deg * degree), 0, Math.cos(deg * degree)] as const;
    expect(bandExceeded(0, 0, 1, ...turned(0.04), 2, 2)).toBe(false);
    expect(bandExceeded(0, 0, 1, ...turned(0.06), 2, 2)).toBe(true);
    expect(bandExceeded(0, 0, 1, ...turned(0.06), 3, 2)).toBe(false);
    expect(bandExceeded(0, 0, 1, 0, 0, -1, 10, 2)).toBe(true); // 12.8° band
    expect(bandExceeded(0, 0, 1, 0, 0, -1, 15, 2)).toBe(false); // 410°: the coarsest levels never redraw for a turn
  });

  it("picks one level a frame to redraw: the furthest past its band, the finest on a tie, none inside every band", () => {
    const degree = Math.PI / 180;
    const turns = (...deg: number[]) => deg.map((d) => d * degree);
    expect(bandLevel(turns(0.04, 0.04, 0.04), 3, 2)).toBe(-1);
    expect(bandLevel(turns(0.06, 0.06, 0.06), 3, 2)).toBe(0);
    // Just inside each band.
    expect(bandLevel(turns(0.0499, 0.0999, 0.1999), 3, 2)).toBe(-1);
    // Level 3 at 3× its band beats level 2 at 1.2×; a tie goes to the finer.
    expect(bandLevel(turns(0.06, 0.3, 0.1), 3, 2)).toBe(1);
    expect(bandLevel(turns(0.1, 0.2, 0.4), 3, 2)).toBe(0);
    // Only the levels counted.
    expect(bandLevel(turns(0.01, 0.01, 9), 2, 2)).toBe(-1);
  });

  it("ranks pages coarsest last-numbered, clamped", () => {
    both(rankOf, "vsmRankOf", [
      [[12, 0], 12],
      [[8, 7], 15],
      [[30, 5], 31],
    ]);
  });

  it("buckets reclaimable pages by age, oldest first, none younger than the eviction age", () => {
    both(ageBucket, "vsmAgeBucket", [
      [[0, 30], -1],
      [[29, 30], -1],
      [[30, 30], 7],
      [[59, 30], 7],
      [[60, 30], 6],
      [[30 * 64, 30], 1],
      [[30 * 128, 30], 0],
      [[1e6, 30], 0],
    ]);
  });

  it("translates to WGSL with every function the kernels call", () => {
    const wgsl = PAGE_MATH.text("wgsl");
    for (const name of ["vsmLevelOrigin", "vsmSlotPage", "vsmSunEntry", "vsmPageFirst", "vsmPageLast", "vsmSunLevel", "vsmLocalEntry", "vsmEntryMip", "vsmLocalMip", "vsmNdcPage", "vsmCubeFace", "vsmRankOf", "vsmAgeBucket"]) {
      expect(wgsl).toMatch(new RegExp(`fn ${name}\\(`));
    }
  });
});
