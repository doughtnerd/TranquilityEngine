#!/usr/bin/env node
// Dependency metrics for src/ (see .claude/skills/architecture/SKILL.md). Run from the repository root:
//   node tools/depmap/deps.mjs metrics                 instability, SDP violations, cycles, core edges, fan-out, big files
//   node tools/depmap/deps.mjs edges <from> <to> [n]   file edges between two src-relative prefixes, by target
//   node tools/depmap/deps.mjs graph <out.json>        the raw graph, for the dependency map viewer
// Instability I = out / (in + out), counting distinct sibling folders a folder imports from / is imported by.
import { writeFileSync } from "node:fs";
import { buildGraph, inContract } from "./graph.mjs";

const [cmd, ...args] = process.argv.slice(2);
const G = buildGraph(".");
const F = G.files;

function level(prefix, depth) {
  const box = (rel) => rel.split("/").slice(0, depth).join("/");
  const out = new Map(), inn = new Map(), w = new Map(), wc = new Map();
  for (const [a, b] of G.edges) {
    if (!F[a].startsWith(prefix) || !F[b].startsWith(prefix)) continue;
    const A = box(F[a]), B = box(F[b]);
    if (A === B) continue;
    (out.get(A) ?? out.set(A, new Set()).get(A)).add(B);
    (inn.get(B) ?? inn.set(B, new Set()).get(B)).add(A);
    w.set(A + ">" + B, (w.get(A + ">" + B) || 0) + 1);
    if (!inContract(F[b])) wc.set(A + ">" + B, (wc.get(A + ">" + B) || 0) + 1);
  }
  return { out, inn, w, wc };
}

function report(prefix, depth, title) {
  const { out, inn, w, wc } = level(prefix, depth);
  const names = [...new Set([...out.keys(), ...inn.keys()])].filter((n) => !/\.[a-z]+$/.test(n));
  const I = (n) => { const o = out.get(n)?.size || 0, i = inn.get(n)?.size || 0; return o + i ? o / (o + i) : 0; };
  console.log(`\n## ${title}`);
  for (const n of names.sort((a, b) => I(a) - I(b)))
    console.log(`${n.padEnd(34)} out ${String(out.get(n)?.size || 0).padStart(3)} in ${String(inn.get(n)?.size || 0).padStart(3)} I=${I(n).toFixed(2)}`);
  const v = [];
  for (const [k, c] of wc) { const [a, b] = k.split(">"); if (names.includes(a) && names.includes(b) && I(b) > I(a) + 0.15) v.push([a, b, c]); }
  v.sort((x, y) => y[2] - x[2]);
  console.log("-- SDP violations (stable -> less stable, edges into declared contracts not counted)");
  v.slice(0, 15).forEach(([a, b, c]) => console.log(`  ${a} (${I(a).toFixed(2)}) -> ${b} (${I(b).toFixed(2)}) ×${c}`));
  const mutual = [];
  for (const [k, c] of w) { const [a, b] = k.split(">"); if (a < b && w.has(b + ">" + a)) mutual.push(`${a} <-> ${b} (${c}/${w.get(b + ">" + a)})`); }
  console.log(`-- mutual dependencies: ${mutual.length}`);
  mutual.slice(0, 30).forEach((m) => console.log("  " + m));
}

if (cmd === "metrics") {
  report("", 1, "top level");
  report("engine/", 2, "engine domains");
  report("plugins/", 2, "plugins");
  report("editor/", 2, "editor folders");
  console.log("\n## engine/core imports outside core");
  for (const [a, b] of G.edges) if (F[a].startsWith("engine/core/") && !F[b].startsWith("engine/core/")) console.log(`  ${F[a]} -> ${F[b]}`);
  const fo = new Map();
  for (const [a] of G.edges) fo.set(a, (fo.get(a) || 0) + 1);
  console.log("\n## top fan-out files");
  [...fo].sort((x, y) => y[1] - x[1]).slice(0, 25).forEach(([a, c]) => console.log(`  ${c}  ${F[a]} (${G.lines[a]} lines)`));
  console.log("\n## biggest files");
  G.lines.map((l, i) => [l, F[i]]).sort((a, b) => b[0] - a[0]).slice(0, 20).forEach(([l, f]) => console.log(`  ${l}  ${f}`));
} else if (cmd === "edges" && args.length >= 2) {
  const [from, to, lim] = args;
  const m = new Map();
  for (const [a, b] of G.edges) if (F[a].startsWith(from) && F[b].startsWith(to)) m.set(F[b], [...(m.get(F[b]) || []), F[a]]);
  const total = [...m.values()].reduce((s, x) => s + x.length, 0);
  console.log(`${total} file edges ${from} -> ${to}`);
  for (const [t, s] of [...m].sort((x, y) => y[1].length - x[1].length).slice(0, +lim || 40))
    console.log(`${t}  <=  ${s.length}: ${s.slice(0, 4).join(", ")}${s.length > 4 ? " …" : ""}`);
} else if (cmd === "graph" && args[0]) {
  writeFileSync(args[0], JSON.stringify(G));
  console.log(F.length, "files", G.edges.length, "edges", JSON.stringify(G.excluded));
} else {
  console.error("usage: deps.mjs metrics | edges <from> <to> [limit] | graph <out.json>");
  process.exit(1);
}
