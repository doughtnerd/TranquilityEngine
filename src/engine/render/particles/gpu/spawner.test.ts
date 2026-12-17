// The kernel spawner's bursts (ADR 0094, 0604): a burst's cycles due in one frame are counted out at most
// `capacity` at a time, so a huge `cycles` with no interval can't stall a frame.
import { describe, expect, it } from "vitest";
import type { SpawnSettings } from "../../../scene/particleCompile";
import { KernelSpawner } from "./spawner";

const settings = (burst: { cycles: number; interval: number; probability: number; count?: number }): SpawnSettings => ({
  duration: 5,
  looping: false,
  startDelay: 0,
  prewarm: false,
  lifetime: 1,
  emission: { rateOverTime: 0, rateOverDistance: 0, bursts: [{ time: 0, count: burst.count ?? 1, cycles: burst.cycles, interval: burst.interval, probability: burst.probability }] },
});

describe("kernel spawner bursts", () => {
  it("bounds the work of a burst with a huge cycle count and no interval", () => {
    let draws = 0;
    const rnd = () => (draws++, 0.25);
    const spawner = new KernelSpawner(settings({ cycles: 1e6, interval: 0, probability: 0.5 }), 64);
    expect(spawner.advance(1 / 60, [0, 0, 0], 1, rnd).count).toBe(64);
    expect(draws).toBeLessThanOrEqual(64 * 2 + 1); // per cycle counted, a draw for the probability and one for the count; one for the rate
    draws = 0;
    expect(spawner.advance(1 / 60, [0, 0, 0], 1, rnd).count).toBe(0); // every cycle is spent
    expect(draws).toBeLessThanOrEqual(1); // the rate's only
  });

  it("still fires each cycle on its own frame when the interval spreads them out", () => {
    const spawner = new KernelSpawner(settings({ cycles: 3, interval: 0.1, probability: 1, count: 2 }), 64);
    const counts = Array.from({ length: 4 }, () => spawner.advance(0.1, [0, 0, 0], 1, () => 0.5).count);
    expect(counts).toEqual([2, 2, 2, 0]);
  });

  it("remembers a burst spent past 2^31 cycles", () => {
    const spawner = new KernelSpawner(settings({ cycles: 2 ** 31 + 1000, interval: 1e-12, probability: 1 }), 16);
    expect(spawner.advance(0.01, [0, 0, 0], 1, () => 0.5).count).toBe(16); // every cycle is due in this frame
    expect(spawner.advance(0.01, [0, 0, 0], 1, () => 0.5).count).toBe(0);
  });

  it("emits nothing over distance for a rebase: the last emitter position moves with the render origin (ADR 0786 §3.2)", () => {
    const over: SpawnSettings = { ...settings({ cycles: 0, interval: 0, probability: 0 }), looping: true, emission: { rateOverTime: 0, rateOverDistance: 10, bursts: [] } };
    const spawner = new KernelSpawner(over, 4096);
    spawner.advance(0.01, [1030, 0, 5], 1, () => 0.5);
    expect(spawner.advance(0.01, [1031, 0, 5], 1, () => 0.5).count).toBe(10);
    spawner.rebase(1024, 0, 0);
    expect(spawner.advance(0.01, [7, 0, 5], 1, () => 0.5).count).toBe(0);
    expect(spawner.advance(0.01, [8, 0, 5], 1, () => 0.5).count).toBe(10);
  });
});
