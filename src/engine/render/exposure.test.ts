// ADR 0686: the exposure and light-unit rules, and the automatic-exposure shaders' maths run as JavaScript (ADR 0250).
import { describe, expect, it } from "vitest";
import {
  adaptEv,
  effectiveLightUnit,
  ev100FromCamera,
  ev100FromLuminance,
  EXPOSURE_HISTOGRAM_BINS,
  exposureFromEv100,
  histogramBin,
  histogramBinEv,
  lightIntensityScale,
  mixesLightUnits,
  percentileAverageEv,
} from "./exposure";
import { EXPOSURE_ADAPT_WGSL, EXPOSURE_HISTOGRAM_WGSL, EXPOSURE_KERNELS } from "./exposureShaders";

describe("EV100 and exposure", () => {
  it("reads f/16, 1/100 s, ISO 100 (the sunny 16 rule) as about EV 15", () => {
    expect(ev100FromCamera(16, 1 / 100, 100)).toBeCloseTo(Math.log2(25600), 6);
    expect(ev100FromCamera(16, 1 / 100, 100)).toBeGreaterThan(14.5);
    expect(ev100FromCamera(16, 1 / 100, 100)).toBeLessThan(15);
  });

  it("gains a stop for each halving of the f-number's square, doubling of the shutter time or of the ISO", () => {
    const base = ev100FromCamera(8, 1 / 60, 100);
    expect(ev100FromCamera(8 / Math.SQRT2, 1 / 60, 100)).toBeCloseTo(base - 1);
    expect(ev100FromCamera(8, 2 / 60, 100)).toBeCloseTo(base - 1);
    expect(ev100FromCamera(8, 1 / 60, 200)).toBeCloseTo(base - 1);
  });

  it("reads bad camera values as the sunny 16 defaults", () => {
    expect(ev100FromCamera(0, NaN, -1)).toBeCloseTo(ev100FromCamera(16, 0.01, 100));
  });

  it("exposes a 100,000 lux sun on a white surface as a sunny day at sunny 16 (a bright, unclipped value)", () => {
    const whiteLuminance = (100000 * 0.8) / Math.PI; // nits off a Lambertian surface of albedo 0.8
    const v = whiteLuminance * exposureFromEv100(ev100FromCamera(16, 0.01, 100));
    expect(v).toBeGreaterThan(0.5);
    expect(v).toBeLessThan(1.2);
  });

  it("is 1 / (1.2 · 2^EV): a stop more EV halves it", () => {
    expect(exposureFromEv100(0)).toBeCloseTo(1 / 1.2);
    expect(exposureFromEv100(3) / exposureFromEv100(4)).toBeCloseTo(2);
  });

  it("meters luminance with K = 12.5 (EV100 = log2 L + 3), never taking the log of 0", () => {
    expect(ev100FromLuminance(1)).toBe(3);
    expect(ev100FromLuminance(0)).toBeCloseTo(Math.log2(1e-6) + 3);
  });
});

describe("the luminance histogram's bins", () => {
  it("splits the range evenly, the ends catching what lies outside", () => {
    expect(histogramBin(-4, -4, 16)).toBe(0);
    expect(histogramBin(15.99, -4, 16)).toBe(EXPOSURE_HISTOGRAM_BINS - 1);
    expect(histogramBin(-10, -4, 16)).toBe(0);
    expect(histogramBin(40, -4, 16)).toBe(EXPOSURE_HISTOGRAM_BINS - 1);
    expect(histogramBin(6, -4, 16)).toBe(32);
  });

  it("puts each bin's centre back in its own bin", () => {
    for (let b = 0; b < EXPOSURE_HISTOGRAM_BINS; b++) expect(histogramBin(histogramBinEv(b, -4, 16), -4, 16)).toBe(b);
  });
});

