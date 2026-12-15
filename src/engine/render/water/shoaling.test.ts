// Shoaling and the water's velocity (ADR 0663 §2, §3; the whole sum's breaking cap, mask depth and shore clamp, ADR 0755): the depth-aware wave sum on the CPU and in KSL (its JavaScript
// build, ADR 0250), and `sampleSurface` floating on it when a surface has a depth map.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, Quaternion, SceneManager, WaterSurface, type WaterWave } from "../../../myco";
import type { World } from "../../core/World";
import { GERSTNER_SHADER, GERSTNER_SHOAL_SHADER, MAX_WAVES, WATER_PRESET, createGerstnerResult, gerstner, packWaves, sampleWaves, waveUniforms, type PackedWaves } from "./gerstner";
import { FAR_FROM_SHORE, buildWaterDepthMap, sampleDepthMap, setSurfaceDepthMap } from "./depthMap";
import { sampleSurface, waterTime } from "./WaterSurface";
import { shaderSource } from "../shaderSource/shaderSource";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const randomWaves = (r: () => number, count: number): WaterWave[] =>
  Array.from({ length: count }, () => ({ direction: r() * 360 - 180, wavelength: 2 + r() * 40, steepness: (r() * 0.9) / count, speed: r() < 0.5 ? 0 : r() * 6 - 2 }));

const preset = () => packWaves(WATER_PRESET.map((w) => ({ ...w })), 1, 37.5);
const flat = (g: ReturnType<typeof gerstner>) => [g.dx, g.dy, g.dz, g.tx, g.ty, g.tz, g.bx, g.by, g.bz];

/** The shader program: the plain sum's uniforms and function, then the shoaled sum. */
const SHADER = shaderSource(GERSTNER_SHADER, GERSTNER_SHOAL_SHADER);
function shader(p: PackedWaves) {
  const program = SHADER.js({ uniforms: waveUniforms(p) });
  return {
    plain: (x: number, z: number) => (program.fn("mycoGerstner")(x, z, p.count) as number[][]).flat(),
    shoaled: (x: number, z: number, depth: number, shore = FAR_FROM_SHORE) => (program.fn("mycoGerstnerShoaled")(x, z, p.count, depth, shore, p.maskDepth) as number[][]).flat(),
    breaking: (depth: number) => program.fn("mycoWaveBreaking")(p.count, depth) as number,
  };
}

