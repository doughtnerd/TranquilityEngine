// ADR 0786 §4.4–§4.5 (T18): the crowd kernels' decisions, run as the JavaScript of the very KSL they compile
// (`CROWD_RULES.js()`): clip sampling and blending, when a palette is made, culling, LOD slots and bins, occlusion.
import { describe, expect, it } from "vitest";
import { CROWD_TIER } from "./layout";
import { CROWD_LOD, CROWD_RULES } from "./rules";

const ksl = CROWD_RULES.js();
const f = <T>(name: string) => ksl.fn(name) as unknown as T;

describe("crowd rules (ADR 0786 §4.5, T18)", () => {
  it("samples a clip between the baked frames around its phase, looping", () => {
    const f0 = f<(p: number, n: number) => number>("crowdFrame0");
    const f1 = f<(p: number, n: number) => number>("crowdFrame1");
    const t = f<(p: number, n: number) => number>("crowdFrameT");
    expect([f0(0, 30), f1(0, 30), t(0, 30)]).toEqual([0, 1, 0]);
    expect(f0(0.5, 30)).toBe(15);
    expect(f0(0.51, 30)).toBe(15);
    expect(t(0.51, 30)).toBeCloseTo(0.3, 5);
    // The last frame blends toward the first (a looping clip).
    expect([f0(0.99, 30), f1(0.99, 30)]).toEqual([29, 0]);
    expect(t(0.99, 30)).toBeCloseTo(0.7, 4);
    // Phases wrap; a one-frame clip holds.
    expect(f0(1.25, 4)).toBe(1);
    expect([f0(0.7, 1), f1(0.7, 1)]).toEqual([0, 0]);
  });

  it("blends a bone row between two frames of each clip, then from clip A toward B", () => {
    const blend = f<(a0: number[], a1: number[], ta: number, b0: number[], b1: number[], tb: number, w: number) => number[]>("crowdBlendRow");
    const a0 = [0, 0, 0, 0], a1 = [4, 4, 4, 4], b0 = [10, 10, 10, 10], b1 = [20, 20, 20, 20];
    expect(blend(a0, a1, 0.5, b0, b1, 0.5, 0)).toEqual([2, 2, 2, 2]);
    expect(blend(a0, a1, 0.5, b0, b1, 0.5, 1)).toEqual([15, 15, 15, 15]);
    expect(blend(a0, a1, 0.25, b0, b1, 0, 0.5)).toEqual([5.5, 5.5, 5.5, 5.5]);
  });

  it("makes tier 1 palettes every frame and tier 2 every second frame, half the agents each frame", () => {
    const due = f<(tier: number, frame: number, agent: number) => boolean>("crowdPaletteDue");
    for (let frame = 0; frame < 4; frame++) expect(due(CROWD_TIER.SKINNED, frame, 7)).toBe(true);
    expect([0, 1, 2, 3].map((frame) => due(CROWD_TIER.SKINNED_FAR, frame, 7))).toEqual([false, true, false, true]);
    expect([0, 1, 2, 3].map((agent) => due(CROWD_TIER.SKINNED_FAR, 0, agent))).toEqual([true, false, true, false]);
    expect(due(CROWD_TIER.VERTEX_ANIMATED, 0, 0)).toBe(false);
    expect(due(CROWD_TIER.IMPOSTOR, 0, 0)).toBe(false);
    expect(due(CROWD_TIER.PROMOTED, 0, 0)).toBe(false);
  });

  it("culls a sphere wholly outside a plane, and past the draw distance", () => {
    const outside = f<(plane: number[], c: number[], r: number) => boolean>("crowdOutside");
    const plane = [1, 0, 0, -10]; // x >= 10 inside
    expect(outside(plane, [9, 0, 0], 0.5)).toBe(true);
    expect(outside(plane, [9.6, 0, 0], 0.5)).toBe(false);
    expect(outside(plane, [50, 0, 0], 0.5)).toBe(false);
    const far = f<(c: number[], eye: number[], d: number) => boolean>("crowdTooFar");
    expect(far([0, 0, 300], [0, 0, 0], 250)).toBe(true);
    expect(far([0, 0, 200], [0, 0, 0], 250)).toBe(false);
    expect(far([0, 0, 1e6], [0, 0, 0], 0)).toBe(false); // no limit
  });

  it("picks a LOD slot by tier and distance, and a bin map entry by archetype, slot and variant", () => {
    const slot = f<(tier: number, d: number, lod1: number) => number>("crowdLodSlot");
    expect(slot(CROWD_TIER.SKINNED, 10, 15)).toBe(CROWD_LOD.SKINNED_LOD0);
    expect(slot(CROWD_TIER.SKINNED, 15, 15)).toBe(CROWD_LOD.SKINNED_LOD1);
    expect(slot(CROWD_TIER.SKINNED_FAR, 80, 15)).toBe(CROWD_LOD.SKINNED_FAR);
    expect(slot(CROWD_TIER.VERTEX_ANIMATED, 200, 15)).toBe(CROWD_LOD.VERTEX_ANIMATED);
    expect(slot(CROWD_TIER.IMPOSTOR, 400, 15)).toBe(CROWD_LOD.IMPOSTOR);
    expect(slot(CROWD_TIER.PROMOTED, 1, 15)).toBe(-1);
    const entry = f<(archetype: number, slot: number, variant: number, variants: number) => number>("crowdBinEntry");
    expect(entry(0, 0, 0, 4)).toBe(0);
    expect(entry(0, 1, 2, 4)).toBe(6);
    expect(entry(2, 3, 1, 4)).toBe((2 * CROWD_LOD.SLOTS + 3) * 4 + 1);
    expect(entry(0, 0, 9, 4)).toBe(3); // a variant past the table clamps to its last
  });

  it("tests occlusion at the level where the box spans two texels, behind the pyramid's farthest depth", () => {
    const level = f<(across: number) => number>("crowdPyramidLevel");
    expect([0.5, 1, 2, 3, 16, 17, 1e6].map(level)).toEqual([0, 0, 1, 2, 4, 5, 8]);
    const behind = f<(nearest: number, far: number) => boolean>("crowdBehind");
    expect(behind(20, 10)).toBe(true);
    expect(behind(10.05, 10)).toBe(false); // within the half-float margin
    expect(behind(5, 10)).toBe(false);
  });

  it("compiles to WGSL and GLSL", () => {
    expect(CROWD_RULES.text("wgsl")).toContain("fn crowdBinEntry(");
    expect(CROWD_RULES.text("glsl")).toContain("crowdBinEntry(");
  });
});
