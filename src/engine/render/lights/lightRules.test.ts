// ADR 0688: area-light slots per camera (nearest first), the shadow filter rules (PCSS → PCF fallback) and which lights
// get contact-shadow channels.
import { describe, expect, it } from "vitest";
import { CONTACT_SHADOW_CHANNELS, cascadeNormalBias, contactShadowChannels, pcssLightSizeUV, selectNearest, shadowFilterFor, shadowKernel } from "./lightRules";

describe("selectNearest (area-light slots)", () => {
  it("chooses the nearest `max`, nearest first", () => {
    const out: number[] = [];
    expect(selectNearest([9, 1, 25, 4, 16], 5, 3, out)).toBe(3);
    expect(out).toEqual([1, 3, 0]);
  });

  it("keeps index order on ties, chooses all when there are fewer than `max`, and none at 0", () => {
    const out: number[] = [];
    selectNearest([4, 1, 4, 4], 4, 3, out);
    expect(out).toEqual([1, 0, 2]);
    selectNearest([3, 2], 2, 8, out);
    expect(out).toEqual([1, 0]);
    expect(selectNearest([3, 2], 2, 0, out)).toBe(0);
    expect(out).toEqual([]);
  });

  it("reads only the first `count` distances, so a reused scratch array can be longer", () => {
    const out: number[] = [];
    selectNearest([5, 6, 0, 0], 2, 4, out);
    expect(out).toEqual([0, 1]);
  });
});

describe("shadow filters", () => {
  it("uses PCSS only where asked, the tier has soft shadows, and the light is directional or spot", () => {
    expect(shadowFilterFor("pcss", "directional", true)).toBe("pcss");
    expect(shadowFilterFor("pcss", "spot", true)).toBe("pcss");
    expect(shadowFilterFor("pcss", "directional", false)).toBe("pcf"); // Low and Medium tiers
    expect(shadowFilterFor("pcss", "point", true)).toBe("pcf"); // cube maps have no PCSS
    expect(shadowFilterFor("pcf", "spot", true)).toBe("pcf");
  });

  it("grows a cascade's normal bias with its texel, on top of the Light's own", () => {
    // An 80 m cascade on a 1024 map: texels of 7.8 cm; a 3×3 kernel's bias spans 1.5 of them.
    expect(cascadeNormalBias(0.02, 2 / 80, 1024, "medium")).toBeCloseTo(0.02 + 1.5 * (80 / 1024), 6);
    // A 10 m cascade on a 2048 map: under a centimetre more.
    expect(cascadeNormalBias(0.02, 2 / 10, 2048, "medium")).toBeLessThan(0.03);
    expect(cascadeNormalBias(0.02, 2 / 80, 1024, "high")).toBeGreaterThan(cascadeNormalBias(0.02, 2 / 80, 1024, "low"));
    // A flipped axis is the same size; no projection yet leaves the Light's bias.
    expect(cascadeNormalBias(0.02, -2 / 80, 1024, "medium")).toBeCloseTo(cascadeNormalBias(0.02, 2 / 80, 1024, "medium"), 9);
    expect(cascadeNormalBias(0.02, 0, 1024, "medium")).toBe(0.02);
  });

  it("picks the PCF kernel from shadowSoftness, the default 0.3 being today's medium", () => {
    expect(shadowKernel(0)).toBe("low");
    expect(shadowKernel(0.3)).toBe("medium");
    expect(shadowKernel(0.6)).toBe("medium");
    expect(shadowKernel(1)).toBe("high");
  });

  it("sizes a directional PCSS light from its angular size, scaled by softness (0.3 = physical, 0 = hard)", () => {
    const sun = { type: "directional", lightSize: 2, sourceRadius: 0, shadowSoftness: 0.3, spotAngle: 30, range: 10 };
    expect(pcssLightSizeUV(sun)).toBeCloseTo(4 * Math.tan(Math.PI / 180));
    expect(pcssLightSizeUV({ ...sun, shadowSoftness: 0.6 })).toBeCloseTo(2 * pcssLightSizeUV(sun));
    expect(pcssLightSizeUV({ ...sun, shadowSoftness: 0 })).toBe(0);
  });

  it("sizes a spot PCSS light from its source radius: larger sources and narrower cones soften more", () => {
    const spot = { type: "spot", lightSize: 0, sourceRadius: 0.1, shadowSoftness: 0.3, spotAngle: 60, range: 8 };
    const base = pcssLightSizeUV(spot);
    expect(base).toBeCloseTo((0.1 * 8) / (2 * 2 * Math.tan(Math.PI / 6)));
    expect(pcssLightSizeUV({ ...spot, sourceRadius: 0.2 })).toBeCloseTo(2 * base);
    expect(pcssLightSizeUV({ ...spot, spotAngle: 30 })).toBeGreaterThan(base);
  });
});

describe("contactShadowChannels", () => {
  const scratch = () => ({ index: [] as number[], distance: [] as number[], chosen: [] as number[] });

  it("gives the sun channel 0, then the nearest point, spot and area lights, four in all", () => {
    const out: number[] = [];
    const types = ["point", "directional", "spot", "area", "point", "point"];
    const distances = [25, 0, 4, 9, 1, 16];
    expect(contactShadowChannels(types, distances, 6, 1, true, out, scratch())).toBe(CONTACT_SHADOW_CHANNELS);
    expect(out).toEqual([1, 4, 2, 3]);
  });

  it("gives other directional lights none, and the local lights all four without a sun", () => {
    const out: number[] = [];
    contactShadowChannels(["directional", "point", "spot", "point", "area", "point"], [0, 5, 4, 3, 2, 1], 6, -1, true, out, scratch());
    expect(out).toEqual([5, 4, 3, 2]);
    expect(contactShadowChannels(["directional", "directional"], [0, 0], 2, -1, true, out, scratch())).toBe(0);
  });

  it("chooses none with the tier's contact shadows off, and reads only the first `count` candidates", () => {
    const out: number[] = [1, 2];
    expect(contactShadowChannels(["directional", "point"], [0, 1], 2, 0, false, out, scratch())).toBe(0);
    expect(out).toEqual([]);
    contactShadowChannels(["point", "point", "point"], [3, 2, 1], 2, -1, true, out, scratch());
    expect(out).toEqual([1, 0]);
  });
});
