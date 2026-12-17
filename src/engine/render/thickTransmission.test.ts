// ADR 0785 §5.3: thick transmission's thickness from a shadow map, the rules run as JavaScript (the same KSL the skin
// material compiles), against maps made the way each kind of light makes them.
import { describe, expect, it } from "vitest";
import { THICK_TRANSMISSION_RULES } from "./thickTransmission";

const js = THICK_TRANSMISSION_RULES.js();
const perspective = js.fn("mycoThickPerspective") as (lightClip: number[], pixelClip: number[], mapDepth: number, span: number) => number;
const ortho = js.fn("mycoThickOrtho") as (pixelDepth: number, mapDepth: number, unitsPerDepth: number) => number;
const distanceRule = js.fn("mycoThickDistance") as (pixelDistance: number, mapValue: number, depthValues: number[]) => number;
const choose = js.fn("mycoThickChoose") as (fromMap: number, minimum: number) => number;

/** A light looking down +z from the origin: clip = (x·s, y·s, a·z + b, z), the projection's depth row `a`, `b`. */
const clip = (p: readonly [number, number, number], a: number, b: number): number[] => [p[0] * 1.2, p[1] * 1.2, a * p[2] + b, p[2]];
const light = (a: number, b: number): number[] => clip([0, 0, 0], a, b);
const depthAt = (p: readonly [number, number, number], a: number, b: number): number => { const c = clip(p, a, b); return c[2]! / c[3]!; };
const len = (p: readonly number[]): number => Math.hypot(...p);

// Depth rows: WebGPU's 0–1 (near 0.1, far 100), reversed (1 at the near plane), reversed with an infinite far plane.
const N = 0.1, F = 100;
const PROJECTIONS: [string, number, number][] = [
  ["0–1", F / (F - N), (-N * F) / (F - N)],
  ["reversed", -N / (F - N), (N * F) / (F - N)],
  ["reversed, infinite", 0, N],
];

describe("thick transmission's thickness from shadow maps (ADR 0785 §5.3)", () => {
  for (const [name, a, b] of PROJECTIONS) {
    it(`a spot light's map (${name}): the distance from where the light first met the object to the pixel`, () => {
      const pixel = [1, -0.5, 5] as const;
      const first = [0.6, -0.3, 3] as const; // on the ray from the light to the pixel, 3/5 of the way
      expect(perspective(light(a, b), clip(pixel, a, b), depthAt(first, a, b), len(pixel))).toBeCloseTo(0.4 * len(pixel), 4);
      // The pixel is itself the first surface (or the first is past it, within the map's bias): no thickness.
      expect(perspective(light(a, b), clip(pixel, a, b), depthAt(pixel, a, b), len(pixel))).toBeCloseTo(0, 5);
      expect(perspective(light(a, b), clip(pixel, a, b), depthAt([1.2, -0.6, 6], a, b), len(pixel))).toBe(0);
    });
  }

  it("a degenerate ray gives no thickness (-1): the material keeps the thickness map's", () => {
    // Reversed infinite depth along the ray tends to 0: a map depth of 0 is never met.
    expect(perspective([0, 0, N, 0], [0, 0, N, 5], 0, 5)).toBe(-1);
    // A first surface behind the light.
    expect(perspective([0, 0, N, 0], [0, 0, N, 5], 2 * N / 5, 5)).toBeGreaterThanOrEqual(0);
    expect(perspective([0, 0, N, 0], [0, 0, N, 5], -N, 5)).toBe(-1);
  });

  it("a directional map: the depth difference times world units per unit of depth, either way round", () => {
    expect(ortho(0.6, 0.5, 20)).toBeCloseTo(2, 6);
    expect(ortho(0.4, 0.5, -20)).toBeCloseTo(2, 6); // reversed depth: depth falls along the light
    expect(ortho(0.5, 0.6, 20)).toBe(0); // the first surface behind the pixel
  });

  it("a point light's cube: Babylon's distance metric against the pixel's distance", () => {
    const depthValues = [0.1, 50.1]; // (near, near + far): metric = (distance + x) / y
    const metric = (d: number) => (d + depthValues[0]!) / depthValues[1]!;
    expect(distanceRule(7, metric(4), depthValues)).toBeCloseTo(3, 5);
    expect(distanceRule(4, metric(4.2), depthValues)).toBe(0);
  });

  it("chooses the map's thickness, no thinner than the profile's thinnest, or -1 where the map can't say", () => {
    expect(choose(-1, 0.001)).toBe(-1);
    expect(choose(0.0005, 0.001)).toBe(0.001);
    expect(choose(0.01, 0.001)).toBe(0.01);
  });

  it("compiles to both shading languages", () => {
    for (const dialect of ["wgsl", "glsl"] as const) {
      const text = THICK_TRANSMISSION_RULES.text(dialect);
      for (const name of ["mycoThickPerspective", "mycoThickOrtho", "mycoThickDistance", "mycoThickChoose"]) expect(text).toContain(name);
    }
  });
});
