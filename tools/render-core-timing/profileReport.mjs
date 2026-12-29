// The profile in words (task X2): report.txt from profile.mjs' value. Pure; profileReport.test.mjs drives it. It prints
// shares and counts only: a millisecond here would be read as the frame's, and the wrappers' cost is in it.
import { READINGS } from "./draws.mjs";

/** Leftover rows printed for a group at a path frame; the rest are in report.json, and the text says how many. */
export const MOST_ROWS = 25;

const signed = (n) => `${n > 0 ? "+" : ""}${n}`;
const percent = (share) => `${(share * 100).toFixed(1)} %`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dispatches = (n) => plural(n, "dispatch", "dispatches");

/** The draws of one side of a leftover: `2 (3 and 2 instances)`. */
function sideOf(instances) {
  if (!instances.length) return "none";
  const by = new Map();
  for (const i of instances) by.set(i, (by.get(i) ?? 0) + 1);
  const say = [...by].sort((a, b) => (b[0] ?? -1) - (a[0] ?? -1)).map(([i, n]) => `${n > 1 ? `${n} × ` : ""}${i === null ? "GPU" : i}`);
  return `${instances.length} (${say.slice(0, 8).join(", ")}${say.length > 8 ? ", ..." : ""})`;
}

const meshOf = (e) => (e.count === null ? "unread" : `${e.count} ${e.indexed ? "indices" : "vertices"}`);

/** Why a group's draws differ: the leftovers' differences by reading, which add up to the group's. */
export function explained(group) {
  const by = new Map();
  for (const e of group.only) by.set(e.reading, (by.get(e.reading) ?? 0) + e.coreDraws - e.babylonDraws);
  return Object.keys(READINGS).filter((r) => by.has(r)).map((reading) => ({ reading, difference: by.get(reading) }));
}

