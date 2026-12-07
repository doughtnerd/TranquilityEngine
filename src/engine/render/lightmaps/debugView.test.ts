// ADR 0690 §8: the lightmap debug views' renderer-neutral rules: the density ramp, chart and atlas colours, world
// surface area, measured texel density and what each view draws a mesh as, through the module's own interface.
import { describe, expect, it } from "vitest";
import { atlasColor, chartColor, DENSITY_RAMP, densityColor, LIGHTMAP_DEBUG_COLORS, lightmapDebugLook, lookKey, texelDensity, worldSurfaceArea, type LightmapDebugInput } from "./debugView";
import { packCharts } from "./packing";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A unit square in XY as two triangles. */
const SQUARE = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] };

const mesh = (over: Partial<LightmapDebugInput> = {}): LightmapDebugInput => ({ contributeGI: true, lightmapScale: 1, hasUV2: true, surfaceArea: 4, uvArea: 1, placement: null, chart: "wall:0", ...over });

describe("the density ramp (ADR 0690 §8)", () => {
  it("is green on target and the end colours past the ends", () => {
    expect(densityColor(1)).toBe(0x35c43a);
    expect(densityColor(0.25)).toBe(DENSITY_RAMP[0]!.color);
    expect(densityColor(0.01)).toBe(DENSITY_RAMP[0]!.color);
    expect(densityColor(4)).toBe(DENSITY_RAMP[4]!.color);
    expect(densityColor(100)).toBe(DENSITY_RAMP[4]!.color);
    expect(densityColor(0)).toBe(DENSITY_RAMP[0]!.color);
    expect(densityColor(Number.NaN)).toBe(DENSITY_RAMP[0]!.color);
  });

  it("interpolates over log₂ of the ratio, rounded to eighths of an octave", () => {
    // √2 is half an octave above the target: halfway between green and orange.
    const mid = densityColor(Math.SQRT2);
    const g = 0x35c43a, o = 0xffa21f;
    const half = (s: number) => Math.round(((g >> s) & 255) + (((o >> s) & 255) - ((g >> s) & 255)) * 0.5);
    expect(mid).toBe((half(16) << 16) | (half(8) << 8) | half(0));
    expect(densityColor(1.01)).toBe(densityColor(1)); // within a sixteenth of an octave: the same colour
  });
});

describe("chart and atlas colours (ADR 0690 §8)", () => {
  it("are stable, differ between atlases, and give charts of one atlas their atlas's hue", () => {
    expect(chartColor(0, "a")).toBe(chartColor(0, "a"));
    expect(atlasColor(0)).not.toBe(atlasColor(1));
    const hue = (c: number) => {
      const r = (c >> 16) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return ((h * 60 + 360) % 360);
    };
    for (const id of ["a", "b", "c", "d"]) expect(Math.abs(hue(chartColor(2, id)) - hue(atlasColor(2)))).toBeLessThan(3);
    const shades = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => chartColor(0, id)));
    expect(shades.size).toBeGreaterThan(1);
  });
});

describe("world surface area (ADR 0690 §8)", () => {
  it("is the triangles' area under the matrix, non-uniform scale included", () => {
    expect(worldSurfaceArea(SQUARE.positions, SQUARE.indices, IDENTITY)).toBeCloseTo(1);
    const scaled = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 5, 0, 7, 8, 9, 1]; // scale (2, 3, 5), moved
    expect(worldSurfaceArea(SQUARE.positions, SQUARE.indices, scaled)).toBeCloseTo(6);
    // Read at an offset into a packed array of matrices, as Worlds keep them.
    expect(worldSurfaceArea(SQUARE.positions, SQUARE.indices, [...IDENTITY, ...scaled], 16)).toBeCloseTo(6);
  });
});

describe("texel density (ADR 0690 §8)", () => {
  it("before a bake is what packing gives: texelsPerUnit × lightmapScale", () => {
    expect(texelDensity(mesh(), 20)).toBe(20);
    expect(texelDensity(mesh({ lightmapScale: 0.5 }), 20)).toBe(10);
  });

  it("once baked is measured from the atlas rectangle, and matches packing's target when it wasn't shrunk", () => {
    const chart = { id: "c", uvBounds: [0, 0, 1, 1] as [number, number, number, number], surfaceArea: 4, uvArea: 1 };
    const { atlases, placements } = packCharts([chart], { texelsPerUnit: 16, maxAtlasSize: 1024 });
    const p = placements[0]!;
    const placement = { atlas: p.atlas, width: atlases[0]!.width, height: atlases[0]!.height, scaleOffset: p.scaleOffset };
    expect(texelDensity(mesh({ surfaceArea: 4, uvArea: 1, placement }), 16)).toBeCloseTo(16, 5);
    // Packing shrinks a chart too big for the atlas: the measured density says so.
    const big = packCharts([{ ...chart, surfaceArea: 400 }], { texelsPerUnit: 16, maxAtlasSize: 64 });
    const q = big.placements[0]!;
    const shrunk = texelDensity(mesh({ surfaceArea: 400, uvArea: 1, placement: { atlas: 0, width: big.atlases[0]!.width, height: big.atlases[0]!.height, scaleOffset: q.scaleOffset } }), 16);
    expect(shrunk).toBeLessThan(16 / 4);
  });
});

