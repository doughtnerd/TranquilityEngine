// The timing station's command line (task F9). Pure: argv in, options out; args.test.mjs drives it.
import { basename, join, resolve } from "node:path";
import { IDLE_REFUSE_CORES, IDLE_WARN_CORES } from "../render-core-proof/idle.mjs";
import { PROFILE_ORDER } from "./profile.mjs";
import { DEFAULT_PLAN, NO_CC, checkPlan, launchOrder, slotsOf } from "./schedule.mjs";

/** Launches a row by default: four A/B launches (two ab, two ba) and two A/A (the first and the last). */
export const DEFAULT_LOADS = 4;
export const DEFAULT_CONTROL = 2;
/** Option C wants at least this many loads an arm (core-frame.md §4.4). */
export const MIN_LOADS_C = 10;
/** --profile: where the content clock stands when the path starts, in both arms (seconds; past any load's own frames). */
export const DEFAULT_CLOCK_START = 20;
/** What a profile sets itself: it is one page load an arm, and the recorder wraps the page's WebGPU, not a worker's. */
const NOT_WITH_PROFILE = ["--method", "--loads", "--control", "--order", "--worker"];

export function usage() {
  return `node tools/render-core-timing/run.mjs --build DIR --project DIR [options]
node tools/render-core-timing/run.mjs --report RUN_DIR [--out DIR]
  --build DIR        an exported build (npm run build, then npm run export -- samples/<name> --out DIR)
  --project DIR      the project folder it was exported from (samples/nightcity, samples/techdemo): a build of another
                     project is refused, a stale one noted; the report is named after it unless --sample is given
  --sample NAME      the row's sample name (default: --project's folder name)
  --tier NAME        the quality tier, made the served project's default (default High; the gate's rows are High)
  --size WxH         the page's size in CSS pixels at scale 1 (default 1920x1080, the proof's)
  --browser NAME     msedge | chrome | chromium (default msedge); --headless (not for timing)
  --method NAME      two-worlds (default: core-frame.md §4.4 option A) or loads (option C, the fallback: one renderer a
                     page, at least ${MIN_LOADS_C} loads an arm; its report says it is not the in-page method)
  --loads N          two-worlds: A/B launches, even, alternating ab (Babylon slot 0, core slot 1) and ba in a balanced
                     order (default ${DEFAULT_LOADS}); loads: launches of each arm (default ${MIN_LOADS_C})
  --control N        two-worlds: A/A launches, Babylon in both slots, the first before the A/B launches and the second
                     after (default ${DEFAULT_CONTROL}). The core frame cannot be in both slots: a page has one core
  --order LIST       the launches by hand instead (two-worlds: ab, ba, aa; loads: babylon, core), e.g. aa,ab,ba,aa
  --frames N         a pass of the path (default ${DEFAULT_PLAN.frames}; a whole number of 2 × --block)
  --passes N         measured passes, even (default ${DEFAULT_PLAN.passes}); --cold N unrecorded passes first (default ${DEFAULT_PLAN.cold})
  --block N          frames a slot draws before the swap (default ${DEFAULT_PLAN.block}); --settle N unsampled frames after
                     each swap (default ${DEFAULT_PLAN.settle})
  --warmup N         warm-up frames at least (default ${DEFAULT_PLAN.warmup}); --quiet N quiet frames a slot to end it
                     (default ${DEFAULT_PLAN.quiet}); --max-warm N at most (default ${DEFAULT_PLAN.maxWarm})
  --clock NAME       path (default: content advances 1/60 s a frame, each World's clock set to the run's when it steps)
                     or held (both clocks stopped: a still scene)
  --worker           the core frame in a worker (Graphics.renderCore.worker) instead of on the page
  --no-isolation     serve without cross-origin isolation (default: isolated, as the proof served)
  --out DIR          where the launches and the report go (default test-results/render-core-timing/<sample>-<tier>)
  --timeout MINUTES  for one launch (default 20); --rest SECONDS idle before each launch (default 10); --port N
  --idle-warn N, --idle-refuse N  busy cores before each launch (default ${IDLE_WARN_CORES}, ${IDLE_REFUSE_CORES}); --no-idle-check
  --profile          not a timing: where the core's CPU time goes, by share, and the draws only one renderer makes (the
                     design's F12). One page load an arm, the core then Babylon, with WebGPU's methods wrapped; to
                     test-results/render-core-profile/<sample>-<tier>. Not with ${NOT_WITH_PROFILE.join(", ")}
  --draw-frames LIST --profile: the path frames whose draws are listed (default: an eighth, three, five and seven
                     eighths of --frames)
  --clock-start N    --profile: seconds on the content clock when the path starts, the same in both arms (default ${DEFAULT_CLOCK_START});
                     with --clock held it stays there: only the camera moves
  --report RUN_DIR   no browser: the report again from a finished run's launch files (to --out, default RUN_DIR)`;
}

