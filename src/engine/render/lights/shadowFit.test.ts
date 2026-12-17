import { describe, expect, it } from "vitest";
import { fitDirectionalShadow, type ShadowFitInput } from "./shadowFit";

const base: ShadowFitInput = { eye: [0, 2, 0], forward: [0, 0, 1], fovY: Math.PI / 3, aspect: 16 / 9, distance: 30, maxWidth: 250, direction: [0.9945, -0.1045, 0], mapSize: 1024 };

describe("fitDirectionalShadow", () => {
  it("covers the camera's view out to the shadow distance, ahead of the camera", () => {
    const { center, half } = fitDirectionalShadow(base);
    const tanV = Math.tan(Math.PI / 6), tanH = tanV * (16 / 9);
    // Every far corner of the frustum slice lies inside the sphere the box is fitted to.
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const corner = [sx * 30 * tanH, 2 + sy * 30 * tanV, 30];
      const texel = (half * 2) / 1024;
      expect(Math.hypot(corner[0] - center[0], corner[1] - center[1], corner[2] - center[2])).toBeLessThanOrEqual(half + 2 * texel);
    }
    expect(center[2]).toBeGreaterThan(10);
    expect(half).toBeLessThan(40);
  });

  it("is at most the Light's shadow area wide", () => {
    expect(fitDirectionalShadow({ ...base, distance: 500, maxWidth: 100 }).half).toBe(50);
  });

  it("snaps the centre to whole texels across the light's view, so small camera moves don't move the map", () => {
    const a = fitDirectionalShadow(base);
    const b = fitDirectionalShadow({ ...base, eye: [0.001, 2, 0] });
    const texel = (a.half * 2) / 1024;
    // Across the light (its view's right and up), centres are whole texels apart: here, the same.
    const across = (c: number[]) => [c[2], c[0] * 0.1045 + c[1] * 0.9945];
    const [ax, ay] = across(a.center), [bx, by] = across(b.center);
    expect(Math.abs(ax - bx) % texel).toBeCloseTo(0, 6);
    expect(Math.abs(ay - by) % texel < 1e-6 || texel - (Math.abs(ay - by) % texel) < 1e-6).toBe(true);
  });

  it("writes into a given fit, as it would make a new one (the lighting rig keeps its fit, W1-A)", () => {
    const out = { center: [0, 0, 0] as [number, number, number], half: 0 };
    for (const input of [base, { ...base, direction: [0, -1, 0] as const }, { ...base, eye: [3.5, 1, -2] as const, maxWidth: 20 }]) {
      const center = out.center;
      expect(fitDirectionalShadow(input, out)).toBe(out);
      expect(out.center).toBe(center);
      expect(out).toEqual(fitDirectionalShadow(input));
    }
  });

  it("handles a light pointing straight down", () => {
    const { center, half } = fitDirectionalShadow({ ...base, direction: [0, -1, 0] });
    expect(center.every(Number.isFinite)).toBe(true);
    expect(half).toBeGreaterThan(0);
  });
});
