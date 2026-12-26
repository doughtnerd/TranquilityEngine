// The worker build run's pure parts (CM2 tasks W8′, W10): the command line, the functions the page runs (the switches
// set before the first World, the probe), the canvas's lit share, the verdict and the report. worker-build.mjs does the
// serving, the browser and the files; nothing here touches either.
// Tests: node --test tools/render-core-frame/worker-build/lib.test.mjs (or `npm run test:tools`).

/** The console lines the engine writes when the worker or the core frame did not run as asked (`createRenderSurface.ts`, `WorkerSurface.ts`). */
export const FALLBACK_LINE = /Graphics\.renderCore\.(?:worker|frame) is on, and/;
/** The worker's chunk among the page's workers, by its URL (`assets/coreWorker-<hash>.js`). */
export const CORE_WORKER_URL = /\/coreWorker(?:[-.][\w-]+)?\.js(?:[?#]|$)/;

/** The command line: `--build DIR` (required), the rest as listed in usage(). */
export function parseArgs(argv, root = ".") {
  const o = { build: null, out: `${root}/test-results/render-core-frame/worker-build`, browser: "msedge", headless: false, frames: 60, timeout: 90, settle: 3, minLit: 0.01, staticOnly: false };
  const num = (flag, v) => {
    const n = Number(v);
    if (v === undefined || v === "" || !Number.isFinite(n) || n < 0) throw new Error(`${flag} wants a number, not "${v}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} wants a value`);
      return argv[++i];
    };
    if (a === "--build") o.build = value();
    else if (a === "--out") o.out = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--frames") o.frames = num(a, value());
    else if (a === "--timeout") o.timeout = num(a, value());
    else if (a === "--settle") o.settle = num(a, value());
    else if (a === "--min-lit") {
      o.minLit = num(a, value());
      if (o.minLit > 1) throw new Error(`--min-lit is a share from 0 to 1, not ${o.minLit}`);
    } else if (a === "--headless") o.headless = true;
    else if (a === "--static-only") o.staticOnly = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.build) throw new Error("--build DIR is required: a web export, from `npm run export -- samples/<name> --out DIR`");
  return o;
}

export function usage() {
  return `node tools/render-core-frame/worker-build.mjs --build DIR [options]
  --build DIR      a web export (npm run export -- samples/<name> --out DIR); required. Served by its own serve.mjs
  --out DIR        where report.txt, report.json and canvas.png go (default test-results/render-core-frame/worker-build)
  --browser NAME   msedge | chrome | chromium (default msedge); --headless
  --frames N       frames the page must step with the core frame in its worker (default 60)
  --timeout S      seconds to wait for them (default 90); --settle S of quiet after, for late errors (default 3)
  --min-lit F      the share of the canvas's pixels that must be lit for it not to count as black (default 0.01)
  --static-only    check the build's files and serve.mjs's content types, open no browser`;
}

/**
 * Run in the page before its scripts (an init script, sent as source: no import, no outer name): sets
 * `Graphics.renderCore`'s switches in `switches` (`{ frame: true, worker: true }`) the moment the player publishes the
 * engine as `g.__myco` (src/player/main.ts, before the project's files load, so before the first World), as the
 * reference harness's `installFrameSwitch` does (page.mjs). What happened is left in `g.__mycoWorkerBuildSwitch`:
 * `{ switches, set, error }`.
 */
export function installSwitches(g, switches) {
  const report = { switches, set: false, error: null };
  g.__mycoWorkerBuildSwitch = report;
  let engine;
  Object.defineProperty(g, "__myco", {
    configurable: true,
    enumerable: true,
    get: () => engine,
    set(value) {
      engine = value;
      try {
        const sw = value?.Graphics?.renderCore;
        if (!sw) throw new Error("the engine has no Graphics.renderCore");
        for (const [name, on] of Object.entries(switches)) {
          if (!(name in sw)) throw new Error(`Graphics.renderCore has no ${name} switch`);
          sw[name] = on;
        }
        report.set = Object.entries(switches).every(([name, on]) => sw[name] === on);
      } catch (err) {
        report.error = String(err?.message ?? err);
      }
    },
  });
}

/** Run in the page (sent as source): the frame count, nothing more. 0 before there is a World. */
export function frameCount(g) {
  try {
    return g.__myco?.Time?.frameCount ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Run in the page (sent as source): what the public API says once frames have stepped: the frame count, the switches as
 * set and as read now, `Graphics.frameStats`' backend, sizes and counts, `Graphics.deviceState`, `crossOriginIsolated`,
 * and the page's canvases with their CSS boxes (the largest is the game's).
 */
export function probe(g) {
  const engine = g.__myco;
  const G = engine?.Graphics;
  const s = G?.frameStats;
  const pick = (o, keys) => (o ? Object.fromEntries(keys.map((k) => [k, o[k]])) : null);
  const canvases = [...(g.document?.querySelectorAll?.("canvas") ?? [])].map((c) => {
    const r = c.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  let frames = null;
  try {
    frames = engine?.Time?.frameCount ?? null;
  } catch {
    frames = null;
  }
  return {
    frames,
    switchSet: g.__mycoWorkerBuildSwitch ?? null,
    switches: G?.renderCore ? Object.fromEntries(Object.entries(G.renderCore).filter(([, v]) => typeof v === "boolean")) : null,
    frameStats: pick(s, ["backend", "internalWidth", "internalHeight", "outputWidth", "outputHeight", "cpuMs", "frameMs", "drawCalls", "triangles"]),
    deviceState: G ? G.deviceState : null,
    crossOriginIsolated: g.crossOriginIsolated === true,
    canvases,
  };
}

/** Index of the largest box among `{ width, height }` boxes (the game's canvas), or -1 when none has an area. */
export function largestBox(boxes) {
  let best = -1, area = 0;
  boxes.forEach((b, i) => {
    const a = b.width * b.height;
    if (a > area) (best = i), (area = a);
  });
  return best;
}

/**
 * The share of an image's pixels that are lit: any colour channel over `threshold` (0 to 255). `image` is
 * `{ width, height, channels, data }`, 8-bit, rows top first (sharp's raw output); alpha, a fourth channel, is not looked at.
 */
export function litShare(image, threshold = 8) {
  const { width, height, channels, data } = image;
  const n = width * height;
  if (!n) return 0;
  const colours = Math.min(3, channels);
  let lit = 0;
  for (let p = 0; p < n; p++) {
    const at = p * channels;
    for (let c = 0; c < colours; c++) {
      if (data[at + c] > threshold) {
        lit++;
        break;
      }
    }
  }
  return lit / n;
}

/** Everything wrong with a run (`result` as worker-build.mjs fills it); empty when it passed. */
export function problems(result, o) {
  const out = [...(result.static?.problems ?? []).map((p) => `build: ${p}`), ...(result.types ?? []).map((p) => `serve.mjs: ${p}`)];
  if (o.staticOnly) return out;
  const p = result.page ?? {};
  if (p.loadError) out.push(`did not run: ${p.loadError}`);
  const set = p.switchSet;
  if (!set) out.push("the switches were never set: the player did not publish __myco");
  else if (set.error) out.push(`the switches could not be set: ${set.error}`);
  else if (!set.set) out.push("the switches did not read back as set");
  if (!p.loadError && !(p.frames >= o.frames)) out.push(`stepped ${p.frames ?? 0} frames, wanted ${o.frames}`);
  if (!(p.workers ?? []).some((u) => CORE_WORKER_URL.test(u))) out.push("no core frame worker (coreWorker chunk) was running in the page");
  else if (p.workerClosed) out.push("the core frame's worker closed before the run ended");
  if (p.frameStats && p.frameStats.backend !== "webgpu") out.push(`Graphics.frameStats.backend is "${p.frameStats.backend}", not "webgpu": nothing drew with the core`);
  if (p.deviceState && p.deviceState !== "ready") out.push(`Graphics.deviceState is "${p.deviceState}"`);
  for (const w of p.fallbacks ?? []) out.push(`the engine fell back: ${w}`);
  for (const e of p.consoleErrors ?? []) out.push(`console error: ${e}`);
  for (const e of p.pageErrors ?? []) out.push(`uncaught error: ${e}`);
  for (const r of p.failedRequests ?? []) out.push(`failed request: ${r}`);
  if (!p.loadError) {
    if (p.lit === null || p.lit === undefined) out.push("the game's canvas could not be captured");
    else if (p.lit < o.minLit) out.push(`the canvas is black: ${(p.lit * 100).toFixed(2)}% of its pixels lit, wanted ${(o.minLit * 100).toFixed(2)}%`);
  }
  return out;
}

/** The report's text: the build's facts, the served types, the page's facts, the problems and the verdict. */
export function reportText(result, o) {
  const f = result.static?.facts ?? {};
  const name = (p) => (p ? `${p} (${result.sizes?.[p] !== undefined ? `${result.sizes[p]} B` : "?"})` : "none");
  const lines = [`render core worker build check: ${result.when}`, `build: ${result.build}`, ""];
  lines.push(`worker chunk: ${name(f.worker)}; started by ${f.startedBy?.length ? f.startedBy.join(", ") : "nothing"}`);
  lines.push(`its glue: ${name(f.glue)}; its module: ${name(f.wasm)}`);
  lines.push(`the page's start-up chunks: ${f.closure?.length ?? 0}, naming none of the core: ${(result.static?.problems ?? []).some((p) => /loads at start|the page loads|imports the worker/.test(p)) ? "no" : "yes"}`);
  if (result.served) lines.push(`serve.mjs sent: ${result.served.map((s) => `${s.path} ${s.status} ${s.type ?? ""}`).join("; ")}`);
  if (!o.staticOnly && result.page) {
    const p = result.page;
    lines.push("", `page: ${p.url}; browser: ${result.browser ?? "?"}`);
    lines.push(`frames stepped: ${p.frames ?? "n/a"} (wanted ${o.frames}); crossOriginIsolated: ${p.crossOriginIsolated ?? "n/a"}; deviceState: ${p.deviceState ?? "n/a"}`);
    lines.push(`Graphics.renderCore: ${p.switches ? Object.entries(p.switches).map(([k, v]) => `${k}=${v}`).join(" ") : "not readable"}`);
    lines.push(`workers: ${p.workers?.length ? p.workers.join(", ") : "none"}${p.workerClosed ? " (the core's closed)" : ""}`);
    const s = p.frameStats;
    if (s) lines.push(`frameStats: backend ${s.backend}, ${s.internalWidth}x${s.internalHeight} -> ${s.outputWidth}x${s.outputHeight}, cpu ${Number(s.cpuMs).toFixed(2)} ms, frame ${Number(s.frameMs).toFixed(2)} ms, ${s.drawCalls} draws`);
    lines.push(`canvas lit: ${p.lit === null || p.lit === undefined ? "n/a" : `${(p.lit * 100).toFixed(2)}%`}; console errors: ${p.consoleErrors?.length ?? 0}; failed requests: ${p.failedRequests?.length ?? 0}`);
  }
  lines.push("");
  const bad = problems(result, o);
  for (const x of bad) lines.push(`PROBLEM: ${x}`);
  lines.push(bad.length === 0 ? (o.staticOnly ? "PASS (static only: no browser was opened)" : "PASS: the export ran the core frame in its worker.") : "FAIL");
  return lines.join("\n") + "\n";
}
