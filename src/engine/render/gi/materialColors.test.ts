// ADR 0784 §4 (T23): a material's albedo and emission for indirect light, the one rule the lightmap baker and dynamic
// GI share: constant colours sRGB-decoded, texture means in linear light, unlit surfaces emitting their colour, and
// several materials mixed by area.
import { describe, expect, it } from "vitest";
import { Color } from "../../core/color";
import { defaultMaterialSettings } from "../../scene/material";
import type { SurfaceInfo } from "../../scene/models";
import { GiColorMix, materialColors, surfaceColors, textureMean } from "./materialColors";

const settings = (patch: Partial<ReturnType<typeof defaultMaterialSettings>>) => ({ ...defaultMaterialSettings(), ...patch });

describe("GI material colours (ADR 0784 §4, T23)", () => {
  it("decodes a material asset's colour and emission from sRGB, emission times its intensity", () => {
    const c = materialColors(settings({ color: new Color(0.5, 1, 0, 0.25), emission: new Color(1, 0.5, 0), emissionIntensity: 4 }));
    expect(c.albedo[0]).toBeCloseTo(0.214, 3);
    expect(c.albedo.slice(1)).toEqual([1, 0, 0.25]);
    expect(c.emission[0]).toBeCloseTo(4, 6);
    expect(c.emission[1]).toBeCloseTo(0.214 * 4, 2);
    expect(c.emission[2]).toBe(0);
  });

  it("takes a model's own material as it is (linear), emissive or not", () => {
    const s = { color: [0.2, 0.3, 0.4], opacity: 0.5, emissive: [2, 0, 1] } as unknown as SurfaceInfo;
    expect(surfaceColors(s)).toEqual({ albedo: [0.2, 0.3, 0.4, 0.5], emission: [2, 0, 1] });
    expect(surfaceColors({ ...s, emissive: undefined }).emission).toEqual([0, 0, 0]);
  });

  it("averages a texture in linear light: sRGB texels decoded before the mean, data texels as they are", () => {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    // Black and white texels: their linear mean is 0.5, not the sRGB mid-grey's 0.214.
    const pixels = [0, 0, 0, 255, 255, 255, 255, 127];
    textureMean(pixels, true, out);
    expect(out[0]).toBeCloseTo(0.5, 6);
    expect(out[3]).toBeCloseTo((255 + 127) / 2 / 255, 6);
    const grey = [188, 188, 188, 255];
    expect(textureMean(grey, true, out)[0]).toBeCloseTo(0.503, 2);
    expect(textureMean(grey, false, out)[0]).toBeCloseTo(188 / 255, 6);
    expect(textureMean([], true, out)).toEqual([1, 1, 1, 1]);
  });

  it("mixes an instance's materials by area: albedo times its texture's mean, emission times its map's", () => {
    const mix = new GiColorMix();
    mix.begin();
    mix.add({ albedo: [1, 0, 0, 1], emission: [0, 0, 0] }, [0.5, 0.5, 0.5, 1], null, false, "opaque", 3);
    mix.add({ albedo: [0, 0, 1, 1], emission: [4, 4, 0] }, null, [0.25, 1, 1, 1], false, "opaque", 1);
    mix.end();
    expect(mix.albedo).toEqual([0.375, 0, 0.25]);
    expect(mix.emission).toEqual([0.25, 1, 0]);
    expect(mix.opacity).toBe(1);
  });

  it("makes an unlit material emit its colour and reflect nothing", () => {
    const mix = new GiColorMix();
    mix.begin();
    mix.add({ albedo: [0.2, 0.8, 1, 1], emission: [9, 9, 9] }, [0.5, 1, 1, 1], null, true, "opaque", 1);
    mix.end();
    expect(mix.albedo).toEqual([0, 0, 0]);
    expect(mix.emission).toEqual([0.1, 0.8, 1]);
  });

  it("is opaque unless a material's alpha is coverage: then colour alpha times texture alpha, by area", () => {
    const mix = new GiColorMix();
    mix.begin();
    mix.add({ albedo: [1, 1, 1, 0.5], emission: [0, 0, 0] }, [1, 1, 1, 0.5], null, false, "coverage", 1);
    mix.add({ albedo: [1, 1, 1, 0.5], emission: [0, 0, 0] }, null, null, false, "opaque", 1);
    mix.end();
    expect(mix.opacity).toBeCloseTo((0.25 + 1) / 2, 6);
  });

  it("is white, opaque and dark with no area (a mesh with no triangles)", () => {
    const mix = new GiColorMix();
    mix.begin();
    mix.add({ albedo: [0, 0, 0, 1], emission: [5, 5, 5] }, null, null, false, "opaque", 0);
    mix.end();
    expect([...mix.albedo, mix.opacity, ...mix.emission]).toEqual([1, 1, 1, 1, 0, 0, 0]);
  });
});
