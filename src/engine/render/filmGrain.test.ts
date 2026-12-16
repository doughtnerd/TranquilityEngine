import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyGrain,
  FILM_GRAIN_DEFAULT_INTENSITY,
  FILM_GRAIN_DEFAULT_RESPONSE,
  FILM_GRAIN_KSL,
  FILM_GRAIN_PRESETS,
  FILM_GRAIN_SOURCE,
  FILM_GRAIN_TYPES,
  grainLuma,
  grainNoise,
  grainResponse,
  grainSeed,
  grainSize,
  grainTextureOffset,
} from "./filmGrain";

afterEach(() => vi.restoreAllMocks());

describe("film grain (ADR 0785 §4.5)", () => {
  it("has HDRP's choices and the record's preset sizes and defaults", () => {
    expect(FILM_GRAIN_TYPES).toEqual(["off", "fine", "medium", "large", "custom"]);
    expect(FILM_GRAIN_PRESETS).toEqual({ fine: 1, medium: 1.5, large: 2.5 });
    expect([FILM_GRAIN_DEFAULT_INTENSITY, FILM_GRAIN_DEFAULT_RESPONSE]).toEqual([0.3, 0.8]);
  });

  it("grainSize scales each preset with the output's height (1080p as given, 4K twice)", () => {
    for (const type of ["fine", "medium", "large"] as const) {
      expect(grainSize(type, 1080)).toBeCloseTo(FILM_GRAIN_PRESETS[type], 12);
      expect(grainSize(type, 2160)).toBeCloseTo(2 * FILM_GRAIN_PRESETS[type], 12);
      expect(grainSize(type, 540)).toBeCloseTo(FILM_GRAIN_PRESETS[type] / 2, 12);
    }
  });

  it("grainResponse: 1 at response 0; 1 − √luma at response 1; between, a lerp", () => {
    for (const luma of [0, 0.04, 0.25, 0.5, 1]) {
      expect(grainResponse(luma, 0)).toBe(1);
      expect(grainResponse(luma, 1)).toBeCloseTo(1 - Math.sqrt(luma), 12);
      expect(grainResponse(luma, 0.8)).toBeCloseTo(0.2 * 1 + 0.8 * (1 - Math.sqrt(luma)), 12);
    }
    expect(grainResponse(2, 1)).toBe(0);
    expect(grainResponse(-1, 1)).toBe(1);
    expect(grainLuma(1, 1, 1)).toBeCloseTo(1, 12);
    expect(grainLuma(2, 2, 2)).toBe(1);
    expect(grainLuma(0, 1, 0)).toBeCloseTo(0.7152, 12);
  });

  it("applyGrain: grain 0.5 changes nothing; black stays black; the change is c × (grain − 0.5) × 2 × intensity × response", () => {
    expect(applyGrain(0.4, 0.5, 0.3, 0.4, 0.8)).toBe(0.4);
    expect(applyGrain(0, 1, 1, 0, 0.8)).toBe(0);
    expect(applyGrain(0, 0, 1, 0.5, 0)).toBe(0);
    const c = 0.36;
    const luma = 0.36;
    const response = 0.8;
    const r = 0.2 + 0.8 * (1 - Math.sqrt(luma));
    expect(applyGrain(c, 0.9, 0.3, luma, response)).toBeCloseTo(c + c * (0.9 - 0.5) * 2 * 0.3 * r, 12);
    expect(applyGrain(c, 0.1, 0.3, luma, response)).toBeCloseTo(c - c * 0.4 * 2 * 0.3 * r, 12);
    // intensity 0 is off; white at response 1 takes no grain
    expect(applyGrain(c, 1, 0, luma, response)).toBe(c);
    expect(applyGrain(1, 1, 1, 1, 1)).toBe(1);
    // brighter pixels get less
    expect(applyGrain(0.8, 1, 0.5, 0.8, 1) / 0.8 - 1).toBeLessThan(applyGrain(0.1, 1, 0.5, 0.1, 1) / 0.1 - 1);
  });

  it("grainSeed and grainTextureOffset are the same for the same frame and differ between frames", () => {
    const random = vi.spyOn(Math, "random");
    expect(grainSeed(12)).toBe(grainSeed(12));
    expect(grainSeed(12)).not.toBe(grainSeed(13));
    const seeds = new Set<number>();
    for (let f = 0; f < 200; f++) seeds.add(grainSeed(f));
    expect(seeds.size).toBe(200);
    for (const f of [0, 1, 65535, 65536, 1e9, -3, 3.7, NaN, Infinity]) {
      const s = grainSeed(f);
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(65536);
    }
    const a = [0, 0];
    const b = [0, 0];
    grainTextureOffset(5, 256, a);
    grainTextureOffset(5, 256, b);
    expect(b).toEqual(a);
    const offsets = new Set<string>();
    for (let f = 0; f < 100; f++) {
      grainTextureOffset(f, 256, a);
      expect(a[0]).toBeGreaterThanOrEqual(0);
      expect(a[0]).toBeLessThan(256);
      expect(a[1]).toBeGreaterThanOrEqual(0);
      expect(a[1]).toBeLessThan(256);
      expect(Number.isInteger(a[0]!) && Number.isInteger(a[1]!)).toBe(true);
      offsets.add(`${a[0]},${a[1]}`);
    }
    expect(offsets.size).toBeGreaterThan(90);
    // seeded from the frame index only: no randomness, no clock
    expect(random).not.toHaveBeenCalled();
  });

  it("grainNoise is in 0–1, uniform enough over a tile, and the same for the same pixel and seed", () => {
    const random = vi.spyOn(Math, "random");
    for (const size of [1, 1.5, 2.5, 8]) {
      const bins = new Array<number>(8).fill(0);
      let sum = 0;
      let lo = 1;
      let hi = 0;
      const N = 128;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const v = grainNoise(x, y, size, 7);
          expect(grainNoise(x, y, size, 7)).toBe(v);
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
          sum += v;
          bins[Math.min(7, Math.floor(v * 8))]!++;
        }
      }
      expect(lo, `size ${size}`).toBeGreaterThanOrEqual(0);
      expect(hi, `size ${size}`).toBeLessThan(1);
      expect(sum / (N * N), `size ${size}`).toBeCloseTo(0.5, 1);
      if (size === 1) for (const b of bins) expect(Math.abs(b / (N * N) - 0.125)).toBeLessThan(0.02);
    }
    // another seed is another field; a larger cell is a smoother one
    expect(grainNoise(10, 20, 1, 1)).not.toBe(grainNoise(10, 20, 1, 2));
    const roughness = (size: number) => {
      let d = 0;
      for (let x = 0; x < 200; x++) d += Math.abs(grainNoise(x + 1, 5, size, 3) - grainNoise(x, 5, size, 3));
      return d / 200;
    };
    expect(roughness(8)).toBeLessThan(roughness(1) / 2);
    // continuous across cell borders
    expect(Math.abs(grainNoise(7.999, 3, 8, 3) - grainNoise(8.001, 3, 8, 3))).toBeLessThan(0.01);
    expect(random).not.toHaveBeenCalled();
  });

  describe("the KSL twins (FILM_GRAIN_KSL) match these mirrors through shaderSource's JS evaluation", () => {
    const js = FILM_GRAIN_SOURCE.js();

    it("mycoGrainNoise equals grainNoise", () => {
      const k = js.fn(FILM_GRAIN_KSL.noise);
      for (const size of [1, 1.5, 2.5, 6]) {
        for (const seed of [0, 1, 4242, 65535]) {
          for (const [x, y] of [[0, 0], [1, 0], [17, 33], [1919, 1079], [250, 7]] as const) {
            expect(k([x, y], size, seed) as number).toBeCloseTo(grainNoise(x, y, size, seed), 12);
          }
        }
      }
    });

    it("mycoFilmGrain equals applyGrain per channel", () => {
      const k = js.fn(FILM_GRAIN_KSL.apply);
      for (const c of [[0.2, 0.4, 0.6], [1, 1, 1], [0, 0, 0], [0.9, 0.1, 0.05]]) {
        for (const grain of [0, 0.3, 0.5, 0.95]) {
          for (const [intensity, response] of [[0.3, 0.8], [1, 0], [0.5, 1]] as const) {
            const out = k(c, grain, intensity, response) as number[];
            const luma = grainLuma(c[0]!, c[1]!, c[2]!);
            c.forEach((v, i) => expect(out[i]).toBeCloseTo(applyGrain(v, grain, intensity, luma, response), 12));
          }
        }
      }
    });

    it("the text translates to both languages", () => {
      for (const language of ["wgsl", "glsl"] as const) {
        const t = FILM_GRAIN_SOURCE.text(language);
        expect(t).toContain(FILM_GRAIN_KSL.noise);
        expect(t).toContain(FILM_GRAIN_KSL.apply);
      }
    });
  });
});
