// B22: can a GPUDevice, GPUTexture, GPUBuffer, GPUAdapter or a canvas texture be posted to a worker?
// Expected: no (structured clone and transfer both throw). Controls that must work: OffscreenCanvas, ImageBitmap.
(async () => {
  const REPLY_MS = 5000;
  const env = {
    userAgent: navigator.userAgent,
    crossOriginIsolated: self.crossOriginIsolated,
    isSecureContext: self.isSecureContext,
    href: location.href,
  };
  const rows = [];
  const notes = [];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => "timeout")]);

  // A fresh worker per row, so one row cannot affect another. Resolves once the worker says it is ready.
  async function newWorker() {
    const w = new Worker("worker.js");
    const ready = await withTimeout(new Promise((res) => {
      w.onmessage = (e) => res(e.data);
      w.onerror = (e) => res({ error: "worker error: " + e.message });
    }), REPLY_MS);
    if (ready === "timeout" || !ready.ready) { w.terminate(); return null; }
    return w;
  }

  // Post obj (cloned or transferred) to a new worker; report the exception, or what the worker saw.
  async function tryPost(label, obj, method) {
    const row = { object: label, method, outcome: "", detail: "" };
    rows.push(row);
    const w = await newWorker();
    if (!w) { row.outcome = "no reply"; row.detail = "worker did not start"; return row; }
    const reply = new Promise((res) => { w.onmessage = (e) => res(e.data); });
    try {
      if (method === "transfer") w.postMessage(obj, [obj]); else w.postMessage(obj);
    } catch (e) {
      row.outcome = "threw"; row.detail = e.name + ": " + e.message;
      w.terminate();
      return row;
    }
    const got = await withTimeout(reply, REPLY_MS);
    if (got === "timeout") { row.outcome = "no reply"; row.detail = "worker silent for " + REPLY_MS + " ms"; }
    else if (got.error) { row.outcome = "worker error"; row.detail = got.error; }
    else { row.outcome = "arrived"; row.detail = "type " + got.type + "; " + got.usable; }
    w.terminate();
    return row;
  }

  let adapter = null, device = null;
  const subjects = []; // [label, object]
  if (!navigator.gpu) {
    notes.push("navigator.gpu is missing" + (self.isSecureContext ? "" : " (page is not a secure context: use http://localhost)"));
  } else {
    try {
      adapter = await withTimeout(navigator.gpu.requestAdapter(), REPLY_MS);
      if (adapter === "timeout") { adapter = null; notes.push("requestAdapter timed out"); }
      else if (!adapter) notes.push("requestAdapter returned null");
    } catch (e) { notes.push("requestAdapter threw " + e.name + ": " + e.message); }
  }
  if (adapter) {
    try {
      const i = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
      env.adapterInfo = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description };
    } catch (e) { env.adapterInfo = "unavailable: " + e.message; }
    try {
      device = await withTimeout(adapter.requestDevice(), REPLY_MS);
      if (device === "timeout") { device = null; notes.push("requestDevice timed out"); }
    } catch (e) { notes.push("requestDevice threw " + e.name + ": " + e.message); }
  }
  if (device) {
    const texture = device.createTexture({ size: [16, 16], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const buffer = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const ctx = document.getElementById("main").getContext("webgpu");
    ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    // Draw once so the canvas texture is a real, current one.
    const canvasTexture = ctx.getCurrentTexture();
    subjects.push(["GPUDevice", device], ["GPUTexture", texture], ["GPUBuffer", buffer], ["GPUAdapter", adapter], ["canvas current texture", canvasTexture]);
  }

  for (const [label, obj] of subjects) {
    for (const method of ["clone", "transfer"]) await tryPost(label, obj, method);
  }

  // Control 1: a transferred OffscreenCanvas drawn to by the worker's own device.
  const ctl = { object: "OffscreenCanvas + worker's own WebGPU device", method: "transfer", outcome: "", detail: "" };
  rows.push(ctl);
  try {
    const off = document.getElementById("offscreen").transferControlToOffscreen();
    const w = await newWorker();
    if (!w) { ctl.outcome = "no reply"; ctl.detail = "worker did not start"; }
    else {
      const reply = new Promise((res) => { w.onmessage = (e) => res(e.data); });
      w.postMessage({ control: "offscreen-webgpu", canvas: off }, [off]);
      const got = await withTimeout(reply, REPLY_MS);
      if (got === "timeout") { ctl.outcome = "no reply"; ctl.detail = "worker silent for " + REPLY_MS + " ms"; }
      else if (got.error) { ctl.outcome = "worker error"; ctl.detail = got.error; }
      else { ctl.outcome = got.ok ? "arrived" : "failed"; ctl.detail = got.detail; }
      w.terminate();
    }
  } catch (e) { ctl.outcome = "threw"; ctl.detail = e.name + ": " + e.message; }

  // Control 2: an ImageBitmap, cloned and transferred (a new bitmap each, since transfer detaches it).
  for (const method of ["clone", "transfer"]) {
    try {
      const bmp = await createImageBitmap(new ImageData(4, 4));
      await tryPost("ImageBitmap", bmp, method);
    } catch (e) {
      rows.push({ object: "ImageBitmap", method, outcome: "threw", detail: e.name + ": " + e.message });
    }
  }

  // Verdict: the five GPU objects must all have thrown, both ways; both controls must have arrived.
  const gpuRows = rows.filter((r) => subjects.some(([l]) => l === r.object));
  const through = gpuRows.filter((r) => r.outcome !== "threw");
  const controlsBad = rows.filter((r) => /^(OffscreenCanvas|ImageBitmap)/.test(r.object) && r.outcome !== "arrived");
  let verdict;
  if (!device) verdict = "UNEXPECTED: no GPUDevice to test (" + (notes.join("; ") || "unknown") + ")";
  else if (through.length) verdict = "UNEXPECTED: got through: " + through.map((r) => r.object + " (" + r.method + ": " + r.outcome + ")").join(", ");
  else if (controlsBad.length) verdict = "UNEXPECTED: control failed: " + controlsBad.map((r) => r.object + " (" + r.method + ": " + r.outcome + ", " + r.detail + ")").join(", ");
  else verdict = "PASS: device and texture cannot be posted";

  const result = { probe: "B22", env, notes, rows, verdict };
  document.getElementById("verdict").textContent = verdict;
  const table = document.createElement("table");
  table.innerHTML = "<tr><th>object</th><th>method</th><th>outcome</th><th>detail</th></tr>";
  for (const r of rows) {
    const tr = table.insertRow();
    for (const v of [r.object, r.method, r.outcome, r.detail]) tr.insertCell().textContent = v;
  }
  document.getElementById("table").appendChild(table);
  document.getElementById("result").textContent = JSON.stringify(result, null, 2);
  console.log("B22_RESULT " + JSON.stringify(result));
})();
