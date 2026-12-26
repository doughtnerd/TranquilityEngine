// The timing station's schedule (task F9; core-frame.md §4.4, option A; ruling R84): which World draws which frame, and
// the order of the page launches. Pure: no browser, no clock. `planFrame` is also sent to the page as its source text
// (page.mjs), so it is self-contained: no import, no outer name.
//
// THE SLOTS. A launch's page holds the scene twice: slot 0 is the World the player made (the main view), slot 1 the
// copy the station makes beside it, each on its own canvas at the same size. In each block only one slot is stepped
// and drawn; the other is frozen and hidden.
//
// THE BLOCKS. A pass of the path is `frames` frames, a whole number of paired units; a unit is two adjacent blocks of
// `block` frames, one a slot. Units alternate which slot goes first (A B, B A: ABBA within a pass), and each pass starts
// with the other slot than the pass before, so over an even number of passes every path frame is drawn by both slots.
// The first `settle` frames of every block are not sampled (the swap's caches, the GPU timer's readback lag, the
// resumed World's clock catching up). `cold` whole passes run first, as measured ones, and nobody records them.
//
// THE WARM-UP. Before the passes the slots swap every `block` frames with the camera at the path's start, until at
// least `warmup` frames have run and each slot has drawn `quiet` frames in a row that made no shader or pipeline (or
// `maxWarm` frames passed: the report says the warm-up did not settle).

/** The plan's defaults: the proof's path and warm-up, a longer block and settle for a swap between two Worlds. */
export const DEFAULT_PLAN = Object.freeze({ frames: 960, passes: 4, cold: 1, block: 60, settle: 15, warmup: 120, quiet: 60, maxWarm: 3000 });

/** The launch modes: which arm each slot draws with. `cc` (the core frame in both slots) cannot run: a page has one core. */
export const MODES = Object.freeze({
  ab: Object.freeze(["babylon", "core"]),
  ba: Object.freeze(["core", "babylon"]),
  aa: Object.freeze(["babylon", "babylon"]),
});

/** Why the core frame cannot be in both slots of one page (src/engine/render/core/frame/CoreSurface.ts, "One core a page"). */
export const NO_CC =
  "the core frame cannot draw both slots of one page: the core's module holds one core a page (CoreSurface.ts \"One core a page\", CoreHost.ts \"One host a page\"), so a second core World waits until the first is disposed. The core's slot bias is read from the A/B launches with the slots swapped (ab and ba) instead";

/** Throws on a plan the schedule can't keep. */
export function checkPlan(p) {
  const whole = (name, min) => {
    if (!Number.isInteger(p[name]) || p[name] < min) throw new Error(`${name} is a whole number from ${min}, not ${p[name]}`);
  };
  whole("frames", 2);
  whole("passes", 2);
  whole("cold", 0);
  whole("block", 2);
  whole("settle", 0);
  whole("warmup", 0);
  whole("quiet", 1);
  whole("maxWarm", 1);
  if (p.settle >= p.block) throw new Error("--settle must be smaller than --block: every frame of a block would be discarded");
  if (p.frames % (2 * p.block) !== 0) throw new Error(`--frames is a whole number of paired units (2 × --block = ${2 * p.block}): a short unit would give one slot more of the path`);
  if (p.passes % 2 !== 0) throw new Error("--passes is even: each pass starts with the other slot, so an odd count leaves one slot more of the path's blocks");
  if (p.maxWarm < p.warmup) throw new Error("the warm-up's limit is below --warmup");
  return p;
}

/** Frames of the measured part, cold passes included. */
export function totalFrames(plan) {
  return (plan.cold + plan.passes) * plan.frames;
}

/** Paired units in the measured passes (cold ones excluded). */
export function unitsOf(plan) {
  return (plan.passes * plan.frames) / (2 * plan.block);
}

/**
 * Frame `i` of the measured part (0-based, cold passes first): `{ pass, measuredPass, slot, t, within, unit, sampled }`.
 * `t` is the camera's place on the path (0 ≤ t < 1), the same for every pass; `unit` is the paired unit over the measured
 * passes (-1 in a cold pass); `sampled` whether its stats are recorded. Self-contained: sent to the page as source.
 */
export function planFrame(i, plan) {
  const frames = plan.frames, block = plan.block;
  const pass = Math.floor(i / frames);
  const j = i - pass * frames;
  const b = Math.floor(j / block);
  const within = j - b * block;
  const unitInPass = Math.floor(b / 2);
  const unitsPerPass = frames / (2 * block);
  const first = (unitInPass + pass) % 2;
  const slot = b % 2 === 0 ? first : 1 - first;
  const measuredPass = pass - plan.cold;
  return { pass, measuredPass, slot, t: j / frames, within, unit: measuredPass >= 0 ? measuredPass * unitsPerPass + unitInPass : -1, sampled: measuredPass >= 0 && within >= plan.settle };
}

/** The slot that draws warm-up frame `k`. Self-contained. */
export function warmSlot(k, block) {
  return Math.floor(k / block) % 2;
}

/**
 * The page launches of a run, in order: `loads` A/B launches alternating the slots in a balanced order (ab, ba, ba, ab,
 * ab, ba…) and `control` A/A launches (Babylon in both slots) spread among them: the first before the A/B launches, the
 * second after them, any more evenly between. With `single` (option C, one World a page) the launches are one renderer
 * each, alternating babylon, core, core, babylon… `loads` of each.
 */
export function launchOrder({ loads, control = 0, single = false }) {
  if (single) {
    const out = [];
    for (let i = 0; i < 2 * loads; i++) out.push(((i + 1) >> 1) % 2 === 0 ? "babylon" : "core");
    return out;
  }
  const ab = [];
  for (let i = 0; i < loads; i++) ab.push(((i + 1) >> 1) % 2 === 0 ? "ab" : "ba");
  if (control <= 0) return ab;
  // Where each control launch goes, as an index into the A/B list: before it, after it, then evenly between.
  const at = [0, ab.length];
  for (let c = 2; c < control; c++) at.push(Math.round(((c - 1) * ab.length) / (control - 1)));
  at.length = control;
  const out = [];
  for (let i = 0; i <= ab.length; i++) {
    for (const a of at) if (a === i) out.push("aa");
    if (i < ab.length) out.push(ab[i]);
  }
  return out;
}

/** The arm in each slot for a launch mode (`ab`, `ba`, `aa`), or for option C's one-renderer launch. */
export function slotsOf(mode) {
  if (mode === "babylon" || mode === "core") return [mode];
  const s = MODES[mode];
  if (!s) throw new Error(mode === "cc" ? NO_CC : `unknown launch mode ${mode}`);
  return [...s];
}
