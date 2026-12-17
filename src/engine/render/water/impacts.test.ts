// The impact detector (ADR 0663 §3): waves hitting walls and hulls hard enough to throw spray.
import { describe, expect, it } from "vitest";
import { IMPACT_COOLDOWN, WaterImpactDetector, type WaterImpactPoint, type WaterImpactSample } from "./impacts";
import { createGerstnerResult, gerstner, packWaves, type WaterWave } from "./gerstner";

/** A wall at x = 0 facing −x (its normal points out into the water, toward −x). */
const wallPoint: WaterImpactPoint = { key: "w", x: 0, z: 0, nx: -1, nz: 0 };
const water = (s: Partial<WaterImpactSample>) => (): WaterImpactSample => ({ height: 0.5, vx: 0, vy: 0.5, vz: 0, waveHeight: 2, ...s });

describe("WaterImpactDetector", () => {
  it("fires when a rising crest drives water into a wall, sized by the impact squared times the wave height", () => {
    const d = new WaterImpactDetector();
    const hits = d.check([wallPoint], water({ vx: 2 }), 0);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ key: "w", x: 0, z: 0, nx: -1, nz: 0, height: 0.5, strength: 2, waveHeight: 2, size: 1 });
    const d2 = new WaterImpactDetector();
    expect(d2.check([wallPoint], water({ vx: 4, waveHeight: 1 }), 0)[0].size).toBeCloseTo(2, 12);
  });

  it("stays quiet in calm water, as water falls or sits below rest, and when it moves away from the wall", () => {
    const d = new WaterImpactDetector();
    expect(d.check([wallPoint], water({ vx: 0.5 }), 0)).toHaveLength(0); // under 1 m/s
    expect(d.check([wallPoint], water({ vx: 3, vy: -0.2 }), 1)).toHaveLength(0); // falling
    expect(d.check([wallPoint], water({ vx: 3, height: -0.1 }), 2)).toHaveLength(0); // a trough
    expect(d.check([wallPoint], water({ vx: -3 }), 3)).toHaveLength(0); // away from the wall
    expect(d.check([wallPoint], water({ vz: 3 }), 4)).toHaveLength(0); // along it
  });

  it("lets each point fire once per cooldown, independently of other points", () => {
    const d = new WaterImpactDetector();
    const other: WaterImpactPoint = { ...wallPoint, key: "v", z: 1 };
    const hard = water({ vx: 2 });
    expect(d.check([wallPoint], hard, 0)).toHaveLength(1);
    expect(d.check([wallPoint], hard, 0.3)).toHaveLength(0);
    expect(d.check([wallPoint, other], hard, 0.5).map((h) => h.key)).toEqual(["v"]);
    expect(d.check([wallPoint, other], hard, IMPACT_COOLDOWN + 1e-6).map((h) => h.key)).toEqual(["w"]);
    // A clock that goes back (a restart) doesn't hold points silent.
    expect(d.check([wallPoint, other], hard, 0.1)).toHaveLength(2);
  });

  it("uses the water's velocity relative to a moving hull", () => {
    const bow: WaterImpactPoint = { key: "bow", x: 0, z: 0, nx: 1, nz: 0, vx: 3, vz: 0 }; // facing +x, moving +x
    const still = water({ vx: 0 });
    const ahead = new WaterImpactDetector().check([bow], still, 0);
    expect(ahead).toHaveLength(1);
    expect(ahead[0].strength).toBeCloseTo(3, 12);
    expect(new WaterImpactDetector().check([{ ...bow, vx: -3 }], still, 0)).toHaveLength(0); // backing away
    // Water chasing a hull at the same speed doesn't hit it.
    expect(new WaterImpactDetector().check([{ ...bow, nx: -1, vx: 2 }], water({ vx: 2 }), 0)).toHaveLength(0);
  });

  it("throws spray along a wall in a storm sea of Gerstner waves, and none in a calm one", () => {
    const run = (steepness: number, scale: number) => {
      const waves: WaterWave[] = [{ direction: 0, wavelength: 30, steepness, speed: 0 }];
      const d = new WaterImpactDetector();
      const fired: number[] = [];
      const g = createGerstnerResult();
      for (let t = 0; t < 20; t += 1 / 60) {
        const packed = packWaves(waves, scale, t);
        const sample = (p: WaterImpactPoint) => {
          gerstner(packed, p.x, p.z, g);
          return { height: g.dy, vx: g.vx, vy: g.vy, vz: g.vz, waveHeight: 2 * g.amplitude };
        };
        if (d.check([wallPoint], sample, t).length > 0) fired.push(t);
      }
      return fired;
    };
    expect(run(0.05, 1)).toHaveLength(0);
    const storm = run(0.3, 1.5);
    const period = 30 / Math.sqrt((9.81 * 30) / (2 * Math.PI));
    expect(storm.length).toBeGreaterThanOrEqual(Math.floor(20 / period) - 1);
    for (let i = 1; i < storm.length; i++) expect(storm[i] - storm[i - 1]).toBeGreaterThanOrEqual(IMPACT_COOLDOWN - 1e-9);
  });
});
