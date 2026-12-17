import { describe, expect, it } from "vitest";
import { POSE_FLOATS, bakeClipPalettes } from "./palettes";
import { crowdClipName, trackPoseSampler } from "./trackSampler";

const rest = (x: number) => ({ position: [x, 0, 0] as const, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const });
const skeleton = {
  bones: [{ name: "Hips", parent: -1, rest: rest(0) }, { name: "Head", parent: 0, rest: rest(1) }],
  inverseBinds: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, -1, 0, 1, 0, 0, 0, 0, 1, 0]),
};
const s = Math.SQRT1_2;
const walk = {
  name: "Walk",
  source: {
    duration: 2,
    tracks: [
      { kind: "bone", bone: "Hips", translation: [[0, 0, 0, 0], [2, 0, 0, 4]], rotation: [[0, 0, 0, 0, 1], [2, 0, s, 0, s]], scale: [] },
      { kind: "float" },
    ],
  },
};

describe("crowd track sampler", () => {
  it("names clips as a crowd set does", () => {
    expect(crowdClipName("asset:a/m.glb#Anim/Walk")).toBe("Walk");
    expect(crowdClipName("Anim/Run")).toBe("Run");
    expect(crowdClipName("Idle")).toBe("Idle");
  });

  it("lerps, slerps, clamps and falls back to the rest pose", () => {
    const sampler = trackPoseSampler(skeleton, [walk]);
    expect(sampler.duration("m.glb#Anim/Walk")).toBe(2);
    const out = new Float32Array(2 * POSE_FLOATS);
    sampler.sample("Walk", 1, out);
    expect(out[2]).toBeCloseTo(2);
    // Halfway from identity to 90° about Y is 45°.
    expect(out[4]).toBeCloseTo(Math.sin(Math.PI / 8));
    expect(out[6]).toBeCloseTo(Math.cos(Math.PI / 8));
    expect([out[7], out[8], out[9]]).toEqual([1, 1, 1]);
    expect(out[POSE_FLOATS]).toBe(1);
    sampler.sample("Walk", 5, out);
    expect(out[2]).toBeCloseTo(4);
    expect(() => sampler.duration("Run")).toThrow(/no clip "Run"/);
  });

  it("drives a palette bake: the root's travel becomes the clip's speed", () => {
    const p = bakeClipPalettes(skeleton, trackPoseSampler(skeleton, [walk]), ["Walk"], { rate: 2 });
    expect(p.clips[0]!.frames).toBe(5);
    expect(p.clips[0]!.speed).toBeCloseTo(2);
  });
});
