// ADR 0784 §9 (T19): the field runs on WebGPU when the tier's GI isn't off, at the tier's size, or for a field debug
// view (at the smallest size); never on WebGL2. Every value of `globalIllumination`.
import { describe, expect, it } from "vitest";
import { distanceFieldRules, sceneGiRules } from "./distanceFieldRules";

const tier = (globalIllumination: "off" | "low" | "medium" | "high", manyLights: "off" | "medium" = "off") => ({ globalIllumination, tracedReflections: "off" as const, manyLights });

describe("the distance field's rules (ADR 0784 §9, T19)", () => {
  it("is off with GI off, unless a field view asks: then at the smallest size", () => {
    expect(distanceFieldRules(tier("off"), true, false)).toBeNull();
    const view = distanceFieldRules(tier("off"), true, true)!;
    expect(view.fieldSize).toBe(128);
    // Many lights alone run it (0783 T31: their rays' third source), at their 128³, with a view or without.
    expect(distanceFieldRules(tier("off", "medium"), true, false)!.fieldSize).toBe(128);
    expect(distanceFieldRules(tier("off", "medium"), false, false)).toBeNull();
    expect(distanceFieldRules(tier("off", "medium"), true, true)!.fieldSize).toBe(128);
  });

  it("runs at each GI setting's size: low 128³, medium 192³, high 256³", () => {
    expect(["low", "medium", "high"].map((gi) => distanceFieldRules(tier(gi as "low"), true, false)!.fieldSize)).toEqual([128, 192, 256]);
    // A field view changes nothing when GI already runs the field.
    expect(distanceFieldRules(tier("high"), true, true)).toBe(distanceFieldRules(tier("high"), true, false));
  });

  it("never runs on WebGL2, whatever the setting or view", () => {
    for (const gi of ["off", "low", "medium", "high"] as const) {
      expect(distanceFieldRules(tier(gi), false, false)).toBeNull();
      expect(distanceFieldRules(tier(gi), false, true)).toBeNull();
    }
  });

  it("is off for a scene whose indirect lighting is baked, unless a field view asks (ADR 0784 §8)", () => {
    for (const gi of ["low", "medium", "high"] as const) expect(distanceFieldRules(tier(gi), true, false, "baked")).toBeNull();
    expect(distanceFieldRules(tier("high"), true, true, "baked")!.fieldSize).toBe(128);
    // Auto is the default: the tier decides.
    expect(distanceFieldRules(tier("high"), true, false, "auto")!.fieldSize).toBe(256);
  });

  it("gives a scene's GI rules: baked turns GI and its lightmap rule off on every tier, WebGL2 reads off", () => {
    const high = sceneGiRules(tier("high"), true, "auto");
    expect(high.globalIllumination).toBe("high");
    expect(high.bakedLightingInactive).toBe(true);
    const baked = sceneGiRules(tier("high"), true, "baked");
    expect(baked.globalIllumination).toBe("off");
    expect(baked.bakedLightingInactive).toBe(false);
    expect(sceneGiRules(tier("high"), false).globalIllumination).toBe("off");
    // The same answer object each time: a frame's call allocates nothing.
    expect(sceneGiRules(tier("medium"), true, "auto")).toBe(sceneGiRules(tier("medium"), true, "auto"));
  });

  it("merges half the field's bricks a frame, so a camera cut fills in two frames", () => {
    for (const gi of ["low", "medium", "high"] as const) {
      const r = distanceFieldRules(tier(gi), true, false)!;
      expect(r.bricksPerFrame * 2).toBe(4 * (r.fieldSize / 8) ** 3);
    }
  });
});
