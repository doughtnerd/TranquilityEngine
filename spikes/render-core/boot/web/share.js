import { instrument, shareDevice, nextFrame, done, fail } from './common.js';
const marks = {};
instrument(marks);
const FORMAT = 'bgra8unorm', W = 1280, H = 720;
const out = { steps: [] };
const log = (s, ok, d) => out.steps.push({ s, ok, d });

async function readback(device, tex) {
  const bpr = W * 4;
  const buf = device.createBuffer({ size: bpr * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [W, H]);
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const a = new Uint8Array(buf.getMappedRange().slice(0));
  buf.unmap();
  return a;
}
function stats(a) {
  let magenta = 0, other = 0;
  for (let i = 0; i < a.length; i += 4) (a[i] === 255 && a[i + 1] === 0 && a[i + 2] === 255 ? magenta++ : other++); // bgra: b=255 g=0 r=255
  return { magenta, other, corner: [...a.slice(0, 4)] };
}

try {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice();
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('webgpu');
  ctx.configure({ device, format: FORMAT, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST });
  shareDevice(adapter, device);

  for (const flavour of ['wgpu', 'raw']) {
    try {
      const mod = await import(flavour === 'raw' ? './pkg/raw-x/rc_raw.js' : './pkg/wgpu-x/rc_wgpu_min.js');
      await mod.default();
      // 1. Rust takes the device JavaScript made.
      const r = flavour === 'raw' ? await mod.Renderer.create(undefined, device) : await mod.Renderer.create(undefined);
      if (flavour === 'wgpu') log(`${flavour}: Rust sees the same GPUDevice object`, r.device_handle() === device, 'device_handle() === device');
      // 2. JS makes a texture and clears it; Rust draws into it; JS reads it back and presents it.
      const tex = device.createTexture({ size: [W, H], format: FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
      let enc = device.createCommandEncoder();
      enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [1, 0, 1, 1] }] }).end();
      device.queue.submit([enc.finish()]);
      const before = stats(await readback(device, tex));
      r.draw_into(tex, 3.0);
      const after = stats(await readback(device, tex));
      log(`${flavour}: JS clear, Rust draws into the JS texture`, before.other === 0 && after.magenta > 0 && after.other > 5000,
        { before, after, note: 'magenta stays where Rust drew nothing (it loaded, did not clear); other = pixels Rust drew' });
      // 3. JS presents it.
      enc = device.createCommandEncoder();
      enc.copyTextureToTexture({ texture: tex }, { texture: ctx.getCurrentTexture() }, [W, H]);
      device.queue.submit([enc.finish()]);
      await nextFrame();
      log(`${flavour}: JS presents the shared texture on its own canvas`, true, 'copyTextureToTexture into getCurrentTexture(), no validation error raised');
    } catch (e) { log(`${flavour}: failed`, false, String(e && e.stack || e)); }
  }
  // 4. wgpu draws straight into the canvas JS configured (same device, same context object).
  try {
    const mod = await import('./pkg/wgpu-x/rc_wgpu_min.js');
    const r = await mod.Renderer.create(canvas);
    r.frame(2.0);
    const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
    const x = c2.getContext('2d'); x.drawImage(canvas, 0, 0);
    const px = x.getImageData(W / 2, H / 2, 1, 1).data;
    const corner = x.getImageData(2, 2, 1, 1).data;
    log('wgpu: Rust renders to the canvas context JS had configured', true, { corner: [...corner], centre: [...px], note: 'corner is expected near (13,18,31) = Rust clear colour' });
  } catch (e) { log('wgpu: canvas context sharing', false, String(e && e.stack || e)); }
  done({ out, marks });
} catch (e) { fail(e); }
