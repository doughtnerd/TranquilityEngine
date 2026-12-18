// ADR 0783 §2, §9: the many-lights rules, every quality and every case of which lights the table holds.
import { describe, expect, it } from "vitest";
import { SCREEN_EFFECT_QUALITIES, defaultGraphics } from "../../core/graphics";
import { LIGHT_SHADOW_METHODS, MANY_LIGHTS_TIERS, holdsLight, manyLightsLevel, manyLightsTier, raysPerPixel, type ManyLightCandidate } from "./manyLightRules";

describe("many-lights tier table (ADR 0783 §9, D35, D37)", () => {
  it("runs nothing at off and each quality's row otherwise", () => {
    expect(manyLightsTier("off")).toBeNull();
    for (const q of ["low", "medium", "high"] as const) expect(manyLightsTier(q)).toBe(MANY_LIGHTS_TIERS[q]);
  });

  it("traces the rays per pixel §9 budgets: 0.5 shared, 1, 2", () => {
    expect(raysPerPixel(MANY_LIGHTS_TIERS.low)).toBe(0.5);
    expect(raysPerPixel(MANY_LIGHTS_TIERS.medium)).toBe(1);
    expect(raysPerPixel(MANY_LIGHTS_TIERS.high)).toBe(1);
    expect(MANY_LIGHTS_TIERS.low.sharedRays).toBe(true);
  });

  it("grows with the quality and keeps the list within the layout's 16", () => {
    const [low, medium, high] = [MANY_LIGHTS_TIERS.low, MANY_LIGHTS_TIERS.medium, MANY_LIGHTS_TIERS.high];
    for (const key of ["screenSteps", "gridLights", "listLights", "spatialTaps", "volumeSamples", "sizedForLights", "cellLights", "poolPerCell"] as const) {
      expect(low[key], key).toBeLessThanOrEqual(medium[key]);
      expect(medium[key], key).toBeLessThanOrEqual(high[key]);
    }
    for (const t of [low, medium, high]) {
      expect(t.listLights).toBeLessThanOrEqual(16);
      expect(t.screenStepsWithField).toBeLessThanOrEqual(t.screenSteps);
      expect(t.fog === "sampled").toBe(t.volumeSamples > 0);
    }
    expect([low.listLights, medium.listLights, high.listLights]).toEqual([8, 16, 16]);
  });

  it("sizes High's quality for 1,000 lights and Ultra's for 2,000 (D37), with room for the measured mean per cell", () => {
    const tiers = defaultGraphics().tiers;
    const high = manyLightsTier(tiers.find((t) => t.name === "High")!.manyLights)!;
    const ultra = manyLightsTier(tiers.find((t) => t.name === "Ultra")!.manyLights)!;
    expect(high.sizedForLights).toBe(1000);
    expect(ultra.sizedForLights).toBe(2000);
    // The spike measured 16.4 lights a cell at 1,000 lights (1707 × 960): the pool's share must hold it with headroom.
    expect(high.poolPerCell).toBeGreaterThanOrEqual(16.4 * 1.4);
    expect(ultra.poolPerCell).toBeGreaterThanOrEqual(2 * 16.4 * 1.4);
    // And a cell may hold far more than the mean before it is cut.
    expect(high.cellLights).toBeGreaterThanOrEqual(3 * 16.4);
  });

  it("runs the screen trace's measured 16 hierarchical steps at medium (D35)", () => {
    expect(MANY_LIGHTS_TIERS.medium.screenSteps).toBe(16);
  });
});

describe("which cameras run the pass (ADR 0783 §1, §6)", () => {
  const base = { quality: "medium" as const, antialias: "taa", webgpu: true, eligibleCamera: true };
  it("runs on WebGPU with TAA at the tier's quality, every quality", () => {
    for (const quality of SCREEN_EFFECT_QUALITIES) expect(manyLightsLevel({ ...base, quality })).toBe(quality === "off" ? null : quality);
  });
  it("keeps the clustered loop on WebGL2, without TAA, and for other cameras", () => {
    expect(manyLightsLevel({ ...base, webgpu: false })).toBeNull();
    for (const antialias of ["off", "msaa", "smaa", "fxaa"]) expect(manyLightsLevel({ ...base, antialias })).toBeNull();
    expect(manyLightsLevel({ ...base, eligibleCamera: false })).toBeNull();
  });
});

describe("which lights the table holds (ADR 0783 §2)", () => {
  const lamp: ManyLightCandidate = { type: "point", enabled: true, cullingMask: -1, bakeMode: "realtime", lightmapsActive: false };
  it("holds enabled point, spot and area lights", () => {
    for (const type of ["point", "spot", "area"]) expect(holdsLight({ ...lamp, type })).toBe(true);
  });
  it("leaves out the sun, ambient lights and disabled lights", () => {
    for (const type of ["directional", "ambient"]) expect(holdsLight({ ...lamp, type })).toBe(false);
    expect(holdsLight({ ...lamp, enabled: false })).toBe(false);
  });
  it("leaves a layer-restricted light forward (the pass can't tell a pixel's layer)", () => {
    expect(holdsLight({ ...lamp, cullingMask: 1 })).toBe(false);
    expect(holdsLight({ ...lamp, cullingMask: 0x7fffffff })).toBe(false);
    expect(holdsLight({ ...lamp, cullingMask: 0xffffffff })).toBe(true); // every bit, as stored unsigned
  });
  it("leaves out a baked light once lightmaps are loaded, keeps mixed and baked-without-lightmaps", () => {
    expect(holdsLight({ ...lamp, bakeMode: "baked", lightmapsActive: true })).toBe(false);
    expect(holdsLight({ ...lamp, bakeMode: "baked", lightmapsActive: false })).toBe(true);
    expect(holdsLight({ ...lamp, bakeMode: "mixed", lightmapsActive: true })).toBe(true);
  });
  it("offers the three shadow methods", () => {
    expect(LIGHT_SHADOW_METHODS).toEqual(["auto", "shadowMap", "traced"]);
  });
});
