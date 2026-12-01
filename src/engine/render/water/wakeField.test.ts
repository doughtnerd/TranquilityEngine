// ADR 0657: bodies in the water move the wake field by the change in what they occupy, and the field
// reflects off solid ground. Driven through `step`, read back through `pack` and `heightAt`.
import { describe, expect, it } from "vitest";
import type { WaterFootprint } from "./disturbances";
import { WAKE_FIELD_WAVE_SPEED, WakeField, type WaterSolidMask } from "./wakeField";

const DT = 1 / 60;
const N = 128;
const SIZE = 48;
const CELL = SIZE / N;

function field(): WakeField {
  const f = new WakeField(N, SIZE);
  f.recenter(0, 0);
  return f;
}

function body(x: number, depth: number, opts: Partial<WaterFootprint> = {}): WaterFootprint {
  return { key: KEY, x, z: 0, hx: 1, hz: 0, halfLength: 1, halfWidth: 1, depth, profile: "round", vx: 0, vy: 0, vz: 0, strength: 1, foam: 0.5, ...opts };
}
const KEY = {};

/** The field's heights, one per cell. */
function heights(f: WakeField): Float32Array {
  const texels = new Float32Array(N * N * 4);
  f.pack(texels);
  const out = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) out[k] = texels[k * 4]!;
  return out;
}

const sum = (h: Float32Array) => h.reduce((s, v) => s + v, 0);
const maxAbs = (h: Float32Array) => h.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** The volume of a round footprint (m³): half an ellipsoid. */
const roundVolume = (r: number, depth: number) => (2 / 3) * Math.PI * r * r * depth;

/** Lowers a body of radius 1 into still water over `seconds`, to `depth`, then runs `rest` more seconds. */
function lowerIn(f: WakeField, depth: number, seconds: number, rest = 0, x = 0, mask: WaterSolidMask | null = null): void {
  for (let t = 0; t < seconds; t += DT) f.step(DT, [], [body(x, depth * Math.min(1, (t + DT) / seconds))], mask);
  for (let t = 0; t < rest; t += DT) f.step(DT, [], [body(x, depth)], mask);
}

