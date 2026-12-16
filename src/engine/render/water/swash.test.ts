// ADR 0765: waves run up the shore and drain back. The run-up's KSL (its JavaScript build, ADR 0250) against its CPU
// twin, and `sampleSurface` floating on it over a baked beach.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager, WaterSurface, type WaterWave } from "../../../myco";
import type { World } from "../../core/World";
import { shaderSource } from "../shaderSource/shaderSource";
import { buildWaterDepthMap, sampleDepthMap, sampleShoreSite, setSurfaceDepthMap } from "./depthMap";
import { GERSTNER_SHADER, WATER_PRESET, gerstner, packWaves, waveUniforms, type PackedWaves } from "./gerstner";
import { SHORE_SHADER } from "./shoreShader";
import { SWASH_DRIFT_PER_METRE, SWASH_FOAM_DECAY, SWASH_HEIGHT, SWASH_JITTER, SWASH_SHADER, SWASH_UPRUSH, swashLevel, swashReach, swashUniform } from "./swash";
import { sampleSurface, waterTime } from "./WaterSurface";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const SHADER = shaderSource(GERSTNER_SHADER, SWASH_SHADER);
type Fn = (...args: (number | number[])[]) => number;
function shader(p: PackedWaves, uniform: number[]): (name: string) => Fn {
  const program = SHADER.js({ uniforms: { ...waveUniforms(p), mycoRunup: uniform } });
  return (name) => program.fn(name) as Fn;
}

/** One wave heading +x, toward a beach whose dry land starts at x = 20. */
const ONSHORE: WaterWave[] = [{ direction: 0, wavelength: 20, steepness: 0.1, speed: 0 }];