describe("shoaling (ADR 0663)", () => {
  it("leaves deep water exactly as the plain sum, on the CPU and in the shader", () => {
    const r = rng(1);
    for (let set = 0; set < 10; set++) {
      const packed = packWaves(randomWaves(r, 1 + Math.floor(r() * MAX_WAVES)), 0.5 + r(), r() * 500);
      const gpu = shader(packed);
      for (let i = 0; i < 10; i++) {
        const x = (r() - 0.5) * 300, z = (r() - 0.5) * 300;
        const plain = flat(gerstner(packed, x, z));
        for (const depth of [Infinity, 1000, 21]) { // 21 m: at least half of every wavelength here (2–42 m)
          const g = gerstner(packed, x, z, createGerstnerResult(), depth);
          expect(flat(g)).toEqual(plain);
          expect(g.breaking).toBe(0);
          if (depth !== Infinity) expect(gpu.shoaled(x, z, depth)).toEqual(gpu.plain(x, z));
        }
        expect(gpu.breaking(1000)).toBe(0);
      }
    }
    const s = sampleWaves(preset(), 3, 4);
    expect(sampleWaves(preset(), 3, 4, 6, () => 1000)).toEqual({ ...s, depth: 1000 });
  });

  it("grows a wave by Green's law toward shore, at most 2×, until it is capped at breaking (H ≤ 0.78 d)", () => {
    const packed = packWaves([{ direction: 0, wavelength: 20, steepness: 0.1, speed: 0 }], 1, 0);
    packed.maskDepth = 0; // Green's law and the cap alone (the mask's fade has its own test)
    const a = packed.data[3];
    const amp = (d: number) => gerstner(packed, 0, 0, createGerstnerResult(), d).amplitude;
    expect(amp(10)).toBe(a); // half the wavelength: unchanged
    expect(amp(5)).toBeCloseTo(a * Math.pow(10 / 5, 0.25), 12);
    let last = a;
    let capped = false;
    for (let d = 9.9; d > 0.01; d *= 0.97) {
      const g = gerstner(packed, 0, 0, createGerstnerResult(), d);
      expect(g.amplitude).toBeLessThanOrEqual(0.39 * d + 1e-12); // the breaking cap
      expect(g.amplitude).toBeLessThanOrEqual(2 * a + 1e-12);
      if (g.amplitude < 0.39 * d - 1e-9) {
        expect(capped).toBe(false); // grows until the cap, then follows it down
        expect(g.amplitude).toBeGreaterThan(last);
        expect(g.breaking).toBe(0);
      } else {
        capped = true;
        expect(g.breaking).toBeGreaterThan(0);
        expect(g.breaking).toBeLessThanOrEqual(1);
      }
      last = g.amplitude;
    }
    expect(capped).toBe(true);
    // At the waterline and on dry ground: no height, fully breaking.
    const dry = gerstner(packed, 0, 0, createGerstnerResult(), -1);
    expect(dry.amplitude).toBe(0);
    expect(dry.breaking).toBe(1);
    expect(flat(dry)).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  });

  it("sharpens the crests as a wave shoals (the horizontal motion grows faster than the height)", () => {
    const packed = packWaves([{ direction: 0, wavelength: 20, steepness: 0.1, speed: 0 }], 1, 0);
    // The Jacobian's smallest value (at the crest) falls toward 0 = folding as the wave shoals.
    const minJ = (d: number) => Math.min(...Array.from({ length: 64 }, (_, i) => gerstner(packed, (i / 64) * 20, 0, createGerstnerResult(), d).tx));
    expect(minJ(10)).toBeCloseTo(0.9, 6);
    expect(minJ(4)).toBeLessThan(minJ(7));
    expect(minJ(7)).toBeLessThan(minJ(10));
    expect(minJ(4)).toBeGreaterThanOrEqual(0 - 1e-9);
  });

  it("the shader's shoaled sum and breaking are the CPU's, for random waves and depths", () => {
    const r = rng(9);
    for (let set = 0; set < 20; set++) {
      const packed = packWaves(randomWaves(r, 1 + Math.floor(r() * MAX_WAVES)), 0.5 + r() * 2, r() * 1000);
      packed.maskDepth = [0, 1.5, r() * 4][set % 3];
      const gpu = shader(packed);
      for (let i = 0; i < 15; i++) {
        const x = (r() - 0.5) * 200, z = (r() - 0.5) * 200, depth = r() * 25 - 2;
        const shore = i % 3 === 0 ? FAR_FROM_SHORE : r() * 12 - 1;
        const cpu = gerstner(packed, x, z, createGerstnerResult(), depth, shore);
        expect(gpu.shoaled(x, z, depth, shore)).toEqual(flat(cpu));
        expect(gpu.breaking(depth)).toBe(cpu.breaking);
      }
    }
  });

  it("translates to WGSL and GLSL", () => {
    expect(SHADER.text("wgsl")).toMatch(/fn mycoGerstnerShoaled\(px: f32, pz: f32, count: i32, depth: f32, shore: f32, mask: f32\) -> mat3x3f/);
    expect(SHADER.text("glsl")).toMatch(/mat3 mycoGerstnerShoaled\(float px, float pz, int count, float depth, float shore, float mask\)/);
    expect(SHADER.text("glsl")).toMatch(/float mycoWaveBreaking\(int count, float depth\)/);
  });

  it("caps the whole sum at breaking: crest to trough at most 0.78 d, the trough never below the ground (ADR 0755)", () => {
    const r = rng(21);
    for (let set = 0; set < 40; set++) {
      const waves = randomWaves(r, 1 + Math.floor(r() * MAX_WAVES)).map((w) => ({ ...w, steepness: w.steepness * MAX_WAVES * 0.5 }));
      const packed = packWaves(waves, 0.5 + r() * 2, r() * 1000);
      packed.maskDepth = [0, 1.5, r() * 3][set % 3];
      for (let i = 0; i < 20; i++) {
        const depth = r() * 6, x = (r() - 0.5) * 200, z = (r() - 0.5) * 200;
        const g = gerstner(packed, x, z, createGerstnerResult(), depth);
        expect(2 * g.amplitude).toBeLessThanOrEqual(0.78 * depth + 1e-9);
        expect(g.dy).toBeGreaterThanOrEqual(-depth - 1e-9);
        expect(g.dy).toBeLessThanOrEqual(0.39 * depth + 1e-9);
      }
    }
    // Four preset waves over 1 m: each alone is under its own cap, but their sum isn't (the per-wave cap let it reach ~2–3 d).
    const packed = preset();
    packed.maskDepth = 0;
    const sum = (d: number) => gerstner(packed, 0, 0, createGerstnerResult(), d);
    expect(sum(1).amplitude).toBeCloseTo(0.39, 12);
    expect(sum(1).breaking).toBeGreaterThan(0);
  });

  it("fades the waves to nothing at the shore line over the mask depth, continuously (ADR 0755)", () => {
    const packed = preset();
    const amp = (d: number, mask: number) => {
      packed.maskDepth = mask;
      return gerstner(packed, 0, 0, createGerstnerResult(), d).amplitude;
    };
    // At and past the mask depth the mask changes nothing.
    for (const d of [1.5, 2, 5, 30]) expect(amp(d, 1.5)).toBe(amp(d, 0));
    // Below it the amplitude falls smoothly to 0 at d = 0: no step anywhere, and under the cap all the way.
    let last = amp(0, 1.5);
    expect(last).toBe(0);
    for (let d = 0.001; d <= 1.6; d += 0.001) {
      const a = amp(d, 1.5);
      expect(Math.abs(a - last)).toBeLessThan(0.002);
      expect(a).toBeLessThanOrEqual(amp(d, 0) + 1e-12);
      last = a;
    }
    expect(amp(0.01, 1.5)).toBeLessThan(1e-4);
    // The mask doesn't count as breaking: the breaking amount is the grown sum's.
    packed.maskDepth = 1.5;
    const masked = gerstner(packed, 0, 0, createGerstnerResult(), 0.5).breaking;
    packed.maskDepth = 0;
    expect(gerstner(packed, 0, 0, createGerstnerResult(), 0.5).breaking).toBe(masked);
  });

  it("never moves a wet rest point sideways past the shore line (ADR 0755)", () => {
    const r = rng(33);
    for (let set = 0; set < 30; set++) {
      const packed = packWaves(randomWaves(r, 1 + Math.floor(r() * MAX_WAVES)), 0.5 + r() * 2, r() * 1000);
      for (let i = 0; i < 20; i++) {
        const depth = r() * 8, shore = r() * 4 - 0.5, x = (r() - 0.5) * 200, z = (r() - 0.5) * 200;
        const g = gerstner(packed, x, z, createGerstnerResult(), depth, shore);
        expect(Math.hypot(g.dx, g.dz)).toBeLessThanOrEqual(Math.max(shore, 0) + 1e-9);
        // Far from shore the clamp changes nothing.
        const far = gerstner(packed, x, z, createGerstnerResult(), depth, FAR_FROM_SHORE);
        expect(gerstner(packed, x, z, createGerstnerResult(), depth)).toEqual(far);
        expect(g.dy).toBe(far.dy);
      }
    }
    // Over a beach map: every displaced wet vertex lands in water.
    const map = buildWaterDepthMap({ size: 100, resolution: 128, groundAt: (x) => (x - 20) * 0.25, hash: "" });
    const packed = preset();
    for (let t = 0; t < 20; t += 0.7) {
      packWaves(WATER_PRESET.map((w) => ({ ...w })), 1.5, t, packed);
      for (let px = 0; px < 20; px += 0.37) {
        for (const pz of [-10, 0, 13]) {
          const site = sampleDepthMap(map, px, pz);
          const g = gerstner(packed, px, pz, createGerstnerResult(), site.depth, site.shore);
          expect(sampleDepthMap(map, px + g.dx, pz + g.dz).shore).toBeGreaterThanOrEqual(-0.02); // half-float map
        }
      }
    }
  });

  it("breaks the preset waves in shallow water near shore", () => {
    const packed = preset();
    expect(gerstner(packed, 0, 0, createGerstnerResult(), 20).breaking).toBe(0);
    expect(gerstner(packed, 0, 0, createGerstnerResult(), 0.5).breaking).toBeGreaterThan(0.5);
  });
});

