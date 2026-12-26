// The timing station's report (task F9): report.json and report.txt from a run's launches, in the manner of stage (b)'s
// (docs/design/0827-render-core/stage-b-data/: the machine, the browser, the arms in words, the rule, then the rows).
// Pure: the run's facts and its launch records in, the report out; report.test.mjs drives it.
//
// The rows are RECORDED, NOT GATED (plan CM2, F11): at CM2 the core frame does not draw the whole of Night City, so a
// row timed on a frame that draws less says so in its header, from the core frame's own console lines (drew.mjs).
import { coreDrew, drewSentence, mergeDrew } from "./drew.mjs";
import { analyseColumn, analyseLoadsColumn, columnsOf, MAIN_COLUMNS, median, PASS_PREFIX, round } from "./stats.mjs";
import { slotsOf } from "./schedule.mjs";

export const REPORT_SCHEMA = "render-core-timing";
export const REPORT_VERSION = 1;

/** The methods: option A (two Worlds in one page) and the fallback, option C (one renderer a page). */
export const METHODS = Object.freeze({
  "two-worlds": "in-page: two Worlds of the scene in one page, one on Babylon's frame and one on the core frame, alternating blocks (core-frame.md §4.4 option A, ruling R84)",
  loads: "NOT the in-page method: interleaved page loads, one renderer a page (core-frame.md §4.4 option C, the fallback); the launch-to-launch spread bounds what it can claim",
});

/** The problems a launch's record shows (the station's own, and the checks that the slots were what the launch asked for). */
export function launchProblems(launch, { tier, isolation }) {
  const r = launch.station;
  const out = [...(launch.problems ?? [])];
  if (!r) return out.length ? out : ["the station gave no result"];
  out.push(...(r.problems ?? []));
  const arms = slotsOf(launch.mode);
  arms.forEach((arm, s) => {
    const want = arm === "core";
    if (r.switchAtCreation?.[s] !== want) out.push(`slot ${s}: Graphics.renderCore.frame read ${r.switchAtCreation?.[s]} when its surface was made, not ${want}`);
    const kind = r.surfaces?.[s]?.kind;
    if (kind && kind !== "unknown" && kind !== arm) out.push(`slot ${s} (${arm}) drew on a ${kind} surface`);
    if (!r.slots?.[s]?.frames) out.push(`slot ${s} (${arm}) recorded no frame`);
  });
  if (tier && r.quality !== tier) out.push(`Graphics.quality read ${r.quality}, not ${tier}`);
  if (isolation && r.crossOriginIsolated === false) out.push("the page was not cross-origin isolated");
  const size = (s) => {
    const w = median(s.columns?.outputWidth ?? []), h = median(s.columns?.outputHeight ?? []);
    return w === null || h === null ? null : `${w}x${h}`;
  };
  const sizes = (r.slots ?? []).map(size);
  if (sizes.length === 2 && sizes[0] && sizes[1] && sizes[0] !== sizes[1]) out.push(`the slots drew at different sizes: ${sizes[0]} and ${sizes[1]}`);
  return out;
}

/** A launch without its raw columns, for the report. */
export function launchSummary(launch, opts) {
  const r = launch.station;
  return {
    index: launch.index,
    mode: launch.mode,
    arms: slotsOf(launch.mode),
    seconds: launch.seconds ?? null,
    idle: launch.idle ?? null,
    settled: r?.settled ?? null,
    warmupFrames: r?.warmupFrames ?? null,
    route: r?.route ?? null,
    quality: r?.quality ?? null,
    surfaces: r?.surfaces ?? null,
    frames: (r?.slots ?? []).map((s) => s.frames),
    excluded: (r?.slots ?? []).map((s) => s.excluded),
    problems: launchProblems(launch, opts),
    notes: [...(launch.notes ?? []), ...(r?.notes ?? [])],
  };
}

