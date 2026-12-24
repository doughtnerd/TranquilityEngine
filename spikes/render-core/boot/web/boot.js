import { q, instrument, nextFrame, done, fail } from './common.js';
import * as S from './jsscene.js';

const impl = q.get('impl'); // js | raw | wgpu
const marks = { scriptStart: performance.now() };
instrument(marks);

async function jsRenderer(canvas) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice();
  const ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const mod = device.createShaderModule({ code: S.WGSL });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs', buffers: [
      { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] },
      { arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }, { shaderLocation: 3, offset: 16, format: 'float32x4' }] }] },
    fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  });
  const [verts, idx] = S.cube(), inst = S.instances();
  const mk = (data, usage) => { const b = device.createBuffer({ size: (data.byteLength + 3) & ~3, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const vb = mk(verts, GPUBufferUsage.VERTEX), ib = mk(idx, GPUBufferUsage.INDEX), ib2 = mk(inst, GPUBufferUsage.VERTEX);
  const ub = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }] });
  const depth = device.createTexture({ size: [S.W, S.H], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
  return { frame(t) {
    device.queue.writeBuffer(ub, 0, S.uniforms(t, S.W / S.H));
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.05, 0.07, 0.12, 1] }],
      depthStencilAttachment: { view: depth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
    pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.setVertexBuffer(0, vb); pass.setVertexBuffer(1, ib2);
    pass.setIndexBuffer(ib, 'uint16'); pass.drawIndexed(36, S.INSTANCES); pass.end();
    device.queue.submit([enc.finish()]);
  } };
}

try {
  const canvas = document.getElementById('c');
  let r;
  if (impl === 'js') {
    marks.wasmReady = null;
    r = await jsRenderer(canvas);
  } else {
    const name = impl === 'raw' ? 'raw' : 'wgpu';
    const file = impl === 'raw' ? 'rc_raw' : 'rc_wgpu_min';
    marks.importStart = performance.now();
    const mod = await import(`./pkg/${name}/${file}.js`);
    marks.glueLoaded = performance.now();
    await mod.default();
    marks.wasmReady = performance.now();
    r = await mod.Renderer.create(canvas, ...(impl === 'raw' ? [undefined] : []));
  }
  marks.rendererReady = performance.now();
  r.frame(0);
  marks.frameSubmitted = performance.now();
  await nextFrame();
  r.frame(1);
  await nextFrame();
  marks.firstFramePresented = performance.now(); // next rAF after the first frame was queued (est. of presentation)
  await new Promise((res) => setTimeout(res, 300)); // let firstSubmitDone land
  done({ impl, marks, ua: navigator.userAgent });
} catch (e) { fail(e); }
