// ADR 0722: colour grading after exposure, run as the JavaScript of the KSL the finish pass compiles (ADR 0250).
import { describe, expect, it } from "vitest";
import { COLOR_GRADE, MID_GREY, whiteBalanceCoefficients } from "./colorGrading";

const grade = COLOR_GRADE.js().fn("colorGrade") as (c: number[], grade: number[], balance: number[]) => number[];
/** brightness (stops), contrast, saturation, hue (degrees), temperature, tint. */
const run = (c: number[], { brightness = 0, contrast = 0, saturation = 0, hue = 0, temperature = 0, tint = 0 } = {}) =>
  grade(c, [brightness, contrast, saturation, (hue * Math.PI) / 180], whiteBalanceCoefficients(temperature, tint));

const close = (a: number[], b: number[], digits = 4) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, digits));

describe("colour grading (ADR 0722)", () => {
  it("leaves colour unchanged with every setting 0, bright HDR values included", () => {
    for (const c of [[0.18, 0.18, 0.18], [0.02, 0.5, 0.9], [12, 40, 3], [0, 0, 0]]) close(run(c), c, 3);
  });

  it("pivots contrast on mid grey (0.18): grey stays put, each stop away becomes 1 + contrast stops", () => {
    close(run([MID_GREY, MID_GREY, MID_GREY], { contrast: 0.5 }), [MID_GREY, MID_GREY, MID_GREY]);
    const twoStopsUp = MID_GREY * 4;
    close(run([twoStopsUp, twoStopsUp, twoStopsUp], { contrast: 0.5 }), [MID_GREY * 8, MID_GREY * 8, MID_GREY * 8], 3); // 2 stops → 3
    close(run([MID_GREY / 2, MID_GREY / 2, MID_GREY / 2], { contrast: -0.5 }), [MID_GREY / Math.SQRT2, MID_GREY / Math.SQRT2, MID_GREY / Math.SQRT2]);
  });

  it("is a slope, not a gain: a little contrast barely moves values near grey, whatever the light level was before exposure", () => {
    const c = run([0.2, 0.2, 0.2], { contrast: 0.06 })[0]!;
    expect(c).toBeGreaterThan(0.2);
    expect(c).toBeLessThan(0.202);
  });

  it("reads brightness in stops after exposure: +1 doubles, -1 halves, black stays black", () => {
    close(run([0.1, 0.2, 0.3], { brightness: 1 }), [0.2, 0.4, 0.6]);
    close(run([0.1, 0.2, 0.3], { brightness: -1 }), [0.05, 0.1, 0.15]);
    close(run([0, 0, 0], { brightness: 1 }), [0, 0, 0]);
  });

  it("desaturates to Rec. 709 luminance at saturation -1", () => {
    const [r, g, b] = run([1, 0.5, 0.25], { saturation: -1 });
    const luma = 0.2126 + 0.7152 * 0.5 + 0.0722 * 0.25;
    close([r!, g!, b!], [luma, luma, luma]);
  });

  it("white-balances: no change at 0, a positive temperature warms grey, a negative one cools it, a positive tint turns it magenta", () => {
    close(whiteBalanceCoefficients(0, 0), [1, 1, 1], 3);
    const warm = run([0.18, 0.18, 0.18], { temperature: 50 });
    expect(warm[0]! / warm[2]!).toBeGreaterThan(1.1);
    const cool = run([0.18, 0.18, 0.18], { temperature: -50 });
    expect(cool[2]! / cool[0]!).toBeGreaterThan(1.1);
    const magenta = run([0.18, 0.18, 0.18], { tint: 50 });
    expect(magenta[1]!).toBeLessThan(Math.min(magenta[0]!, magenta[2]!));
  });

  it("clamps the white balance to -100..100 and reads non-finite values as neutral", () => {
    expect(whiteBalanceCoefficients(500, -500)).toEqual(whiteBalanceCoefficients(100, -100));
    close(whiteBalanceCoefficients(NaN, Infinity), [1, 1, 1], 3);
  });
});
