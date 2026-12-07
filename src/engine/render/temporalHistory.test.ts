// When a camera's temporal anti-aliasing history resets (ADR 0685): on a cut (a teleport or a projection change), and,
// for the editor's scene view, on any change of view.
import { describe, expect, it } from "vitest";
import { CameraCutDetector, TAA_RESET_DISTANCE } from "./temporalHistory";

const identity = (): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const translated = (x: number, y: number, z: number): number[] => {
  const m = identity();
  m[12] = -x;
  m[13] = -y;
  m[14] = -z;
  return m;
};
const perspective = (fov: number): number[] => {
  const f = 1 / Math.tan(fov / 2);
  return [f / 1.5, 0, 0, 0, 0, f, 0, 0, 0, 0, 1.001, 1, 0, 0, -0.1, 0];
};

describe("a camera cut (ADR 0685)", () => {
  it("is the first pose a detector sees, and the first after it forgets", () => {
    const d = new CameraCutDetector();
    expect(d.step(0, 0, 0, identity(), perspective(1))).toBe(true);
    expect(d.step(0, 0, 0, identity(), perspective(1))).toBe(false);
    d.forget();
    expect(d.step(0, 0, 0, identity(), perspective(1))).toBe(true);
  });

  it("is a move of more than the reset distance in one frame, 5 m by default", () => {
    expect(TAA_RESET_DISTANCE).toBe(5);
    const d = new CameraCutDetector();
    d.step(0, 0, 0, translated(0, 0, 0), perspective(1));
    expect(d.step(3, 0, 4, translated(3, 0, 4), perspective(1))).toBe(false); // exactly 5 m: still a move
    expect(d.step(3, 0, 9.01, translated(3, 0, 9.01), perspective(1))).toBe(true);
    expect(d.step(3, 0, 10, translated(3, 0, 10), perspective(1), 0.5)).toBe(true); // a closer reset distance
  });

  it("is not a turn, which reprojection follows", () => {
    const d = new CameraCutDetector();
    d.step(0, 0, 0, identity(), perspective(1));
    const turned = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1];
    expect(d.step(0, 0, 0, turned, perspective(1))).toBe(false);
  });

  it("is a projection that changed (a zoom), but not float noise in it", () => {
    const d = new CameraCutDetector();
    d.step(0, 0, 0, identity(), perspective(1));
    const noisy = perspective(1).map((v) => v * (1 + 1e-7));
    expect(d.step(0, 0, 0, identity(), noisy)).toBe(false);
    expect(d.step(0, 0, 0, identity(), perspective(0.8))).toBe(true);
  });

  it("is any change of view with a reset distance of 0 (the editor's navigation), turning included", () => {
    const d = new CameraCutDetector();
    d.step(0, 0, 0, identity(), perspective(1), 0);
    expect(d.step(0, 0, 0, identity(), perspective(1), 0)).toBe(false); // still: the history builds up
    expect(d.step(0.01, 0, 0, translated(0.01, 0, 0), perspective(1), 0)).toBe(true);
    const turned = translated(0.01, 0, 0);
    turned[0] = 0.999;
    turned[2] = 0.04;
    expect(d.step(0.01, 0, 0, turned, perspective(1), 0)).toBe(true);
    expect(d.step(0.01, 0, 0, turned, perspective(1), 0)).toBe(false);
  });
});