/** The command line as options; throws on a bad one. `root` is the repository root (the default output folder is under it). */
export function parseArgs(argv, root = ".") {
  const o = {
    build: null, project: null, sample: null, tier: "High", size: "1920x1080", browser: "msedge", headless: false, method: "two-worlds",
    loads: null, control: DEFAULT_CONTROL, order: null, plan: { ...DEFAULT_PLAN }, clock: "path", worker: false, isolation: true,
    out: null, timeoutMin: 20, rest: 10, port: 0, idleWarn: IDLE_WARN_CORES, idleRefuse: IDLE_REFUSE_CORES, idleCheck: true, report: null, help: false,
    profile: null,
  };
  let profile = false, drawFrames = null, clockStart = null;
  const given = new Set();
  const whole = (flag, v, min) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`${flag} is a whole number from ${min}, not "${v}"`);
    return n;
  };
  const plan = { "--frames": "frames", "--passes": "passes", "--cold": "cold", "--block": "block", "--settle": "settle", "--warmup": "warmup", "--quiet": "quiet", "--max-warm": "maxWarm" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    given.add(a);
    if (a === "--build") o.build = value();
    else if (a === "--project") o.project = value();
    else if (a === "--sample") o.sample = value();
    else if (a === "--tier") o.tier = value();
    else if (a === "--size") o.size = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--headless") o.headless = true;
    else if (a === "--method") o.method = value();
    else if (a === "--loads") o.loads = whole(a, value(), 1);
    else if (a === "--control") o.control = whole(a, value(), 0);
    else if (a === "--order") o.order = value().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a in plan) o.plan[plan[a]] = whole(a, value(), a === "--frames" || a === "--block" || a === "--passes" ? 2 : a === "--quiet" || a === "--max-warm" ? 1 : 0);
    else if (a === "--clock") o.clock = value();
    else if (a === "--worker") o.worker = true;
    else if (a === "--no-isolation") o.isolation = false;
    else if (a === "--out") o.out = value();
    else if (a === "--timeout") o.timeoutMin = whole(a, value(), 1);
    else if (a === "--rest") o.rest = whole(a, value(), 0);
    else if (a === "--port") o.port = whole(a, value(), 0);
    else if (a === "--idle-warn") o.idleWarn = Number(value());
    else if (a === "--idle-refuse") o.idleRefuse = Number(value());
    else if (a === "--no-idle-check") o.idleCheck = false;
    else if (a === "--profile") profile = true;
    else if (a === "--draw-frames") drawFrames = value().split(",").map((s) => whole(a, s.trim() || "?", 0));
    else if (a === "--clock-start") clockStart = whole(a, value(), 0);
    else if (a === "--report") o.report = value();
    else if (a === "-h" || a === "--help") o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (o.help) return o;
  if (o.report) {
    const browserFlags = ["--build", "--project", "--order", "--loads", "--control", "--method", "--profile", "--draw-frames", "--clock-start"].filter((f) => given.has(f));
    if (browserFlags.length) throw new Error(`--report runs no browser: leave out ${browserFlags.join(" ")}`);
    o.out ??= o.report;
    return o;
  }
  if (!o.build) throw new Error("--build DIR is required: the project's export (npm run export -- samples/<name> --out DIR)");
  if (!o.project) throw new Error("--project DIR is required: the project folder the build was exported from");
  if (!["two-worlds", "loads"].includes(o.method)) throw new Error(`--method is two-worlds or loads, not "${o.method}"`);
  if (!["msedge", "chrome", "chromium"].includes(o.browser)) throw new Error(`--browser is msedge, chrome or chromium, not "${o.browser}"`);
  if (!/^\d+x\d+$/.test(o.size)) throw new Error(`--size is WxH, such as 1920x1080, not "${o.size}"`);
  if (!["path", "held"].includes(o.clock)) throw new Error(`--clock is path or held, not "${o.clock}"`);
  if (!(o.idleWarn > 0) || !(o.idleRefuse >= o.idleWarn)) throw new Error("--idle-warn and --idle-refuse are busy cores, the refusal at least the warning");
  checkPlan(o.plan);
  if (!profile && (drawFrames || clockStart !== null)) throw new Error("--draw-frames and --clock-start are --profile's");
  if (profile) {
    const not = NOT_WITH_PROFILE.filter((f) => given.has(f));
    if (not.length) throw new Error(`--profile is one page load an arm, on the page: leave out ${not.join(" ")}`);
    const { frames, quiet, maxWarm } = o.plan;
    drawFrames = [...new Set(drawFrames ?? [1, 3, 5, 7].map((n) => Math.floor((n * frames) / 8)))].sort((a, b) => a - b);
    const past = drawFrames.filter((f) => f >= frames);
    if (past.length) throw new Error(`--draw-frames names frames of a pass, 0 to ${frames - 1}, not ${past.join(", ")}`);
    clockStart ??= DEFAULT_CLOCK_START;
    // the warm-up advances the content clock 1/60 s a frame to its start, and has to end quiet
    if (clockStart * 60 + quiet > maxWarm) throw new Error(`--clock-start ${clockStart} takes ${clockStart * 60} warm-up frames, and --quiet ${quiet} more: --max-warm is ${maxWarm}`);
    o.profile = { drawFrames, clockStart };
    o.order = [...PROFILE_ORDER];
    o.sample ??= basename(resolve(o.project));
    o.out ??= join(root, "test-results", "render-core-profile", `${o.sample}-${o.tier}`);
    return o;
  }
  const single = o.method === "loads";
  if (o.order) {
    const known = single ? ["babylon", "core"] : ["ab", "ba", "aa"];
    for (const m of o.order) {
      if (m === "cc" && !single) throw new Error(`--order: cc can't run: ${NO_CC}`);
      if (!known.includes(m)) throw new Error(`--order names ${known.join(", ")}, not "${m}"`);
      slotsOf(m);
    }
    if (given.has("--loads") || given.has("--control")) throw new Error("--order lists the launches itself: leave out --loads and --control");
  } else {
    if (single) {
      o.loads ??= MIN_LOADS_C;
      if (o.loads < MIN_LOADS_C) throw new Error(`--method loads wants at least ${MIN_LOADS_C} loads an arm (core-frame.md §4.4): the launch-to-launch spread is not known otherwise`);
      if (given.has("--control")) throw new Error("--method loads has no A/A launch of its own: its floor is the split-half spread of each arm's loads");
    } else {
      o.loads ??= DEFAULT_LOADS;
      if (o.loads % 2 !== 0) throw new Error("--loads is even: as many ab as ba launches, so the slot bias cancels");
    }
    o.order = launchOrder({ loads: o.loads, control: single ? 0 : o.control, single });
  }
  o.sample ??= basename(resolve(o.project));
  o.out ??= join(root, "test-results", "render-core-timing", `${o.sample}-${o.tier}${single ? "-loads" : ""}`);
  return o;
}
