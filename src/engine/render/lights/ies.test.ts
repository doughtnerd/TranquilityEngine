// ADR 0688: `.ies` (LM-63) profiles read into a renderer-neutral profile, and the spot row a renderer uploads.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { iesSpotRow, parseIes, sampleIes } from "./ies";

const downlight = readFileSync(new URL("./fixtures/downlight.ies", import.meta.url), "utf8");

describe("parseIes", () => {
  it("reads the header, angles and candela table, scaled by the candela multiplier", () => {
    const p = parseIes(downlight);
    expect(p.version).toBe("IESNA:LM-63-2002");
    expect(p.photometricType).toBe(1);
    expect(p.lumens).toBe(1000);
    expect(p.verticalAngles).toEqual([0, 22.5, 45, 67.5, 90]);
    expect(p.horizontalAngles).toEqual([0]);
    expect([...p.candela]).toEqual([1000, 800, 400, 100, 0]); // × 2.0
    expect(p.maxCandela).toBe(1000);
    expect(p.problems).toEqual([]);
  });

  it("interpolates between angles and is dark past the last vertical angle", () => {
    const p = parseIes(downlight);
    expect(sampleIes(p, 0, 0)).toBe(1000);
    expect(sampleIes(p, 11.25, 123)).toBeCloseTo(900); // axially symmetric: any horizontal angle
    expect(sampleIes(p, 120, 0)).toBe(0);
  });

  it("folds horizontal angles by the file's symmetry (quadrant: last angle 90)", () => {
    const text = ["IESNA91", "TILT=NONE", "1 -1 1 2 2 1 2 0 0 0", "1 1 10", "0 90", "0 90", "100 0", "300 0"].join("\n");
    const p = parseIes(text);
    expect(sampleIes(p, 0, 0)).toBe(100);
    expect(sampleIes(p, 0, 90)).toBe(300);
    expect(sampleIes(p, 0, 270)).toBe(300); // mirrored into the quadrant
    expect(sampleIes(p, 0, 180)).toBe(100);
    expect(sampleIes(p, 0, 45)).toBe(200);
  });

  it("reads past a TILT=INCLUDE table, saying it is ignored, and pads a short candela table", () => {
    const text = ["IESNA:LM-63-1995", "TILT=INCLUDE", "1", "2", "0 90", "1 0.5", "1 1000 1 3 1 1 2 0 0 0", "1 1 10", "0 45 90", "0", "10 5"].join("\n");
    const p = parseIes(text, "lamp.ies");
    expect([...p.candela]).toEqual([10, 5, 0]);
    expect(p.problems).toHaveLength(2);
    expect(p.problems[0]).toMatch(/^lamp\.ies: the TILT table is ignored/);
    expect(p.problems[1]).toMatch(/2 of its 3 values/);
  });

  it("refuses a file without a TILT line or with too few numbers", () => {
    expect(() => parseIes("hello\nworld", "x.ies")).toThrow(/x\.ies: no TILT= line/);
    expect(() => parseIes("TILT=NONE\n1 1000 1 5", "x.ies")).toThrow(/ends before its header/);
    expect(() => parseIes("TILT=NONE\n1 1000 1 2 1 1 2 0 0 0\n1 1 1\n0 abc", "x.ies")).toThrow(/line 4: "abc"/);
  });
});

describe("iesSpotRow", () => {
  it("gives relative intensity from the axis (1) out to straight back, one sample per degree", () => {
    const row = iesSpotRow(parseIes(downlight));
    expect(row).toHaveLength(180);
    const at = (deg: number) => 1000 - (200 * deg) / 22.5; // the table's first span, 1000 → 800 cd
    expect(row[0]).toBe(1); // the brightest sample, at 0.5°
    expect(row[1]).toBeCloseTo(at(1.5) / at(0.5), 5);
    expect(row[45]).toBeLessThan(row[22]);
    expect(row[100]).toBe(0); // past 90°: nothing behind a downlight
  });

  it("writes into the array it's given, at that array's resolution", () => {
    const out = new Float32Array(4);
    expect(iesSpotRow(parseIes(downlight), out)).toBe(out);
    expect(out[3]).toBe(0);
  });
});
