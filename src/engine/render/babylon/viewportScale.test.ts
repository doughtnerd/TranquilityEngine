import { describe, expect, it } from "vitest";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { bindViewportScale, relativeViewport, VIEWPORT_SCALE_KSL, VIEWPORT_SCALE_UNIFORMS, ViewportScale } from "./viewportScale";

/** An effect that keeps the float4 uniforms set on it. */
function effect() {
  const set: Record<string, number[]> = {};
  const e = { setFloat4: (name: string, x: number, y: number, z: number, w: number) => void (set[name] = [x, y, z, w]) };
  return { effect: e as unknown as Effect, set };
}

// ADR 0780 §2.1-2.2: max-size targets, a moving sub-rectangle, and the helpers passes read through.
describe("ViewportScale", () => {
  it("allocates at the max scale and draws all of it there", () => {
    const v = new ViewportScale();
    v.configure(1920, 1080, 2 / 3);
    expect([v.allocatedWidth, v.allocatedHeight]).toEqual([1280, 720]);
    expect([v.width, v.height, v.viewportWidth, v.viewportHeight]).toEqual([1280, 720, 1, 1]);
    expect(v.scale).toBeCloseTo(2 / 3, 12);
  });

  it("draws a smaller, even-pixel sub-rectangle below it, and remembers last frame's", () => {
    const v = new ViewportScale();
    v.configure(1920, 1080, 1);
    v.setScale(0.5);
    expect([v.width, v.height]).toEqual([960, 540]);
    expect([v.viewportWidth, v.viewportHeight]).toEqual([0.5, 0.5]);
    expect(v.previousScale).toBe(1);
    v.setScale(0.75);
    expect([v.width, v.height]).toEqual([1440, 810]);
    expect(v.previousScale).toBe(0.5);
    v.setScale(2); // above the max: the max
    expect(v.scale).toBe(1);
    expect([v.width, v.height]).toEqual([1920, 1080]);
  });

  it("binds this frame's and last frame's shares and the allocated texel", () => {
    const v = new ViewportScale();
    v.configure(1000, 500, 1);
    v.setScale(0.5);
    const { effect: e, set } = effect();
    bindViewportScale(e, v);
    expect(set.mycoViewport).toEqual([0.5, 0.5, 1, 1]);
    expect(set.mycoViewportTexel).toEqual([1 / 1000, 1 / 500, 1000, 500]);
    expect(VIEWPORT_SCALE_UNIFORMS).toEqual(Object.keys(set));
  });

  it("gives Babylon's passes the sub-rectangle as a relative viewport, read live", () => {
    const v = new ViewportScale();
    v.configure(1920, 1080, 1);
    const rect = relativeViewport(v);
    v.setScale(0.5);
    expect({ ...rect }).toEqual({ x: 0, y: 0, width: 0.5, height: 0.5 });
    v.setScale(0.75);
    expect([rect.width, rect.height]).toEqual([0.75, 0.75]);
  });

  it("starts its history again when configured (a graph build)", () => {
    const v = new ViewportScale();
    v.configure(800, 600, 1);
    v.setScale(0.5);
    v.configure(800, 600, 0.5);
    expect(v.previousScale).toBe(v.scale);
    const { effect: e, set } = effect();
    v.bind(e);
    expect(set.mycoViewport).toEqual([1, 1, 1, 1]);
  });
});

describe("the KSL helpers", () => {
  const uniforms = { mycoViewport: [0.5, 0.25, 1, 0.5], mycoViewportTexel: [1 / 100, 1 / 100, 100, 100] };
  const js = VIEWPORT_SCALE_KSL.js({ uniforms });
  it("map a whole-view UV into the sub-rectangle, half a texel inside it", () => {
    const view = js.fn("mycoViewUv");
    expect(view([0.5, 0.5])).toEqual([0.25, 0.125]);
    const corner = view([1, 1]) as number[];
    expect(corner[0]).toBeCloseTo(0.5 - 0.005, 9);
    expect(corner[1]).toBeCloseTo(0.25 - 0.005, 9);
    expect(view([0, 0])).toEqual([0.005, 0.005]);
  });
  it("map into last frame's sub-rectangle for history reads", () => {
    expect(js.fn("mycoPrevViewUv")([0.5, 0.5])).toEqual([0.5, 0.25]);
  });
  it("clamp with another texture's texel (a half-res target)", () => {
    const at = js.fn("mycoViewUvAt")([1, 1], [0.02, 0.02]) as number[];
    expect(at[0]).toBeCloseTo(0.49, 9);
    expect(at[1]).toBeCloseTo(0.24, 9);
    expect(js.fn("mycoPrevViewUvAt")([0, 0], [0.02, 0.02])).toEqual([0.01, 0.01]);
  });
  it("compile to WGSL and GLSL", () => {
    expect(VIEWPORT_SCALE_KSL.text("wgsl")).toContain("fn mycoViewUv(uv: vec2f) -> vec2f");
    expect(VIEWPORT_SCALE_KSL.text("glsl")).toContain("vec2 mycoViewUv(vec2 uv)");
  });
});
