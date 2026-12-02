// ADR 0674: the scene view's transparent overdraw view. The draws' output and the finish pass's ramp are
// checked by running their shader sources (KSL, ADR 0250: the same text the material plugin, the kernel
// particle draws and the finish pass compile to WGSL and GLSL) as JavaScript.
import { describe, expect, it } from "vitest";
import { OVERDRAW_FINISH, OVERDRAW_GREY, OVERDRAW_OUTPUT, OVERDRAW_RAMP, OVERDRAW_STEP, overdrawCss } from "../render/overdraw";

const finish = OVERDRAW_FINISH.js();
const ramp = (n: number) => finish.fn("mycoOverdrawRamp")(n) as number[];
const view = (source: number[], backdrop = [0, 0, 0, 0]) => finish.fn("mycoOverdrawView")(source, backdrop) as number[];
const out = (c: number[], defines: string[], on = true) =>
  OVERDRAW_OUTPUT.js({ defines, uniforms: { mycoOverdraw: [on ? 1 : 0, 0, 0, 0] } }).fn("mycoOverdrawOut")(c) as number[];

const close = (a: number[], b: readonly number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 6));

describe("the overdraw ramp (ADR 0674)", () => {
  it("shows each stop's colour at its count: 1 dark blue, 4 green, 8 yellow, 16 red, 32 white", () => {
    expect(OVERDRAW_RAMP.map((s) => s.count)).toEqual([1, 4, 8, 16, 32]);
    for (const s of OVERDRAW_RAMP) close(ramp(s.count), s.color);
    const [blue, green, yellow, red, white] = OVERDRAW_RAMP.map((s) => s.color);
    expect(blue![2]).toBeGreaterThan(blue![0]! + blue![1]!); // blue, and dark
    expect(Math.max(...blue!)).toBeLessThan(0.5);
    expect(green![1]).toBeGreaterThan(Math.max(green![0]!, green![2]!));
    expect(Math.min(yellow![0]!, yellow![1]!)).toBeGreaterThan(yellow![2]! + 0.5);
    expect(red![0]).toBeGreaterThan(red![1]! + red![2]! + 0.5);
    expect(white).toEqual([1, 1, 1]);
  });

  it("is linear between stops and white from 32 layers up", () => {
    const [, green, yellow] = OVERDRAW_RAMP.map((s) => s.color);
    close(ramp(6), green!.map((g, i) => (g + yellow![i]!) / 2));
    close(ramp(33), [1, 1, 1]);
    close(ramp(500), [1, 1, 1]);
  });

  it("reads the count back from the red channel, rounding a target's quantisation", () => {
    for (const n of [1, 2, 7, 31, 32]) expect(finish.fn("mycoOverdrawCount")([n * OVERDRAW_STEP, 0, 0, 0])).toBe(n);
    // An 8-bit target stores each layer's step as 8/255, a little over 1/32.
    expect(finish.fn("mycoOverdrawCount")([(3 * 8) / 255, 0, 0, 0])).toBe(3);
    expect(finish.fn("mycoOverdrawCount")([0, 0.2, 0, 1])).toBe(0);
  });

  it("shows covered pixels through the ramp and the rest as their grey, the editor backdrop darkened the same way", () => {
    close(view([4 * OVERDRAW_STEP, 0.1, 0, 1]), [...OVERDRAW_RAMP[1]!.color, 1]);
    close(view([0, 0.1, 0, 1]), [0.1, 0.1, 0.1, 1]);
    close(view([0, 0, 0, 0]), [0, 0, 0, 0]); // nothing drawn, no backdrop: transparent
    close(view([0, 0, 0, 0], [1, 1, 1, 1]), [OVERDRAW_GREY, OVERDRAW_GREY, OVERDRAW_GREY, 1]);
    close(view([0, 0.1, 0, 1], [1, 1, 1, 1]), [0.1, 0.1, 0.1, 1]); // opaque covers the backdrop
  });

  it("gives the legend the ramp's colours as CSS", () => {
    expect(overdrawCss([1, 1, 1])).toBe("rgb(255, 255, 255)");
    expect(overdrawCss([0.95, 0.1, 0.05])).toBe("rgb(242, 26, 13)");
  });
});

describe("the draws' overdraw output (ADR 0674)", () => {
  it("counts a transparent layer: a constant in red, nothing else, whatever its colour", () => {
    expect(out([0.3, 0.9, 0.2, 0.5], ["MYCO_OVERDRAW_TRANSPARENT"])).toEqual([OVERDRAW_STEP, 0, 0, 0]);
    expect(out([0, 0, 0, 0], ["MYCO_OVERDRAW_TRANSPARENT"])).toEqual([OVERDRAW_STEP, 0, 0, 0]);
  });

  it("darkens opaque geometry to greyscale at 25%, in green, opaque", () => {
    close(out([1, 1, 1, 1], []), [0, OVERDRAW_GREY, 0, 1]);
    close(out([1, 0, 0, 1], []), [0, 0.2126 * OVERDRAW_GREY, 0, 1]);
    close(out([4, 4, 4, 1], []), [0, OVERDRAW_GREY, 0, 1]); // HDR clamps
  });

  it("leaves the colour alone for any other camera (the uniform is off)", () => {
    expect(out([0.3, 0.9, 0.2, 0.5], ["MYCO_OVERDRAW_TRANSPARENT"], false)).toEqual([0.3, 0.9, 0.2, 0.5]);
    expect(out([0.3, 0.9, 0.2, 1], [], false)).toEqual([0.3, 0.9, 0.2, 1]);
  });

  it("compiles to WGSL and GLSL", () => {
    for (const d of ["wgsl", "glsl"] as const) {
      expect(OVERDRAW_OUTPUT.text(d)).toContain("mycoOverdrawOut");
      expect(OVERDRAW_FINISH.text(d)).toContain("mycoOverdrawView");
    }
    expect(OVERDRAW_OUTPUT.text("wgsl")).toContain("uniforms.mycoOverdraw");
    expect(OVERDRAW_OUTPUT.text("glsl", { declarations: "omit" })).not.toContain("uniform vec4 mycoOverdraw");
  });
});
