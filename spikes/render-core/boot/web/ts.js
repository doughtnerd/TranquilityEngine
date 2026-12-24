import { instrument, done, fail } from './common.js';
const marks = {};
instrument(marks);
try {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const res = { adapterHasTimestampQuery: adapter.features.has('timestamp-query'), features: [...adapter.features], info: marks.adapterInfo };
  // plain JS reference
  if (res.adapterHasTimestampQuery) {
    const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
    const qs = device.createQuerySet({ type: 'timestamp', count: 2 });
    const resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const t = device.createTexture({ size: [1280, 720], format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }], timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }).end();
    enc.resolveQuerySet(qs, 0, 2, resolve, 0);
    enc.copyBufferToBuffer(resolve, 0, read, 0, 16);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const v = new BigUint64Array(read.getMappedRange().slice(0));
    res.jsEmptyPassNs = Number(v[1] - v[0]);
    device.destroy();
  }
  // wgpu in wasm, its own device
  const mod = await import('./pkg/wgpu-x/rc_wgpu_min.js');
  await mod.default();
  const r = await mod.Renderer.create(undefined);
  res.wgpuHasTimestamps = r.has_timestamps();
  if (res.wgpuHasTimestamps) {
    const samples = [];
    for (const reps of [1, 100, 1000]) { const xs = []; for (let i = 0; i < 15; i++) xs.push(await r.gpu_pass_ms(reps)); xs.sort((a, b) => a - b); res['wgpuScenePassMs_x' + reps] = { min: xs[0], p50: xs[7], max: xs[14], distinct: new Set(xs).size }; }
  }
  done(res);
} catch (e) { fail(e); }
