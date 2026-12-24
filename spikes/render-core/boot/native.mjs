// Native half: naga validation of the generated WGSL (vs what Edge's Tint accepted) and native pipeline creation timings (DX12, Vulkan).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BOOT, OUT } from './build.mjs';
import { genWgsl } from './web/shaders.js';
import { WGSL as SCENE } from './web/jsscene.js';

const exe = path.join(BOOT, 'target', 'release', process.platform === 'win32' ? 'rc_native.exe' : 'rc_native');
const run = (args, opts = {}) => spawnSync(exe, args, { cwd: BOOT, encoding: 'utf8', maxBuffer: 1 << 28, ...opts });

export async function runNative({ profile, P, wgslEdge }) {
  const out = { native: {} };
  const b = spawnSync('cargo', ['build', '--release', '-p', 'rc_native'], { cwd: BOOT, stdio: 'inherit' });
  if (b.status !== 0) return { native: { error: 'native build failed' } };

  // ---- naga vs Tint ----
  const dir = path.join(OUT, 'wgsl');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < P.wgslCount; i++) fs.writeFileSync(path.join(dir, `variant-${i}.wgsl`), genWgsl(1 * 100003 + i));
  fs.writeFileSync(path.join(dir, 'scene.wgsl'), SCENE);
  fs.writeFileSync(path.join(dir, 'bad-syntax.wgsl'), 'fn main( { }');
  fs.writeFileSync(path.join(dir, 'bad-type.wgsl'), '@fragment fn fs() -> @location(0) vec4<f32> { return 1.0; }');
  const nagaDir = path.join(OUT, 'wgsl-check');
  fs.rmSync(nagaDir, { recursive: true, force: true });
  fs.mkdirSync(nagaDir);
  for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(nagaDir, f));
  const r = run(['naga', nagaDir]);
  let naga = [];
  try { naga = JSON.parse(r.stdout); } catch { out.native.nagaError = (r.stdout + r.stderr).slice(0, 500); }
  const tag = (n) => (n.startsWith('variant-') ? n : n === 'scene' ? 'scene' : n.startsWith('bad-syntax') ? 'bad-syntax' : 'bad-type');
  const edge = Object.fromEntries((wgslEdge || []).map((e) => [tag(e.name), !e.errors.length && !e.scopeError]));
  const rows = naga.map((n) => {
    const key = n.file.replace(/\.wgsl$/, '');
    return { file: n.file, naga: n.ok, nagaMs: n.ms, edge: edge[key], error: n.error };
  });
  out.naga = {
    checked: rows.length,
    nagaAccepted: rows.filter((x) => x.naga).length,
    edgeAccepted: rows.filter((x) => x.edge).length,
    disagreements: rows.filter((x) => x.edge !== undefined && x.edge !== x.naga),
    nagaMsPerShader: rows.filter((x) => x.file.startsWith('variant-')).map((x) => x.nagaMs),
  };

  // ---- native pipeline creation ----
  const SALT = Math.floor(Date.now() / 1000) % 100000; // the driver's shader disk cache must not see a seed twice
  out.nativePipelines = {};
  for (const backend of ['dx12', 'vulkan']) {
    for (const n of P.ns) {
      const runs = [];
      for (let k = 0; k < (profile === 'smoke' ? 1 : P.runs); k++) {
        for (let i = 0; i < n; i++) {
          fs.writeFileSync(path.join(dir, `bench-${i}.wgsl`), genWgsl(SALT * 10000 + k * 1000 + i));
          fs.writeFileSync(path.join(dir, `bench2-${i}.wgsl`), genWgsl(2_000_000_000 + SALT * 10000 + k * 1000 + i));
        }
        const p = run(['bench', dir, String(n), backend]);
        try { runs.push(JSON.parse(p.stdout.trim().split('\n').pop())); } catch { runs.push({ error: (p.stderr || p.stdout).slice(0, 400) }); }
      }
      out.nativePipelines[`${backend}|${n}`] = runs;
      console.log(`[native] ${backend} n=${n}: ${runs.map((r) => r.singleThreadTotalMs ?? 'err').join(', ')} ms (1 thread)`);
    }
  }
  return out;
}