/** The launches a report can read: those with a result whose every slot recorded frames. */
export function usableLaunches(launches) {
  return launches.filter((l) => l.station && !l.station.failed && (l.station.slots ?? []).length && l.station.slots.every((s) => s.frames > 0)).map((l) => ({ index: l.index, mode: l.mode, slots: l.station.slots.map((s, i) => ({ ...s, arm: slotsOf(l.mode)[i] })) }));
}

/** The report's value: `meta` is the run's facts (runner), `launches` its launch records (each with `station`, the page's result). */
export function buildReport(meta, launches) {
  const method = meta.method ?? "two-worlds";
  const opts = { tier: meta.tier, isolation: meta.isolation };
  const usable = usableLaunches(launches);
  const columns = columnsOf(usable).filter((c) => !["outputWidth", "outputHeight"].includes(c));
  const analyse = method === "loads" ? analyseLoadsColumn : analyseColumn;
  const rows = columns.map((c) => analyse(usable, c));
  const coreLaunches = launches.filter((l) => slotsOf(l.mode).includes("core"));
  const drew = mergeDrew(coreLaunches.map((l) => l.drew ?? coreDrew(l.console ?? [])));
  const summaries = launches.map((l) => launchSummary(l, opts));
  const problems = [...(meta.problems ?? [])];
  for (const s of summaries) for (const p of s.problems) problems.push(`launch ${s.index} (${s.mode}): ${p}`);
  if (method === "two-worlds") {
    const n = (m) => usable.filter((l) => l.mode === m).length;
    if (n("ab") !== n("ba")) problems.push(`the A/B launches are not balanced (${n("ab")} ab, ${n("ba")} ba): the slot bias does not cancel in core − Babylon`);
    if (!n("aa")) problems.push("no A/A launch: the slot bias is not measured and no difference can be claimed against it");
  } else {
    const n = (m) => usable.filter((l) => l.mode === m).length;
    if (n("babylon") < 10 || n("core") < 10) problems.push(`option C wants at least ten loads an arm (it has ${n("babylon")} Babylon, ${n("core")} core)`);
  }
  return {
    schema: REPORT_SCHEMA,
    version: REPORT_VERSION,
    method,
    inPage: method === "two-worlds",
    methodWords: METHODS[method],
    gated: false,
    label: `recorded, not gated: ${drewSentence(drew)}`,
    generated: meta.generated ?? null,
    sample: meta.sample ?? null,
    tier: meta.tier ?? null,
    size: meta.size ?? null,
    machine: meta.machine ?? null,
    browser: meta.browser ?? null,
    commit: meta.commit ?? null,
    build: meta.build ?? null,
    project: meta.project ?? null,
    plan: meta.plan ?? null,
    clock: meta.clock ?? null,
    worker: meta.worker ?? false,
    isolation: meta.isolation ?? null,
    order: launches.map((l) => l.mode),
    drew: { babylon: "Babylon's frame: the reference, the whole scene", core: drew },
    launches: summaries,
    usableLaunches: usable.map((l) => l.index),
    rows: rows.map((r) => ({ ...r, perLaunch: r.perLaunch })),
    problems,
  };
}

