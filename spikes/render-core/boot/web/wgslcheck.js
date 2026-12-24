// Does the browser (Tint) accept the generated WGSL? Native side validates the same files with naga.
import { q, done, fail } from './common.js';
import { genWgsl } from './shaders.js';
try {
  const count = +q.get('count') || 20, seed = +q.get('seed') || 1;
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const results = [];
  const probes = Array.from({ length: count }, (_, i) => ({ name: `variant-${i}`, code: genWgsl(seed * 100003 + i) }));
  probes.push({ name: 'scene', code: (await import('./jsscene.js')).WGSL });
  probes.push({ name: 'bad-syntax(expected reject)', code: 'fn main( { }' });
  probes.push({ name: 'bad-type(expected reject)', code: '@fragment fn fs() -> @location(0) vec4<f32> { return 1.0; }' });
  for (const p of probes) {
    device.pushErrorScope('validation');
    const m = device.createShaderModule({ code: p.code });
    const info = await m.getCompilationInfo();
    const err = await device.popErrorScope();
    results.push({ name: p.name, errors: info.messages.filter((x) => x.type === 'error').map((x) => `${x.lineNum}:${x.linePos} ${x.message}`).slice(0, 3), warnings: info.messages.filter((x) => x.type !== 'error').length, scopeError: err ? err.message.slice(0, 200) : null, lines: p.code.split('\n').length });
  }
  done({ results });
} catch (e) { fail(e); }
