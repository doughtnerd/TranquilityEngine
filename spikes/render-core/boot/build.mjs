// Builds every wasm the spike needs and measures their sizes. Only rebuilds what changed (source hash stamp).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const BOOT = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(BOOT, 'out');
const WASM_OPT = path.join(BOOT, 'node_modules', 'binaryen', 'bin', 'wasm-opt');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: BOOT, stdio: opts.quiet ? 'pipe' : 'inherit', encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})\n${r.stdout || ''}${r.stderr || ''}`);
  return r.stdout;
}

function hashSources() {
  const h = createHash('sha1');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (['target', 'node_modules', 'out', 'web', '.profiles'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(rs|toml|wgsl|lock)$/.test(e.name)) h.update(p).update(fs.readFileSync(p));
    }
  };
  walk(BOOT);
  return h.digest('hex');
}

const gz = (b) => zlib.gzipSync(b, { level: 9 }).length;
const br = (b) => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length;
const sizes = (file) => {
  const b = fs.readFileSync(file);
  return { raw: b.length, gzip: gz(b), brotli: br(b) };
};

function wasmOpt(inp, outp, level) {
  run(process.execPath, [WASM_OPT, `-${level}`, '--all-features', '--strip-debug', '--strip-producers', inp, '-o', outp], { quiet: true });
}

function bindgen(wasm, dir, name, stripped) {
  fs.mkdirSync(dir, { recursive: true });
  const extra = stripped ? ['--remove-name-section', '--remove-producers-section'] : [];
  run('wasm-bindgen', ['--target', 'web', '--no-typescript', ...extra, '--out-dir', dir, '--out-name', name, wasm], { quiet: true });
  return { wasm: path.join(dir, `${name}_bg.wasm`), js: path.join(dir, `${name}.js`) };
}

const profileDir = (p) => (p === 'release' ? 'release' : p);
const wasmPath = (lib, profile) => path.join(BOOT, 'target', 'wasm32-unknown-unknown', profileDir(profile), `${lib}.wasm`);

// `patch`: path of a wgpu clone carrying gfx-rs/wgpu#10438; passed as a --config patch so the repo's Cargo.toml never names it.
function cargoBuild(pkg, profile, features, patch = null) {
  const args = ['build', '--target', 'wasm32-unknown-unknown', '-p', pkg, '--profile', profile];
  if (patch) {
    const p = patch.replace(/\\/g, '/');
    for (const c of ['wgpu', 'wgpu-types']) args.push('--config', `patch.crates-io.${c}.path='${p}/${c}'`);
  }
  if (features) args.push('--features', features);
  run('cargo', args);
}

/** Builds the pages' wasm (out/pkg/*) and, unless `sizes === false`, the size matrix. Returns the size results. */
export function build({ matrix = true, wgpuClone = null } = {}) {
  fs.mkdirSync(OUT, { recursive: true });
  if (!fs.existsSync(WASM_OPT)) run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { shell: process.platform === 'win32' });
  const stampFile = path.join(OUT, 'stamp.json');
  const stamp = fs.existsSync(stampFile) ? JSON.parse(fs.readFileSync(stampFile, 'utf8')) : {};
  const cloneRev = wgpuClone ? run('git', ['-C', wgpuClone, 'rev-parse', 'HEAD'], { quiet: true }).trim() + run('git', ['-C', wgpuClone, 'status', '--porcelain'], { quiet: true }) : 'none';
  const src = hashSources() + cloneRev;
  const key = matrix ? 'full' : 'pages';
  if (stamp.src === src && stamp.done?.includes(key) && fs.existsSync(path.join(OUT, 'sizes.json'))) {
    console.log('[build] up to date');
    return JSON.parse(fs.readFileSync(path.join(OUT, 'sizes.json'), 'utf8'));
  }
  const bgVersion = run('wasm-bindgen', ['--version'], { quiet: true }).trim();
  const rustc = run('rustc', ['--version'], { quiet: true }).trim();
  const result = { wasmBindgen: bgVersion, rustc, wgpu: '31.0.1', entries: [] };

  // 1. Page builds: no extras = what boots; extras = pipelines / sharing / timestamps.
  const pages = [
    ['wgpu', 'rc_wgpu_min', 'rc_wgpu_min', null],
    ['wgpu-x', 'rc_wgpu_min', 'rc_wgpu_min', 'extras'],
    ['raw', 'rc_raw', 'rc_raw', null],
    ['raw-x', 'rc_raw', 'rc_raw', 'extras'],
  ];
  for (const [dir, pkg, lib, feat] of pages) {
    cargoBuild(pkg, 'release', feat);
    const o = bindgen(wasmPath(lib, 'release'), path.join(OUT, 'web', 'pkg', dir), lib, true);
    const tmp = o.wasm + '.opt';
    wasmOpt(o.wasm, tmp, 'O3');
    fs.renameSync(tmp, o.wasm);
  }

  // 1b. Optional: wgpu with async pipeline creation (gfx-rs/wgpu#10438) from a local clone.
  if (wgpuClone) {
    console.log('[build] patched wgpu from ' + wgpuClone);
    cargoBuild('rc_wgpu_min', 'release', 'extras,async-pipelines', wgpuClone);
    const o = bindgen(wasmPath('rc_wgpu_min', 'release'), path.join(OUT, 'web', 'pkg', 'wgpu-async'), 'rc_wgpu_min', true);
    wasmOpt(o.wasm, o.wasm + '.opt', 'O3');
    fs.renameSync(o.wasm + '.opt', o.wasm);
    // Size: the minimal renderer (no extras) with and without the patch, same flags.
    cargoBuild('rc_wgpu_min', 'release', null, wgpuClone);
    const s = bindgen(wasmPath('rc_wgpu_min', 'release'), path.join(OUT, 'size', 'patched'), 'rc_wgpu_min', true);
    const ps = { wasm: sizes(s.wasm), js: sizes(s.js), opt: {} };
    wasmOpt(s.wasm, path.join(OUT, 'size', 'patched-O3.wasm'), 'O3');
    ps.opt.O3 = sizes(path.join(OUT, 'size', 'patched-O3.wasm'));
    cargoBuild('rc_wgpu_min', 'release', null);
    const u = bindgen(wasmPath('rc_wgpu_min', 'release'), path.join(OUT, 'size', 'unpatched'), 'rc_wgpu_min', true);
    const us = { wasm: sizes(u.wasm), js: sizes(u.js), opt: {} };
    wasmOpt(u.wasm, path.join(OUT, 'size', 'unpatched-O3.wasm'), 'O3');
    us.opt.O3 = sizes(path.join(OUT, 'size', 'unpatched-O3.wasm'));
    result.asyncPatchSize = { commit: cloneRev.slice(0, 40), unpatched: us, patched: ps };
  }

  // 2. Size matrix on the no-extras minimal renderer.
  if (matrix) {
    const builds = [
      ['wgpu-min (webgpu+wgsl features)', 'rc_wgpu_min', ['release', 'os', 'oz', 'o3-unwind']],
      ['wgpu-default (wgpu default features)', 'rc_wgpu_default', ['release']],
      ['wgpu-webgl (webgpu+webgl: adds wgpu-core and naga)', 'rc_wgpu_webgl', ['release', 'oz']],
      ['raw web-sys (no wgpu)', 'rc_raw', ['release', 'os', 'oz']],
    ];
    const tmpDir = path.join(OUT, 'size');
    for (const [label, pkg, profiles] of builds) {
      for (const profile of profiles) {
        console.log(`[build] size: ${pkg} ${profile}`);
        cargoBuild(pkg, profile, null);
        const defaults = bindgen(wasmPath(pkg, profile), path.join(tmpDir, `${pkg}-${profile}-default`), pkg, false);
        const stripped = bindgen(wasmPath(pkg, profile), path.join(tmpDir, `${pkg}-${profile}`), pkg, true);
        const e = { crate: label, pkg, profile: profile === 'release' ? 'o3' : profile, wasmDefaultBindgen: sizes(defaults.wasm), wasm: sizes(stripped.wasm), js: sizes(stripped.js), opt: {} };
        const levels = pkg === 'rc_wgpu_min' || pkg === 'rc_raw' ? ['O3', 'Os', 'Oz'] : ['O3', 'Oz'];
        for (const lv of levels) {
          const o = path.join(tmpDir, `${pkg}-${profile}-${lv}.wasm`);
          wasmOpt(stripped.wasm, o, lv);
          e.opt[lv] = sizes(o);
        }
        result.entries.push(e);
      }
    }
    // The wgpu-default build and the min build must be the same bytes on the web (default features pull no native backend into wasm).
    const a = fs.readFileSync(path.join(tmpDir, 'rc_wgpu_min-release', 'rc_wgpu_min_bg.wasm'));
    const b = fs.readFileSync(path.join(tmpDir, 'rc_wgpu_default-release', 'rc_wgpu_default_bg.wasm'));
    result.defaultEqualsMin = a.length === b.length && Buffer.compare(a, b) === 0;
  }
  fs.writeFileSync(path.join(OUT, 'sizes.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(stampFile, JSON.stringify({ src, done: matrix ? ['full', 'pages'] : ['pages'] }));
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) build({ matrix: !process.argv.includes('--pages') });
