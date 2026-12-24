#!/usr/bin/env node
// One command: builds what is missing, serves with COOP/COEP on :3933, drives Edge with Playwright, writes results.json
// and results.md. Usage: node spikes/render-core/shared-memory/run.mjs [--profile full|smoke] [--only q1,q3] [--port 3933]
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf("--" + name); return i >= 0 ? argv[i + 1] : def; };
const profileName = opt("profile", "full");
const only = new Set((opt("only", "q1,q2,q3,q4,q5")).split(","));
const port = Number(opt("port", "3933"));

const PROFILES = {
  full: { runs: 5, sizes: [10_000, 100_000, 1_000_000], fracs: [0.01, 0.1, 1], warmup: 60, frames: (E) => (E >= 1_000_000 ? 300 : 500), callsN: 20_000_000, gpuIters: 40, threadSizes: [100_000, 1_000_000], threadFracs: [0.1, 1] },
  smoke: { runs: 1, sizes: [10_000, 100_000], fracs: [0.1, 1], warmup: 20, frames: () => 60, callsN: 2_000_000, gpuIters: 10, threadSizes: [10_000, 100_000], threadFracs: [0.1] },
};
const P = PROFILES[profileName];
if (!P) throw new Error("unknown profile " + profileName);

// ---------- build ----------
const build = join(here, "build");
mkdirSync(build, { recursive: true });
const newest = (dir) => { let t = 0; for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.name === "target" || e.name === "target-shared") continue; const p = join(dir, e.name); t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs); } return t; };
const srcTime = newest(join(here, "rust"));
function cargo(crate, targetDir, rustflags, outName, dest) {
  const wasm = join(here, targetDir, "wasm32-unknown-unknown", "release", outName);
  const out = join(build, dest);
  if (existsSync(out) && statSync(out).mtimeMs > srcTime) return;
  console.log(`[build] ${crate}`);
  const r = spawnSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown", "--manifest-path", join(here, "rust", crate, "Cargo.toml")], { stdio: "inherit", env: { ...process.env, RUSTFLAGS: rustflags, CARGO_TARGET_DIR: join(here, targetDir) }, shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`cargo build of ${crate} failed (needs rustup target add wasm32-unknown-unknown)`);
  copyFileSync(wasm, out);
}
cargo("core", "target", "-C link-arg=--import-undefined", "spike_core.wasm", "core.wasm");
cargo("shared", "target-shared", "-C target-feature=+atomics,+bulk-memory,+mutable-globals -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--max-memory=4294967296 -C link-arg=--export=__heap_base", "spike_shared.wasm", "shared.wasm");

// ---------- server ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = resolve(here, "." + decodeURIComponent(url.pathname));
  const ok = file.startsWith(here) && (file.includes(join(here, "web")) || file.includes(join(here, "build"))) && existsSync(file) && statSync(file).isFile();
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cache-Control", "no-store");
  if (!ok) { res.statusCode = 404; res.end("not found"); return; }
  res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(port, "127.0.0.1", r));

// ---------- playwright (from the repo's node_modules) ----------
let dir = here, pwPath = null;
while (dir !== dirname(dir)) { if (existsSync(join(dir, "node_modules", "playwright"))) { pwPath = join(dir, "node_modules", "playwright"); break; } dir = dirname(dir); }
if (!pwPath) throw new Error("playwright not found in any parent node_modules");
const { chromium } = createRequire(import.meta.url)(pwPath);

const common = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
const browser = await chromium.launch({ channel: "msedge", headless: true, args: common });
const gpuBrowser = only.has("q5") ? await chromium.launch({ channel: "msedge", headless: true, args: [...common, "--enable-gpu", "--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu", "--enable-features=Vulkan"] }) : null;

async function page(b, test, args, timeout = 600_000) {
  const ctx = await b.newContext();
  const pg = await ctx.newPage();
  const errs = [];
  pg.on("pageerror", (e) => errs.push(String(e)));
  try {
    await pg.goto(`http://127.0.0.1:${port}/web/page.html?test=${test}&args=${encodeURIComponent(JSON.stringify(args))}`);
    await pg.waitForFunction(() => window.__done === true, null, { timeout, polling: 200 });
    const r = await pg.evaluate(() => window.__result);
    if (errs.length) r.pageErrors = errs;
    return r;
  } finally { await ctx.close(); }
}

