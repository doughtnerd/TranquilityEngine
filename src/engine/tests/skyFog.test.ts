// ADR 0729: height fog fogs the sky by its optical depth along each direction, as Unreal's height fog does.
import { describe, expect, it } from "vitest";
import { defaultSky } from "../sky/skyFormat";
import { cpuSky } from "../render/sky/cpuSky";
import type { SkyFrame } from "../render/sky/skyUniforms";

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
