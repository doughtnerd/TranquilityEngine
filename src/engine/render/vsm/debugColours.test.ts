// ADR 0782 (wave 3, T18): the virtual shadow maps' debug colours, run as the JavaScript of the very KSL the debug view's
// fragment shader compiles: what each mode makes of a mask texel the projection wrote (the level, the page hash, the
// cache state, the rays), and where each pool sits in the rectangle.
import { describe, expect, it } from "vitest";
import { VSM_DEBUG_COLOURS, VSM_DEBUG_MODE } from "./debugColours";
import { VSM_CACHE } from "./rules";

const ksl = VSM_DEBUG_COLOURS.js();
const colour = ksl.fn("vsmDebugColour") as (mode: number, s: number[]) => number[];
const poolTexel = ksl.fn("vsmDebugPoolTexel") as (uv: number[], size: number[], pools: number[]) => number[];
const poolColour = ksl.fn("vsmDebugPoolColour") as (depth: number, pool: number) => number[];

/** A mask texel as the projection writes it: the sun, the rays, the level from 1, the code (state | hash << 2). */
const texel = (sun: number, rays: number, level: number, state: number, hash = 0) => [sun, rays, level / 255, (state | (hash << 2)) / 255];

describe("the VSM debug colours (ADR 0782, T18)", () => {
  it("leaves pixels that read no page as they are, in every mode", () => {
    for (const mode of [VSM_DEBUG_MODE.LEVEL, VSM_DEBUG_MODE.PAGE, VSM_DEBUG_MODE.CACHE, VSM_DEBUG_MODE.RAYS]) expect(colour(mode, [1, 0, 0, 0])[3]).toBe(0);
  });

  it("gives each level its own hue, shaded by the sun", () => {
    const lit = [1, 2, 3, 4].map((l) => colour(VSM_DEBUG_MODE.LEVEL, texel(1, 0, l, VSM_CACHE.CACHED)));
    const hues = new Set(lit.map((c) => c.slice(0, 3).map((v) => v.toFixed(2)).join()));
    expect(hues.size).toBe(4);
    for (const c of lit) expect(c[3]).toBeCloseTo(0.7, 6);
    // In shadow: the same hue, darker.
    const dark = colour(VSM_DEBUG_MODE.LEVEL, texel(0, 0, 1, VSM_CACHE.CACHED));
    expect(dark[0]! + dark[1]! + dark[2]!).toBeLessThan(lit[0]![0]! + lit[0]![1]! + lit[0]![2]!);
  });

  it("gives neighbouring pages different hues from their hash", () => {
    const a = colour(VSM_DEBUG_MODE.PAGE, texel(1, 0, 3, VSM_CACHE.CACHED, 5));
    const b = colour(VSM_DEBUG_MODE.PAGE, texel(1, 0, 3, VSM_CACHE.CACHED, 42));
    expect(a.slice(0, 3)).not.toEqual(b.slice(0, 3));
    // The hash, not the level or state, picks the hue.
    expect(colour(VSM_DEBUG_MODE.PAGE, texel(1, 0, 7, VSM_CACHE.DRAWN, 5)).slice(0, 3)).toEqual(a.slice(0, 3));
  });

  it("colours the cache state: green kept, red drawn this frame, yellow composite", () => {
    const [g, r, y] = [VSM_CACHE.CACHED, VSM_CACHE.DRAWN, VSM_CACHE.COMPOSITE].map((s) => colour(VSM_DEBUG_MODE.CACHE, texel(1, 0, 2, s, 17)));
    expect(g![1]).toBeGreaterThan(g![0]!);
    expect(g![1]).toBeGreaterThan(g![2]!);
    expect(r![0]).toBeGreaterThan(r![1]!);
    expect(r![0]).toBeGreaterThan(r![2]!);
    expect(y![0]).toBeGreaterThan(0.5);
    expect(y![1]).toBeGreaterThan(0.5);
    expect(y![2]).toBeLessThan(0.2);
  });

  it("runs the rays from blue (none traced) to orange (all)", () => {
    const none = colour(VSM_DEBUG_MODE.RAYS, texel(1, 0, 2, VSM_CACHE.CACHED));
    const all = colour(VSM_DEBUG_MODE.RAYS, texel(1, 1, 2, VSM_CACHE.CACHED));
    expect(none[2]).toBeGreaterThan(none[0]!);
    expect(all[0]).toBeGreaterThan(all[2]!);
    expect(all.map((v) => +v.toFixed(5))).toEqual([1, 0.5, 0, 0.7]);
  });

  it("lays the static pool then the composite pool side by side at one scale that fits the rectangle", () => {
    // A 2048² static pool and a 1024 × 2048 composite one in a 600 × 400 rectangle: 3072 × 2048 texels at 5.12 a pixel.
    const pools = [2048, 2048, 1024, 2048];
    const size = [600, 400];
    expect(poolTexel([0, 0], size, pools)).toEqual([0, 0, 1]);
    expect(poolTexel([0.5, 0.5], size, pools).map((v) => +v.toFixed(3))).toEqual([1536, 1024, 1]);
    expect(poolTexel([0.75, 0.25], size, pools).map((v) => +v.toFixed(3))).toEqual([2304 - 2048, 512, 2]);
    // Past both (the rectangle is wider than the pools): none.
    expect(poolTexel([0.5, 0.5], [600, 100], pools)[2]).toBe(0);
    // Near depth bright, cleared black; the composite pool tinted.
    expect(poolColour(0.25, 1)).toEqual([0.75, 0.75, 0.75, 1]);
    expect(poolColour(1, 1)).toEqual([0, 0, 0, 1]);
    const c = poolColour(0, 2);
    expect(c[2]).toBeGreaterThan(c[0]!);
  });
});