describe("the percentile average", () => {
  const bins = () => new Float64Array(EXPOSURE_HISTOGRAM_BINS);

  it("is the one bin's EV when every pixel is in it", () => {
    const h = bins();
    h[20] = 1000;
    expect(percentileAverageEv(h, -4, 16, 50, 95, 0)).toBeCloseTo(histogramBinEv(20, -4, 16));
  });

  it("leaves out a bright sky above the high percentile and shadow below the low one", () => {
    const h = bins();
    h[5] = 400; // deep shadow: 40%
    h[30] = 500; // the scene: 50%
    h[60] = 100; // sky: the brightest 10%
    expect(percentileAverageEv(h, -4, 16, 50, 90, 0)).toBeCloseTo(histogramBinEv(30, -4, 16));
    // Over every percentile the sky and shadow count.
    const all = percentileAverageEv(h, -4, 16, 0, 100, 0);
    expect(all).toBeCloseTo(0.4 * histogramBinEv(5, -4, 16) + 0.5 * histogramBinEv(30, -4, 16) + 0.1 * histogramBinEv(60, -4, 16));
  });

  it("counts only the share of a bin a percentile cuts", () => {
    const h = bins();
    h[10] = 50;
    h[40] = 50;
    // 25th to 75th: half from each bin.
    expect(percentileAverageEv(h, -4, 16, 25, 75, 0)).toBeCloseTo((histogramBinEv(10, -4, 16) + histogramBinEv(40, -4, 16)) / 2);
  });

  it("returns the fallback for an empty histogram or band", () => {
    expect(percentileAverageEv(bins(), -4, 16, 50, 95, 7)).toBe(7);
    const h = bins();
    h[3] = 10;
    expect(percentileAverageEv(h, -4, 16, 60, 60, 7)).toBe(7);
  });
});

describe("eye adaptation", () => {
  it("moves at most speedUp EV/s toward a brighter scene and speedDown toward a darker one", () => {
    expect(adaptEv(0, 10, 0.5, 3, 1)).toBeCloseTo(1.5);
    expect(adaptEv(10, 0, 0.5, 3, 1)).toBeCloseTo(9.5);
  });

  it("never passes the target", () => {
    expect(adaptEv(0, 1, 2, 3, 1)).toBe(1);
    expect(adaptEv(1, 0.9, 1, 3, 1)).toBe(0.9);
  });

  it("jumps straight there with no speed or a non-finite starting value", () => {
    expect(adaptEv(0, 8, 0.01, 0, 1)).toBe(8);
    expect(adaptEv(NaN, 8, 0.01, 3, 1)).toBe(8);
  });

  it("is the same step in the adapt kernel the GPU runs, which also clamps to the range and resets", () => {
    const run = (current: number, target: number, adapt: number[], range = [-4, 16]) =>
      (EXPOSURE_KERNELS.adapt.source
        .js({ uniforms: { exposureRange: [range[0], range[1], 0, 0], exposureStep: [1, 1, 0, 0], exposureAdapt: adapt }, textures: { textureSampler: () => [target, 0, 0, 1], exposurePrevious: () => [current, 0, 0, 1] } })
        .fn("exposureAdaptKernel")([0.5, 0.5]) as number[])[0];
    expect(run(0, 10, [3, 1, 0.5, 0])).toBeCloseTo(adaptEv(0, 10, 0.5, 3, 1));
    expect(run(10, 0, [3, 1, 0.5, 0])).toBeCloseTo(adaptEv(10, 0, 0.5, 3, 1));
    expect(run(0, 10, [3, 1, 0.5, 1])).toBeCloseTo(10); // reset: the first frame jumps
    expect(run(0, 30, [3, 1, 0.5, 1])).toBeCloseTo(16); // clamped to the range's top
  });
});

