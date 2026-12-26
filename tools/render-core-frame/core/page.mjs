// The core's arm of the reference harness (task F6; core-frame.md §4.3): the code the page runs to read the core frame's
// own targets. run.mjs injects `installCoreCapture` as an init script (before any page script, so before the core asks
// for its device). Self-contained (sent to the page as its source text): no import, no outer name.
//
// HOW A TARGET IS FOUND. By its label, through WebGPU's own entry points, as tests/e2e/render-core-device.spec.ts wraps
// `requestDevice`; nothing of the engine or the core is reached by name. The core labels every GPU object
// `<pass>/<feature>/<asset-or-view>` (`render-core/src/gpu/label.rs`, ruling R24), and the frame graph makes each shared
// target as `<creating pass>/target/<name>` (`graph/compile.rs` `allocate`, `TARGET_FEATURE`), with the names of
// `graph/names.rs`: `gbuffer/target/depth`, `gbuffer/target/gbuffer.normal`, `colour/target/scene_colour`,
// `tonemap/target/finish`. wgpu hands the label to the browser's `createTexture` (`render-wgpu/src/backend.rs`), so the
// page sees it. While a capture is armed, a target is copied at the end of every render pass that draws into it (the
// last copy of the frame stays: the target as the frame left it); at `collect`, a live target that was drawn in no render
// pass of the capture (a copy or a compute pass wrote it, or nothing did) is copied then, after the frame. `canvas` is the
// canvas's texture after the last render pass that draws into it (present's). The core's targets are the surface's size
// and shared by the canvas's views (each view draws at its rectangle): the runner cuts a camera's part out
// (stations.mjs `cameraRect`). A target the frame does not make yet (the geometry pass's, before task C7b) is simply
// not in the capture; the comparison reports it as a row.

/**
 * Installs the capture on the page's global object `g`. Afterwards `g.__mycoCoreCapture` is `{ supported, arm(),
 * collect(), read(key), forget() }`, as Babylon's (`babylon/page.mjs`): `collect` returns `{ targets, passes, notes }`
 * with `targets`: `{ key, camera: null, target, gpuFormat, width, height, bytesPerRow, pass, textureLabel, identifiedBy }`
 * and keys `surface.<name>` (`surface.canvas` for the canvas).
 */
