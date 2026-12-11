// ADR 0727: the atmosphere's multiple scattering (Hillaire 2020) and ozone layer, on a physical sky only.
import { describe, expect, it } from "vitest";
import { MULTIPLE_SCATTERING_SIZE, multipleScatteringTable, sampleMultipleScattering, skyMultipleScattering } from "../sky/atmosphereLut";
import { defaultSky, type SkySettings } from "../sky/skyFormat";
import { atmosphereMedium, ozoneDensity, sunRadiance, transmittance } from "../sky/skyMath";
import { cpuSky } from "../render/sky/cpuSky";
import { SKY_UNIFORMS } from "../render/sky/skySource";
import { packSkyUniforms, type SkyFrame } from "../render/sky/skyUniforms";

const clear = (physical: boolean, elevation: number, patch: Partial<SkySettings> = {}): SkySettings => {
  const s = defaultSky();
  return { ...s, physicalUnits: physical, clouds: [], sun: { ...s.sun, placement: "manual", elevation, azimuth: 0 }, ...patch };
};
const frame = (settings: SkySettings): SkyFrame => ({ settings, time: 12, seconds: 0, rotation: 0, intensity: 1, fog: null, baking: true, moonTexture: false, milkyWayTexture: false, cloudQuality: "off", clouds: null });
const uniform = (u: Float32Array, name: (typeof SKY_UNIFORMS)[number]) => Array.from(u.subarray(SKY_UNIFORMS.indexOf(name) * 4, SKY_UNIFORMS.indexOf(name) * 4 + 4));
const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

describe("the ozone layer", () => {
  it("is a tent centred on 25 km, 30 km wide", () => {
    expect(ozoneDensity(25e3)).toBe(1);
    expect(ozoneDensity(17.5e3)).toBeCloseTo(0.5, 6);
    expect(ozoneDensity(40e3)).toBe(0);
    expect(ozoneDensity(5e3)).toBe(0);
  });

  it("absorbs sunlight, the green and red more than the blue", () => {
    const clean = transmittance(90, 1, 1, 0);
    const ozone = transmittance(90, 1, 1, 1);
    const kept = ozone.map((v, i) => v / clean[i]!);
    for (const k of kept) expect(k).toBeLessThan(1);
    expect(kept[1]).toBeLessThan(kept[0]!);
    expect(kept[0]).toBeLessThan(kept[2]!);
    expect(kept[1]).toBeGreaterThan(0.95); // about 0.03 optical depth at the zenith
    // Near the horizon the path through the layer is far longer.
    expect(transmittance(2, 1, 1, 1)[1] / transmittance(2, 1, 1, 0)[1]).toBeLessThan(kept[1]! - 0.05);
  });

  it("counts in a physical sky's sun, so the sky's sun and the scene light stay one (ADR 0721)", () => {
    const s = clear(true, 45);
    expect(atmosphereMedium(s).ozone).toBe(1);
    const t0 = transmittance(90, 1, 1, 1);
    expect(sunRadiance(s)).toBeCloseTo(s.lighting.sunIntensity / ((t0[0] + t0[1] + t0[2]) / 3), 6);
    expect(atmosphereMedium(clear(false, 45)).ozone).toBe(0);
  });
});

describe("multiple scattering (Hillaire 2020)", () => {
  const table = multipleScatteringTable(atmosphereMedium(clear(true, 45)));
  const at = (muS: number, height: number) => sampleMultipleScattering(table, muS * 0.5 + 0.5, height / 100e3);

  it("is a small table of positive, finite light, brightest with the sun high and fading after sunset", () => {
    expect(table.size).toBe(MULTIPLE_SCATTERING_SIZE);
    for (const v of table.data) expect(Number.isFinite(v) && v >= 0).toBe(true);
    const noon = at(1, 500), low = at(0.1, 500), night = at(-0.6, 500);
    expect(lum(noon)).toBeGreaterThan(lum(low));
    expect(lum(low)).toBeGreaterThan(lum(night) * 5);
    // Bluer than white: it is mostly Rayleigh light.
    expect(noon[2]).toBeGreaterThan(noon[0]!);
    // Thinner air scatters less of it back.
    expect(lum(at(1, 30e3))).toBeLessThan(lum(noon));
  });

  it("brightens with a brighter ground, which bounces sunlight into the air", () => {
    const air = atmosphereMedium(clear(true, 45));
    const bright = multipleScatteringTable({ ...air, groundAlbedo: [0.8, 0.8, 0.8] });
    expect(lum(sampleMultipleScattering(bright, 0.9, 0.01))).toBeGreaterThan(lum(sampleMultipleScattering(table, 0.9, 0.01)) * 1.2);
  });

  it("reads like the GPU's bilinear sampler: texel centres exact, edges clamped", () => {
    const n = table.size;
    const texel = (i: number, j: number) => Array.from(table.data.subarray((j * n + i) * 4, (j * n + i) * 4 + 4));
    expect(sampleMultipleScattering(table, 3.5 / n, 7.5 / n)).toEqual(texel(3, 7));
    expect(sampleMultipleScattering(table, -1, 2)).toEqual(texel(0, n - 1));
    const mid = sampleMultipleScattering(table, 4 / n, 7.5 / n);
    for (let c = 0; c < 3; c++) expect(mid[c]).toBeCloseTo((texel(3, 7)[c]! + texel(4, 7)[c]!) / 2, 6);
  });

  it("is made once per atmosphere, and only for a physical atmosphere sky", () => {
    expect(skyMultipleScattering(clear(true, 45))).toBe(table);
    expect(skyMultipleScattering(clear(false, 45))).toBeNull();
    expect(skyMultipleScattering({ ...clear(true, 45), mode: "gradient" })).toBeNull();
  });
});

describe("the sky shader's atmosphere (ADR 0727)", () => {
  it("turns multiple scattering and ozone on for a physical atmosphere sky only", () => {
    expect(uniform(packSkyUniforms(frame(clear(true, 45))), "atmosPhys").slice(0, 2)).toEqual([1, 1]);
    expect(uniform(packSkyUniforms(frame(clear(false, 45))), "atmosPhys").slice(0, 2)).toEqual([0, 0]);
    expect(uniform(packSkyUniforms(frame({ ...clear(true, 45), mode: "gradient" })), "atmosPhys").slice(0, 2)).toEqual([0, 0]);
  });

  it("adds the light single scattering misses: a physical sky is brighter for its sun than the same air drawn artistic", () => {
    for (const elevation of [11, 45]) {
      // Each sky's radiance per unit of its own sun and output scale: what's left differs only by the added orders and ozone.
      const per = (physical: boolean) => {
        const s = clear(physical, elevation);
        const u = packSkyUniforms(frame(s));
        const k = uniform(u, "skyOut")[0]! * uniform(u, "sunTint")[3]!;
        const sky = cpuSky(frame(s));
        return { zenith: lum(sky([0, 1, 0])) / k, horizon: lum(sky([0, 0.05, -0.999])) / k };
      };
      const phys = per(true), art = per(false);
      expect(phys.zenith / art.zenith).toBeGreaterThan(1.1);
      expect(phys.zenith / art.zenith).toBeLessThan(1.6);
      expect(phys.horizon).toBeGreaterThan(art.horizon);
    }
  });
});
