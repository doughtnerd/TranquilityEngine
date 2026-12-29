// The profile's arithmetic (task X2, the design's F12): from the two launches' records (the core's frame, Babylon's
// frame) to each stage's share of the core's own CPU time and the draws only one side has. Pure; profile.test.mjs drives
// it, profileReport.mjs says it in words.
//
// SHARES, NOT TIMES. The recorder's wrappers cost time in the frame they measure, and the timer truncates the core's stage
// times to whole microseconds, so a share is a ratio of MEANS over the sampled frames, and no millisecond of this tool's
// leaves this file. The whole is `Graphics.frameStats.cpuMs`: the sync, the plan (`prepareMs`) and the passes. What a
// build does not report is `missing`, in words, and its time stays in the plan's remainder: never a 0.
import { coreDrew, drewSentence } from "./drew.mjs";
import { argumentsOf, compareFrame } from "./draws.mjs";
import { ENCODE_PREFIX } from "./frameParts.mjs";
import { CORE_GROUPS, coreGroup, GPU_DRAWN } from "./groups.mjs";
import { REQUIRED } from "./recorder.mjs";
import { launchSummary } from "./report.mjs";
import { median } from "./stats.mjs";

export const PROFILE_SCHEMA = "render-core-profile";
export const PROFILE_VERSION = 1;

/** The launches of a profile: one page load an arm. */
export const PROFILE_ORDER = Object.freeze(["core", "babylon"]);

/** The plan's stages (ruling R156, `features.coreFrame.stagesUs`), in the order the plan runs them, in words. */
export const STAGES = Object.freeze([
  ["log", "the changed rows' log"],
  ["bounds", "bounds"],
  ["cull", "culling against the views"],
  ["lod", "LOD selection"],
  ["occlusion", "occlusion"],
  ["lists", "batching: the draw lists"],
  ["streams", "the instance streams"],
  ["lights", "lights"],
  ["casters", "shadow casters and the shadow plan"],
  ["skin", "skins"],
  ["gpu", "GPU resources"],
  ["pipeline", "pipelines asked for"],
]);
export const STAGE_PREFIX = "profile.stage:";
export const COUNTER_PREFIX = "profile.counter:";

/** The counters R156 names, in its order. */
export const COUNTERS = Object.freeze(["gpuCulledInstances", "indirectDraws", "skinnedVertices", "terrainPatches", "terrainTiles", "clusterShadowInstances", "clusterShadowLayers", "meshesHeld", "texturesLive"]);

/** A part whose share comes out below this is an error of the cut, not rounding. */
const BELOW = -0.01;

const finite = (v) => v !== null && v !== undefined && Number.isFinite(v);

/** The mean of `columns[name]` over the frames `at` (indices), an absent value counted as `absent` (null: the mean is null unless every frame has one). */
function meanOver(columns, name, at, absent = null) {
  const c = columns[name];
  if (!c || !at.length) return absent;
  let total = 0;
  for (const i of at) {
    const v = finite(c[i]) ? c[i] : absent;
    if (v === null) return null;
    total += v;
  }
  return total / at.length;
}

/**
 * The shares of the core's CPU time in a slot's sampled frames: `{ frames, uncut, parts, missing, problems, unknown }`.
 * `parts`: `{ part, group, share }` in a frame's order, `share` a fraction of the mean `cpuMs`; they add up to 1. `parts`
 * is null when no frame could be cut. `early`: the share of encoders and submits inside the sync or the plan (it is in
 * theirs already).
 */
