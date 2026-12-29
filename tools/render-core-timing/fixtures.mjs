// Test fixtures: launch records shaped as run.mjs writes them, with per-frame columns made from a known core − Babylon
// difference and a known slot bias, so the statistics' answers are known. Deterministic (a small linear congruential
// generator), no browser.
import { REQUIRED } from "./recorder.mjs";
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

/**
 * A profile's core launch: `frames` sampled frames of 4 ms whose parts are known, so its shares are: sync 10 %, the plan
 * 50 % (`stagesUs` 1500 µs in all and `passUs` 20 µs, of 2 ms), setup 5 %, encoding 20 % (geometry 15 %, shadows 5 %),
 * between 5 %, submit 5 %, the rest 5 %. `stages`, `passUs` and `counters` null: a build that does not report them.
 */
export function profileCore({ frames = 4, stages = { log: 20, bounds: 80, cull: 200, lists: 500, streams: 200, casters: 300, occlusion: 100, lod: 50, lights: 20, skin: 10, gpu: 10, pipeline: 10 }, passUs = 20, counters = { gpuCulledInstances: 120, indirectDraws: 3, skinnedVertices: 0, terrainPatches: 0, terrainTiles: 0, clusterShadowInstances: 0, clusterShadowLayers: 0, meshesHeld: 40, texturesLive: 90 }, columns = {}, draws = [profileDraw()], problems = [] } = {}) {
  const l = launch("core", { index: 1 });
  const all = (v) => Array(frames).fill(v);
  const c = {
    cpuMs: all(4), syncMs: all(0.4), prepareMs: all(2), passesMs: all(1.6), drawCalls: all(9), outputWidth: all(1920), outputHeight: all(1080), scale: all(1),
    "profile.setup": all(0.2), "profile.encode:gbuffer/draw/scene": all(0.6), "profile.encode:shadows/casters/cascades": all(0.2), "profile.between": all(0.2), "profile.submit": all(0.2), "profile.early": all(0.04),
  };
  for (const k in stages) c[`profile.stage:${k}`] = all(stages[k]);
  if (passUs !== null) c["profile.passUs"] = all(passUs);
  for (const k in counters) c[`profile.counter:${k}`] = all(counters[k]);
  Object.assign(c, columns);
  l.station.slots = [{ frames, excluded: 1, unit: all(0), pass: all(0), columns: c, passMs: {} }];
  l.station.problems = problems;
  l.station.profile = { wrapped: [...REQUIRED], draws };
  return l;
}

/** The core's draws at a path frame, or (`babylon`) Babylon's: the same scene, one mesh of five instances cut in two and a mesh of its own on each side. */
export function profileDraw({ at = 120, babylon = false, clock = 22, made = 0, passes = null, drawCalls = null } = {}) {
  passes ??= babylon
    ? [
        { label: "[12|40] - geometry0 - RenderPass", kind: "render", count: 1, draws: 4, indirect: 4, dispatches: 0, list: [[1, 36, 2, 1], [1, 36, 3, 1], [1, 600, 1, 1], [1, 90, 4, 1]] },
        { label: "[12|41] - render0 - RenderPass", kind: "render", count: 1, draws: 1, indirect: 1, dispatches: 0, list: [[1, 600, 1, 1]] },
        { label: "[12|42] - bloomDown0_1 - RenderPass", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[0, 3, 1, 1]] },
        { label: "[12|43] - MainRenderPass", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[1, 6, 1, 1]] },
      ]
    : [
        { label: "instanceCull/kernel/instances", kind: "compute", count: 1, draws: 0, indirect: 0, dispatches: 2, list: [] },
        { label: "shadows/casters/cascades", kind: "render", count: 2, draws: 2, indirect: 0, dispatches: 0, list: [[1, 600, 1, 2]] },
        { label: "gbuffer/draw/scene", kind: "render", count: 1, draws: 4, indirect: 1, dispatches: 0, list: [[1, 36, 5, 1], [1, 600, 1, 1], [1, 90, null, 1], [1, 1200, 1, 1]] },
        { label: "colour/draw/scene", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[1, 600, 1, 1]] },
        { label: "tonemap/draw/finish", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[0, 3, 1, 1]] },
        { label: "present/canvas/surface", kind: "render", count: 1, draws: 1, indirect: 0, dispatches: 0, list: [[0, 3, 1, 1]] },
      ];
  // Where the indirect draws' arguments came from: read, but those whose instance count is the GPU's.
  passes = passes.map((p) => {
    const gpu = p.list.reduce((n, d) => n + (d[2] === null ? d[3] : 0), 0);
    return { read: p.indirect - gpu, gpu, unseen: 0, ...p };
  });
  const sum = (k) => passes.reduce((n, p) => n + p[k], 0);
  return { at, clock, made, drawCalls: drawCalls ?? sum("draws"), draws: sum("draws"), indirect: sum("indirect"), dispatches: sum("dispatches"), submits: 1, passes };
}

/** A profile's Babylon launch, with its draws at one path frame. */
export function profileBabylon({ draws = [profileDraw({ babylon: true })] } = {}) {
  const l = launch("babylon", { index: 2, units: 1, perBlock: 4 });
  l.station.slots[0].columns.scale = Array(4).fill(0.667);
  l.station.profile = { wrapped: [...REQUIRED], draws };
  return l;
}

/** A profile run's facts. */
export function profileMeta(overrides = {}) {
  return meta({ method: "profile", profile: { drawFrames: [120], clockStart: 20 }, ...overrides });
}

/** A run's facts as run.mjs records them. */
export function meta(overrides = {}) {
  return { generated: "2026-12-26T00:00:00.000Z", method: "two-worlds", sample: "nightcity", tier: "High", size: "1920x1080", machine: "win32 test machine", browser: "msedge 159, headed", commit: "abc (clean)", plan: { frames: 960, passes: 4, cold: 1, block: 60, settle: 15, warmup: 120, quiet: 60, maxWarm: 3000 }, clock: "path", worker: false, isolation: true, problems: [], ...overrides };
}
