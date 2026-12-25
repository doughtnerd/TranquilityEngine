// B22 worker. Each worker gets exactly one message. A plain object is reported as "what arrived"; a message of the form
// { control: "offscreen-webgpu", canvas } runs the control that draws one cleared frame from the worker's own device.
function typeName(o) {
  if (o === null || o === undefined) return String(o);
  return (o.constructor && o.constructor.name) || Object.prototype.toString.call(o);
}

// Try to use the object as what it should be; returns a short description, never throws.
function usable(o) {
  try {
    switch (typeName(o)) {
      case "GPUDevice": return "createBuffer ok, size " + o.createBuffer({ size: 16, usage: 8 }).size;
      case "GPUTexture": return "createView ok, " + o.createView().constructor.name + " " + o.width + "x" + o.height;
      case "GPUBuffer": return "size " + o.size;
      case "GPUAdapter": return "features " + o.features.size;
      case "ImageBitmap": return "size " + o.width + "x" + o.height;
      default: return "not tested";
    }
  } catch (e) {
    return "unusable: " + e.name + ": " + e.message;
  }
}

async function offscreenControl(canvas) {
  if (!self.navigator || !navigator.gpu) return { ok: false, detail: "navigator.gpu missing in worker" };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { ok: false, detail: "worker requestAdapter returned null" };
  const device = await adapter.requestDevice();
  const ctx = canvas.getContext("webgpu");
  if (!ctx) return { ok: false, detail: "getContext('webgpu') returned null" };
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format });
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r: 0, g: 0.5, b: 1, a: 1 }, loadOp: "clear", storeOp: "store" }],
  });
  pass.end();
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  return { ok: true, detail: "cleared one frame, format " + format };
}

self.onmessage = async (ev) => {
  const d = ev.data;
  try {
    if (d && d.control === "offscreen-webgpu") {
      self.postMessage({ control: true, ...(await offscreenControl(d.canvas)) });
    } else {
      self.postMessage({ type: typeName(d), usable: usable(d) });
    }
  } catch (e) {
    self.postMessage({ error: e.name + ": " + e.message });
  }
};
self.onmessageerror = () => self.postMessage({ error: "messageerror: the worker could not deserialize the message" });
self.postMessage({ ready: true });