export function installCoreCapture(g) {
  const KEY = "__mycoCoreCapture";
  if (!g.GPUDevice || !g.GPUCommandEncoder || !g.GPURenderPassEncoder || !g.GPUTexture) {
    g[KEY] = { supported: false };
    return;
  }
  const COPY_SRC = 0x01, RENDER_ATTACHMENT = 0x10, MAP_READ = 0x0001, COPY_DST = 0x0008;
  const TEXEL_BYTES = { r32float: 4, rg32float: 8, rgba32float: 16, depth32float: 4, r16float: 2, rg16float: 4, rgba16float: 8, r8unorm: 1, rg8unorm: 2, rgba8unorm: 4, "rgba8unorm-srgb": 4, bgra8unorm: 4, "bgra8unorm-srgb": 4 };
  const TARGET_LABEL = /^([^/]+)\/target\/(.+)$/;
  const MAX_PASSES = 2000;

  const viewTexture = new WeakMap(); // GPUTextureView -> GPUTexture
  const textureDevice = new WeakMap(); // GPUTexture -> GPUDevice
  const encoderDevice = new WeakMap(); // GPUCommandEncoder -> GPUDevice
  const passes = new WeakMap(); // GPURenderPassEncoder -> its attachments
  const canvasTextures = new WeakSet();
  const targets = new Map(); // name -> the live texture labelled `<pass>/target/<name>`
  const state = { armed: false, passes: [], notes: [], slots: new Map(), bytes: new Map() };

  const wrap = (proto, name, make) => {
    if (!proto || typeof proto[name] !== "function") return;
    const original = proto[name];
    proto[name] = make(original);
  };
  const note = (text) => {
    if (!state.notes.includes(text)) state.notes.push(text);
  };
  const textureOf = (view) => (view ? (viewTexture.get(view) ?? null) : null);

  wrap(g.GPUDevice.prototype, "createTexture", (original) =>
    function (descriptor) {
      const d = descriptor && descriptor.usage & RENDER_ATTACHMENT && (descriptor.sampleCount ?? 1) === 1 ? { ...descriptor, usage: descriptor.usage | COPY_SRC } : descriptor;
      const texture = original.call(this, d);
      textureDevice.set(texture, this);
      const m = TARGET_LABEL.exec(descriptor?.label ?? "");
      if (m) targets.set(m[2], texture);
      return texture;
    },
  );
  wrap(g.GPUTexture.prototype, "destroy", (original) =>
    function () {
      for (const [name, t] of targets) if (t === this) targets.delete(name);
      return original.call(this);
    },
  );
  wrap(g.GPUCanvasContext?.prototype, "configure", (original) =>
    function (descriptor) {
      return original.call(this, { ...descriptor, usage: (descriptor.usage ?? RENDER_ATTACHMENT) | COPY_SRC });
    },
  );
  wrap(g.GPUCanvasContext?.prototype, "getCurrentTexture", (original) =>
    function () {
      const t = original.call(this);
      canvasTextures.add(t);
      return t;
    },
  );
  wrap(g.GPUTexture.prototype, "createView", (original) =>
    function (descriptor) {
      const view = original.call(this, descriptor);
      viewTexture.set(view, this);
      return view;
    },
  );
  wrap(g.GPUDevice.prototype, "createCommandEncoder", (original) =>
    function (descriptor) {
      const encoder = original.call(this, descriptor);
      encoderDevice.set(encoder, this);
      return encoder;
    },
  );
  wrap(g.GPUCommandEncoder.prototype, "beginRenderPass", (original) =>
    function (descriptor) {
      const pass = original.call(this, descriptor);
      if (state.armed) {
        const colour = (descriptor?.colorAttachments ?? []).map((a) => (a ? (textureOf(a.resolveTarget) ?? textureOf(a.view)) : null));
        const depth = textureOf(descriptor?.depthStencilAttachment?.view);
        passes.set(pass, { encoder: this, label: descriptor?.label ?? "", attachments: [...colour, depth].filter(Boolean) });
      }
      return pass;
    },
  );
  wrap(g.GPURenderPassEncoder.prototype, "end", (original) =>
    function () {
      const r = original.call(this);
      const info = passes.get(this);
      if (info) {
        passes.delete(this);
        if (state.armed) passEnded(info);
      }
      return r;
    },
  );

  /** The name a texture is a target under, or null. */
  function nameOf(texture) {
    for (const [name, t] of targets) if (t === texture) return name;
    return canvasTextures.has(texture) ? "canvas" : null;
  }

  /** Copy `texture` on `encoder` into the target's buffer, made or remade to its size. */
  function copy(encoder, device, label, target, texture, how) {
    const format = texture.format;
    const key = `surface.${target}`;
    const texel = TEXEL_BYTES[format];
    if (!texel) return note(`${key}: the format ${format} can't be read back by the harness`);
    if ((texture.sampleCount ?? 1) !== 1) return note(`${key}: the texture is multisampled`);
    if (!device) return note(`${key}: its command encoder came from no device the page saw`);
    const width = texture.width, height = texture.height;
    const bytesPerRow = Math.ceil((texel * width) / 256) * 256;
    let slot = state.slots.get(key);
    if (slot && (slot.width !== width || slot.height !== height || slot.gpuFormat !== format)) {
      note(`${key} changed from ${slot.width}x${slot.height} ${slot.gpuFormat} to ${width}x${height} ${format} within the capture`);
      slot.buffer.destroy();
      slot = null;
    }
    if (!slot) {
      const buffer = device.createBuffer({ label: `f6 capture ${key}`, size: bytesPerRow * height, usage: MAP_READ | COPY_DST });
      slot = { key, target, gpuFormat: format, width, height, bytesPerRow, buffer, device };
      state.slots.set(key, slot);
    }
    Object.assign(slot, { pass: label, textureLabel: texture.label ?? "", identifiedBy: how });
    const aspect = format === "depth32float" ? "depth-only" : "all";
    encoder.copyTextureToBuffer({ texture, aspect }, { buffer: slot.buffer, bytesPerRow, rowsPerImage: height }, { width, height, depthOrArrayLayers: 1 });
  }

  function passEnded(info) {
    if (state.passes.length < MAX_PASSES) state.passes.push(info.label || "(unlabelled)");
    for (const t of info.attachments) {
      const name = nameOf(t);
      if (name) copy(info.encoder, encoderDevice.get(info.encoder), info.label, name, t, name === "canvas" ? "the canvas's texture" : "label");
    }
  }

  const toBase64 = (bytes) =>
    new Promise((resolve, reject) => {
      if (typeof g.FileReader !== "function") {
        let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return resolve(g.btoa(s));
      }
      const reader = new g.FileReader();
      reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new g.Blob([bytes]));
    });

  g[KEY] = {
    supported: true,
    arm() {
      for (const s of state.slots.values()) s.buffer.destroy();
      state.slots.clear();
      state.bytes.clear();
      state.passes = [];
      state.notes = [];
      state.armed = true;
    },
    async collect() {
      state.armed = false;
      // A live target no armed render pass drew into: read after the frame, on an encoder of its own.
      for (const [name, texture] of targets) {
        if (state.slots.has(`surface.${name}`)) continue;
        const device = textureDevice.get(texture);
        if (!device) continue;
        const encoder = device.createCommandEncoder({ label: "f6 capture after the frame" });
        copy(encoder, device, "(after the frame)", name, texture, "label, read after the frame");
        device.queue.submit([encoder.finish()]);
        note(`surface.${name}: drawn in no render pass of the capture; read after the frame`);
      }
      const devices = new Set([...state.slots.values()].map((s) => s.device));
      for (const d of devices) await d.queue.onSubmittedWorkDone();
      const out = [];
      for (const s of state.slots.values()) {
        await s.buffer.mapAsync(g.GPUMapMode?.READ ?? 1);
        state.bytes.set(s.key, new Uint8Array(s.buffer.getMappedRange().slice(0)));
        s.buffer.unmap();
        out.push({ key: s.key, camera: null, target: s.target, gpuFormat: s.gpuFormat, width: s.width, height: s.height, bytesPerRow: s.bytesPerRow, pass: s.pass, textureLabel: s.textureLabel, identifiedBy: s.identifiedBy });
      }
      return { targets: out, passes: state.passes.slice(), notes: state.notes.slice(), labelled: [...targets.keys()].sort() };
    },
    async read(key) {
      const bytes = state.bytes.get(key);
      if (!bytes) throw new Error(`no collected target ${key}`);
      return toBase64(bytes);
    },
    forget() {
      state.bytes.clear();
    },
  };
}
