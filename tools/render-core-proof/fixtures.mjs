// Synthetic station reports for the tests of this folder (a CoreStationReport as CoreStation.ts writes it, built here).
// Used by the *.test.mjs files only.

/** A raw arm of the station's report: `n` frames of constant columns, `pair` assigned in halves. */
export function slot(n, cols = {}, passMs = {}) {
  const col = (v) => Array.from({ length: n }, () => v);
  return {
    frames: n,
    pair: Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : 1)),
    columns: { cpuMs: col(5), drawListsMs: col(2), syncMs: col(1), prepareMs: col(1.5), passesMs: col(2.5), submitMs: col(0.5), frameMs: col(16.7), gpuMs: col(8), drawCalls: col(1200), coreSeamMs: col(0), scale: col(1), ...cols },
    passMs,
  };
}

/**
 * A whole station report: both arms of `n` frames, the core's cpu lower by `delta` ms. `version` 4 is today's station
 * (`lists`, `hold`, `holdAtCreation`, `virtualShadows`, the `coreSeamMs` and `scale` columns); 3 the proof's, without them.
 */
export function stationReport({ n = 40, delta = 1, arms = "ab", gpu = true, isolated = true, version = 4, lists = ["extraction", "casterFeed"], hold = [], tier = "High", virtualShadows = true } = {}) {
  const col = (v) => Array.from({ length: n }, () => v);
  const gpuCol = gpu ? {} : { gpuMs: col(null) };
  const old = version < 4;
  const strip = (s) => (old ? { ...s, columns: Object.fromEntries(Object.entries(s.columns).filter(([k]) => k !== "coreSeamMs" && k !== "scale")) } : s);
  return {
    version,
    ...(old ? {} : { lists, hold, holdAtCreation: hold.includes("cascades"), virtualShadows }),
    bench: "core",
    path: "BenchPath",
    scene: "main",
    tier,
    upscaling: "nativeAA",
    dynamic: false,
    size: [1920, 1080],
    backend: "webgpu",
    adapter: { vendor: "amd", architecture: "rdna", description: "Radeon 8060S", webgl: "", fallback: false },
    software: false,
    arms,
    shadows: null,
    warmup: 120,
    settle: 5,
    block: 30,
    cold: 1,
    pairs: 2,
    framesPerPair: 40,
    crossOriginIsolated: isolated,
    slots: {
      ts: strip(slot(n, { cpuMs: col(6), drawListsMs: col(3), ...gpuCol }, { shadow: col(1.2), main: col(4) })),
      core: strip(slot(n, { cpuMs: col(6 - delta), drawListsMs: col(1), ...gpuCol }, { shadow: col(1.2), main: col(4) })),
    },
  };
}

/** The context `buildResult` takes. */
export function context(runs = 2) {
  return {
    label: "aa-High-simd-1920x1080",
    generated: "2026-12-23T12:00:00.000Z",
    commit: { sha: "abc123", dirty: false },
    machine: { os: "win32", osRelease: "10.0.26300", cpu: "AMD Ryzen AI Max+ 395", logicalCores: 32, memoryGB: 64, node: "v26.13.1" },
    browser: { name: "msedge", version: "140.0", headless: false },
    options: { runs },
    coreBuild: "simd",
    coreModule: { shipped: false, file: null, sha256: null, bytes: null },
    isolation: { requested: "auto", fellBack: false, reason: null },
  };
}

/**
 * A stage (b) series' raw run entries: `count` loads of a version 4 station report on `tier`, the core's cpu lower by `delta`
 * (each load 0.1 ms more), its GPU time higher by `gpuDelta`, its drawn scale lower by `scaleDrop`, and `seam` ms of
 * `coreSeamMs` on both arms (the cascades held: the seam runs on both).
 */
export function stageEntries(count = 3, { delta = 0.3, gpuDelta = 0, scaleDrop = 0, seam = 0, arms = "ab", hold = [], tier = "High", lists = ["extraction", "casterFeed"] } = {}) {
  return Array.from({ length: count }, (_, k) => {
    const report = stationReport({ delta: delta + k * 0.1, arms, hold, tier, lists, virtualShadows: !hold.includes("cascades") });
    const n = report.slots.ts.frames;
    const col = (v) => Array.from({ length: n }, () => v);
    const set = (slot, cols) => ({ ...slot, columns: { ...slot.columns, ...cols } });
    report.slots.ts = set(report.slots.ts, { coreSeamMs: col(seam) });
    report.slots.core = set(report.slots.core, { coreSeamMs: col(seam), gpuMs: col(8 + gpuDelta), scale: col(1 - scaleDrop) });
    return { report, file: `raw/run-${k}.json`, idle: { level: "ok", busyCores: 0.3, message: "idle: 0.30 cores in use" }, busy: { msPerFrame: 12.5, fraction: 0.75 } };
  });
}

/** The context of a stage (b) series (lib.mjs `rowOptions`' options, as run.mjs passes them). */
export function stageContext(id, arms = "ab", runs = 3) {
  const [sample, tier] = id.split("-");
  return { ...context(runs), label: `${arms}-${id}`, options: { runs, sample, tier, stage: "b", arms } };
}

/** `buildResult`'s run entries for `count` runs of a station report. */
export function runEntries(count = 2, options = {}) {
  return Array.from({ length: count }, (_, k) => ({
    report: stationReport({ ...options, delta: (options.delta ?? 1) + k * 0.1 }),
    file: `raw/run-${k}.json`,
    idle: { level: "ok", busyCores: 0.3, message: "idle: 0.30 cores in use" },
    busy: { msPerFrame: 12.5, fraction: 0.75 },
  }));
}
