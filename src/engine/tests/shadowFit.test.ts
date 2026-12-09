import { describe, expect, it } from "vitest";
import { dropShadow, fitShadows, materialTextures, shadowTextures } from "../render/babylon/shadowFit";

/** A lit draw's defines: `lights` lights, the listed ones shadowed (PCSS where marked). */
function lit(lights: number, shadowed: number[], extra: Record<string, unknown> = {}, pcss: number[] = []): Record<string, unknown> {
  const d: Record<string, unknown> = { MAXLIGHTCOUNT: 8, SHADOWS: shadowed.length > 0, ...extra };
  for (let i = 0; i < lights; i++) d[`LIGHT${i}`] = true;
  for (const i of shadowed) {
    d[`SHADOW${i}`] = true;
    d[`SHADOWPCF${i}`] = !pcss.includes(i);
    d[`SHADOWPCSS${i}`] = pcss.includes(i);
  }
  return d;
}

describe("shadow maps fit the fragment-texture budget (ADR 0709 §2)", () => {
  it("counts the samplers a PBR draw declares besides its shadows", () => {
    expect(materialTextures({ ALBEDO: true, BUMP: true, ENVIRONMENTBRDF: true, REFLECTION: true, LODBASEDMICROSFURACE: true })).toBe(4);
    // Without LOD-based roughness the environment is three maps, and an irradiance map makes four.
    expect(materialTextures({ REFLECTION: true, USEIRRADIANCEMAP: true })).toBe(4);
    // A clear coat's maps count only with the clear coat on.
    expect(materialTextures({ CLEARCOAT_TEXTURE: true })).toBe(0);
    expect(materialTextures({ CLEARCOAT: true, CLEARCOAT_TEXTURE: true })).toBe(1);
    // Area lights' LTC tables, an IES profile and a clustered light's two textures.
    expect(materialTextures({ ...lit(3, []), AREALIGHTUSED: true, IESLIGHTTEXTURE1: true, CLUSTLIGHT2: true })).toBe(5);
    // A light past the draw's count is not declared.
    expect(materialTextures({ MAXLIGHTCOUNT: 8, LIGHT0: false, IESLIGHTTEXTURE0: true })).toBe(0);
  });

  it("counts a PCSS shadow as two samplers", () => {
    const d = lit(2, [0, 1], {}, [1]);
    expect(shadowTextures(d, 0)).toBe(1);
    expect(shadowTextures(d, 1)).toBe(2);
    expect(shadowTextures(d, 2)).toBe(0);
  });

  it("leaves a draw that fits as it is", () => {
    const d = lit(4, [0, 1, 2]);
    expect(fitShadows(d, 13, 16, (i) => i)).toEqual([]);
    expect(d.SHADOW2).toBe(true);
  });

  it("lights the farthest shadowed lights unshadowed until the draw fits", () => {
    const d = lit(6, [0, 1, 2, 3, 4], { SHADOWCSM0: true, SHADOWCSMNUM_CASCADES0: 4 });
    const far = [-1, 30, 5, 400, 12]; // light 0 is the sun
    expect(fitShadows(d, 13, 16, (i) => far[i]!)).toEqual([3, 1]);
    expect(d.SHADOW3).toBe(false);
    expect(d.SHADOWPCF3).toBe(false);
    expect(d.SHADOW1).toBe(false);
    expect(d.SHADOW0).toBe(true);
    expect(d.SHADOWCSM0).toBe(true);
    expect(d.SHADOW2).toBe(true);
    expect(d.SHADOW4).toBe(true);
  });

  it("frees two samplers by dropping one PCSS shadow", () => {
    const d = lit(3, [0, 1, 2], {}, [2]);
    expect(fitShadows(d, 13, 16, (i) => i)).toEqual([2]);
    expect(d.SHADOW1).toBe(true);
  });

  it("drops every shadow of a draw whose own maps fill the budget", () => {
    const d = lit(2, [0, 1]);
    expect(fitShadows(d, 16, 16, () => 0)).toEqual([1, 0]);
  });

  it("clears all of a light's shadow defines", () => {
    const d = lit(1, [0], { SHADOWCSM0: true, SHADOWCUBE0: true, SHADOWLOWQUALITY0: true });
    dropShadow(d, 0);
    expect(Object.entries(d).filter(([k, v]) => k.startsWith("SHADOW") && k !== "SHADOWS" && v)).toEqual([]);
  });
});
