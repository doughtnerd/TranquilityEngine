// ADR 0701, 0729, 0809: the World's Fog as the drawn sky, the sky bake and a lightmap bake's sky see it.
import { describe, expect, it } from "vitest";
import { srgbToLinear } from "../../core/colorSpace";
import { Color } from "../../core/color";
import { skyFog, skyFogChanged } from "./skyFog";

const fog = (patch: object = {}) => ({ color: new Color(0.8, 0.6, 0.4, 1), colorMode: "constant" as const, affectsSkybox: true, skyboxFog: 0.3, heightFog: true, heightFogDensity: 0.01, heightFogBase: 2, heightFogFalloff: 0.1, ...patch });

describe("the sky's fog", () => {
  it("is none without a Fog", () => {
    expect(skyFog(null, [1, 1, 1], 0)).toBeNull();
  });

  it("takes a constant Fog's linear colour, and tints a lit Fog's light with it", () => {
    const lin = [0.8, 0.6, 0.4].map(srgbToLinear);
    const constant = skyFog(fog(), [100, 200, 300], 0)!;
    expect(constant.lit).toBe(false);
    constant.color.forEach((v, c) => expect(v).toBeCloseTo(lin[c]!, 6));
    const lit = skyFog(fog({ colorMode: "lit" }), [100, 200, 300], 0)!;
    expect(lit.lit).toBe(true);
    lit.color.forEach((v, c) => expect(v).toBeCloseTo(lin[c]! * [100, 200, 300][c]!, 4));
  });

  it("covers the sky by skyboxFog only when the Fog affects the skybox", () => {
    expect(skyFog(fog(), null, 0)!.amount).toBeCloseTo(0.3);
    expect(skyFog(fog({ affectsSkybox: false }), null, 0)!.amount).toBe(0);
  });

  it("thins its height fog with the eye's height above the base, and sees it from the base without an eye", () => {
    expect(skyFog(fog(), null, null)!.height!.density).toBeCloseTo(0.01);
    expect(skyFog(fog(), null, 12)!.height!.density).toBeCloseTo(0.01 * Math.exp(-1));
    expect(skyFog(fog({ heightFog: false }), null, 12)!.height).toBeNull();
  });

  it("thins its height fog by the share a view keeps (a camera in an IndoorFog, ADR 0814); a bake keeps it all", () => {
    const outside = skyFog(fog(), null, 0)!, inside = skyFog(fog(), null, 0, 0.05)!;
    expect(inside.height!.density).toBeCloseTo(outside.height!.density * 0.05, 12);
    expect([inside.height!.falloff, inside.amount, inside.color]).toEqual([outside.height!.falloff, outside.amount, outside.color]);
  });

  it("changes when any number moves by more than the tolerance, so the sky rebakes", () => {
    const a = skyFog(fog({ colorMode: "lit" }), [1000, 1000, 1000], 0);
    expect(skyFogChanged(a, skyFog(fog({ colorMode: "lit" }), [1005, 1000, 1000], 0))).toBe(false);
    expect(skyFogChanged(a, skyFog(fog({ colorMode: "lit" }), [1020, 1000, 1000], 0))).toBe(true);
    expect(skyFogChanged(a, skyFog(fog({ colorMode: "lit" }), [1000, 1000, 1000], 5))).toBe(true);
    expect(skyFogChanged(a, null)).toBe(true);
    expect(skyFogChanged(null, null)).toBe(false);
  });
});