describe("the run-up's shape (ADR 0765)", () => {
  it("runs up fast and drains back slower, between 0 and 1", () => {
    const profile = shader(packWaves(ONSHORE, 1, 0), [0.2, 0, 14, 1])("mycoSwashProfile");
    expect(profile(0)).toBeCloseTo(0, 12);
    expect(profile(SWASH_UPRUSH)).toBeCloseTo(1, 12);
    expect(profile(0.99999)).toBeCloseTo(0, 3);
    let peak = 0, top = -1;
    for (let t = 0; t < 1; t += 0.001) {
      const p = profile(t);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1 + 1e-12);
      if (p > top) { top = p; peak = t; }
    }
    // The advance takes under half the cycle, the retreat the rest.
    expect(peak).toBeLessThan(0.5);
    expect(1 - peak).toBeGreaterThan(peak * 2);
    // The sheet slows to a stop at the top, and backwash starts slowly and drains faster.
    expect(profile(0.05) - profile(0)).toBeGreaterThan(profile(SWASH_UPRUSH) - profile(SWASH_UPRUSH - 0.05));
    expect(profile(SWASH_UPRUSH) - profile(SWASH_UPRUSH + 0.05)).toBeLessThan(profile(0.9) - profile(0.95));
  });

  it("is off at a height of 0, without waves and in calm water", () => {
    const packed = packWaves(ONSHORE, 1, 3);
    expect(swashUniform(packed, 0, 1)).toEqual([0, 0, 0, 0]);
    expect(swashUniform(packed, 0.2, 0)).toEqual([0, 0, 0, 0]);
    expect(swashUniform(packWaves([], 1, 3), 0.2, 1)).toEqual([0, 0, 0, 0]);
    const off = shader(packed, [0, 0, 0, 0]);
    for (const shore of [-3, 0, 2]) {
      expect(off("mycoSwashLevel")([0, 0], [0.1, shore, -1, 0])).toBe(0);
      expect(swashLevel(packed, [0, 0, 0, 0], 0, 0, shore, -1, 0)).toEqual({ level: 0, rate: 0 });
    }
  });

  it("follows the largest wave, scales with waveScale and reaches further for a higher run-up", () => {
    const packed = packWaves(WATER_PRESET.map((w) => ({ ...w })), 1, 0);
    const u = swashUniform(packed, 0.3, 2);
    expect(u[0]).toBeCloseTo(0.6, 12);
    expect(u[1]).toBe(0); // the preset's first wave is its largest
    expect(u[2]).toBe(swashReach(0.6));
    expect(u[3]).toBe(1);
    expect(swashReach(0.4)).toBeGreaterThan(swashReach(0.2));
    expect(swashUniform(packWaves([{ direction: 0, wavelength: 20, steepness: 0.1, speed: -3 }], 1, 0), 0.2, 1)[3]).toBe(-1);
    expect(swashUniform(packed, Number.NaN, 1)[0]).toBe(SWASH_HEIGHT);
  });

  it("covers the beach out to its reach and fades out inland and out to sea", () => {
    const weight = shader(packWaves(ONSHORE, 1, 0), [0.2, 0, 14, 1])("mycoSwashWeight");
    for (const s of [-14, -6, 0]) expect(weight(s, 14)).toBe(1);
    expect(weight(-17, 14)).toBeGreaterThan(0);
    expect(weight(-17, 14)).toBeLessThan(1);
    expect(weight(-21, 14)).toBe(0);
    expect(weight(7, 14)).toBeCloseTo(0.5, 12);
    expect(weight(14, 14)).toBe(0);
    expect(weight(10000, 14)).toBe(0);
  });

  it("starts each run-up as the wave's open-sea crest reaches the shore line", () => {
    const fn = (t: number) => {
      const p = packWaves(ONSHORE, 1, t);
      return { p, theta: shader(p, swashUniform(p, 0.2, 1))("mycoSwashTheta") };
    };
    // Points up and down the beach share their foot on the shore line (x = 20), so they share their timing.
    const period = 20 / Math.sqrt((9.81 * 20) / (2 * Math.PI));
    let crestAt = 0, best = -Infinity;
    for (let t = 0; t < period; t += period / 2000) {
      const h = gerstner(packWaves(ONSHORE, 1, t), 20, 0).dy;
      if (h > best) { best = h; crestAt = t; }
    }
    const { theta } = fn(crestAt);
    const at = theta([20, 4], 0, [-1, 0]);
    // Give or take the along-shore wobble (ADR 0772).
    expect(Math.min(at, 1 - at)).toBeLessThan(SWASH_JITTER + 0.002);
    expect(theta([25, 4], -5, [-1, 0])).toBeCloseTo(at, 9);
    expect(theta([12, 4], 8, [-1, 0])).toBeCloseTo(at, 9);
  });

  it("wobbles its timing slowly along the shore, so the run-up never moves as one straight line (ADR 0772)", () => {
    // A wave square on to a straight beach: without the wobble every foot along it would share one timing.
    const p = packWaves(ONSHORE, 1, 0);
    const theta = shader(p, swashUniform(p, 0.2, 1))("mycoSwashTheta");
    const along = Array.from({ length: 81 }, (_, i) => theta([20, -200 + i * 5], 0, [-1, 0]));
    const offsets = along.map((t) => ((t - along[0] + 1.5) % 1) - 0.5);
    const spread = Math.max(...offsets) - Math.min(...offsets);
    expect(spread).toBeGreaterThan(SWASH_JITTER * 0.8);
    expect(spread).toBeLessThanOrEqual(SWASH_JITTER * 2 + 1e-9);
    // Slowly: under a sixtieth of a cycle a metre along the shore.
    for (let i = 1; i < offsets.length; i++) expect(Math.abs(offsets[i] - offsets[i - 1]) / 5).toBeLessThan(1 / 60);
  });
});