describe("the water's velocity (ADR 0663)", () => {
  it("is the time derivative of the displacement, in deep and shallow water", () => {
    const r = rng(4);
    const waves = randomWaves(r, 5);
    const dt = 1e-6;
    for (let i = 0; i < 40; i++) {
      const t = r() * 100, x = (r() - 0.5) * 100, z = (r() - 0.5) * 100;
      const depth = i % 2 ? Infinity : r() * 8;
      const a = gerstner(packWaves(waves, 1.3, t), x, z, createGerstnerResult(), depth);
      const b = gerstner(packWaves(waves, 1.3, t + dt), x, z, createGerstnerResult(), depth);
      expect(a.vx).toBeCloseTo((b.dx - a.dx) / dt, 4);
      expect(a.vy).toBeCloseTo((b.dy - a.dy) / dt, 4);
      expect(a.vz).toBeCloseTo((b.dz - a.dz) / dt, 4);
    }
  });

  it("moves forward under a crest and rises ahead of it", () => {
    const packed = packWaves([{ direction: 0, wavelength: 20, steepness: 0.2, speed: 0 }], 1, 0);
    // At t = 0 the phase is kx: the crest (sin = 1) is at x = λ/4 and the next one arrives at x = λ/2 (cos = −1).
    const crest = gerstner(packed, 5, 0);
    expect(crest.vx).toBeGreaterThan(0);
    expect(Math.abs(crest.vy)).toBeLessThan(1e-9);
    expect(gerstner(packed, 10, 0).vy).toBeGreaterThan(0); // f = π: the next crest is arriving
  });
});

