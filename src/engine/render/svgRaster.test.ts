import { describe, expect, it } from "vitest";
import { svgForRaster } from "./svgRaster";

describe("svgForRaster (ADR 0430)", () => {
  it("sizes the root to the raster, keeping its viewBox, and sets currentColor", () => {
    const out = svgForRaster(`<svg viewBox="0 0 10 10" width="5" height="5" color="red"><path/></svg>`, "rgba(0, 0, 0, 1)", 20.4, 9.6);
    expect(out).toBe(`<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg" width="20" height="10" color="rgba(0, 0, 0, 1)"><path/></svg>`);
  });

  it("makes a viewBox from the size it had, so it scales rather than crops", () => {
    const out = svgForRaster(`<svg xmlns="http://www.w3.org/2000/svg" width='24' height='12'/>`, "blue", 48, 24);
    expect(out).toBe(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12" width="48" height="24" color="blue"/>`);
  });

  it("leaves markup without an svg root as it is, and never sizes below one pixel", () => {
    expect(svgForRaster("<div/>", "red", 10, 10)).toBe("<div/>");
    expect(svgForRaster("<svg></svg>", "red", 0, 0)).toBe(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" color="red"></svg>`);
  });
});
