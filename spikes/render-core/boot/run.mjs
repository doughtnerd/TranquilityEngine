// One command: builds what is missing, runs every measurement in Edge, writes results.json (and results.md).
//   node spikes/render-core/boot/run.mjs [--profile full|smoke] [--skip-build] [--skip-native] [--only boot,pipelines,share,ts,wgsl,native]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { build, BOOT, OUT } from './build.mjs';
import { startServer } from './server.mjs';
import { genWgsl } from './web/shaders.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const profile = opt('--profile', 'full');
const only = (opt('--only', '') || '').split(',').filter(Boolean);
const want = (n) => !only.length || only.includes(n);
const PORT = 3932;
const wgpuClone = opt('--wgpu-clone', process.env.MYCO_WGPU_ASYNC_CLONE || '') || null; // clone of gfx-rs/wgpu with PR #10438 on v31.0.1
const RESULT = profile === 'full' ? 'results' : `results.${profile}`; // smoke never overwrites the full results
const modesArg = opt('--modes', '');
const P0 = profile === 'smoke'
  ? { runs: 1, bootLoads: 2, ns: [10], modes: ['js-sync', 'js-async', 'js-modules', 'js-async-paced', 'wgpu-sync', 'wgpu-sync-paced', 'raw-async', 'hybrid'], repeatModes: ['js-async', 'wgpu-sync'], wgslCount: 4 }
  : { runs: 5, bootLoads: 3, ns: [50, 200], modes: ['js-sync', 'js-async', 'js-modules', 'js-async-paced', 'wgpu-sync', 'wgpu-sync-paced', 'raw-sync', 'raw-async', 'hybrid'], repeatModes: ['js-async', 'wgpu-sync'], wgslCount: 20 };
const ASYNC_MODES = ['wgpu-async', 'wgpu-async-2', 'js-async-2'];
const P1 = wgpuClone ? { ...P0, modes: [...P0.modes, ...ASYNC_MODES] } : { ...P0, modes: [...P0.modes, 'js-async-2'] };
const P = modesArg ? { ...P0, modes: modesArg.split(','), repeatModes: [] } : P1;

const repoRoot = path.resolve(BOOT, '..', '..', '..');
const { chromium } = createRequire(path.join(repoRoot, 'package.json'))('playwright');

const stat = (xs) => {
  const s = xs.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const r = (x) => Math.round(x * 100) / 100;
  return { n: s.length, min: r(s[0]), p50: r(at(0.5)), max: r(s[s.length - 1]), ...(s.length >= 100 ? { p99: r(at(0.99)) } : {}) };
};

const ARGS = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-size=900,700', '--window-position=0,0'];
const launch = (extra = []) => chromium.launch({ channel: 'msedge', headless: false, args: [...ARGS, ...extra] }); // a fresh launch is a fresh profile

async function loadPage(browser, url, timeout = 600000) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 500 } });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => logs.push('pageerror: ' + String(e).slice(0, 300)));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__result, null, { timeout });
  const r = await page.evaluate(() => window.__result);
  await ctx.close();
  if (r.error) throw new Error(`${url}: ${r.error}\n${logs.join('\n')}`);
  return r;
}
const base = `http://127.0.0.1:${PORT}`;

function checkGpu(info) {
  const s = JSON.stringify(info || {}).toLowerCase();
  if (!info || /swiftshader|llvmpipe|software|microsoft basic/.test(s)) throw new Error('not a real GPU: ' + s);
}

const prev = only.length && fs.existsSync(path.join(BOOT, RESULT + '.json')) ? JSON.parse(fs.readFileSync(path.join(BOOT, RESULT + '.json'), 'utf8')) : {};
const results = {
  ...prev,
  generatedAt: new Date().toISOString(),
  profile,
  machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), loadavg: os.loadavg(), platform: os.platform() + ' ' + os.release() },
  note: 'Timings taken while other work may have been running on the machine: provisional unless re-run idle.',
};

