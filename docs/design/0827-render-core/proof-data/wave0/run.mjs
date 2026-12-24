// Wave 0 baseline: Night City, four configurations, RUNS rounds, interleaved (one run of each per round).
// Run from the repository root: node <this file> [runs]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const RUNS = Number(process.argv[2] ?? 5);
const OUT = "test-results/render-core/wave0";
mkdirSync(OUT, { recursive: true });
const CONFIGS = [
  { name: "Low", tier: "Low", extra: [] },
  { name: "High", tier: "High", extra: [] },
  { name: "High-cascades", tier: "High", extra: ["--shadows", "cascades"] },
  { name: "Ultra", tier: "Ultra", extra: [] },
];
let exported = false;
const reports = Object.fromEntries(CONFIGS.map((c) => [c.name, []]));
for (let r = 0; r < RUNS; r++) {
  for (const c of CONFIGS) {
    const out = `${OUT}/nightcity-${c.name}-${r}.json`;
    const args = ["tools/nightcity-bench/run.mjs", "--open", "--browser", "msedge", "--sample", "nightcity", "--tier", c.tier,
      "--bench", "path", "--frames", "900", "--warmup", "120", "--size", "1920x1080", "--modes", "native", "--no-compare",
      "--out", out, ...c.extra, ...(exported ? ["--reuse"] : [])];
    const t = Date.now();
    const run = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    exported = true;
    if (run.status !== 0 || !existsSync(out)) { writeFileSync(`${out}.failed.txt`, (run.stdout ?? "") + "\n--- stderr ---\n" + (run.stderr ?? "")); console.log(`${c.name} run ${r}: FAILED (${run.status})`); continue; }
    const rep = JSON.parse(readFileSync(out, "utf8")); reports[c.name].push(rep);
    const m = Object.values(rep.modes)[0];
    console.log(`${c.name} run ${r}: frame p50 ${m.frameMs.p50.toFixed(2)} cpu p50 ${m.cpuMs.p50.toFixed(2)} gpu ${m.gpuMs ? m.gpuMs.p50.toFixed(2) : "n/a"} (${((Date.now() - t) / 1000).toFixed(0)} s)`);
  }
}
const med = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const rows = [];
for (const c of CONFIGS) {
  const ms = reports[c.name].map((rep) => Object.values(rep.modes)[0]); if (!ms.length) continue;
  const of = (pick) => { const v = med(ms.map(pick)); return v === null ? null : Number(v.toFixed(2)); };
  const spread = (pick) => { const v = ms.map(pick).filter(Number.isFinite); return v.length ? Number((Math.max(...v) - Math.min(...v)).toFixed(2)) : null; };
  rows.push({ config: c.name, runs: ms.length, frameP50: of((m) => m.frameMs.p50), frameP99: of((m) => m.frameMs.p99), cpuP50: of((m) => m.cpuMs.p50), cpuP50Spread: spread((m) => m.cpuMs.p50), cpuP99: of((m) => m.cpuMs.p99), gpuP50: of((m) => m.gpuMs?.p50), draws: of((m) => m.drawCalls.p50), keys: Object.keys(ms[0]) });
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify(rows, null, 2));
console.log(JSON.stringify(rows.map(({ keys, ...r }) => r), null, 1)); console.log("keys:", rows[0]?.keys?.join(","));
