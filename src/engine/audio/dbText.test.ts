import { describe, expect, it } from "vitest";
import { SILENCE_DB } from "./decibels";
import { NO_FLOOR, formatDb } from "./dbText";

describe("the one dB text rule (ADR 0481)", () => {
  it("signs a figure with a real minus, one decimal, and the unit", () => {
    expect([formatDb(3), formatDb(-6.5), formatDb(0), formatDb(-6.0206)]).toEqual(["+3.0 dB", "−6.5 dB", "0.0 dB", "−6.0 dB"]);
    expect(formatDb(-12, { unit: "dBFS" })).toBe("−12.0 dBFS");
    expect(formatDb(-6, { unit: "" })).toBe("−6.0");
    expect([formatDb(-18.25), formatDb(18.25)]).toEqual(["−18.3 dB", "+18.3 dB"]);
  });

  it("never writes a negative zero: a figure that rounds to zero is unsigned", () => {
    expect([formatDb(-0.04), formatDb(-0), formatDb(0.04)]).toEqual(["0.0 dB", "0.0 dB", "0.0 dB"]);
    expect(formatDb(-0.04, { trim: true })).toBe("0 dB");
    expect(formatDb(-0.4, { decimals: 0 })).toBe("0 dB");
  });

  it("trims trailing zeros when asked: the playlist and occlusion style", () => {
    expect([formatDb(-4, { trim: true }), formatDb(2.5, { trim: true }), formatDb(-9.04, { trim: true })]).toEqual(["−4 dB", "+2.5 dB", "−9 dB"]);
  });

  it("reads silence as −∞ before the unit: −Infinity, NaN, and at or below the decibel law's floor", () => {
    expect([formatDb(-Infinity), formatDb(NaN), formatDb(SILENCE_DB), formatDb(-200)]).toEqual(["−∞ dB", "−∞ dB", "−∞ dB", "−∞ dB"]);
    expect(formatDb(SILENCE_DB + 0.5)).toBe("−59.5 dB");
    expect(formatDb(-Infinity, { trim: true })).toBe("−∞ dB");
    expect(formatDb(-Infinity, { unit: "" })).toBe("−∞");
    expect(formatDb(Infinity)).toBe("+∞ dB");
  });

  it("without a floor, only true silence reads −∞: a sum or a measurement under −60 is still a figure", () => {
    expect([formatDb(-70, NO_FLOOR), formatDb(-200, NO_FLOOR), formatDb(-Infinity, NO_FLOOR)]).toEqual(["−70.0 dB", "−200.0 dB", "−∞ dB"]);
    expect(formatDb(-130, { trim: true, floor: -120 })).toBe("−∞ dB");
  });
});