/** The report as text (report.txt). Its first line says what its figures are; its last says whether anything went wrong. */
export function profileText(r) {
  const lines = [];
  lines.push(`# Render core profile (F12): ${r.sample ?? "?"}, ${r.tier ?? "?"}. Only the shares and the draws are this tool's: its wrappers cost time, so absolute times are F11's (this tool without --profile).`);
  lines.push("");
  lines.push("- **Method:** one page load an arm (the core's frame, then Babylon's), WebGPU's own methods wrapped in both. Nothing here says which renderer is faster.");
  if (r.label) lines.push(`- **Row:** ${r.label}.`);
  if (r.machine) lines.push(`- **Machine:** ${r.machine}`);
  if (r.browser) lines.push(`- **Browser:** ${r.browser}`);
  if (r.commit) lines.push(`- **Commit:** ${r.commit}`);
  const drawn = (d) => (d ? `${d.width}x${d.height}, scale ${d.scale}` : "not known");
  lines.push(`- **Drawn at:** the core ${drawn(r.drawn.core)}; Babylon ${drawn(r.drawn.babylon)}.`);
  if (r.plan && r.profile) lines.push(`- **Plan:** ${r.plan.cold} cold and ${r.plan.passes} measured pass(es) of ${r.plan.frames} path frames; the content clock starts the path at ${r.profile.clockStart} s in both arms and ${r.clock === "held" ? "stays there" : "moves 1/60 s a frame"}; the draws are those of path frames ${r.profile.drawFrames.join(", ")} of the first measured pass.`);
  lines.push("");

  lines.push("## The core's own CPU time in a frame, by share");
  lines.push("");
  if (!r.shares?.parts) lines.push("NOT MEASURED: no sampled frame of the core could be cut (see the problems at the end).");
  else {
    lines.push(`Means over ${plural(r.shares.frames, "sampled frame")} (${r.shares.excluded} more made a shader or pipeline and are left out). The whole, 100 %, is Graphics.frameStats.cpuMs: sync, plan and passes.`, "");
    lines.push("| Part | Share |", "|---|---:|");
    for (const group of ["sync", "plan", "passes"]) {
      const parts = r.shares.parts.filter((p) => p.group === group);
      if (parts.length > 1) lines.push(`| **${group === "plan" ? "The plan" : "The passes"}** | **${percent(parts.reduce((a, p) => a + p.share, 0))}** |`);
      for (const p of parts) lines.push(parts.length > 1 ? `| · ${p.part} | ${percent(p.share)} |` : `| **${p.part}** | **${percent(p.share)}** |`);
    }
    lines.push("");
    lines.push("The wrappers' cost is not spread evenly: they add to a pass's encoding by its draws, so a pass of many draws reads a little high.");
    if (r.shares.early > 0) lines.push(`Of the sync's and the plan's shares, ${percent(r.shares.early)} of the whole is encoders and submits made inside them (uploads, readbacks).`);
  }
  if (r.missing.length) {
    lines.push("", "Not reported by this build, so not in the table:");
    for (const m of r.missing) lines.push(`- ${m}`);
  }
  if (r.counters && Object.keys(r.counters).length) {
    lines.push("", `Counters, means a frame: ${Object.entries(r.counters).map(([k, v]) => `${k} ${Number.isInteger(v) ? v : v.toFixed(1)}`).join(", ")}.`);
  }
  lines.push("");

  lines.push("## The draws, the core against Babylon");
  lines.push("");
  lines.push("A draw is the same on both sides when its index count and its instance count are. An index count stands for a mesh; two meshes with the same count read as one.");
  if (!r.draws.length) lines.push("", "NOT MEASURED: no path frame's draws were recorded (see the problems at the end).");
  for (const f of r.draws) {
    lines.push("", `### Path frame ${f.at}`, "");
    if (!f.core || !f.babylon) {
      lines.push(`Only ${f.core ? "the core's" : "Babylon's"} draws were recorded here: nothing is compared.`);
      continue;
    }
    lines.push(`Every pass: the core ${plural(f.core.draws, "draw")} (${f.core.indirect} indirect) and ${dispatches(f.core.dispatches)}; Babylon ${plural(f.babylon.draws, "draw")} (${f.babylon.indirect} indirect) and ${dispatches(f.babylon.dispatches)}.`, "");
    lines.push("| Pass | Core draws (indirect) | Babylon draws (indirect) | Core − Babylon | The same on both |", "|---|---:|---:|---:|---:|");
    for (const g of f.groups) {
      lines.push(`| **${g.name}** | ${g.core.draws} (${g.core.indirect}) | ${g.babylon.draws} (${g.babylon.indirect}) | ${signed(g.core.draws - g.babylon.draws)} | ${g.matched} |`);
      for (const p of g.passes) lines.push(`| · ${p.arm === "core" ? "core" : "Babylon"} ${p.name}, ${plural(p.passes, "pass", "passes")} | ${p.arm === "core" ? `${p.draws} (${p.indirect})` : ""} | ${p.arm === "core" ? "" : `${p.draws} (${p.indirect})`} | | |`);
    }
    if (f.arguments.length) {
      const say = f.arguments.map((a) => {
        const rest = [a.gpu ? `${a.gpu} the GPU's` : "", a.unseen ? `${a.unseen} not seen written` : ""].filter(Boolean).join(", ");
        return `${a.arm === "core" ? "core" : "Babylon"} ${a.name} ${a.read} of ${a.indirect}${rest ? ` (${rest})` : ""}`;
      });
      lines.push("", `Indirect draws whose arguments were read: ${say.join("; ")}.`);
    }
    for (const g of f.groups) {
      if (!g.only.length) continue;
      const why = explained(g).map((e) => `${signed(e.difference)} ${READINGS[e.reading]}`).join("; ");
      lines.push("", `**${g.name}, ${signed(g.core.draws - g.babylon.draws)}:** ${why}.`, "");
      lines.push("| Mesh | Core draws (instances) | Babylon draws (instances) | Core − Babylon | Reading |", "|---|---|---|---:|---|");
      for (const e of g.only.slice(0, MOST_ROWS)) lines.push(`| ${meshOf(e)} | ${sideOf(e.core)} | ${sideOf(e.babylon)} | ${signed(e.coreDraws - e.babylonDraws)} | ${READINGS[e.reading]} |`);
      if (g.only.length > MOST_ROWS) lines.push("", `${g.only.length - MOST_ROWS} more meshes are in report.json.`);
    }
    if (f.alone.length) {
      const say = (arm) => f.alone.filter((a) => a.arm === arm && (a.draws || a.dispatches)).map((a) => `${a.name} ${[a.draws ? plural(a.draws, "draw") : "", a.dispatches ? dispatches(a.dispatches) : ""].filter(Boolean).join(" and ")}`);
      for (const [arm, words] of [["core", "The core's passes with no pass of Babylon's beside them"], ["babylon", "Babylon's passes with no pass of the core's beside them"]]) {
        const list = say(arm);
        if (list.length) lines.push("", `${words}: ${list.join("; ")}.`);
      }
    }
  }
  lines.push("");

  lines.push("## Launches");
  lines.push("");
  for (const l of r.launches) lines.push(`- ${l.index}, ${l.mode}: ${l.seconds ?? "?"} s; ${l.settled === null ? "no result" : `warm-up ${l.settled ? "settled" : "did NOT settle"} in ${l.warmupFrames} frames; ${l.frames.join(", ")} frames sampled, ${l.excluded.join(", ")} excluded`}.`);
  const route = r.launches.find((l) => l.route)?.route;
  if (route) lines.push(`- The camera path: ${route}.`);
  lines.push("");
  if (r.problems.length) {
    lines.push("## Problems", "");
    for (const p of r.problems) lines.push(`- ${p}`);
    lines.push("");
  }
  lines.push(r.problems.length ? `Problems: ${r.problems.length}, listed above. A figure they touch is not to be used.` : "Problems: none.");
  lines.push("");
  return lines.join("\n");
}