const results = { meta: { profile: profileName, date: new Date().toISOString(), machine: { cpu: os.cpus()[0].model, threads: os.cpus().length, ramGB: Math.round(os.totalmem() / 2 ** 30), os: os.release() }, browserVersion: browser.version(), port, runsPerConfig: P.runs, note: "Other work may have been running on the machine: provisional unless re-run alone." } };
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const fmt = (E) => (E >= 1e6 ? E / 1e6 + "M" : E / 1e3 + "k");

if (only.has("q1")) {
  results.q1 = [];
  for (const E of P.sizes) for (const frac of P.fracs) for (const variant of ["a", "b", "bd", "c"]) for (let run = 0; run < P.runs; run++) {
    const r = await page(browser, "bench", { variant, E, frac, frames: P.frames(E), warmup: P.warmup });
    r.run = run; results.q1.push(r);
    log(`q1 ${variant} E=${fmt(E)} f=${frac} run ${run}: consume p50 ${r.consume?.p50?.toFixed(3)} ms, total p50 ${r.total?.p50?.toFixed(3)}${r.error ? " ERROR " + r.error : ""}`);
  }
}
if (only.has("q2")) { results.q2 = []; for (let run = 0; run < P.runs; run++) { results.q2.push(await page(browser, "grow", {})); log("q2 run", run); } }
if (only.has("q3")) { results.q3 = []; for (let run = 0; run < P.runs; run++) { results.q3.push(await page(browser, "calls", { n: P.callsN })); log("q3 run", run); } }
if (only.has("q4")) {
  results.q4 = [];
  for (const E of P.threadSizes) for (const frac of P.threadFracs) for (const [mode, writer] of [["rust", true], ["ts", true], ["rust", false]]) for (let run = 0; run < P.runs; run++) {
    const r = await page(browser, "threads", { E, frac, mode, writer, frames: P.frames(E), warmup: P.warmup });
    r.run = run; results.q4.push(r);
    log(`q4 ${mode} writer=${writer} E=${fmt(E)} f=${frac} run ${run}: ${r.error ?? "consume p50 " + r.consume.p50.toFixed(3)}`);
  }
}
if (only.has("q5")) {
  results.q5 = [];
  for (let run = 0; run < P.runs; run++) { const r = await page(gpuBrowser, "gpu", { iters: P.gpuIters }); r.run = run; results.q5.push(r); log("q5 run", run, r.error ?? r.adapter?.description ?? ""); }
}

// ---------- checks: every variant must agree on the visible set ----------
results.checks = [];
if (results.q1) {
  const key = (r) => `${r.E}|${r.frac}|${r.run}`;
  const groups = new Map();
  for (const r of results.q1) { if (!groups.has(key(r))) groups.set(key(r), []); groups.get(key(r)).push(r); }
  for (const [k, rs] of groups) {
    const sums = new Set(rs.map((r) => r.checksum + ":" + r.visible));
    const thr = (results.q4 ?? []).filter((t) => t.checksum !== undefined && `${t.E}|${t.frac}|${t.run}` === k);
    for (const t of thr) sums.add(t.checksum + ":" + t.visible);
    results.checks.push({ config: k, variants: rs.map((r) => r.variant).concat(thr.map((t) => "worker-" + t.mode + (t.writer ? "+writer" : ""))), identical: sums.size === 1, distinct: [...sums] });
  }
}
results.allChecksumsIdentical = results.checks.every((c) => c.identical);

await browser.close(); await gpuBrowser?.close(); server.close();
const out = join(here, profileName === "full" ? "results.json" : "results.smoke.json");
writeFileSync(out, JSON.stringify(results, null, 1));
console.log("wrote", out, "checksums identical:", results.allChecksumsIdentical);
spawnSync(process.execPath, [join(here, "report.mjs"), out], { stdio: "inherit" });
process.exit(0);
