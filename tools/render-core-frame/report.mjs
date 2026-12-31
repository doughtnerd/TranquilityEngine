// The reference harness (task F6): the report's text. Pure: the run's record in (run.mjs builds it; report.json is the
// same record), lines out. Every figure of the core against Babylon stands beside Babylon against Babylon on the same
// station (the noise floor) and the core against itself.
import { coreSetWords, floorNearZero, fmt } from "./compare.mjs";
import { expectedDifference } from "./expected.mjs";
import { kindLines } from "./kinds/lib.mjs";
import { describeState, isShadowSet, sequenceSummary, sequenceTimeline } from "./shadows/lib.mjs";
import { notReferenceLines } from "./reference/notReference.mjs";
import { referenceProof, sceneLines } from "./reference/rows.mjs";
import { designCheckLine } from "./reference/independent.mjs";

/** Each capture's layer state in words (`load 0: redrawn, saved`), or "none" when the side has no such layer. */
const statesText = (list) => (list?.length ? list.map((s) => `load ${s.load}: ${describeState(s)}`).join("; ") : "none");

/** Each capture's passes into the layer in order (`load 0: clear, draw "a" > copy out to b`), "none" passes as `nothing`. */
const passesText = (list) => (list?.length ? list.map((s) => `load ${s.load}: ${s.passes?.length ? s.passes.join(" > ") : "nothing"}`).join("; ") : "none");

/** A sequence step's frame figures on one line (shadows/lib.mjs `stepFrames`). */
export function stepFramesText(f) {
  const parts = [`${f.framesBefore ?? "?"} engine frame(s) since the previous step`, `armed ${f.armed ?? "?"} frame(s)`];
  parts.push(`${f.pipelinesMade} pipeline(s) and ${f.shadersMade} shader(s) made over ${f.logged} logged frame(s) (${f.framesWithPipelines} making pipelines; the armed frame ${f.armedPipelines ?? "?"})`);
  if (f.armedDrawCalls !== null && f.armedDrawCalls !== undefined) parts.push(`the armed frame drew ${f.armedDrawCalls} call(s), ${f.armedTriangles ?? "?"} triangle(s)`);
  if (f.deviceStates.some((d) => d !== "ready")) parts.push(`device ${f.deviceStates.join(", ")}`);
  if (f.warnings.length) parts.push(`warnings: ${f.warnings.join(" | ")}`);
  return parts.join("; ");
}

const pct = (s) => (s === null || s === undefined ? "-" : `${fmt(s * 100)} %`);

/** One set of numbers on a line: mean and largest difference, the share over the tolerance, the depth and picture rules where they apply. */
export function figures(f) {
  if (!f) return "none";
  let s = `mean ${fmt(f.meanAbs)}, max ${fmt(f.maxAbs)}, ${pct(f.share)} over ${fmt(f.tolerance)}`;
  if (f.depthSteps !== null && f.depthSteps !== undefined) s += `, depth ${fmt(f.depthSteps)} steps`;
  if (f.pictureMae !== null && f.pictureMae !== undefined) s += `, picture MAE ${fmt(f.pictureMae)} levels and ${pct(f.pictureShare)} over 8`;
  return `${s} (${f.pairs} pair${f.pairs === 1 ? "" : "s"})`;
}

/** The rows whose Babylon-against-Babylon floor is not near zero (compare.mjs `floorNearZero`), as `station/set camN.target`. */
export function floorsNotNearZero(rows) {
  return rows.filter((r) => [r.floor.within, r.floor.across].some((f) => f && !floorNearZero(f))).map((r) => `${r.station}/${r.set} cam${r.camera}.${r.target}`);
}

/** The labels whose pipelines took longest together, in words: how many, of how many modules, their times added up. */
const labelText = (labels) => Object.entries(labels ?? {}).sort((a, b) => b[1].ms - a[1].ms).slice(0, 5).map(([label, l]) => `${label || "unnamed"} ${l.count} of ${l.modules} module(s) ${(l.ms / 1000).toFixed(1)} s`).join(", ");

