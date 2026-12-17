import { describe, expect, it } from "vitest";
import {
  CROWD_PALETTE_FLOATS, POSE_FLOATS, bakeClipPalettes, reduceSkeleton, remapWeights, type PoseSampler,
} from "./palettes";

const rest = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] };

/** Hips at (0, 1, 0), a shin 1 m below it, swinging about x; the walk moves the hips 1.4 m/s along z. */
function walker() {
  const bones = [
    { name: "hips", parent: -1, rest },
    { name: "shin", parent: 0, rest },
  ];
  // Rest model: hips at y 1, shin at y 0. Inverse binds translate back (row-major 3 × 4).
  const inverseBinds = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,
  ]);
  const swing = (t: number) => 0.5 * Math.sin(2 * Math.PI * t);
  const sampler: PoseSampler = {
    duration: (clip) => (clip === "walk" ? 1 : 0.5),
    sample(clip, t, out) {
      out.fill(0);
      const z = clip === "walk" ? 1.4 * t : 0;
      out.set([0, 1, z, 0, 0, 0, 1, 1, 1, 1], 0);
      const a = clip === "walk" ? swing(t) : 0;
      out.set([0, -1, 0, Math.sin(a / 2), 0, 0, Math.cos(a / 2), 1, 1, 1], POSE_FLOATS);
    },
  };
  return { skeleton: { bones, inverseBinds }, sampler, swing };
}

/** Apply a palette row to a point. */
function skin(rows: Float32Array, row: number, p: [number, number, number]): number[] {
  const m = row * CROWD_PALETTE_FLOATS;
  return [0, 1, 2].map((r) => rows[m + r * 4] * p[0] + rows[m + r * 4 + 1] * p[1] + rows[m + r * 4 + 2] * p[2] + rows[m + r * 4 + 3]);
}

describe("crowd clip palettes", () => {
  it("bakes 30 Hz frames from 0 to the duration inclusive, clips back to back", () => {
    const { skeleton, sampler } = walker();
    const baked = bakeClipPalettes(skeleton, sampler, ["walk", "idle"]);
    expect(baked.rate).toBe(30);
    expect(baked.bones).toBe(2);
    expect(baked.clips.map((c) => [c.name, c.frames, c.firstRow])).toEqual([["walk", 31, 0], ["idle", 16, 62]]);
    expect(baked.rows.length).toBe((31 + 16) * 2 * CROWD_PALETTE_FLOATS);
  });

  it("removes root travel and records it as a speed", () => {
    const { skeleton, sampler } = walker();
    const baked = bakeClipPalettes(skeleton, sampler, ["walk", "idle"]);
    expect(baked.clips[0].speed).toBeCloseTo(1.4, 6);
    expect(baked.clips[1].speed).toBe(0);
    // In place: the hips' palette is the identity on every frame (the rest pose, minus the travel).
    for (let f = 0; f < 31; f++) {
      const p = skin(baked.rows, f * 2, [0.2, 1, 0.3]);
      expect(p[0]).toBeCloseTo(0.2, 5); expect(p[1]).toBeCloseTo(1, 5); expect(p[2]).toBeCloseTo(0.3, 5);
    }
  });

  it("writes model × inverse bind: a skinned vertex follows its bone", () => {
    const { skeleton, sampler, swing } = walker();
    const baked = bakeClipPalettes(skeleton, sampler, ["walk"]);
    const frame = 7;
    const a = swing(frame / 30);
    // A rest-pose vertex 0.5 m below the shin's origin, in model space (0, -0.5, 0), swings about x at the knee.
    const p = skin(baked.rows, frame * 2 + 1, [0, -0.5, 0]);
    expect(p[0]).toBeCloseTo(0, 5);
    expect(p[1]).toBeCloseTo(-0.5 * Math.cos(a), 5);
    expect(p[2]).toBeCloseTo(-0.5 * Math.sin(a), 5);
  });

  it("rejects a skeleton whose parents follow their children", () => {
    const { sampler } = walker();
    const bones = [{ name: "a", parent: 1, rest }, { name: "b", parent: -1, rest }];
    expect(() => bakeClipPalettes({ bones, inverseBinds: new Float32Array(24) }, sampler, ["walk"], { rootBone: 1 })).toThrow(/parent/);
  });
});

describe("reduced skeleton", () => {
  const names = ["Root", "Hips", "Spine", "Chest", "Neck", "Head", "LeftUpperLeg", "LeftLowerLeg", "LeftFoot", "LeftToes", "LeftLowerLegTwist", "LeftHand", "LeftThumbProximal"];
  const parents = [-1, 0, 1, 2, 3, 4, 1, 6, 7, 8, 7, 3, 11];
  const bones = names.map((name, i) => ({ name, parent: parents[i], rest }));

  it("keeps the roles it knows, maps the rest to their nearest kept ancestor", () => {
    const reduced = reduceSkeleton({ bones, roles: names }, 8);
    // Priority order: Hips Spine Chest Head LeftUpperLeg LeftLowerLeg LeftFoot (RightUpperLeg… absent) LeftHand.
    expect(Array.from(reduced.kept).map((b) => names[b])).toEqual(["Hips", "Spine", "Chest", "Head", "LeftUpperLeg", "LeftLowerLeg", "LeftFoot", "LeftHand"]);
    const at = (name: string) => names[reduced.kept[reduced.map[names.indexOf(name)]]];
    expect(at("Neck")).toBe("Chest");
    expect(at("LeftToes")).toBe("LeftFoot");
    expect(at("LeftLowerLegTwist")).toBe("LeftLowerLeg");
    expect(at("LeftThumbProximal")).toBe("LeftHand");
    expect(at("Root")).toBe("Hips");
    expect(Array.from(reduced.parents).map((p) => (p < 0 ? null : names[reduced.kept[p]]))).toEqual([null, "Hips", "Spine", "Chest", "Hips", "LeftUpperLeg", "LeftLowerLeg", "Chest"]);
  });

  it("falls back to the shallowest bones without roles", () => {
    const reduced = reduceSkeleton({ bones, roles: names.map(() => null) }, 4);
    expect(Array.from(reduced.kept)).toEqual([0, 1, 2, 6]);
  });

  it("folds weights onto kept bones, heaviest first, renormalised", () => {
    const reduced = reduceSkeleton({ bones, roles: names }, 8);
    const b = (n: string) => names.indexOf(n);
    const joints = new Uint16Array([b("LeftToes"), b("LeftFoot"), b("LeftLowerLegTwist"), b("Neck")]);
    const weights = new Float32Array([0.2, 0.2, 0.3, 0.1]);
    const out = remapWeights(joints, weights, 4, reduced);
    const slot = (n: string) => reduced.map[b(n)];
    expect(Array.from(out.joints.subarray(0, 3))).toEqual([slot("LeftFoot"), slot("LeftLowerLeg"), slot("Chest")]);
    expect(out.weights[0]).toBeCloseTo(0.5, 6);
    expect(out.weights[1]).toBeCloseTo(0.375, 6);
    expect(out.weights[2]).toBeCloseTo(0.125, 6);
    expect(out.weights[3]).toBe(0);
  });
});