describe("sampleSurface with a depth map (ADR 0663)", () => {
  afterEach(() => Assets.clearSources());

  it("floats on the shoaled waves near shore, unchanged in deep water, and reports velocity and breaking", async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] } }));
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const node = GameObject.create("sea");
    node.transform!.position.set(10, 1, -5);
    node.transform!.rotation = Quaternion.fromEuler(0, 30, 0);
    const water = node.addBehavior(WaterSurface);
    water.swash = 0; // the waves alone: the run-up has its own tests (swash.test.ts)
    engine.step(1 / 60);
    const world = engine.world as unknown as World;
    const time = waterTime(world);
    // A beach rising toward local +x: dry beyond local x = 20.
    const map = buildWaterDepthMap({ size: 100, resolution: 128, groundAt: (x) => (x - 20) * 0.25, hash: "" });
    const m = world.worldMatrix(node.entity), o = node.entity * 16;
    const toWorld = (lx: number, lz: number) => [m[o] * lx + m[o + 8] * lz + m[o + 12], m[o + 2] * lx + m[o + 10] * lz + m[o + 14]] as const;

    const [dx, dz] = toWorld(-40, 3); // 15 m deep: deeper than half of every preset wavelength
    const [sx, sz] = toWorld(18.5, -2); // under 0.4 m deep
    const deepBefore = sampleSurface(water, dx, dz, time);
    const shallowBefore = sampleSurface(water, sx, sz, time);
    expect(shallowBefore.breaking).toBe(0);
    setSurfaceDepthMap(water, map);
    const deep = sampleSurface(water, dx, dz, time);
    expect(deep).toEqual(deepBefore);
    const shallow = sampleSurface(water, sx, sz, time);
    const local = sampleWaves(water._pack(time), 18.5, -2, 6, (px, pz) => sampleDepthMap(map, px, pz).depth, (px, pz) => sampleDepthMap(map, px, pz).shore);
    expect(shallow.height).toBeCloseTo(local.height + 1, 9);
    expect(shallow.breaking).toBe(local.breaking);
    expect(shallow.breaking).toBeGreaterThan(0);
    expect(shallow.waveHeight).toBeLessThan(deep.waveHeight);
    expect(Math.abs(shallow.height - 1)).toBeLessThanOrEqual(local.waveHeight / 2 + 1e-9);
    // The velocity is the local one turned into world space (the node is turned 30° about Y).
    expect(Math.hypot(shallow.velocity.x, shallow.velocity.z)).toBeCloseTo(Math.hypot(local.vx, local.vz), 6); // the world matrix is f32
    expect(shallow.velocity.y).toBeCloseTo(local.vy, 6);
    expect(water.sample(sx, sz).height).toBeCloseTo(shallow.height, 9);
    setSurfaceDepthMap(water, null);
    expect(sampleSurface(water, sx, sz, time)).toEqual(shallowBefore);
    engine.dispose();
  });
});