/** One load's pipelines in words (page.mjs `installPipelineLog`). */
export const pipelineText = (p) => `${p.asked} pipelines asked for, ${(p.ms / 1000).toFixed(1)} s with some being made${p.slowest.length ? `; the slowest: ${p.slowest.map((s) => `${s.label || "unnamed"} ${s.ms} ms`).join(", ")}` : ""}${labelText(p.labels) ? `; by label: ${labelText(p.labels)}` : ""}`;

/** The report's text (`run`: the record run.mjs writes as report.json). */
export function reportText(run) {
  const lines = [
    `The reference harness, the core frame against Babylon's (task F6): ${run.when}`,
    `sample ${run.sample}; build ${run.build}; browser ${run.browser}${run.browserVersion ? ` ${run.browserVersion}` : ""}${run.headless ? " (headless)" : ""}; page ${run.size}`,
    `held: ${run.projectNotes.length ? run.projectNotes.join("; ") : "the project as exported"}`,
    `arms: ${run.arms.map((a) => `${a.arm} ${a.loads} load(s), Graphics.quality ${a.quality ?? "?"}, renderCore ${a.switches ? Object.entries(a.switches).map(([k, v]) => `${k}=${v}`).join(" ") : "?"}`).join("; ")}`,
    `stations: ${run.stations.join(", ")}; sets: ${run.sets.join(", ")}; ${run.perStation} capture(s) a station and set in each load; ${run.hold} presented frames held before a set's first capture, ${run.between} between captures`,
  ];
  // The scene reference (task H6, R107): the one table of targets where Babylon is not the reference, then the proof.
  if (run.reference) {
    lines.push(...notReferenceLines(), `the scene reference: ${run.reference.scene} of ${run.reference.sample ?? run.sample} (reference/scene.mjs; its views as the core states them, its tolerance reference/judge.mjs)${run.reference.notes?.length ? `; ${run.reference.notes.join("; ")}` : ""}`);
    const p = referenceProof(run.rows);
    // H7: the reference's copied bias and fit against the design's text (reference/independent.mjs)
    lines.push(designCheckLine());
    lines.push(p.checked ? `the scene reference proven on the cascades and plain map (both renderers equal to the scene there): ${p.proven ? "yes" : `NO: ${p.babylonOff} of Babylon's layer captures and ${p.coreOff} of the core's are off the scene`}` : p.setAside ? `the scene reference proven on the cascades and plain map: not checked: Babylon is not the reference on any of the ${p.setAside} cascade and plain row(s) of this run (the table above), so no row has two renderers to agree; the reference stands on the design check above and on its own tests (reference/*.test.mjs), and the core's layers are judged against it` : "the scene reference proven on the cascades and plain map: not checked (no such layer was captured)");
  }
  for (const a of run.arms) if (a.warnings) lines.push(`[myco] warnings, ${a.arm === "core" ? "the core's" : "Babylon's"} side: ${a.warnings.length ? a.warnings.map((w) => `"${w.text}" (${w.count}x, load ${w.loads.join(", ")})`).join("; ") : "none"}`);
  for (const a of run.arms) for (const p of a.pipelines ?? []) lines.push(`${a.arm === "core" ? "the core" : "Babylon"} load ${p.load}: ${pipelineText(p)}`);
  if (run.recompared) lines.push(`compared again ${run.recompared.when} from the kept captures of ${run.recompared.from} (--compare), under the current rules`);
  lines.push("");
  const held = run.heldDifferences ?? [];
  lines.push(held.length ? `scene held: NO, it differs between captures:\n${held.map((l) => `  ${l}`).join("\n")}` : "scene held: the same clock, camera poses and mesh renderer poses in every capture of a station");
  const notNear = floorsNotNearZero(run.rows);
  lines.push(notNear.length ? `noise floor near zero: NO, Babylon against Babylon differs at ${notNear.join(", ")}` : "noise floor near zero: yes, Babylon against Babylon is within §10.2 (i) at every target it made");
  for (const n of run.captureNotes ?? []) lines.push(`capture note: ${n}`);
  if (run.pruned) lines.push(`${run.pruned} target file(s) of later captures deleted once compared (--keep-targets keeps them)`);
  let group = "";
  let shadowNote = 0;
  // The scene a row's station and set held (the core's capture first): for the expected differences.
  const heldAt = (r) => (run.captures ?? []).filter((c) => c.station === r.station && c.set === r.set).sort((a, b) => (a.arm === "core" ? 0 : 1) - (b.arm === "core" ? 0 : 1))[0]?.held ?? null;
  for (const r of run.rows) {
    const g = r.map ? `${r.station} / ${r.set} / shadow maps` : `${r.station} / ${r.set} / camera ${r.camera}${r.coreSet !== undefined ? ` (the core: ${coreSetWords(r.coreSet)})` : ""}`;
    if (g !== group) {
      lines.push("", `${g}:`);
      if (r.map && !shadowNote++) lines.push("  (every layer is read after its armed frame, as that frame left it; its passes say whether the frame drew it)");
      group = g;
    }
    lines.push(`  ${r.target}: ${r.status.toUpperCase()}`);
    const expected = r.map ? null : expectedDifference(run.sample, r, heldAt(r));
    if (expected) lines.push(`    ${expected}`);
    if (r.notReference) lines.push(`    Babylon is not the reference (${r.notReference.date}): the core judged against the scene; Babylon's figures for the record: ${figures(r.babylonChange)}`);
    if (r.change) lines.push(`    core vs Babylon:    ${figures(r.change)}`);
    lines.push(...sceneLines(r));
    lines.push(`    Babylon vs Babylon: within a load ${figures(r.floor.within)}; across loads ${figures(r.floor.across)}`);
    if (r.coreFloor || r.change) lines.push(`    core vs core:       ${figures(r.coreFloor)}`);
    if (r.states) lines.push(`    the layer this frame: Babylon ${statesText(r.states.babylon)}; the core ${statesText(r.states.core)}`);
    if (r.states && r.station.includes("@")) lines.push(`    passes: Babylon ${passesText(r.states.babylon)}`, `            the core ${passesText(r.states.core)}`);
    if (r.diff) lines.push(`    difference image:   ${r.diff}`);
    for (const n of r.notes) lines.push(`    note: ${n}`);
  }
  const shadowRows = run.rows.filter((r) => r.map);
  if (shadowRows.length) {
    const summary = sequenceSummary(shadowRows);
    if (run.shadowIdle?.count) lines.push("", `${run.shadowIdle.count} core layer(s) not listed: no captured frame drew, restored or saved them and Babylon has none to pair (${run.shadowIdle.targets.length > 1 ? `${run.shadowIdle.targets[0]} to ${run.shadowIdle.targets.at(-1)}` : run.shadowIdle.targets[0]})`);
    if (summary.steps.length) {
      lines.push("", "cache sequence (layer captures in each state, each step one armed engine frame):");
      // With more than one shadow set in the run each step is named by its set.
      const many = (run.sets ?? []).filter(isShadowSet).length > 1;
      for (const s of summary.steps) lines.push(`  ${many ? `${s.set} ` : ""}${s.step} ${s.arm}: ${Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(", ") || "no layer"}`);
      for (const [state, by] of Object.entries(summary.exercised)) lines.push(`  ${state}: ${["babylon", "core"].map((a) => `${a} ${by[a] ? "seen" : "NOT SEEN"}`).join(", ")}`);
      const timeline = sequenceTimeline(run.captures ?? []);
      if (timeline.length) {
        lines.push("cache sequence frames (Graphics.frameStats after each engine frame; nothing public says pipelines pending or a frame not ready):");
        for (const t of timeline) lines.push(`  ${many ? `${t.set} ` : ""}${t.label} ${t.arm} load ${t.load}: ${stepFramesText(t.frames)}`);
      }
    }
    if (run.shadowAssumptions?.length) for (const a of run.shadowAssumptions) lines.push(`assumed: ${a}`);
  }
  const kinds = kindLines(run.kinds ?? null); // what drew, each load and station (kinds/lib.mjs)
  if (kinds.length) lines.push("", ...kinds);
  const counts = {};
  for (const r of run.rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  lines.push("", `targets: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}`);
  for (const p of run.problems) lines.push(`PROBLEM: ${p}`);
  lines.push(run.problems.length ? `DONE WITH ${run.problems.length} PROBLEM(S)` : "DONE: every load ran; the rows above are recorded, not gated (CM1's exit check is judged at wave 4)");
  return lines.join("\n") + "\n";
}
