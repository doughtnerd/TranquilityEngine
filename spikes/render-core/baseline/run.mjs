#!/usr/bin/env node
// The Babylon baseline on the reference machine: every quality tier of a sample, drawn by today's renderer, through the
// project's own bench (tools/nightcity-bench/run.mjs --open: the exported player in Edge on this machine's GPU).
//
//   node spikes/render-core/baseline/run.mjs                      # tech demo and night city, every tier, 5 runs each
//   options: --samples techdemo,nightcity --tiers Low,High --runs N --frames N --warmup N --size WxH --modes native
//            --label NAME (a second configuration, kept apart in results.json) --profile (one CPU-profiled run per tier
//            instead of the timed runs; needs a player built with MYCO_PLAYER_PROFILE=1, which the bench rebuilds)
//
// Run it on an idle machine. Each run is a fresh browser. Raw reports go to raw/, the summary to results.json, and a
// markdown table is printed. A tier's row is the median over the runs of each run's p50 / p95 / p99.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const RAW = join(HERE, "raw");
const RESULTS = join(HERE, "results.json");

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const next = argv[i + 1];
  return next === undefined || next.startsWith("--") ? true : next;
};
const SAMPLES = String(flag("samples", "techdemo,nightcity")).split(",");
const ONLY_TIERS = flag("tiers", "") ? String(flag("tiers", "")).split(",") : null;
const RUNS = Number(flag("runs", 5));
const FRAMES = Number(flag("frames", 900));
const WARMUP = Number(flag("warmup", 120));
const SIZE = String(flag("size", "1920x1080"));
const MODES = String(flag("modes", "native"));
const LABEL = String(flag("label", `${SIZE}-${MODES}`));
const PROFILE = flag("profile", false) === true;

const median = (values) => {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));

function tiersOf(sample) {
  const project = JSON.parse(readFileSync(join(ROOT, "samples", sample, "project.json"), "utf8"));
  const names = (project.graphics?.tiers ?? []).map((tier) => tier.name);
  return ONLY_TIERS ? names.filter((name) => ONLY_TIERS.includes(name)) : names;
}

function bench(sample, tier, out, extra, env = {}) {
  const args = [
    join(ROOT, "tools/nightcity-bench/run.mjs"), "--open", "--browser", "msedge", "--sample", sample, "--tier", tier,
    "--bench", "path", "--frames", String(FRAMES), "--warmup", String(WARMUP), "--size", SIZE, "--modes", MODES,
    // --dynamic has no effect in the bench page (benchFlags.ts): each tier runs with its own dynamic resolution setting.
    "--dynamic", "0", "--no-compare", "--out", out, ...extra,
  ];
  const started = Date.now();
  const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 });
  return { status: run.status, seconds: (Date.now() - started) / 1000, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
}

mkdirSync(RAW, { recursive: true });
const results = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : { rows: [] };

if (PROFILE) {
  for (const sample of SAMPLES) {
    let exported = false;
    for (const tier of tiersOf(sample)) {
      const stem = join(RAW, `${sample}-${tier}-${LABEL}`);
      const run = bench(sample, tier, `${stem}.profiled.json`, ["--cpu-profile", `${stem}.cpuprofile`, ...(exported ? ["--reuse"] : [])], { MYCO_PLAYER_PROFILE: "1" });
      exported = true;
      writeFileSync(`${stem}.profile.txt`, run.stdout + "\n--- stderr ---\n" + run.stderr);
      console.log(`${sample} ${tier}: profile ${run.status === 0 ? "written" : `FAILED (${run.status})`} in ${run.seconds.toFixed(0)} s -> ${stem}.profile.txt`);
    }
  }
  process.exit(0);
}

for (const sample of SAMPLES) {
  let exported = false;
  for (const tier of tiersOf(sample)) {
    const reports = [];
    for (let r = 0; r < RUNS; r++) {
      const out = join(RAW, `${sample}-${tier}-${LABEL}-${r}.json`);
      const run = bench(sample, tier, out, exported ? ["--reuse"] : []);
      exported = true;
      if (run.status !== 0 || !existsSync(out)) {
        writeFileSync(`${out}.failed.txt`, run.stdout + "\n--- stderr ---\n" + run.stderr);
        console.log(`${sample} ${tier} run ${r}: FAILED (${run.status}) -> ${out}.failed.txt`);
        continue;
      }
      const report = JSON.parse(readFileSync(out, "utf8"));
      reports.push(report);
      const mode = Object.values(report.modes)[0];
      console.log(`${sample} ${tier} run ${r}: frame p50 ${mode.frameMs.p50.toFixed(2)} ms, cpu ${mode.cpuMs.p50.toFixed(2)}, gpu ${mode.gpuMs ? mode.gpuMs.p50.toFixed(2) : "n/a"} (${run.seconds.toFixed(0)} s)`);
    }
    if (!reports.length) continue;
    for (const modeName of Object.keys(reports[0].modes)) {
      const modes = reports.map((report) => report.modes[modeName]).filter(Boolean);
      const of = (pick) => round(median(modes.map(pick)));
      const row = {
        label: LABEL, sample, tier, mode: modeName, runs: modes.length, frames: FRAMES,
        adapter: reports[0].adapter, backend: reports[0].backend, path: reports[0].path,
        output: modes[0].output, internal: modes[0].internal, scale: modes[0].scale,
        frameMs: { p50: of((m) => m.frameMs.p50), p95: of((m) => m.frameMs.p95), p99: of((m) => m.frameMs.p99), worstP99: round(Math.max(...modes.map((m) => m.frameMs.p99))) },
        cpuMs: { p50: of((m) => m.cpuMs.p50), p95: of((m) => m.cpuMs.p95), p99: of((m) => m.cpuMs.p99) },
        gpuMs: modes[0].gpuMs ? { p50: of((m) => m.gpuMs?.p50), p95: of((m) => m.gpuMs?.p95), p99: of((m) => m.gpuMs?.p99) } : null,
        drawCalls: of((m) => m.drawCalls.p50), triangles: of((m) => m.triangles.p50),
      };
      row.fps = row.frameMs.p50 ? round(1000 / row.frameMs.p50, 1) : null;
      results.rows = results.rows.filter((old) => !(old.label === LABEL && old.sample === sample && old.tier === tier && old.mode === modeName));
      results.rows.push(row);
      writeFileSync(RESULTS, JSON.stringify(results, null, 2) + "\n");
    }
  }
}

console.log("\n| Sample | Tier | Mode | Internal | Output | fps | Frame p50 / p95 / p99 (worst) ms | CPU p50 / p95 | GPU p50 / p95 | Draws | Runs |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const row of results.rows.filter((r) => r.label === LABEL)) {
  const gpu = row.gpuMs ? `${row.gpuMs.p50} / ${row.gpuMs.p95}` : "n/a";
  console.log(`| ${row.sample} | ${row.tier} | ${row.mode} | ${row.internal.join("×")} | ${row.output.join("×")} | ${row.fps} | ${row.frameMs.p50} / ${row.frameMs.p95} / ${row.frameMs.p99} (${row.frameMs.worstP99}) | ${row.cpuMs.p50} / ${row.cpuMs.p95} | ${gpu} | ${row.drawCalls} | ${row.runs} |`);
}