describe("the run-up on the CPU and in the shader (ADR 0765)", () => {
  it("gives the same level, and its rate is the level's time derivative", () => {
    const r = rng(7);
    for (let set = 0; set < 8; set++) {
      const waves: WaterWave[] = Array.from({ length: 1 + Math.floor(r() * 6) }, () => ({ direction: r() * 360, wavelength: 3 + r() * 40, steepness: r() * 0.15, speed: r() < 0.7 ? 0 : r() * 8 - 4 }));
      const height = r() * 0.5, scale = 0.5 + r();
      const t = r() * 300;
      const packed = packWaves(waves, scale, t);
      const u = swashUniform(packed, height, scale);
      const level = shader(packed, u)("mycoSwashLevel");
      for (let i = 0; i < 20; i++) {
        const x = (r() - 0.5) * 400, z = (r() - 0.5) * 400, shore = (r() - 0.6) * 30, a = r() * Math.PI * 2;
        const sx = Math.cos(a), sz = Math.sin(a);
        const cpu = swashLevel(packed, u, x, z, shore, sx, sz);
        expect(cpu.level).toBeCloseTo(level([x, z], [1, shore, sx, sz]), 6);
        expect(cpu.level).toBeGreaterThanOrEqual(0);
        expect(cpu.level).toBeLessThanOrEqual(u[0] + 1e-12);
        const dt = 1e-5;
        const later = swashLevel(packWaves(waves, scale, t + dt), u, x, z, shore, sx, sz).level;
        // Away from the cycle's wrap (where the level jumps from its end back to 0 only in slope, not in value).
        if (Math.abs(later - cpu.level) < 0.01) expect(cpu.rate).toBeCloseTo((later - cpu.level) / dt, 1);
      }
    }
  });

  it("reads the shore site as the shader does", () => {
    const size = 100, n = 50;
    const map = buildWaterDepthMap({ size, resolution: n, groundAt: (x, z) => (x - 20) * 0.04 + Math.sin(z * 0.1) * 0.2, hash: "" });
    const program = SHORE_SHADER.js({
      uniforms: { mycoShoreMap: [1 / size, 1 / n, 0, 0], mycoShoreFoam: [0, 0, 0, 0], mycoSceneView: [1, 1, 0, 0] },
      textures: {
        mycoDepthMap: (uv) => {
          const s = sampleDepthMap(map, (uv[0] - 0.5) * size, (uv[1] - 0.5) * size);
          return [s.depth, s.shore, 0, 0];
        },
        mycoSceneDepth: () => [0, 0, 0, 0],
      },
    });
    const shoreAt = program.fn("mycoShoreAt") as (rest: number[]) => number[];
    for (const [x, z] of [[0, 0], [18, 7], [23.3, -12], [-40, 30], [45, 45]]) {
      const cpu = sampleShoreSite(map, x, z);
      const gpu = shoreAt([x, z]);
      expect(cpu.depth).toBeCloseTo(gpu[0], 6);
      expect(cpu.shore).toBeCloseTo(gpu[1], 6);
      expect(cpu.sx).toBeCloseTo(gpu[2], 6);
      expect(cpu.sz).toBeCloseTo(gpu[3], 6);
    }
    // Seaward on this beach is -x.
    const site = sampleShoreSite(map, 22, 0);
    expect(site.shore).toBeLessThan(0);
    expect(site.sx).toBeLessThan(-0.8); // the wavy shore line turns it a little
    expect(sampleShoreSite(null, 1, 2)).toMatchObject({ sx: 0, sz: 0 });
  });

  it("lays foam along the sheet's thin leading edge, strongest while it advances", () => {
    const cover = shader(packWaves(ONSHORE, 1, 0), [0.2, 0, 14, 1])("mycoSwashFoamCover");
    expect(cover(0, 0.15, 0.2)).toBe(1); // at the edge, running up
    expect(cover(0.004, 0.15, 0.2)).toBe(1);
    expect(cover(0.05, 0.15, 0.2)).toBe(0); // a lace at the edge, not the whole sheet
    expect(cover(0.5, 0.15, 0.2)).toBe(0); // deep in the sheet
    expect(cover(-0.5, 0.15, 0.2)).toBe(0); // far up the dry beach
    expect(cover(0, 0.15, 0.8)).toBeLessThan(cover(0, 0.15, 0.2)); // draining back: a thinner lace
    expect(cover(0, 0.15, 0.8)).toBeGreaterThan(0);
    expect(cover(0, 0, 0.2)).toBe(0); // no run-up there
    expect(shader(packWaves(ONSHORE, 1, 0), [0, 0, 0, 0])("mycoSwashFoamCover")(0, 0.15, 0.2)).toBe(0);
  });
});

