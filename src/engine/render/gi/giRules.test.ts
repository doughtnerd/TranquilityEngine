// ADR 0784 §8–§9 (sizes per D36): what each tier's GI settings come to, on WebGPU and WebGL2, with and without many
// lights and a baked scene.
import { describe, expect, it } from "vitest";
import { defaultGraphics } from "../../core/graphics";
import { giCameraPlan, giRules, type GiContext, type GiSetting } from "./giRules";

const WEBGPU: GiContext = { webgpu: true, manyLights: false, indirectLighting: "auto" };
const MB = 1024 * 1024;

describe("giRules", () => {
  it("gives each default tier its table row", () => {
    const rows = defaultGraphics().tiers.map((t) => {
      const r = giRules(t.globalIllumination, t.tracedReflections, WEBGPU);
      return [t.name, r.field?.fieldSize ?? null, r.field ? r.field.atlasBytes / MB : null, r.field?.steps ?? null, r.world?.voxelSize ?? null, r.world ? [...r.world.probeGrid] : null, r.world?.probesPerFrame ?? null, r.world?.probeRays ?? null, r.gather?.mode ?? null, r.gather?.directionShare ?? null, r.reflections?.rays ?? null];
    });
    expect(rows).toEqual([
      ["Low", null, null, null, null, null, null, null, null, null, null],
      ["Medium", 128, 32, 32, 48, [24, 12, 24], 1024, 32, null, null, null],
      ["High", 192, 64, 64, 48, [32, 16, 32], 2048, 32, "screenProbes", 0.5, "quarter"],
      ["Ultra", 256, 96, 64, 64, [32, 16, 32], 4096, 64, "adaptiveProbes", 1, "full"],
    ]);
  });

  it("nests the lighting voxels in the field's bricks, so they scroll with them (wave 3)", () => {
    for (const gi of ["low", "medium", "high"] as const) {
      const r = giRules(gi, "off", WEBGPU);
      expect(r.world!.voxelSize).toBe((r.field!.fieldSize / 8) * r.world!.voxelsPerBrick);
    }
  });

  it("turns baked lighting and SSGI off where the table says, and SSR with traced reflections", () => {
    const flags = (gi: GiSetting, refl: GiSetting) => {
      const r = giRules(gi, refl, WEBGPU);
      return [r.bakedLightingInactive, r.ssgiReplaced, r.ssrReplaced];
    };
    expect(flags("off", "off")).toEqual([false, false, false]);
    expect(flags("low", "off")).toEqual([true, false, false]);
    expect(flags("medium", "off")).toEqual([true, true, false]);
    expect(flags("high", "high")).toEqual([true, true, true]);
  });

  it("gives the same rules with many lights on and off while GI runs: the field, the world and the gather don't depend on them, and another object remakes GI", () => {
    for (const gi of ["low", "medium", "high"] as const)
      for (const traced of ["off", "medium", "high"] as const) expect(giRules(gi, traced, { ...WEBGPU, manyLights: true })).toBe(giRules(gi, traced, WEBGPU));
    // (without GI they decide whether there is a field)
    expect(giRules("off", "off", { ...WEBGPU, manyLights: true })).not.toBe(giRules("off", "off", WEBGPU));
    expect(giRules("high", "off", { webgpu: true, manyLights: true, indirectLighting: "baked" }).field).not.toBeNull();
  });

  it("reads both settings off on WebGL2, with nothing running, many lights or not", () => {
    for (const manyLights of [false, true]) {
      const r = giRules("high", "high", { ...WEBGPU, webgpu: false, manyLights });
      expect(r).toMatchObject({ globalIllumination: "off", tracedReflections: "off", field: null, world: null, gather: null, reflections: null, bakedLightingInactive: false, ssgiReplaced: false, ssrReplaced: false });
    }
  });

  it("turns GI off for a baked scene, keeping the field for many lights", () => {
    const r = giRules("high", "high", { ...WEBGPU, indirectLighting: "baked" });
    expect(r).toMatchObject({ globalIllumination: "off", tracedReflections: "off", field: null, world: null, bakedLightingInactive: false });
    const lit = giRules("high", "high", { webgpu: true, manyLights: true, indirectLighting: "baked" });
    expect(lit.field?.fieldSize).toBe(128);
    expect(lit.world).toBeNull();
  });

  it("gives many lights alone a 128³ field at full steps and no lighting", () => {
    const r = giRules("off", "off", { ...WEBGPU, manyLights: true });
    expect(r.field).toMatchObject({ fieldSize: 128, steps: 64, atlasBytes: 32 * MB });
    expect([r.world, r.gather, r.reflections]).toEqual([null, null, null]);
    expect(r.bakedLightingInactive).toBe(false);
  });

  it("needs GI on for traced reflections; low traces them without a gather", () => {
    expect(giRules("off", "high", WEBGPU).reflections).toBeNull();
    expect(giRules("off", "high", WEBGPU).tracedReflections).toBe("off");
    const low = giRules("low", "medium", WEBGPU);
    expect(low.reflections?.rays).toBe("quarter");
    expect(low.gather).toBeNull();
    expect(low.reflections?.maxRoughnessToTrace).toBe(0.4);
  });

  it("rebuilds a cut in two frames: half the field's bricks a frame", () => {
    expect(giRules("high", "off", WEBGPU).field?.bricksPerFrame).toBe((4 * 32 ** 3) / 2);
    expect(giRules("medium", "off", WEBGPU).field?.bricksPerFrame).toBe((4 * 24 ** 3) / 2);
    expect(giRules("low", "off", WEBGPU).field?.bricksPerFrame).toBe((4 * 16 ** 3) / 2);
  });

  it("answers with one shared frozen object per input", () => {
    const a = giRules("medium", "medium", WEBGPU);
    expect(giRules("medium", "medium", { ...WEBGPU })).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(giRules("medium", "high", WEBGPU)).not.toBe(a);
  });
});

describe("giCameraPlan (ADR 0784 §6–§8)", () => {
  const ctx = { webgpu: true, manyLights: false, indirectLighting: "auto" } as const;
  it("gives a camera the gather of its tier and the reflections' rate, the same object every frame", () => {
    expect(giCameraPlan(giRules("medium", "off", ctx), "taa", true, false)).toEqual({ gather: "screenProbes", reflections: "off" });
    expect(giCameraPlan(giRules("high", "high", ctx), "taa", true, false)).toEqual({ gather: "adaptiveProbes", reflections: "full" });
    expect(giCameraPlan(giRules("high", "medium", ctx), "taa", true, false)).toBe(giCameraPlan(giRules("high", "medium", ctx), "taa", true, false));
  });
  it("gives none without TAA, to an ineligible camera, with GI off, or at low unless a world debug view is shown", () => {
    expect(giCameraPlan(giRules("high", "high", ctx), "fxaa", true, false)).toBeNull();
    expect(giCameraPlan(giRules("high", "high", ctx), "taa", false, false)).toBeNull();
    expect(giCameraPlan(giRules("off", "off", ctx), "taa", true, true)).toBeNull();
    expect(giCameraPlan(null, "taa", true, true)).toBeNull();
    expect(giCameraPlan(giRules("low", "off", ctx), "taa", true, false)).toBeNull();
    expect(giCameraPlan(giRules("low", "off", ctx), "taa", true, true)).toEqual({ gather: "screenProbes", reflections: "off" });
  });
});
