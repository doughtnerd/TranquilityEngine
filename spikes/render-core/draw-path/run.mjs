// One command: builds what is missing, runs the whole matrix in Edge (and the native exe), writes results.json.
//   node spikes/render-core/draw-path/run.mjs                    full matrix (5 runs, 400 frames; about 30 minutes)
//   node spikes/render-core/draw-path/run.mjs --profile smoke    about a minute
// options: --runs N --frames N --warmup N --ns 1000,5000 --impls js,wgpu,websys --modes 0,1,2,3 --only <substring of config id>
//          --no-build --no-native --no-browser --channel msedge --headed --port 3931 --out results.json --native-backends dx12,vulkan
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync, createReadStream } from "node:fs";
import { dirname, join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv[i + 1] === undefined || argv[i + 1].startsWith("--") ? true : argv[i + 1]; };
const smoke = flag("profile", "full") === "smoke";
const RUNS = Number(flag("runs", smoke ? 1 : 5)), FRAMES = Number(flag("frames", smoke ? 120 : 400)), WARMUP = Number(flag("warmup", smoke ? 30 : 60));
const NS = String(flag("ns", smoke ? "1000,5000" : "1000,5000,10000,50000")).split(",").map(Number);
const IMPLS = String(flag("impls", "js,wgpu,websys")).split(",");
const MODES = String(flag("modes", "0,1,2,3")).split(",").map(Number);
const ONLY = flag("only", ""); const PORT = Number(flag("port", 3931));
const OUT = join(HERE, String(flag("out", "results.json")));
const BACKENDS = String(flag("native-backends", smoke ? "dx12" : "dx12,vulkan")).split(",");
const MODE_NAME = ["per-draw", "instanced", "indirect", "bundle"];
const RUST = join(HERE, "rust"), WEB = join(HERE, "web"), TMP = join(HERE, ".tmp");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sh = (cmd, args, cwd, env = {}) => { const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed`); };

// --- build ------------------------------------------------------------------------------------------------------------
const sizes = {};
if (!flag("no-build", false)) {
  log("building wasm (wgpu-impl, websys-impl)");
  // one build each: their web-sys feature sets must not unify (wgpu carries its own WebGPU bindings)
  sh("cargo", ["build", "--release", "-p", "wgpu-impl"], RUST);
  sh("cargo", ["build", "--release", "-p", "websys-impl"], RUST);
  for (const [name, crate] of [["wgpu", "wgpu_impl"], ["websys", "websys_impl"]]) {
    const wasm = join(RUST, "target/wasm32-unknown-unknown/release", `${crate}.wasm`);
    const out = join(WEB, "pkg", name);
    if (!existsSync(join(out, `${crate}_bg.wasm`)) || statSync(wasm).mtimeMs > statSync(join(out, `${crate}_bg.wasm`)).mtimeMs)
      sh("wasm-bindgen", ["--target", "web", "--out-dir", out, wasm], HERE);
  }
}
for (const [name, crate] of [["wgpu", "wgpu_impl"], ["websys", "websys_impl"]]) { try { sizes[name] = statSync(join(WEB, "pkg", name, `${crate}_bg.wasm`)).size; } catch {} }
const nativeExe = join(RUST, "target/x86_64-pc-windows-msvc/release/wgpu-native.exe");
if (!flag("no-build", false) && !flag("no-native", false)) {
  log("building native wgpu-native (x86_64-pc-windows-msvc)");
  sh("cargo", ["build", "--release", "--target", "x86_64-pc-windows-msvc", "-p", "wgpu-native"], RUST);
}

// --- server (COOP/COEP for fine timers) -------------------------------------------------------------------------------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const nativeDir = join(TMP, "native", "dx12");
mkdirSync(nativeDir, { recursive: true });
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x"); let p;
  if (u.pathname.startsWith("/native/")) p = join(nativeDir, u.pathname.slice(8)); else p = join(WEB, u.pathname === "/" ? "index.html" : u.pathname.slice(1));
  if ((!p.startsWith(WEB) && !p.startsWith(TMP)) || !existsSync(p) || !statSync(p).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": MIME[extname(p)] ?? "application/octet-stream", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin", "cache-control": "no-store" });
  createReadStream(p).pipe(res);
}).listen(PORT);

const stats = (xs) => { const s = xs.slice().sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.round((s.length - 1) * p))]; return { frames: s.length, p50: q(.5), p99: q(.99), p999: q(.999), max: s[s.length - 1] }; };
const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const results = { meta: { date: new Date().toISOString(), host: os.hostname(), cpu: os.cpus()[0]?.model, profile: smoke ? "smoke" : "full", runs: RUNS, frames: FRAMES, warmup: WARMUP, ns: NS, wasmBytes: sizes }, browser: [], native: [], verify: null };
const save = () => writeFileSync(OUT, JSON.stringify(results, null, 1));

if (!flag("no-browser", false)) {
  const require = createRequire(join(ROOT, "package.json"));
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ channel: String(flag("channel", "msedge")), headless: !flag("headed", false),
    args: ["--disable-gpu-vsync", "--disable-frame-rate-limit", "--enable-unsafe-webgpu", "--ignore-gpu-blocklist"] });
  results.meta.browserVersion = browser.version();
  const run = async (query) => {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 740 } });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => log("pageerror", String(e).slice(0, 300)));
    await page.goto(`http://localhost:${PORT}/index.html?${query}`);
    await page.waitForFunction(() => window.__done === true, null, { timeout: 600000, polling: 200 });
    const out = await page.evaluate(() => ({ r: window.__result, e: window.__error }));
    await ctx.close();
    if (out.e) throw new Error(out.e);
    return out.r;
  };
  results.meta.probe = await run("probe=1");
  log("adapter", JSON.stringify(results.meta.probe.adapter), "isolated", results.meta.probe.crossOriginIsolated, "timer res (ms)", results.meta.probe.timerResolutionMs);
  results.meta.multiDrawIndirectFeatures = results.meta.probe.features.filter((f) => /multi-draw|indirect/.test(f));
  const configs = [];
  for (const mode of MODES) for (const n of mode === 1 ? [0] : NS) configs.push({ mode, n });
  for (const { mode, n } of configs) {
    const id = `${MODE_NAME[mode]}-${n}`; if (ONLY && !id.includes(ONLY)) continue;
    const per = Object.fromEntries(IMPLS.map((i) => [i, []]));
    for (let r = 0; r < RUNS; r++) for (const impl of IMPLS) {
      try { per[impl].push(await run(`impl=${impl}&mode=${mode}&n=${n || 1000}&frames=${FRAMES}&warmup=${WARMUP}&r=${r}`)); } catch (e) { log("FAILED", id, impl, String(e).slice(0, 400)); }
    }
    for (const impl of IMPLS) {
      const rs = per[impl]; if (!rs.length) continue;
      results.browser.push({ id, impl, mode: MODE_NAME[mode], n, runs: rs.length, ...stats(rs.flatMap((x) => x.times)),
        runP50: rs.map((x) => x.p50), medianRunP99: median(rs.map((x) => x.p99)), frameIntervalP50: median(rs.map((x) => x.frameIntervalP50)),
        prepareMs: median(rs.map((x) => x.prepareMs)), uploadMs: median(rs.map((x) => x.uploadMs)), instanceBytes: rs[0].instanceBytes, hashes: [...new Set(rs.map((x) => x.hash))], litPixels: rs[0].litPixels, adapterInfo: rs[0].adapterInfo });
      log(id.padEnd(18), impl.padEnd(7), "p50", results.browser.at(-1).p50.toFixed(3), "p99", results.browser.at(-1).p99.toFixed(3), "max", results.browser.at(-1).max.toFixed(2));
    }
    save();
  }

  // --- native: the same draw-core on a native GPU, offscreen ---------------------------------------------------------------
  if (!flag("no-native", false) && existsSync(nativeExe)) {
    for (const backend of BACKENDS) {
      const dir = join(TMP, "native", backend); mkdirSync(dir, { recursive: true });
      for (const n of NS) {
        const scene = join(TMP, `scene-${n}.bin`);
        execFileSync(process.execPath, [join(WEB, "export-scene.mjs"), String(n), scene]);
        const modes = (n === NS[0] ? MODES : MODES.filter((m) => m !== 1)).join(",");
        const rs = [];
        for (let r = 0; r < RUNS; r++) {
          const p = spawnSync(nativeExe, [scene, dir, "--frames", String(FRAMES), "--warmup", String(WARMUP), "--modes", modes, "--backend", backend], { encoding: "utf8", maxBuffer: 1 << 28 });
          if (p.status !== 0) { log("native FAILED", backend, n, (p.stderr || "").slice(0, 400)); break; }
          rs.push(JSON.parse(p.stdout.trim().split("\n").pop()));
        }
        if (!rs.length) continue;
        for (const row of rs[0].rows) {
          const mine = rs.map((x) => x.rows.find((y) => y.mode === row.mode));
          results.native.push({ id: `${MODE_NAME[row.mode]}-${row.mode === 1 ? 0 : n}`, impl: `native-${backend}`, mode: MODE_NAME[row.mode], n: row.mode === 1 ? 0 : n, adapter: rs[0].adapter, backend: rs[0].backend, runs: rs.length,
            ...stats(mine.flatMap((x) => x.times)), runP50: mine.map((x) => x.p50), prepareMs: median(mine.map((x) => x.prepare_ms)), hashes: [...new Set(mine.map((x) => x.hash))] });
          const nr = results.native.at(-1); log(nr.id.padEnd(18), nr.impl.padEnd(14), "p50", nr.p50.toFixed(3), "p99", nr.p99.toFixed(3), "max", nr.max.toFixed(2));
        }
        save();
      }
    }
  } else if (!flag("no-native", false)) log("native exe missing; skipped");

  // --- correctness: the three browser images against each other and the native one ---------------------------------------
  log("pixel comparison");
  try { const v = await run(`verify=1&ns=${NS.join(",")}&impls=${IMPLS.join(",")}`); results.verify = v.rows; } catch (e) { log("verify FAILED", String(e).slice(0, 500)); results.verify = { error: String(e) }; }
  save();
  await browser.close();
}
server.close();
save();
log("wrote", OUT);