const fmt = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(d));
const signed = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "–" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}`);
const ci = (x, d = 2) => (x.lo === null || x.hi === null ? "no interval" : `${signed(x.lo, d)} to ${signed(x.hi, d)}`);
const digits = (column) => (["drawCalls", "triangles"].includes(column) ? 0 : column === "scale" ? 3 : 2);
const label = (column) => (column.startsWith(PASS_PREFIX) ? `pass ${column.slice(PASS_PREFIX.length)}` : column);

/** What each column measures, for the report's key. */
export const COLUMN_WORDS = Object.freeze({
  frameMs: "the renderer's frame-to-frame time (Graphics.frameStats.frameMs)",
  pageMs: "the page's frame time: the Engine's step to step, from requestAnimationFrame",
  stepMs: "the Engine's whole step on the main thread (scripts, systems and the renderer), timed by the station",
  cpuMs: "renderer CPU, frame start to submit (Graphics.frameStats.cpuMs)",
  gpuMs: "GPU time from timestamp queries (Graphics.frameStats.gpuMs)",
  syncMs: "the renderer's sync of the World",
  prepareMs: "planning the frame and its views",
  passesMs: "encoding the frame's passes",
  submitMs: "submit and present",
  drawListsMs: "building the draw lists",
  drawCalls: "draw calls",
  triangles: "triangles",
  scale: "the drawn scale (dynamic resolution)",
});

/** The report as text (report.txt). */
export function reportText(r) {
  const lines = [];
  const inPage = r.inPage;
  lines.push(`# Render core timing station (F9): ${r.sample ?? "?"}, ${r.tier ?? "?"}`);
  lines.push("");
  if (!inPage) lines.push("**THIS RUN IS NOT THE IN-PAGE METHOD.** " + r.methodWords, "");
  lines.push(`- **Method:** ${r.methodWords}.`);
  lines.push(`- **Row:** ${r.label}.`);
  if (r.machine) lines.push(`- **Machine:** ${r.machine}`);
  if (r.browser) lines.push(`- **Browser:** ${r.browser}`);
  if (r.commit) lines.push(`- **Commit:** ${r.commit}`);
  if (r.plan) {
    const p = r.plan;
    lines.push(`- **Plan:** a pass of ${p.frames} path frames; ${p.cold} cold and ${p.passes} measured pass(es); blocks of ${p.block} frames, the first ${p.settle} after each swap not sampled; warm-up at least ${p.warmup} frames and ${p.quiet} quiet frames a slot (at most ${p.maxWarm}); clock ${r.clock}${r.worker ? "; the core frame in a worker" : ""}; size ${r.size}; isolation ${r.isolation ? "on" : "off"}.`);
  }
  lines.push(`- **Launches:** ${r.order.join(", ")} (${r.usableLaunches.length} usable of ${r.launches.length}).`);
  lines.push("");
  lines.push("## The rule");
  lines.push("");
  if (inPage) {
    lines.push("Differences are core − Babylon; negative is the core frame faster. A launch's reading is the median over its paired units (two adjacent blocks, one a slot) of the slot-1 block's p50 minus the slot-0 block's. In an `ab` launch slot 1 is the core frame, in a `ba` launch slot 0 is, so with as many of each the slot bias cancels in their mean; the interval is Student's t over those launches. The slot bias β is slot 1 − slot 0: from the A/A launches (Babylon in both slots) and from the A/B launches ((ab + ba) / 2, the core's, which an A/A launch cannot measure: a page has one core). **A difference is claimed only when its interval excludes 0 and its size is above the A/A floor, |β_AA| + its interval's half-width.**");
  } else {
    lines.push("Differences are core − Babylon over launch p50s (Welch's interval); negative is the core frame faster. The A/A floor is the larger split-half difference (odd against even launches of one arm) plus its half-width. A difference is claimed only when its interval excludes 0 and its size is above that floor.");
  }
  lines.push("");
  lines.push("## By measure");
  lines.push("");
  const main = r.rows.filter((x) => !x.column.startsWith(PASS_PREFIX));
  const passes = r.rows.filter((x) => x.column.startsWith(PASS_PREFIX));
  if (inPage) {
    lines.push("| Measure | Babylon p50 / p95 | Core p50 / p95 | Core − Babylon (95 %) | β from A/A (95 %) | β from A/B (95 %) | A/A floor | Claim |");
    lines.push("|---|---:|---:|---|---|---:|---:|---|");
    for (const x of main) {
      const d = digits(x.column);
      lines.push(`| ${label(x.column)} | ${fmt(x.arms.babylon.p50, d)} / ${fmt(x.arms.babylon.p95, d)} | ${fmt(x.arms.core.p50, d)} / ${fmt(x.arms.core.p95, d)} | ${signed(x.coreMinusBabylon.estimate, d)} (${ci(x.coreMinusBabylon, d)}) | ${signed(x.slotBiasAA.estimate, d)} (${ci(x.slotBiasAA, d)}) | ${signed(x.slotBiasAB.estimate, d)} (${ci(x.slotBiasAB, d)}) | ${fmt(x.floor, d)} | ${x.claim} |`);
    }
  } else {
    lines.push("| Measure | Babylon p50 / p95 (launch sd) | Core p50 / p95 (launch sd) | Core − Babylon (95 %) | A/A floor | Claim |");
    lines.push("|---|---:|---:|---|---:|---|");
    for (const x of main) {
      const d = digits(x.column);
      lines.push(`| ${label(x.column)} | ${fmt(x.arms.babylon.p50, d)} / ${fmt(x.arms.babylon.p95, d)} (${fmt(x.arms.babylon.launchSd, d)}) | ${fmt(x.arms.core.p50, d)} / ${fmt(x.arms.core.p95, d)} (${fmt(x.arms.core.launchSd, d)}) | ${signed(x.coreMinusBabylon.estimate, d)} (${ci(x.coreMinusBabylon, d)}) | ${fmt(x.floor, d)} | ${x.claim} |`);
    }
  }
  if (passes.length) {
    lines.push("");
    lines.push("## GPU time by pass (ms, p50; a pass one renderer does not name is blank on the other side)");
    lines.push("");
    lines.push("| Pass | Babylon | Core | Core − Babylon (95 %) |");
    lines.push("|---|---:|---:|---|");
    for (const x of passes) lines.push(`| ${label(x.column).slice(5)} | ${fmt(x.arms.babylon.p50)} | ${fmt(x.arms.core.p50)} | ${signed(x.coreMinusBabylon.estimate)} (${ci(x.coreMinusBabylon)}) |`);
  }
  lines.push("");
  lines.push("## What each World drew");
  lines.push("");
  lines.push(`- **Babylon:** ${r.drew.babylon}.`);
  const c = r.drew.core;
  if (c.notCore.length) for (const n of c.notCore) lines.push(`- **Core: not the core frame:** ${n}`);
  if (c.cannotDraw.length) lines.push(`- **Core: does not draw yet** (the core frame's console, once each): ${c.cannotDraw.map((e) => (e.task ? `${e.what} (task ${e.task})` : e.what)).join("; ")}.`);
  else if (!c.notCore.length) lines.push("- **Core:** said nothing it cannot draw.");
  for (const n of c.notes) lines.push(`- Core note: ${n}`);
  lines.push("");
  lines.push("## Launches");
  lines.push("");
  lines.push("| # | Mode (slot 0, slot 1) | Seconds | Idle (busy cores) | Settled (warm-up frames) | Frames a slot (excluded) | Problems |");
  lines.push("|---|---|---:|---:|---|---|---|");
  for (const l of r.launches) {
    lines.push(`| ${l.index} | ${l.mode} (${l.arms.join(", ")}) | ${l.seconds ?? "–"} | ${l.idle?.busyCores != null ? l.idle.busyCores.toFixed(2) : (l.idle?.level ?? "–")} | ${l.settled === null ? "–" : `${l.settled ? "yes" : "no"} (${l.warmupFrames})`} | ${l.frames.map((f, i) => `${f} (${l.excluded[i]})`).join(", ")} | ${l.problems.length ? l.problems.join("; ") : "none"} |`);
  }
  const route = r.launches.find((l) => l.route)?.route;
  if (route) lines.push("", `The camera path: ${route}.`);
  lines.push("");
  lines.push("## Key");
  lines.push("");
  for (const col of MAIN_COLUMNS) lines.push(`- \`${col}\`: ${COLUMN_WORDS[col]}`);
  lines.push("");
  lines.push("## Problems");
  lines.push("");
  if (r.problems.length) for (const p of r.problems) lines.push(`- ${p}`);
  else lines.push("- none");
  lines.push("");
  return lines.join("\n");
}

export { round };
