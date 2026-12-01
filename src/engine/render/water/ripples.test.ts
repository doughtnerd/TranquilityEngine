// The water's detail ripples wrap their clock seamlessly (wave 31): the shader's own text, run as JavaScript (ADR 0250).
import { describe, expect, it } from "vitest";
import { RIPPLE_CELLS, RIPPLE_PERIOD, RIPPLE_SHADER, rippleTime } from "./ripples";
import { WAKE_GRAIN_PERIOD, WAKE_WAVE_PERIOD, wakeTimes } from "./wakeShader";

const program = RIPPLE_SHADER.js();
const noise = program.fn("mycoRippleNoise") as (p: number[]) => number[];
const slope = program.fn("mycoRippleSlope") as (rest: number[], t: number, detail: number) => number[];

const near = (a: number[], b: number[], digits: number) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));

describe("water ripples", () => {
  it("read the clock wrapped to their period, in doubles", () => {
    expect(rippleTime(12.5)).toBe(12.5);
    expect(rippleTime(RIPPLE_PERIOD + 3)).toBeCloseTo(3, 9);
    expect(rippleTime(-1)).toBeCloseTo(RIPPLE_PERIOD - 1, 9);
    expect(rippleTime(Number.NaN)).toBe(0);
  });

  // The hash reads the cell modulo RIPPLE_CELLS, so the noise repeats exactly, however far out: the shader's small
  // numbers stay small in f32. It used to hash the raw cell, whose rounding grows with the cell (and is far coarser in f32).
  it("repeat their noise every RIPPLE_CELLS cells, exactly, however far out", () => {
    for (const p of [[0.3, 0.7], [12.25, 63.5], [-4.6, 99.9]]) {
      const far = [p[0]! + RIPPLE_CELLS * 100_000, p[1]! - RIPPLE_CELLS * 70_000];
      near(noise(far), noise(p), 6);
    }
  });

  it("look the same just after the clock wraps as just before", () => {
    for (const rest of [[0, 0], [37.5, -12.25], [-410, 905]]) {
      const before = slope(rest, rippleTime(RIPPLE_PERIOD - 1e-3), 1);
      const after = slope(rest, rippleTime(RIPPLE_PERIOD + 1e-3), 1);
      near(after, before, 3);
      // The same as a clock that didn't wrap, a moment apart.
      near(slope(rest, rippleTime(1e-3), 1), slope(rest, -1e-3, 1), 3);
    }
  });
});

describe("wake times", () => {
  it("wrap the Kelvin waves at whole turns of their phases, and the grain at its own period", () => {
    // Around the old 10,000 s wrap, and around each new one, the waves' phases (3 and 2 rad/s) move on smoothly.
    for (const t of [10_000, WAKE_WAVE_PERIOD, WAKE_GRAIN_PERIOD, 3 * WAKE_WAVE_PERIOD]) {
      const [, a] = wakeTimes(t - 1e-3);
      const [, b] = wakeTimes(t + 1e-3);
      for (const k of [3, 2]) {
        expect(Math.cos(k * b)).toBeCloseTo(Math.cos(k * (a + 2e-3)), 6);
        expect(Math.sin(k * b)).toBeCloseTo(Math.sin(k * (a + 2e-3)), 6);
      }
    }
    const [grain, waves] = wakeTimes(WAKE_GRAIN_PERIOD + 5);
    expect(grain).toBeCloseTo(5, 9);
    expect(waves).toBeLessThan(WAKE_WAVE_PERIOD);
  });
});
