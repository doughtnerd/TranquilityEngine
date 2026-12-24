// Turns results.json into Markdown tables (results.md). Usage: node report.mjs [results.json]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, "results.json");
const R = JSON.parse(readFileSync(file, "utf8"));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };
const f3 = (x) => (x === undefined || x === null ? "-" : x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(3));
const fmtE = (E) => (E >= 1e6 ? E / 1e6 + "M" : E / 1e3 + "k");
const L = [];
const m = R.meta;
L.push(`Profile **${m.profile}**, ${m.date}. ${m.machine.cpu}, ${m.machine.threads} threads, ${m.machine.ramGB} GB, Windows ${m.machine.os}, Edge ${m.browserVersion}. ${m.runsPerConfig} fresh-page run(s) per configuration. ${m.note}`);
L.push("");
const agg = (runs, stage) => ({ p50: med(runs.map((r) => r[stage].p50)), p99: med(runs.map((r) => r[stage].p99)), p999: med(runs.map((r) => r[stage].p999)), max: Math.max(...runs.map((r) => r[stage].max)) });
if (R.q1) {
  const res = R.q1[0]?.resolution;
  L.push(`### Q1. Column storage (ms per frame; p50, p99, p99.9 are medians over runs, max is the worst of all runs; timer step observed: ${res ? (res * 1000).toFixed(1) + " µs" : "?"}; frames/run: ${R.q1[0]?.frames}, E=1M: ${R.q1.find((r) => r.E >= 1e6)?.frames ?? "-"})`);
  L.push("");
  const names = { a: "a: views over wasm memory, Rust reads in place", b: "b: JS arrays, all columns copied in each frame", bd: "bd: JS arrays, only changed matrices copied", c: "c: all TypeScript" };
  const keys = [...new Set(R.q1.map((r) => `${r.E}|${r.frac}`))];
  for (const k of keys) {
    const [E, frac] = k.split("|").map(Number);
    L.push(`**E = ${fmtE(E)}, ${frac * 100} % of matrices change per frame**`);
    L.push("");
    L.push("| variant | stage | p50 | p99 | p99.9 | max |");
    L.push("|---|---|---|---|---|---|");
    for (const v of ["a", "b", "bd", "c"]) {
      const runs = R.q1.filter((r) => r.E === E && r.frac === frac && r.variant === v && !r.error);
      if (!runs.length) continue;
      for (const st of ["write", "handover", "consume", "total"]) { const a = agg(runs, st); L.push(`| ${st === "write" ? names[v] : ""} | ${st} | ${f3(a.p50)} | ${f3(a.p99)} | ${f3(a.p999)} | ${f3(a.max)} |`); }
    }
    L.push("");
  }
  L.push(`Visible set identical across variants (and worker runs) in every configuration and run: **${R.allChecksumsIdentical}** (${R.checks.length} groups).`);
  L.push("");
}
if (R.q2) {
  const r = R.q2[0];
  L.push("### Q2. Memory growth");
  L.push("");
  L.push("Failure (a view made before `memory.grow`): `" + JSON.stringify(r.failure) + "`");
  L.push("");
  L.push("Per-element access cost (ns; min over 5 timings, median over runs):");
  L.push("");
  L.push("| pattern | ns / access |");
  L.push("|---|---|");
  for (const k of Object.keys(r.access)) L.push(`| ${k} | ${f3(med(R.q2.map((x) => x.access[k])))} |`);
  L.push("");
  L.push("Pattern survives growth: `" + JSON.stringify(r.survives) + "`");
  L.push("");
  L.push("| grow a bare memory by | ms (median of runs) | data kept |");
  L.push("|---|---|---|");
  for (const k of Object.keys(r.growCost)) L.push(`| ${k} | ${f3(med(R.q2.map((x) => x.growCost[k].ms)))} | ${r.growCost[k].preserved} |`);
  L.push("");
  L.push("| create a memory of | ms |");
  L.push("|---|---|");
  for (const k of Object.keys(r.createCost)) L.push(`| ${k} | ${f3(med(R.q2.map((x) => x.createCost[k])))} |`);
  L.push("");
  L.push("Limits: `" + JSON.stringify(r.limits) + "`");
  L.push("");
}
if (R.q3) {
  L.push(`### Q3. Call cost (ns per call, includes the loop; min of two ${R.q3[0].n}-call timings, median over runs)`);
  L.push("");
  L.push("| call | ns |");
  L.push("|---|---|");
  for (const k of Object.keys(R.q3[0].ns)) L.push(`| ${k} | ${f3(med(R.q3.map((x) => x.ns[k])))} |`);
  L.push("");
}
if (R.q4) {
  L.push("### Q4. Worker over shared memory (consume stage in the Worker, ms per frame)");
  L.push("");
  const env = R.q4[0]?.env;
  L.push(`crossOriginIsolated: ${env?.crossOriginIsolated}, SharedArrayBuffer: ${env?.sab}, hardwareConcurrency: ${env?.hw}. Shared WebAssembly.Memory backed by a SharedArrayBuffer: ${R.q4[0]?.memoryIsSAB}. Rust module exports in the Worker: ${R.q4[0]?.workerExports?.join(", ")}.`);
  L.push("");
  L.push("| E | changed | consumer | page thread writing meanwhile | consume p50 | p99 | p99.9 | max | writer p50 (page thread) |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  const ks = [...new Set(R.q4.map((r) => `${r.E}|${r.frac}|${r.mode}|${r.writer}`))];
  for (const k of ks) {
    const [E, frac, mode, writer] = k.split("|");
    const runs = R.q4.filter((r) => `${r.E}|${r.frac}|${r.mode}|${r.writer}` === k);
    if (runs[0].error) { L.push(`| ${fmtE(+E)} | ${frac * 100} % | ${mode} | ${writer} | ${runs[0].error} |||||`); continue; }
    const a = agg(runs, "consume"), w = med(runs.map((r) => r.write.p50));
    L.push(`| ${fmtE(+E)} | ${frac * 100} % | ${mode === "rust" ? "Rust (wasm in Worker)" : "TypeScript (Worker)"} | ${writer} | ${f3(a.p50)} | ${f3(a.p99)} | ${f3(a.p999)} | ${f3(a.max)} | ${f3(w)} |`);
  }
  L.push("");
}
if (R.q5) {
  const r = R.q5[0];
  L.push("### Q5. `GPUQueue.writeBuffer` from views");
  L.push("");
  L.push("Adapter: `" + JSON.stringify(r.adapter ?? r.error) + "`" + (r.sharedMemoryError ? ` shared memory error: ${r.sharedMemoryError}` : ""));
  L.push("");
  if (r.results) {
    L.push("| source | size | call p50 (ms) | call p99 | call max | until GPU queue done p50 | GB/s (to done) |");
    L.push("|---|---|---|---|---|---|---|");
    for (const k of Object.keys(r.results)) {
      const rs = R.q5.map((x) => x.results?.[k]).filter(Boolean);
      if (rs[0].error) { L.push(`| ${k.replace(" | ", " | ")} | ${rs[0].error} |||||`); continue; }
      L.push(`| ${k} | ${f3(med(rs.map((x) => x.callMs.p50)))} | ${f3(med(rs.map((x) => x.callMs.p99)))} | ${f3(Math.max(...rs.map((x) => x.callMs.max)))} | ${f3(med(rs.map((x) => x.untilDoneMs.p50)))} | ${f3(med(rs.map((x) => x.GBps)))} |`);
    }
    L.push("");
  }
}
writeFileSync(file.replace(/\.json$/, ".md"), L.join("\n"));
console.log("wrote", file.replace(/\.json$/, ".md"));
