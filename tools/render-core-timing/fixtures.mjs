// Test fixtures: launch records shaped as run.mjs writes them, with per-frame columns made from a known core − Babylon
// difference and a known slot bias, so the statistics' answers are known. Deterministic (a small linear congruential
// generator), no browser.
import { slotsOf } from "./schedule.mjs";

/** A deterministic noise source in [-1, 1). */
export function noise(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/**
 * One launch of `mode`: `units` paired units of `perBlock` sampled frames a slot. A frame's cpuMs is `base`, plus `delta`
 * on the core frame, plus `bias` in slot 1, plus `jitter` × noise. gpuMs is `gpuBase` (+ `gpuDelta` on the core frame);
 * a pass `geometry` beside it; drawCalls and triangles fixed; outputWidth/Height `size`.
 */
export function launch(mode, { index = 1, units = 16, perBlock = 20, base = 10, delta = 1, bias = 0.3, jitter = 0.2, gpuBase = 8, gpuDelta = 0, seed = 7, size = [1920, 1080], cannotDraw = ["terrain (task D17a)"], quality = "High", isolated = true } = {}) {
  const arms = slotsOf(mode);
  const rnd = noise(seed + index * 31);
  const slots = arms.map((arm, s) => {
    const unit = [], pass = [], cpu = [], gpu = [], geo = [], calls = [], tris = [], w = [], h = [], page = [], step = [];
    for (let u = 0; u < units; u++) {
      for (let f = 0; f < perBlock; f++) {
        const core = arm === "core" ? 1 : 0;
        unit.push(u);
        pass.push(Math.floor(u / 4));
        cpu.push(base + core * delta + s * bias + jitter * rnd());
        gpu.push(gpuBase + core * gpuDelta + 0.05 * rnd());
        geo.push(2 + 0.01 * rnd());
        calls.push(500);
        tris.push(1e6);
        w.push(size[0]);
        h.push(size[1]);
        page.push(16.7 + 0.1 * rnd());
        step.push(12 + core * delta + s * bias + 0.1 * rnd());
      }
    }
    return { frames: unit.length, excluded: 2, unit, pass, columns: { cpuMs: cpu, gpuMs: gpu, drawCalls: calls, triangles: tris, outputWidth: w, outputHeight: h, pageMs: page, stepMs: step }, passMs: { geometry: geo } };
  });
  const console = arms.includes("core") ? cannotDraw.map((c) => {
    const m = /^(.+?) \(task (.+)\)$/.exec(c);
    return { type: "warning", text: m ? `[myco] the core frame does not draw ${m[1]} yet (task ${m[2]}); drawn without it.` : `[myco] the core frame does not draw "${c}" yet; drawn without it.` };
  }) : [];
  return {
    index,
    mode,
    arms,
    seconds: 200,
    idle: { level: "ok", busyCores: 0.3 },
    console,
    problems: [],
    notes: [],
    station: {
      version: 1,
      single: arms.length === 1,
      names: arms.map((_, s) => (s ? "Default (timing slot 1)" : "Default")),
      arms,
      switchAtCreation: arms.map((a) => a === "core"),
      surfaces: arms.map((a) => ({ kind: a, started: true, tier: quality, cannotDraw: a === "core" ? ["terrain"] : null })),
      route: "the scene's BenchPath (12 points)",
      settled: true,
      warmupFrames: 240,
      quality,
      crossOriginIsolated: isolated,
      notes: [],
      problems: [],
      slots,
    },
  };
}

/** A run's facts as run.mjs records them. */
export function meta(overrides = {}) {
  return { generated: "2026-12-26T00:00:00.000Z", method: "two-worlds", sample: "nightcity", tier: "High", size: "1920x1080", machine: "win32 test machine", browser: "msedge 159, headed", commit: "abc (clean)", plan: { frames: 960, passes: 4, cold: 1, block: 60, settle: 15, warmup: 120, quiet: 60, maxWarm: 3000 }, clock: "path", worker: false, isolation: true, problems: [], ...overrides };
}
