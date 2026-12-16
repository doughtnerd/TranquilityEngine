// ADR 0729: height fog fogs the sky by its optical depth along each direction, as Unreal's height fog does.
import { describe, expect, it } from "vitest";
import { defaultSky } from "../sky/skyFormat";
import { cpuSky } from "../render/sky/cpuSky";
import { packSkyUniforms, type SkyFrame } from "../render/sky/skyUniforms";
import { SKY, SKY_UNIFORMS } from "../render/sky/skySource";

const RED = [50, 0, 0];
const frame = (fog: SkyFrame["fog"]): SkyFrame => {
  const s = defaultSky();
  return { settings: { ...s, clouds: [], horizon: { ...s.horizon, fogBlend: 0 } }, time: 12, seconds: 0, rotation: 0, intensity: 1, fog, baking: true, moonTexture: false, milkyWayTexture: false, cloudQuality: "off", clouds: null };
};
/** How far towards the (red) fog colour the sky went in direction dir: its red share. */
const share = (fog: SkyFrame["fog"], dir: number[]): number => {
  const c = cpuSky(frame(fog))(dir);
  const clear = cpuSky(frame(null))(dir);
  return (c[0]! - clear[0]!) / (RED[0]! - clear[0]!);
};

describe("the sky under height fog (ADR 0729)", () => {
  const height = { density: 0.003, falloff: 0.07 };
  it("without height fog covers the whole sky by the Fog's amount", () => {
    expect(share({ color: RED, amount: 0.3, lit: true }, [0, 1, 0])).toBeCloseTo(0.3, 3);
  });

  it("with height fog is thick at the horizon and thin overhead, never past the amount", () => {
    const fog = { color: RED, amount: 0.3, lit: true, height };
    const level = share(fog, [0, 0, -1]);
    const up = share(fog, [0, 1, 0]);
    expect(level).toBeCloseTo(0.3, 3);
    expect(up).toBeCloseTo(0.3 * (1 - Math.exp(-0.003 / 0.07)), 3);
    expect(share(fog, [0, 0.2, -0.98])).toBeGreaterThan(up);
    expect(share(fog, [0, 0.2, -0.98])).toBeLessThan(level);
  });
});

// ADR 0779 M1 wave 3 (the audit's "fog applied twice"): while volumetric fog runs, its apply pass fogs the sky with the
// grid's far slice, which already holds the height fog up to the grid's end. The sky's own height fog then starts there
// (`fogStart`: the end as a view depth and the camera's view-z axis), or the first metres were fogged twice.
describe("the sky's height fog beyond a volumetric grid", () => {
  const height = { density: 0.02, falloff: 0.01 };
  const fog = { color: RED, amount: 1, lit: true, height };
  /** The sky in `dir` under `f`, with `fogStart` set as the drawn sky binds it (the packed frame has 0: from the eye). */
  const sky = (f: SkyFrame["fog"], start: number[], dir: number[]): number[] => {
    const packed = packSkyUniforms(frame(f));
    const uniforms: Record<string, number[]> = {};
    SKY_UNIFORMS.forEach((name, i) => (uniforms[name] = Array.from(packed.subarray(i * 4, i * 4 + 4))));
    expect(uniforms.fogStart).toEqual([0, 0, 0, 0]);
    uniforms.fogStart = start;
    const white = () => [1, 1, 1, 1];
    return SKY.js({ uniforms, textures: { moonTex: white, milkyTex: white, cloudTex: white, msLut: white } }).fn("skyColor")(dir) as number[];
  };
  /** The sky's red share (how far towards the red fog colour it went) with `fogStart` set to `start`. */
  const shareFrom = (start: number[], dir: number[]): number => {
    const clear = sky(null, start, dir);
    return (sky(fog, start, dir)[0]! - clear[0]!) / (RED[0]! - clear[0]!);
  };
  /** The sky's height fog amount along `dir` from `s0` metres on (ADR 0729's closed form, from the start). */
  const amount = (dir: number[], s0: number): number => {
    const kf = height.falloff * Math.max(dir[1]!, 0);
    const tau = height.density * (kf > 1e-6 ? (Math.exp(-kf * s0) - Math.exp(-kf * 20000)) / kf : 20000 - s0);
    return 1 - Math.exp(-tau);
  };

  it("starts at the eye without a grid, as before", () => {
    const dir = [0, 0.6, -0.8];
    expect(shareFrom([0, 0, 0, 1], dir)).toBeCloseTo(amount(dir, 0), 4);
  });

  it("starts at the grid's end along each direction: its view depth over the direction's share of the view axis", () => {
    const forward = [0, 0, -1];
    for (const dir of [[0, 0.6, -0.8], [0.6, 0.48, -0.64], [0, 0.995, -0.0998749]]) {
      const along = 120 / (dir[0]! * forward[0]! + dir[1]! * forward[1]! + dir[2]! * forward[2]!);
      const got = shareFrom([120, ...forward], dir);
      expect(got).toBeCloseTo(amount(dir, Math.min(along, 20000)), 4);
      expect(got).toBeLessThan(amount(dir, 0));
    }
  });
});
