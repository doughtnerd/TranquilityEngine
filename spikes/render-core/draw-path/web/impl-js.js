// Hand-written JavaScript straight onto WebGPU: the baseline. Same API as the two wasm renderers.
import { NPIPE, STRIDE } from "./scene.js";
const FORMAT = "bgra8unorm", DEPTH = "depth32float";

export class Renderer {
  static async create(canvas, wgsl, w, h) {
    const r = new Renderer();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    r.info = JSON.stringify({ vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description });
    const device = (r.device = await adapter.requestDevice());
    r.queue = device.queue; r.w = w; r.h = h;
    r.ctx = canvas.getContext("webgpu");
    r.ctx.configure({ device, format: FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT, alphaMode: "opaque" });
    const module = device.createShaderModule({ code: wgsl });
    const vis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const globalBgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: vis, buffer: { type: "uniform", minBindingSize: 16 } }] });
    r.drawBgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: vis, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 80 } }] });
    const globals = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    r.queue.writeBuffer(globals, 0, new Float32Array([2 / w, 2 / h, 0, 0]));
    r.globalBg = device.createBindGroup({ layout: globalBgl, entries: [{ binding: 0, resource: { buffer: globals } }] });
    const layoutDraw = device.createPipelineLayout({ bindGroupLayouts: [globalBgl, r.drawBgl] });
    const layoutInst = device.createPipelineLayout({ bindGroupLayouts: [globalBgl] });
    const meshL = { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }] };
    const instL = { arrayStride: 80, stepMode: "instance", attributes: [0, 1, 2, 3, 4].map((k) => ({ shaderLocation: 2 + k, offset: 16 * k, format: "float32x4" })) };
    const mk = (p, inst) => device.createRenderPipeline({
      layout: inst ? layoutInst : layoutDraw,
      vertex: { module, entryPoint: inst ? "vs_inst" : "vs_draw", buffers: inst ? [meshL, instL] : [meshL] },
      primitive: { cullMode: p & 1 ? "back" : "none" },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: p & 2 ? "less-equal" : "less" },
      fragment: { module, entryPoint: `fs${p}`, targets: [{ format: FORMAT, blend: p & 4 ? { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } } : undefined }] },
    });
    r.pipes = Array.from({ length: NPIPE }, (_, p) => mk(p, false));
    r.instPipes = Array.from({ length: NPIPE }, (_, p) => mk(p, true));
    const tex = (format, usage) => device.createTexture({ size: [w, h], format, usage });
    r.depth = tex(DEPTH, GPUTextureUsage.RENDER_ATTACHMENT).createView();
    r.offscreen = tex(FORMAT, GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC);
    r.offscreenView = r.offscreen.createView();
    r.readback = device.createBuffer({ size: w * h * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    r.meshes = []; r.draws = new Uint32Array(0); r.instDraws = new Uint32Array(0); r.bundle = null;
    return r;
  }
  adapter_info() { return this.info; }
  instance_bytes() { return this.instData.byteLength; }
  add_mesh(verts, idx) {
    const { device, queue } = this;
    const vb = device.createBuffer({ size: verts.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    queue.writeBuffer(vb, 0, verts);
    const ib = device.createBuffer({ size: Math.ceil(idx.byteLength / 4) * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const padded = new Uint16Array(Math.ceil(idx.length / 2) * 2); padded.set(idx);
    queue.writeBuffer(ib, 0, padded);
    this.meshes.push({ vb, ib, n: idx.length });
  }
  set_draws(draws, uniforms) {
    const { device, queue } = this;
    this.draws = draws.slice();
    const ub = device.createBuffer({ size: uniforms.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    queue.writeBuffer(ub, 0, uniforms);
    this.drawBg = device.createBindGroup({ layout: this.drawBgl, entries: [{ binding: 0, resource: { buffer: ub, size: 80 } }] });
    const n = draws.length / 2, ind = new Uint32Array(n * 5);
    for (let i = 0; i < n; i++) { ind[i * 5] = this.meshes[draws[i * 2 + 1]].n; ind[i * 5 + 1] = 1; }
    this.indirect = device.createBuffer({ size: ind.byteLength, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
    queue.writeBuffer(this.indirect, 0, ind);
    this.bundle = null;
  }
  set_instances(draws, data) {
    this.instDraws = draws.slice(); this.instData = data.slice();
    this.instBuf = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  }
  _perDraw(e) {
    const { draws, meshes, pipes, drawBg } = this;
    e.setBindGroup(0, this.globalBg);
    let curP = -1, curM = -1;
    for (let i = 0, n = draws.length >> 1; i < n; i++) {
      const p = draws[i * 2], m = draws[i * 2 + 1];
      if (p !== curP) { e.setPipeline(pipes[p]); curP = p; }
      const mesh = meshes[m];
      if (m !== curM) { e.setVertexBuffer(0, mesh.vb); e.setIndexBuffer(mesh.ib, "uint16"); curM = m; }
      e.setBindGroup(1, drawBg, [i * STRIDE]);
      e.drawIndexed(mesh.n);
    }
  }
  prepare(mode) {
    if (mode !== 3) return;
    const e = this.device.createRenderBundleEncoder({ colorFormats: [FORMAT], depthStencilFormat: DEPTH });
    this._perDraw(e);
    this.bundle = e.finish();
  }
  _encode(enc, mode, color) {
    if (mode === 1) this.queue.writeBuffer(this.instBuf, 0, this.instData);
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: color, loadOp: "clear", storeOp: "store", clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 } }],
      depthStencilAttachment: { view: this.depth, depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "discard" },
    });
    if (mode === 0) this._perDraw(pass);
    else if (mode === 1) {
      pass.setBindGroup(0, this.globalBg);
      let curP = -1, first = 0;
      const d = this.instDraws;
      for (let k = 0; k < d.length; k += 3) {
        if (d[k] !== curP) { pass.setPipeline(this.instPipes[d[k]]); curP = d[k]; }
        const m = this.meshes[d[k + 1]];
        pass.setVertexBuffer(0, m.vb); pass.setVertexBuffer(1, this.instBuf); pass.setIndexBuffer(m.ib, "uint16");
        pass.drawIndexed(m.n, d[k + 2], 0, 0, first);
        first += d[k + 2];
      }
    } else if (mode === 2) {
      const { draws, meshes, pipes, drawBg } = this;
      pass.setBindGroup(0, this.globalBg);
      let curP = -1, curM = -1;
      for (let i = 0, n = draws.length >> 1; i < n; i++) {
        const p = draws[i * 2], m = draws[i * 2 + 1];
        if (p !== curP) { pass.setPipeline(pipes[p]); curP = p; }
        if (m !== curM) { pass.setVertexBuffer(0, meshes[m].vb); pass.setIndexBuffer(meshes[m].ib, "uint16"); curM = m; }
        pass.setBindGroup(1, drawBg, [i * STRIDE]);
        pass.drawIndexedIndirect(this.indirect, i * 20);
      }
    } else pass.executeBundles([this.bundle]);
    pass.end();
  }
  frame(mode) {
    const view = this.ctx.getCurrentTexture().createView();
    const enc = this.device.createCommandEncoder();
    this._encode(enc, mode, view);
    this.queue.submit([enc.finish()]);
  }
  async capture(mode) {
    const enc = this.device.createCommandEncoder();
    this._encode(enc, mode, this.offscreenView);
    enc.copyTextureToBuffer({ texture: this.offscreen }, { buffer: this.readback, bytesPerRow: this.w * 4, rowsPerImage: this.h }, [this.w, this.h]);
    this.queue.submit([enc.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ);
    const out = new Uint8Array(this.readback.getMappedRange().slice(0));
    this.readback.unmap();
    return out;
  }
}