describe("bodies in the wake field (ADR 0657)", () => {
  it("a body entering pushes up as much water around it as it takes up, and it all comes back when it leaves", () => {
    const f = field();
    const volume = roundVolume(1, 0.6);
    lowerIn(f, 0.6, 0.15);
    let h = heights(f);
    const raised = h.reduce((s, v) => s + Math.max(0, v), 0) * CELL * CELL;
    expect(raised).toBeGreaterThan(0.4 * volume);
    expect(Math.abs(sum(h)) * CELL * CELL).toBeLessThan(0.01 * volume);
    // Leaving: no footprint, and the water it held fills back in.
    for (let i = 0; i < 30; i++) f.step(DT, [], []);
    h = heights(f);
    expect(Math.abs(sum(h)) * CELL * CELL).toBeLessThan(0.01 * volume);
  });

  it("a deep body appearing at once lowers the water at most 0.5 m a step, keeps the field level and settles", () => {
    const f = field();
    const box = body(0, 3, { profile: "flat", halfLength: 2, halfWidth: 2 });
    f.step(DT, [], [box]);
    expect(Math.min(...heights(f))).toBeGreaterThanOrEqual(-0.5 - 1e-6);
    for (let i = 0; i < 30; i++) f.step(DT, [], [box]);
    let h = heights(f);
    const big = maxAbs(h);
    expect(h.every(Number.isFinite)).toBe(true);
    expect(big).toBeLessThan(2 * box.depth);
    expect(Math.abs(sum(h)) / h.reduce((s, v) => s + Math.abs(v), 0)).toBeLessThan(0.01);
    for (let i = 0; i < 300; i++) f.step(DT, [], [box]);
    h = heights(f);
    expect(maxAbs(h)).toBeLessThan(0.5 * big);
  });

  it("lays foam where a body enters fast, none where it rests", () => {
    const f = field();
    lowerIn(f, 0.8, 0.2);
    expect(f.foamAt(0.9, 0)).toBeGreaterThan(0.1);
    for (let i = 0; i < 600; i++) f.step(DT, [], [body(0, 0.8)]);
    expect(f.foamAt(0.9, 0)).toBeLessThan(0.01);
  });

  it("a ring spreads out from a drop at the wave speed", () => {
    const f = field();
    /** How far out along +x the water has been disturbed. */
    const front = () => {
      let at = 0;
      for (let r = 0; r < SIZE / 2 - 5; r += CELL / 2) if (Math.abs(f.heightAt(r, 0)) > 0.005) at = r;
      return at;
    };
    lowerIn(f, 0.6, 0.15);
    for (let i = 0; i < 20; i++) f.step(DT, [], [body(0, 0.6)]);
    const early = front();
    for (let i = 0; i < 60; i++) f.step(DT, [], [body(0, 0.6)]);
    const late = front();
    expect(late - early).toBeGreaterThan(0.6 * WAKE_FIELD_WAVE_SPEED);
    expect(late - early).toBeLessThan(1.4 * WAKE_FIELD_WAVE_SPEED);
    // Round: the same height every way.
    expect(f.heightAt(0, late - 1)).toBeCloseTo(f.heightAt(late - 1, 0), 3);
    expect(f.heightAt(-(late - 1), 0)).toBeCloseTo(f.heightAt(late - 1, 0), 3);
  });

  it("a body at rest stops making waves", () => {
    const f = field();
    lowerIn(f, 0.6, 0.15);
    for (let i = 0; i < 30; i++) f.step(DT, [], [body(0, 0.6)]);
    const peak = maxAbs(heights(f));
    for (let i = 0; i < 60 * 15; i++) f.step(DT, [], [body(0, 0.6)]);
    expect(maxAbs(heights(f))).toBeLessThan(0.03 * peak);
  });

  it("a moving body pushes a mound ahead of it and leaves a trough behind", () => {
    /** The mean height over a strip along x, from a to b, across the body's beam. */
    const strip = (f: WakeField, a: number, b: number) => {
      let s = 0, c = 0;
      for (let x = a; x <= b; x += 0.1) for (let z = -0.6; z <= 0.6; z += 0.2) [s, c] = [s + f.heightAt(x, z), c + 1];
      return s / c;
    };
    const run = (speed: number, frames: number) => {
      const f = field();
      lowerIn(f, 0.6, 0.5, 15, -3);
      let x = -3;
      for (let i = 0; i < frames; i++) f.step(DT, [], [body((x += speed * DT), 0.6, { vx: speed })]);
      return { ahead: strip(f, x + 1, x + 1.8), behind: strip(f, x - 1.8, x - 1) };
    };
    // Setting off below the wave speed, and running steadily above it.
    for (const { ahead, behind } of [run(2, 6), run(4, 60)]) {
      expect(ahead).toBeGreaterThan(0.01);
      expect(behind).toBeLessThan(-0.01);
    }
  });

  it("recentring under a resting body sends no waves", () => {
    const f = field();
    lowerIn(f, 0.6, 0.3, 15);
    const before = maxAbs(heights(f));
    f.recenter(5, 3); // more than a sixteenth of the field: the grid moves
    expect(f.originX).not.toBe(-SIZE / 2);
    for (let i = 0; i < 30; i++) f.step(DT, [], [body(0, 0.6)]);
    expect(maxAbs(heights(f))).toBeLessThanOrEqual(before + 1e-4);
  });

  it("waves reflect off a solid wall and never enter it", () => {
    const wallX = 5;
    const wall: WaterSolidMask = { solidAt: (x) => x > wallX };
    const run = (mask: WaterSolidMask | null) => {
      const f = field();
      for (let t = 0; t < 0.15; t += DT) f.step(DT, [], [body(0, 0.6 * Math.min(1, (t + DT) / 0.15))], mask);
      for (let t = 0; t < 3.5; t += DT) f.step(DT, [], [body(0, 0.6)], mask);
      return heights(f);
    };
    const withWall = run(wall), open = run(null);
    // Wave energy between the drop and the wall, once the ring has reached it and come back.
    const energy = (h: Float32Array) => {
      let e = 0;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x = -SIZE / 2 + (i + 0.5) * CELL, z = -SIZE / 2 + (j + 0.5) * CELL;
        if (x > 1.5 && x < wallX && Math.abs(z) < 4) e += h[j * N + i]! ** 2;
      }
      return e;
    };
    expect(energy(withWall)).toBeGreaterThan(1.5 * energy(open));
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      if (-SIZE / 2 + (i + 0.5) * CELL > wallX) expect(withWall[j * N + i]).toBe(0);
    }
  });

  it("samples the mask again after the field moves", () => {
    const f = field();
    const mask: WaterSolidMask = { solidAt: (x) => x > 10 };
    f.step(DT, [], [], mask);
    lowerIn(f, 0.6, 0.2, 0.5, 8, mask);
    f.recenter(6, 0);
    f.step(DT, [], [body(8, 0.6)], mask);
    for (let x = 10.8; x < 20; x += 0.5) expect(f.heightAt(x, 0.2)).toBe(0);
  });
});