(async () => {
  if (!args.includes('--skip-build')) results.sizes = build({ matrix: profile !== 'smoke', wgpuClone });
  else results.sizes = fs.existsSync(path.join(OUT, 'sizes.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'sizes.json'), 'utf8')) : null;
  if (wgpuClone && results.sizes?.asyncPatchSize) {
    // The pages' builds: extras (blocking pipelines, sharing, timestamps), without and with the async API in use.
    const zlib = await import('node:zlib');
    const sz = (f) => { const b = fs.readFileSync(f); return { raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length, brotli: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length }; };
    const p = (d) => path.join(OUT, 'web', 'pkg', d, 'rc_wgpu_min_bg.wasm');
    results.sizes.asyncPatchSize.pagesBuildWithExtras = { unpatched: sz(p('wgpu-x')), patchedAndUsingAsync: sz(p('wgpu-async')), note: 'both wasm-opt -O3' };
  }
  const server = await startServer(PORT);
  let b0;
  try {
    b0 = await launch();
    results.edge = b0.version();
    await b0.close();

    // ---- Q2 boot -------------------------------------------------------------------
    if (want('boot')) {
      console.log('[boot]');
      const impls = ['js', 'raw', 'wgpu'];
      const raw = {};
      for (let run = 0; run < P.runs; run++) {
        for (const impl of impls) {
          const browser = await launch(); // fresh profile: load 1 is cold, later loads are warm (HTTP + V8 code cache)
          for (let load = 1; load <= P.bootLoads; load++) {
            const r = await loadPage(browser, `${base}/boot.html?impl=${impl}`);
            if (run === 0 && load === 1) { checkGpu(r.marks.adapterInfo); (results.gpu ??= r.marks.adapterInfo); results.adapterFeatures = r.marks.adapterFeatures; }
            ((raw[impl] ??= {})[load] ??= []).push(r.marks);
          }
          await browser.close();
        }
      }
      results.boot = {};
      for (const impl of impls) {
        results.boot[impl] = {};
        for (const load of Object.keys(raw[impl])) {
          const m = raw[impl][load];
          const col = (k) => stat(m.map((x) => x[k]));
          results.boot[impl][`load${load}`] = {
            glueLoaded: col('glueLoaded'), wasmReady: col('wasmReady'), adapterReady: col('adapterReady'), deviceReady: col('deviceReady'),
            rendererReady: col('rendererReady'), frameSubmitted: col('frameSubmitted'), firstSubmitDone: col('firstSubmitDone'), firstFramePresented: col('firstFramePresented'),
            wasmInstantiateMs: stat(m.map((x) => (x.wasmReady != null ? x.wasmReady - x.glueLoaded : null))),
            gpuInitMs: stat(m.map((x) => x.deviceReady - (x.wasmReady ?? x.scriptStart))),
          };
        }
      }
    }

    // ---- Q3 pipelines --------------------------------------------------------------
    if (want('pipelines')) {
      console.log('[pipelines]');
      const raw = {};
      // Seeds are salted per invocation: the GPU driver keeps its own shader disk cache outside the browser profile, so re-used seeds would hit it.
      const SALT = Math.floor(Date.now() / 1000) % 100000;
      let seedCounter = SALT * 10000;
      for (let run = 0; run < P.runs; run++) {
        const browser = await launch();
        for (const n of P.ns) {
          for (const mode of P.modes) {
            if (mode === 'raw-sync' && n > P.ns[0]) continue; // same code path as wgpu-sync; measured at the smallest n only
            const seed = ++seedCounter;
            const r = await loadPage(browser, `${base}/pipelines.html?mode=${mode}&n=${n}&seed=${seed}`);
            (raw[`${mode}|${n}`] ??= []).push(r);
            console.log(`  run ${run} ${mode} n=${n}: usable ${r.usableMs} ms, issue ${r.issueMs} ms, max gap ${r.hitch.maxGapMs.toFixed(1)} ms`);
          }
        }
        // Same shaders a second time in the same profile: Dawn's disk / in-memory shader caches.
        for (const n of P.ns.slice(0, 1)) {
          for (const mode of P.repeatModes) {
            const seed = ++seedCounter;
            const a = await loadPage(browser, `${base}/pipelines.html?mode=${mode}&n=${n}&seed=${seed}`);
            const b = await loadPage(browser, `${base}/pipelines.html?mode=${mode}&n=${n}&seed=${seed}`);
            (raw[`${mode}|${n}|repeat1`] ??= []).push(a);
            (raw[`${mode}|${n}|repeat2`] ??= []).push(b);
            console.log(`  run ${run} ${mode} n=${n} repeat: ${a.usableMs} -> ${b.usableMs} ms`);
          }
        }
        await browser.close();
      }
      results.pipelines ??= {};
      if (!wgpuClone && P.modes.some((m) => m.startsWith('wgpu-async'))) { /* explicit --modes without a clone */ P.modes = P.modes.filter((m) => !m.startsWith('wgpu-async')); }
      if (!wgpuClone) results.asyncPipelinesSkipped = 'wgpu-async modes skipped: no patched wgpu clone (set MYCO_WGPU_ASYNC_CLONE or --wgpu-clone <dir>; see README)';
      for (const [k, rs] of Object.entries(raw)) {
        results.pipelines[k] = {
          runs: rs.length,
          shaderLines: rs[0].lines,
          shaderBytes: rs[0].bytesPerShader,
          usableMs: stat(rs.map((r) => r.usableMs)),
          issueMs: stat(rs.map((r) => r.issueMs)),
          maxRafGapMs: stat(rs.map((r) => r.hitch.maxGapMs)),
          p50RafGapMs: stat(rs.map((r) => r.hitch.p50GapMs)),
          baselineMaxRafGapMs: stat(rs.map((r) => r.baseline.maxGapMs)),
          longTasks: stat(rs.map((r) => r.hitch.longTasks)),
          maxLongTaskMs: stat(rs.map((r) => r.hitch.maxLongTaskMs)),
          framesDuring: stat(rs.map((r) => r.hitch.frames)),
          extra: Object.fromEntries(Object.keys(rs[0].extra).filter((e) => typeof rs[0].extra[e] === 'number').map((e) => [e, stat(rs.map((r) => r.extra[e]))])),
          validationErrors: rs.flatMap((r) => r.validationErrors).slice(0, 5),
        };
      }
    }

    // ---- Q4 sharing + Q5 timestamps -------------------------------------------------
    if (want('share') || want('ts')) {
      const browser = await launch();
      if (want('share')) { console.log('[share]'); results.share = (await loadPage(browser, `${base}/share.html`)).out; }
      if (want('ts')) { console.log('[ts]'); results.timestamps = await loadPage(browser, `${base}/ts.html`); }
      await browser.close();
      if (want('ts')) {
        // Chromium quantises timestamps (100 us) unless developer features are on; show both.
        const dev = await launch(['--enable-webgpu-developer-features']);
        results.timestampsDevFeatures = await loadPage(dev, `${base}/ts.html`);
        await dev.close();
      }
    }

    if (wgpuClone && (want('asynccheck') || want('pipelines'))) {
      console.log('[asynccheck]');
      const browser = await launch();
      results.asyncCheck = await loadPage(browser, `${base}/asynccheck.html`);
      await browser.close();
    }

    // ---- WGSL: Edge (Tint) vs naga ---------------------------------------------------
    if (want('wgsl')) {
      console.log('[wgsl]');
      const browser = await launch();
      const r = await loadPage(browser, `${base}/wgslcheck.html?count=${P.wgslCount}&seed=1`);
      await browser.close();
      const dir = path.join(OUT, 'wgsl');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < P.wgslCount; i++) fs.writeFileSync(path.join(dir, `variant-${i}.wgsl`), genWgsl(1 * 100003 + i));
      results.wgsl = { edge: r.results };
    }
  } finally {
    server.close();
  }

  // ---- native: naga validation + native pipeline timing ---------------------------------
  if (want('native') && !args.includes('--skip-native')) {
    const { runNative } = await import('./native.mjs');
    Object.assign(results, await runNative({ profile, P, wgslEdge: results.wgsl?.edge }));
  }

  fs.writeFileSync(path.join(BOOT, RESULT + '.json'), JSON.stringify(results, null, 1));
  const { renderMarkdown } = await import('./report.mjs');
  fs.writeFileSync(path.join(BOOT, RESULT + '.md'), renderMarkdown(results));
  console.log(`wrote ${RESULT}.json and ${RESULT}.md`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