describe("the breaking wave's foam follows the swash (ADR 0772)", () => {
  const packed = packWaves(ONSHORE, 1, 0);
  /** The run-up's functions for a 0.2 m run-up with a 14 m reach. */
  const fn = shader(packed, [0.2, 0, 14, 1]);
  const foam = fn("mycoSwashFoam");
  /** A point on a 1:25 beach (dry land from x = 20) at shore distance s: its rest position and site. */
  const at = (s: number) => ({ rest: [20 - s, 0], site: [s * 0.04, s, -1, 0] });
  /** The foam at shore distance s at swash cycle theta, 2.5 m of it out to sea. */
  const cover = (s: number, theta: number) => {
    const { rest, site } = at(s);
    return foam(rest, site, theta, 2.5);
  };

  it("rises up the beach with the run-up, full just behind the edge and thinner further back", () => {
    // 2 m up the beach (0.08 m above the rest level) the edge arrives part way through the uprush.
    const arrive = (Math.asin(0.08 / 0.2) / (Math.PI / 2)) * SWASH_UPRUSH;
    expect(cover(-2, arrive + 1e-6)).toBeCloseTo(1, 4);
    expect(cover(-2, arrive - 0.01)).toBeLessThan(0.06); // not there yet: last cycle's foam, nearly gone
    // At the top of the run-up the foam just reached is fresh, the foam at the shore line older.
    expect(cover(-4.9, SWASH_UPRUSH)).toBeGreaterThan(cover(-2, SWASH_UPRUSH) as number);
    expect(cover(-2, SWASH_UPRUSH)).toBeGreaterThan(cover(0, SWASH_UPRUSH) as number);
    // Above the run-up's reach, none.
    expect(cover(-5.2, SWASH_UPRUSH)).toBe(0);
  });

  it("lingers and thins to lace as the sheet drains, over the cycle", () => {
    let last = Infinity;
    for (let t = 0.05; t < 1; t += 0.05) {
      const c = cover(-1, t);
      expect(c).toBeLessThanOrEqual(last);
      last = c;
    }
    // A third of a cycle after it was made, about a third is left; by the next run-up almost none.
    const made = (Math.asin(0.04 / 0.2) / (Math.PI / 2)) * SWASH_UPRUSH;
    expect(cover(-1, made + 1 / SWASH_FOAM_DECAY)).toBeCloseTo(Math.exp(-1), 6);
    expect(cover(-1, 0.999)).toBeLessThan(0.1);
  });

  it("comes in with the bore out to sea, out to its width, and meets the sheet's foam at the shore line", () => {
    // Out to sea the foam is made as the open-sea crest passes the point itself (with the wobble of its foot), a
    // little before the run-up starts at the shore line.
    const theta = fn("mycoSwashTheta"), cycle = fn("mycoSwashCycle"), jitter = fn("mycoSwashJitter");
    for (const s of [0.5, 1.5]) {
      const { rest, site } = at(s);
      const c = cycle(rest) + jitter([20, 0]);
      const age = c - Math.floor(c);
      const fresh = 1 - smoothstep(0, 2.5, s);
      expect(foam(rest, site, theta(rest, s, [-1, 0]), 2.5)).toBeCloseTo(fresh * Math.exp(-age * SWASH_FOAM_DECAY), 6);
      // The bore reached here s / wavelength of a cycle before the shore line: this point is that far ahead in its cycle.
      const atShore = cycle([20, 0]) + jitter([20, 0]);
      expect((((c - atShore) % 1) + 1) % 1).toBeCloseTo(s / 20, 6);
    }
    expect(cover(2.5, 0.01)).toBe(0);
    expect(cover(10, 0.01)).toBe(0);
    expect(foam(at(1).rest, at(1).site, 0.01, 0)).toBe(0); // no width: none out to sea
    // Either side of the still shore line the foam is the same: no line where it changes.
    for (const time of [0.3, 1.1, 2.6, 3.4]) {
      const later = shader(packWaves(ONSHORE, 1, time), [0.2, 0, 14, 1]);
      const side = (s: number) => {
        const { rest, site } = at(s);
        return later("mycoSwashFoam")(rest, site, later("mycoSwashTheta")(rest, s, [-1, 0]), 2.5);
      };
      expect(side(-0.001)).toBeCloseTo(side(0.001), 2);
    }
  });

  it("is nothing with the run-up off", () => {
    const off = shader(packed, [0, 0, 0, 0])("mycoSwashFoam");
    expect(off([18, 0], [-0.08, -2, -1, 0], 0.2, 2.5)).toBe(0);
  });

  it("carries the foam's pattern up the beach with the sheet and back", () => {
    const drift = fn("mycoSwashDrift");
    expect(drift(0)).toBeCloseTo(0, 9);
    expect(drift(SWASH_UPRUSH)).toBeCloseTo(0.2 * SWASH_DRIFT_PER_METRE, 9);
    expect(drift(0.15)).toBeGreaterThan(0);
    expect(drift(0.15)).toBeLessThan(drift(SWASH_UPRUSH) as number);
    expect(drift(0.8)).toBeLessThan(drift(0.5) as number);
  });
});

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