export function sharesOf(slot) {
  const c = slot.columns ?? {};
  const problems = [], missing = [], unknown = [];
  const at = [];
  for (let i = 0; i < slot.frames; i++) if (["cpuMs", "syncMs", "prepareMs", "passesMs", "profile.setup"].every((k) => finite(c[k]?.[i]))) at.push(i);
  const uncut = slot.frames - at.length;
  if (uncut) problems.push(`${uncut} of ${slot.frames} sampled frames could not be cut (no command encoder was seen after the plan, or a time is absent): they are left out of the shares`);
  const cpu = meanOver(c, "cpuMs", at);
  if (!at.length || !(cpu > 0)) return { frames: at.length, uncut, parts: null, early: null, missing, problems, unknown };
  const parts = [];
  const add = (group, part, ms) => {
    parts.push({ group, part, share: ms / cpu });
    return ms;
  };
  let told = add("sync", "sync of the World", meanOver(c, "syncMs", at));

  // The plan: its stages, the cascade planner, and what is in none of them.
  const plan = meanOver(c, "prepareMs", at);
  const stages = Object.keys(c).filter((k) => k.startsWith(STAGE_PREFIX)).map((k) => k.slice(STAGE_PREFIX.length));
  let staged = 0;
  if (!stages.length) missing.push("this build does not report the plan's stages (features.coreFrame.stagesUs): the plan is given whole");
  else {
    const extra = stages.filter((s) => !STAGES.some(([name]) => name === s)).sort();
    for (const [name, words] of [...STAGES, ...extra.map((s) => [s, "a stage this tool has no words for"])]) {
      const us = meanOver(c, STAGE_PREFIX + name, at);
      if (us === null) missing.push(`this build does not report the plan's stage "${name}" on every sampled frame: its time is in the plan's remainder`);
      else staged += add("plan", `${name}: ${words}`, us / 1000);
    }
  }
  const pass = meanOver(c, "profile.passUs", at);
  if (pass === null) missing.push("this build does not report the cascade planner's time (features.coreFrame.passUs): it is in the plan's remainder");
  else staged += add("plan", "the cascade planner", pass / 1000);
  add("plan", staged ? "the plan's remainder (feeds, rows written, the frame's begin)" : "the plan, whole", plan - staged);
  told += plan;

  told += add("passes", "setup and compile: the plan's end to the first encoder", meanOver(c, "profile.setup", at));
  const encoded = new Map();
  for (const k of Object.keys(c)) {
    if (!k.startsWith(ENCODE_PREFIX)) continue;
    const label = k.slice(ENCODE_PREFIX.length);
    let group = coreGroup(label);
    if (!group) {
      unknown.push(label || "(unlabelled)");
      group = `(no group) ${label || "unlabelled"}`;
    }
    encoded.set(group, (encoded.get(group) ?? 0) + meanOver(c, k, at, 0)); // a pass that did not run in a frame took none of it
  }
  const order = CORE_GROUPS.map(([name]) => name);
  const place = (g) => (order.includes(g) ? order.indexOf(g) : order.length);
  for (const [group, ms] of [...encoded].sort((a, b) => place(a[0]) - place(b[0]))) told += add("passes", `encoding: ${group}`, ms);
  told += add("passes", "between the encoders: the passes' own preparation", meanOver(c, "profile.between", at));
  told += add("passes", "queue.submit", meanOver(c, "profile.submit", at));
  add("passes", "remainder: after the last submit", cpu - told);
  for (const p of parts) if (p.share < BELOW) problems.push(`"${p.part}" came out at ${(p.share * 100).toFixed(1)} %: the frame was cut in the wrong place, so the shares beside it are wrong too`);
  if (unknown.length) problems.push(`the core encoded under labels this tool has no group for (groups.mjs CORE_GROUPS): ${unknown.sort().join(", ")}`);
  return { frames: at.length, uncut, parts, early: meanOver(c, "profile.early", at) / cpu, missing, problems, unknown };
}

/** The counters' means over a slot's sampled frames: `{ values: { name: mean }, missing: [words] }`. */
export function countersOf(slot) {
  const c = slot.columns ?? {}, at = Array.from({ length: slot.frames }, (_, i) => i);
  const held = Object.keys(c).filter((k) => k.startsWith(COUNTER_PREFIX)).map((k) => k.slice(COUNTER_PREFIX.length));
  if (!held.length) return { values: {}, missing: ["this build does not report the counters (features.coreFrame.counters)"] };
  const values = {}, missing = [];
  for (const name of [...COUNTERS, ...held.filter((h) => !COUNTERS.includes(h)).sort()]) {
    const v = meanOver(c, COUNTER_PREFIX + name, at);
    if (v === null) missing.push(`this build does not report the counter ${name}`);
    else values[name] = v;
  }
  return { values, missing };
}

/**
 * The passes of a frame whose indirect draws' arguments the recorder missed, in words. Certain: a draw whose arguments
 * nothing was seen to write. Also one of Babylon's compared passes with none read at all, unless the GPU writes that
 * pass's by design: Babylon writes its meshes' from the CPU.
 */
function argumentProblems(arm, f) {
  const writer = arm === "core" ? "the core" : "Babylon";
  return argumentsOf(arm, f.passes)
    .filter((a) => a.unseen > 0 || (arm === "babylon" && a.compared && !a.read && !GPU_DRAWN.includes(a.name)))
    .map((a) => `${arm}: path frame ${f.at}, pass ${a.name}: of ${a.indirect} indirect draws, the arguments of ${a.read} were read, ${a.gpu} are the GPU's, and ${a.unseen} nothing was seen to write: the draw table for this pass compares numbers of draws only for them; the recorder did not see the arguments written: ${writer} may write them another way in this build`);
}

/** The problems in one arm's draw frames and recorder, in words. */
function armProblems(arm, station, wanted) {
  const p = station?.profile;
  if (!p) return [`${arm}: the page recorded no profile`];
  const out = [];
  const absent = REQUIRED.filter((r) => !p.wrapped.includes(r));
  if (absent.length) out.push(`${arm}: this browser has no ${absent.join(", ")} to wrap: what goes through ${absent.length > 1 ? "them" : "it"} is not counted`);
  for (const at of wanted) {
    const f = p.draws.find((d) => d.at === at);
    if (!f) out.push(`${arm}: path frame ${at} was not recorded`);
    else {
      if (f.made > 0) out.push(`${arm}: path frame ${at} made ${f.made} shader(s) or pipeline(s): draws that waited for one are not in it`);
      const none = [[f.passes?.length, "pass"], [f.draws, "draw"], [f.submits, "queue.submit"]].filter(([n]) => !n).map(([, what]) => `no ${what}`);
      if (none.length) out.push(`${arm}: path frame ${at} recorded ${none.join(", ")}: the wrappers did not see this renderer's work, so its draws there are not measured`);
      out.push(...argumentProblems(arm, f));
      // drawCalls is what the core's device recorded, each draw through the methods wrapped here
      if (arm === "core" && f.draws && f.draws < f.drawCalls) out.push(`core: at path frame ${at} the wrappers saw ${f.draws} draws and Graphics.frameStats.drawCalls says ${f.drawCalls}: some went past them`);
    }
  }
  return out;
}

