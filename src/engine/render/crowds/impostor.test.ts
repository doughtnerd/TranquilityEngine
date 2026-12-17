// ADR 0786 §4.2, §4.4 (T24): the far tiers' rules, run as the JavaScript of the KSL the crowd draws compile.
import { describe, expect, it } from "vitest";
import { CROWD_FAR_RULES, IMPOSTOR_LAYOUT, impostorGrid, vatRowsPerFrame, vatWidth, VAT_MAX_WIDTH } from "./impostor";

const ksl = CROWD_FAR_RULES.js();
const f = <T>(name: string) => ksl.fn(name) as unknown as T;

describe("crowd far-tier rules (T24)", () => {
  it("addresses a vertex animation texture a vertex a texel, wrapping long meshes onto more rows a frame", () => {
    const texel = f<(v: number, frame: number, width: number, rows: number) => number[]>("crowdVatTexel");
    expect(texel(5, 0, 300, 1)).toEqual([5, 0]);
    expect(texel(5, 3, 300, 1)).toEqual([5, 3]);
    // 10,000 vertices at 4,096 a row: three rows a frame.
    expect(vatWidth(10000)).toBe(VAT_MAX_WIDTH);
    expect(vatRowsPerFrame(10000, VAT_MAX_WIDTH)).toBe(3);
    expect(texel(9000, 2, 4096, 3)).toEqual([9000 - 8192, 2 * 3 + 2]);
    expect(vatWidth(300)).toBe(300);
  });

  it("picks the impostor view from where the eye stands relative to the agent's heading", () => {
    const dir = f<(heading: number, toEye: number[], n: number) => number>("crowdImpostorDirection");
    // Agent facing +Z (heading 0), eye in front of it: view 0; to its left (−X) a quarter turn on.
    expect(dir(0, [0, 10], 8)).toBe(0);
    expect(dir(0, [10, 0], 8)).toBe(2);
    expect(dir(0, [0, -10], 8)).toBe(4);
    expect(dir(0, [-10, 0], 8)).toBe(6);
    // Turning the agent turns the view the other way; views centre on their direction (±22.5°).
    expect(dir(Math.PI / 2, [10, 0], 8)).toBe(0);
    expect(dir(0, [Math.tan((20 * Math.PI) / 180), 1], 8)).toBe(0);
    expect(dir(0, [Math.tan((25 * Math.PI) / 180), 1], 8)).toBe(1);
  });

  it("picks the frame by phase and lays tiles out clip, view, frame", () => {
    const frame = f<(p: number, n: number) => number>("crowdImpostorFrame");
    const tile = f<(c: number, d: number, fr: number, nd: number, nf: number) => number>("crowdImpostorTile");
    const rect = f<(t: number, cols: number, rows: number) => number[]>("crowdImpostorRect");
    expect([frame(0, 16), frame(0.5, 16), frame(0.999, 16), frame(1.25, 16)]).toEqual([0, 8, 15, 4]);
    expect(tile(0, 0, 0, 8, 16)).toBe(0);
    expect(tile(1, 2, 3, 8, 16)).toBe((1 * 8 + 2) * 16 + 3);
    expect(rect(5, 4, 2)).toEqual([0.25, 0.5, 0.25, 0.5]);
  });

  it("makes atlases near square in texels", () => {
    // Idle + walk: 2 clips × 8 views × 16 frames of 64 × 128.
    const tiles = 2 * IMPOSTOR_LAYOUT.directions * IMPOSTOR_LAYOUT.frames;
    const g = impostorGrid(tiles);
    expect(g.columns * g.rows).toBeGreaterThanOrEqual(tiles);
    const w = g.columns * IMPOSTOR_LAYOUT.tileWidth, h = g.rows * IMPOSTOR_LAYOUT.tileHeight;
    expect(Math.max(w, h) / Math.min(w, h)).toBeLessThan(1.5);
    expect(impostorGrid(1)).toEqual({ columns: 1, rows: 1 });
  });

  it("compiles to both shading languages", () => {
    for (const lang of ["wgsl", "glsl"] as const) {
      const text = CROWD_FAR_RULES.text(lang);
      for (const name of ["crowdVatTexel", "crowdImpostorDirection", "crowdImpostorFrame", "crowdImpostorTile", "crowdImpostorRect"]) expect(text).toContain(name);
      expect(text).not.toMatch(/\bK(F|U|V2|V4)\b/);
    }
  });
});