describe("the automatic exposure kernels (ADR 0686)", () => {
  it("meter a colour as EV100 = log2 luminance + 3, clamped to the range", () => {
    const meter = (rgb: number[]) =>
      (EXPOSURE_KERNELS.luminance.source
        .js({ uniforms: { exposureRange: [-4, 16, 0, 0], exposureStep: [1 / 256, 1 / 256, 0, 0], exposureAdapt: [0, 0, 0, 0] }, textures: { textureSampler: () => [...rgb, 1] } })
        .fn("exposureLuminanceKernel")([0.5, 0.5]) as number[])[0];
    expect(meter([1, 1, 1])).toBeCloseTo(ev100FromLuminance(1), 4);
    expect(meter([8, 8, 8])).toBeCloseTo(6, 3);
    expect(meter([0, 0, 0])).toBe(-4);
    expect(meter([1e9, 1e9, 1e9])).toBe(16);
  });

  it("average a 4×4 block in four bilinear taps when reducing", () => {
    const seen: number[][] = [];
    const out = EXPOSURE_KERNELS.reduce.source
      .js({ uniforms: { exposureRange: [-4, 16, 0, 0], exposureStep: [0.25, 0.25, 0, 0], exposureAdapt: [0, 0, 0, 0] }, textures: { textureSampler: (uv) => (seen.push(uv), [uv[0] * 4, 0, 0, 1]) } })
      .fn("exposureReduceKernel")([0.5, 0.5]) as number[];
    expect(seen).toHaveLength(4);
    expect(out[0]).toBeCloseTo(2); // the taps at x = 0.25 and 0.75 average to the centre
  });

  it("come as WebGPU compute shaders: a 64-bin histogram and a percentile average adapted into a 1×1 texture", () => {
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain(`array<atomic<u32>, ${EXPOSURE_HISTOGRAM_BINS}>`);
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain("@compute @workgroup_size(16, 16, 1)");
    expect(EXPOSURE_ADAPT_WGSL).toContain("texture_storage_2d<rgba16float, write>");
    expect(EXPOSURE_ADAPT_WGSL).toContain("fn exposureAdaptEv(");
    expect(EXPOSURE_ADAPT_WGSL).toContain("bins[li] = 0u;"); // cleared for the next frame
  });
});

describe("light units", () => {
  it("apply only to the light types that take them", () => {
    expect(effectiveLightUnit("directional", "lux")).toBe("lux");
    expect(effectiveLightUnit("point", "lux")).toBe("legacy");
    expect(effectiveLightUnit("spot", "candela")).toBe("candela");
    expect(effectiveLightUnit("area", "candela")).toBe("legacy");
    expect(effectiveLightUnit("area", "nits")).toBe("nits");
    expect(effectiveLightUnit("ambient", "lumen")).toBe("legacy");
  });

  it("turn into the shader's scale: lux, candela and nits as they are; lumen over the sphere or the emitting rectangle", () => {
    expect(lightIntensityScale("directional", "lux")).toBe(1);
    expect(lightIntensityScale("spot", "candela")).toBe(1);
    expect(lightIntensityScale("area", "nits", 2, 3)).toBe(1);
    expect(lightIntensityScale("point", "lumen")).toBeCloseTo(1 / (4 * Math.PI));
    expect(lightIntensityScale("spot", "lumen")).toBeCloseTo(1 / (4 * Math.PI));
    expect(lightIntensityScale("area", "lumen", 2, 0.5)).toBeCloseTo(1 / Math.PI);
    expect(lightIntensityScale("area", "lumen", 0, 1)).toBe(1); // no area to spread over
    expect(lightIntensityScale("point", "legacy")).toBe(1);
  });

  it("are mixed when legacy and physical lights share a World (ambient lights don't count)", () => {
    expect(mixesLightUnits([{ type: "directional", unit: "lux" }, { type: "point", unit: "lumen" }])).toBe(false);
    expect(mixesLightUnits([{ type: "directional", unit: "lux" }, { type: "point", unit: "legacy" }])).toBe(true);
    expect(mixesLightUnits([{ type: "directional", unit: "lux" }, { type: "ambient", unit: "legacy" }])).toBe(false);
    expect(mixesLightUnits([{ type: "point", unit: "lux" }, { type: "spot", unit: "legacy" }])).toBe(false); // lux on a point light reads as legacy
  });
});
