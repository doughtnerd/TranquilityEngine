import { q, instrument, shareDevice, Hitch, done, fail } from './common.js';
import { genWgsl } from './shaders.js';

const mode = q.get('mode'); // js-sync | js-async | wgpu-sync | raw-sync | raw-async | hybrid
const n = +q.get('n');
const seed = +q.get('seed') || 1;
const marks = {};
instrument(marks);

const FORMAT = 'bgra8unorm';
function desc(device, code) {
  const mod = device.createShaderModule({ code });
  return {
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs', buffers: [
      { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] },
      { arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }, { shaderLocation: 3, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format: FORMAT }] },
    primitive: { cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  };
}
function useAllJs(device, pipelines) {
  const c = device.createTexture({ size: [4, 4], format: FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
  const d = device.createTexture({ size: [4, 4], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: c, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    depthStencilAttachment: { view: d, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
  for (const p of pipelines) { pass.setPipeline(p); pass.draw(3, 0); }
  pass.end();
  device.queue.submit([enc.finish()]);
  return device.queue.onSubmittedWorkDone();
}
const ms = (a) => Math.round(a * 100) / 100;

try {
  const sources = Array.from({ length: n }, (_, i) => genWgsl(seed * 100003 + i));
  const lines = sources[0].split('\n').length;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice();
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('webgpu');
  ctx.configure({ device, format: FORMAT, alphaMode: 'opaque' });
  const clearFrame = () => {
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.1, 0.2, 0.3, 1] }] }).end();
    device.queue.submit([enc.finish()]);
  };
  const errors = []; device.addEventListener('uncapturederror', (e) => errors.push(String(e.error.message).slice(0, 300)));
  const hitch = new Hitch(clearFrame);
  hitch.start();
  await new Promise((r) => setTimeout(r, 400)); // baseline frames
  const base = hitch.stop();
  const hitchRun = new Hitch(clearFrame);
  let issueMs = 0, extra = {};
  const t0 = performance.now();
  hitchRun.start();
  let pipelines = [];
  if (mode === 'js-sync') {
    const t = performance.now();
    pipelines = sources.map((s) => device.createRenderPipeline(desc(device, s)));
    issueMs = performance.now() - t;
    await useAllJs(device, pipelines);
  } else if (mode === 'js-async') {
    const t = performance.now();
    const ps = sources.map((s) => device.createRenderPipelineAsync(desc(device, s)));
    issueMs = performance.now() - t;
    pipelines = await Promise.all(ps);
    extra.asyncResolvedMs = ms(performance.now() - t0);
    await useAllJs(device, pipelines);
  } else if (mode === 'js-modules') {
    // Shader modules only (no pipelines): is the stall the module (Tint) side or the pipeline compile?
    const t = performance.now();
    const mods = sources.map((s) => device.createShaderModule({ code: s }));
    issueMs = performance.now() - t;
    await mods[mods.length - 1].getCompilationInfo();
  } else if (mode === 'js-async-paced' || mode === 'js-async-2') {
    // Two pipelines a frame, each created asynchronously: does pacing keep frames flowing?
    const k = +q.get('k') || 2;
    const ps = [];
    const t = performance.now();
    for (let i = 0; i < sources.length; i += k) {
      for (let j = i; j < Math.min(i + k, sources.length); j++) ps.push(device.createRenderPipelineAsync(desc(device, sources[j])));
      await new Promise((r) => requestAnimationFrame(r));
    }
    issueMs = performance.now() - t;
    pipelines = await Promise.all(ps);
    await useAllJs(device, pipelines);
  } else if (mode === 'wgpu-async' || mode === 'wgpu-async-2') {
    // wgpu with gfx-rs/wgpu#10438: Device::create_render_pipeline_async -> GPUDevice.createRenderPipelineAsync.
    shareDevice(adapter, device);
    const mod = await import('./pkg/wgpu-async/rc_wgpu_min.js');
    await mod.default();
    const r = await mod.Renderer.create(undefined);
    extra.wasmReadyMs = ms(performance.now() - t0);
    const k = mode === 'wgpu-async-2' ? 2 : Infinity;
    const ps = [];
    const t = performance.now();
    for (let i = 0; i < sources.length; i++) {
      ps.push(r.pipeline_async(sources[i]));
      if ((i + 1) % k === 0) await new Promise((res) => requestAnimationFrame(res));
    }
    issueMs = performance.now() - t;
    await Promise.all(ps);
    await r.use_all();
    extra.pipelineCount = r.pipeline_count();
  } else {
    shareDevice(adapter, device);
    const flavour = mode.startsWith('raw') ? 'raw' : 'wgpu';
    const mod = await import(flavour === 'raw' ? './pkg/raw-x/rc_raw.js' : './pkg/wgpu-x/rc_wgpu_min.js');
    await mod.default();
    const r = flavour === 'raw' ? await mod.Renderer.create(undefined, device) : await mod.Renderer.create(undefined);
    extra.wasmReadyMs = ms(performance.now() - t0);
    const tb = performance.now();
    if (mode === 'hybrid') {
      // JS compiles asynchronously on Dawn's worker threads; wgpu then asks for identical pipelines (blocking form).
      const ps = sources.map((s) => device.createRenderPipelineAsync(desc(device, s)));
      await Promise.all(ps);
      extra.jsAsyncWarmMs = ms(performance.now() - tb);
      const t = performance.now();
      issueMs = r.create_pipelines(sources);
      extra.wgpuBlockingAfterWarmMs = ms(performance.now() - t);
    } else if (mode === 'wgpu-sync-paced') {
      // One blocking wgpu creation per frame: the best a blocking-only API can do.
      const t = performance.now();
      for (const src of sources) {
        r.create_pipelines([src]);
        await new Promise((res) => requestAnimationFrame(res));
      }
      issueMs = performance.now() - t;
    } else if (mode === 'raw-async') {
      issueMs = await r.create_pipelines_async(sources);
    } else {
      issueMs = r.create_pipelines(sources);
    }
    await r.use_all();
    extra.pipelineCount = r.pipeline_count();
  }
  const usableMs = performance.now() - t0;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let a stall that ends right now register its trailing gap
  const h = hitchRun.stop();
  done({ mode, n, seed, validationErrors: errors, lines, bytesPerShader: sources[0].length, issueMs: ms(issueMs), usableMs: ms(usableMs), hitch: h, baseline: base, extra, marks });
} catch (e) { fail(e); }