/** The profile's value: `meta` the run's facts (`meta.profile`: `{ drawFrames, clockStart }`), `launches` its two launch records. */
export function buildProfile(meta, launches) {
  const opts = { tier: meta.tier, isolation: true }; // shares of a few microseconds need the isolated page's finer clock
  const summaries = launches.map((l) => launchSummary(l, opts));
  const problems = [...(meta.problems ?? [])];
  for (const s of summaries) for (const p of s.problems) problems.push(`launch ${s.index} (${s.mode}): ${p}`);
  const of = (arm) => launches.find((l) => l.mode === arm)?.station ?? null;
  const core = of("core"), babylon = of("babylon");
  for (const arm of PROFILE_ORDER) if (!launches.some((l) => l.mode === arm)) problems.push(`the ${arm} launch is missing: ${arm === "core" ? "there are no shares" : "the core's draws have nothing beside them"}`);
  const drawFrames = meta.profile?.drawFrames ?? [];
  if (core) problems.push(...armProblems("core", core, drawFrames));
  if (babylon) problems.push(...armProblems("babylon", babylon, drawFrames));

  const slot = core?.slots?.[0] ?? null;
  const shares = slot?.frames ? sharesOf(slot) : null;
  if (shares) problems.push(...shares.problems.map((p) => `core: ${p}`));
  const counters = slot?.frames ? countersOf(slot) : null;

  const step = 1 / 60;
  const unknown = new Set();
  const draws = [];
  for (const at of drawFrames) {
    const c = core?.profile?.draws.find((d) => d.at === at) ?? null, b = babylon?.profile?.draws.find((d) => d.at === at) ?? null;
    if (!c && !b) continue;
    if (c && b && Math.abs(c.clock - b.clock) > step / 2) problems.push(`path frame ${at}: the Worlds' clocks read ${c.clock.toFixed(3)} s (core) and ${b.clock.toFixed(3)} s (Babylon): what moves is not in the same place`);
    const compared = compareFrame(c?.passes ?? null, b?.passes ?? null);
    for (const u of compared.unknown) unknown.add(u);
    for (const g of compared.groups) {
      if (c && b && g.name !== "shadow maps" && !g.core.draws !== !g.babylon.draws) problems.push(`path frame ${at}: only ${g.core.draws ? "the core" : "Babylon"} has draws in the group "${g.name}": a pass label changed, or the other side did not draw it (groups.mjs COMPARED)`);
    }
    const side = (d) => (d ? { draws: d.draws, indirect: d.indirect, dispatches: d.dispatches, drawCalls: d.drawCalls, clock: d.clock } : null);
    draws.push({ at, core: side(c), babylon: side(b), groups: compared.groups, alone: compared.alone, arguments: [...argumentsOf("core", c?.passes), ...argumentsOf("babylon", b?.passes)] });
  }
  const unsaid = [...unknown].filter((u) => !shares?.unknown.includes(u)).sort();
  if (unsaid.length) problems.push(`the core drew or dispatched under labels this tool has no group for (groups.mjs CORE_GROUPS): ${unsaid.join(", ")}`);

  const coreLaunch = launches.find((l) => l.mode === "core");
  const drew = coreLaunch ? (coreLaunch.drew ?? coreDrew(coreLaunch.console ?? [])) : null;
  const size = (s) => {
    const m = (k) => median(s?.slots?.[0]?.columns?.[k] ?? []);
    return s && m("outputWidth") !== null ? { width: m("outputWidth"), height: m("outputHeight"), scale: m("scale") } : null;
  };
  return {
    schema: PROFILE_SCHEMA,
    version: PROFILE_VERSION,
    generated: meta.generated ?? null,
    sample: meta.sample ?? null,
    tier: meta.tier ?? null,
    size: meta.size ?? null,
    machine: meta.machine ?? null,
    browser: meta.browser ?? null,
    commit: meta.commit ?? null,
    plan: meta.plan ?? null,
    clock: meta.clock ?? null,
    profile: meta.profile ?? null,
    label: drew ? drewSentence(drew) : null,
    drawn: { core: size(core), babylon: size(babylon) },
    launches: summaries,
    shares: shares && { frames: shares.frames, excluded: slot.excluded, uncut: shares.uncut, parts: shares.parts, early: shares.early },
    counters: counters?.values ?? null,
    missing: [...(shares?.missing ?? []), ...(counters?.missing ?? [])],
    draws,
    problems,
  };
}
