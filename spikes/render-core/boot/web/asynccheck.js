// Does a pipeline made through wgpu's async creation draw the same image as a blocking one, and do errors come back through the future?
import { shareDevice, done, fail } from './common.js';
const FORMAT = 'bgra8unorm', W = 1280, H = 720;
async function readback(device, tex) {
  const buf = device.createBuffer({ size: W * 4 * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: W * 4 }, [W, H]);
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const a = new Uint8Array(buf.getMappedRange().slice(0));
  buf.unmap();
  return a;
}
try {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice();
  shareDevice(adapter, device);
  const uncaptured = [];
  device.addEventListener('uncapturederror', (e) => uncaptured.push(String(e.error.message).slice(0, 200)));
  const mod = await import('./pkg/wgpu-async/rc_wgpu_min.js');
  await mod.default();
  const r = await mod.Renderer.create(undefined);
  const mk = () => device.createTexture({ size: [W, H], format: FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const a = mk(), b = mk();
  await r.render_both(a, b, 3.0);
  const [pa, pb] = [await readback(device, a), await readback(device, b)];
  let diff = 0, lit = 0;
  for (let i = 0; i < pa.length; i += 4) { if (pa[i] !== pb[i] || pa[i + 1] !== pb[i + 1] || pa[i + 2] !== pb[i + 2]) diff++; if (pa[i] > 40) lit++; }
  device.pushErrorScope('validation');
  const errText = await r.async_error();
  const scopeErr = await device.popErrorScope();
  await new Promise((res) => setTimeout(res, 200));
  done({ pixels: W * H, differingPixels: diff, nonBackgroundPixels: lit, asyncErrorReturnedByFuture: errText, errorAlsoInScope: scopeErr ? scopeErr.message.slice(0, 120) : null, uncaptured });
} catch (e) { fail(e); }