describe("sampleSurface runs up the beach (ADR 0765)", () => {
  afterEach(() => Assets.clearSources());

  it("advances the waterline up the beach and back with each wave, faster up than back", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] } }));
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const water = GameObject.create("sea").addBehavior(WaterSurface);
    water.waves = ONSHORE.map((w) => ({ ...w }));
    water.swash = 0.2;
    engine.step(1 / 60);
    const world = engine.world as unknown as World;
    const t0 = waterTime(world);
    // A 1:25 beach: dry land from x = 20, 0.2 m of run-up is 5 m up it.
    const slope = 0.04;
    const ground = (x: number) => (x - 20) * slope;
    setSurfaceDepthMap(water, buildWaterDepthMap({ size: 200, resolution: 100, groundAt: ground, hash: "" }));
    /** The waterline: the furthest point up the beach the water covers. */
    const edge = (t: number) => {
      let x = 14;
      while (x < 40 && sampleSurface(water, x + 0.05, 0, t).height > ground(x + 0.05)) x += 0.05;
      return x;
    };
    const period = 20 / Math.sqrt((9.81 * 20) / (2 * Math.PI));
    const edges: number[] = [];
    for (let i = 0; i < 120; i++) edges.push(edge(t0 + (i / 120) * period));
    const top = Math.max(...edges), bottom = Math.min(...edges);
    expect(top).toBeGreaterThan(20 + (0.2 / slope) * 0.9); // about 5 m up the beach at the top of the run-up
    expect(top).toBeLessThan(20 + (0.2 / slope) * 1.1);
    expect(bottom).toBeLessThan(20.5); // and back to the rest shore line
    // The advance takes less of the cycle than the retreat.
    const iTop = edges.indexOf(top), iBottom = edges.indexOf(bottom);
    const up = (iTop - iBottom + 120) % 120, down = 120 - up;
    expect(up).toBeLessThan(down);
    // The water's vertical velocity includes the run-up.
    for (const t of [t0 + 0.3, t0 + 1.1, t0 + 2.6]) {
      const a = sampleSurface(water, 23, 0, t), b = sampleSurface(water, 23, 0, t + 1e-4);
      if (Math.abs(b.height - a.height) < 0.01) expect(a.velocity.y).toBeCloseTo((b.height - a.height) / 1e-4, 1);
    }
    // Off, the waterline stays put; far from shore nothing changes.
    const far = sampleSurface(water, -60, 0, t0 + 1);
    water.swash = 0;
    expect(edge(t0 + period * 0.3)).toBeLessThan(20.1);
    expect(sampleSurface(water, -60, 0, t0 + 1)).toEqual(far);
    engine.dispose();
  });
});
