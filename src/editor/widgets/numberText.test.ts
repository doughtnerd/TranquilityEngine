// Typed number text (ADR 0584): one rule for the Inspector's number boxes and the settings panels' number fields.
import { describe, expect, it } from "vitest";
import { parseNumberText } from "./numberText";

describe("parseNumberText", () => {
  it("parses numbers and simple arithmetic, rejecting anything else", () => {
    expect(parseNumberText("1.5")).toBe(1.5);
    expect(parseNumberText(" 2*3 ")).toBe(6);
    expect(parseNumberText("-4/2")).toBe(-2);
    expect(parseNumberText("1e3")).toBe(1000);
    expect(parseNumberText("")).toBeNull();
    expect(parseNumberText("   ")).toBeNull();
    expect(parseNumberText("abc")).toBeNull();
    expect(parseNumberText("alert(1)")).toBeNull();
    expect(parseNumberText("pi / 2")).toBeCloseTo(Math.PI / 2, 12);
    expect(parseNumberText("-π")).toBeCloseTo(-Math.PI, 12);
    expect(parseNumberText("pie")).toBeNull();
    expect(parseNumberText("1/0")).toBeNull();
    expect(parseNumberText("0/0")).toBeNull();
    expect(parseNumberText("0x10")).toBeNull();
  });

  it("reads leading zeros as decimal, never octal", () => {
    expect(parseNumberText("010")).toBe(10);
    expect(parseNumberText("0123")).toBe(123);
    expect(parseNumberText("08")).toBe(8);
    expect(parseNumberText("2*010")).toBe(20);
    expect(parseNumberText("0.05")).toBe(0.05);
    expect(parseNumberText("1.05")).toBe(1.05);
    expect(parseNumberText("100")).toBe(100);
    expect(parseNumberText("1e-05")).toBe(0.00001);
  });

  it("takes a decimal comma when there's no point, and a typographic minus", () => {
    expect(parseNumberText("1,5")).toBe(1.5);
    expect(parseNumberText("-0,25")).toBe(-0.25);
    expect(parseNumberText("1,5*2")).toBe(3);
    expect(parseNumberText("−3")).toBe(-3);
    expect(parseNumberText("1,000.5")).toBeNull(); // a point and a comma: not a number we can read safely
    expect(parseNumberText("1,2,3")).toBeNull();
  });
});