describe("what each view draws a mesh as (ADR 0690 §8)", () => {
  const placement = { atlas: 1, width: 64, height: 32, scaleOffset: [0.5, 0.25, 0.25, 0.5] };

  it("draws renderers without Contribute GI, and meshes without UV2, in their flat colours in every view", () => {
    for (const mode of ["density", "charts", "baked"] as const) {
      expect(lightmapDebugLook({ mode, texelsPerUnit: 20 }, mesh({ contributeGI: false }))).toEqual({ kind: "flat", color: LIGHTMAP_DEBUG_COLORS.notGI });
      expect(lightmapDebugLook({ mode, texelsPerUnit: 20 }, mesh({ hasUV2: false }))).toEqual({ kind: "flat", color: LIGHTMAP_DEBUG_COLORS.noUV2 });
    }
  });

  it("density before a bake: the lightmapScale's colour, a checker of packing's texels per UV2 unit", () => {
    // 4 m² over a whole UV square at 20 texels/m: 40 texels across.
    expect(lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh())).toEqual({ kind: "checker", color: densityColor(1), cells: [40, 40], offset: [0, 0] });
    expect(lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh({ lightmapScale: 2 }))).toMatchObject({ color: densityColor(2), cells: [80, 80] });
    // A mesh with no area can't be measured: flat.
    expect(lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh({ surfaceArea: 0 })).kind).toBe("flat");
  });

  it("density once baked: the measured colour, a checker on the atlas's texel grid", () => {
    // 32 × 8 texels over a whole UV square of 4 m²: √(256 / 4) = 8 texels/m against 16 → half.
    const look = lightmapDebugLook({ mode: "density", texelsPerUnit: 16 }, mesh({ placement }));
    expect(look).toEqual({ kind: "checker", color: densityColor(0.5), cells: [32, 8], offset: [0, 0] });
    // The grid's offset wraps to two cells: 0.25 × 64 = 16 texels → 0; 0.3 × 64 = 19.2 → 1.2.
    expect(lightmapDebugLook({ mode: "density", texelsPerUnit: 16 }, mesh({ placement: { ...placement, scaleOffset: [0.5, 0.25, 0.3, 0.5] } }))).toMatchObject({ offset: [1.2, 0] });
  });

  it("charts: each baked mesh in its chart's colour with the atlas checker; unbaked ones flat", () => {
    expect(lightmapDebugLook({ mode: "charts", texelsPerUnit: 20 }, mesh({ placement }))).toEqual({ kind: "checker", color: chartColor(1, "wall:0"), cells: [32, 8], offset: [0, 0] });
    expect(lightmapDebugLook({ mode: "charts", texelsPerUnit: 20 }, mesh())).toEqual({ kind: "flat", color: LIGHTMAP_DEBUG_COLORS.unbaked });
  });

  it("baked lighting: the lightmap alone where there is one", () => {
    expect(lightmapDebugLook({ mode: "baked", texelsPerUnit: 20 }, mesh({ placement }))).toEqual({ kind: "baked" });
    expect(lightmapDebugLook({ mode: "baked", texelsPerUnit: 20 }, mesh())).toEqual({ kind: "flat", color: LIGHTMAP_DEBUG_COLORS.unbaked });
  });

  it("keys equal looks alike and different ones apart", () => {
    const a = lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh());
    expect(lookKey(a)).toBe(lookKey(lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh({ chart: "other:0" }))));
    expect(lookKey(a)).not.toBe(lookKey(lightmapDebugLook({ mode: "density", texelsPerUnit: 20 }, mesh({ lightmapScale: 2 }))));
    expect(new Set([lookKey({ kind: "baked" }), lookKey({ kind: "flat", color: 1 }), lookKey(a)]).size).toBe(3);
  });
});
