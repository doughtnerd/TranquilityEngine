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
// canvas's texture after the last render pass that draws into it (present's).
//
// SHARED AND OWN TARGETS (task V1b; `render-core/src/passes/scene.rs` `own_sets`). The shared targets are the surface's
// size and drawn by the canvas's views that overlap no earlier view, each at its rectangle: the runner cuts a camera's
// part out (stations.mjs `cameraRect`). A view whose rectangle shares a pixel with an earlier view's draws into targets
// of its own, the frame graph's view k (own set k, 1 and up), the size of the camera's texture: labelled
// `<creating pass>/target.<k>/<name>` (`graph/compile.rs` `TARGET_FEATURES`), so a name has a live texture for the shared
// set and one for each own set. They are filed under `own<k>.<name>`, the shared ones under `surface.<name>`.
//
// WHICH CAMERA AN OWN SET IS. Present (`passes/present.rs`) draws each view into the canvas in one render pass, in the
// cameras' order: a pipeline and a bind group holding the finish the view reads (its own set's or the shared one), a
// viewport and a scissor of the view's rectangle in whole pixels (`rect.rs` `view_pixels`), a draw. So every draw in a
// render pass into the canvas is recorded with its viewport and the targets its bound groups hold (`views` in what
// `collect` returns): a camera is its own set k when present drew `own<k>.finish` at that camera's rectangle. The page
// pairs nothing; compare.mjs `coreViews` does, from these draws and the held cameras' rectangles.
//
// THE DECALS (`passes/kinds/decals/`) write the geometry pass's normal, reflectivity and albedo again with themselves in
// them, as `decalsPatch/target/decals.<name>`: filed as `surface.decals.<name>` beside the geometry pass's own, and
// compare.mjs takes them in their place (`DECAL_TARGETS`).
//
// A target the frame does not make yet is simply not in the capture; the comparison reports it as a row.

/**
 * Installs the capture on the page's global object `g`. Afterwards `g.__mycoCoreCapture` is `{ supported, arm(),
 * collect(), read(key), forget() }`, as Babylon's (`babylon/page.mjs`): `collect` returns `{ targets, passes, notes,
 * labelled, views }` with `targets`: `{ key, camera: null, set, target, gpuFormat, width, height, bytesPerRow, pass,
 * textureLabel, identifiedBy }`, keys `surface.<name>` (set 0; `surface.canvas` for the canvas) and `own<k>.<name>` (set
 * k), and `views`: the draws of the render passes into the canvas, `{ pass, canvasPass, viewport: [x, y, width, height], reads }`,
 * `canvasPass` the render pass into the canvas it was in (0 the first of the capture), `reads` the keys of the targets
 * bound when it drew.
 */
export function installCoreCapture(g) {
  const KEY = "__mycoCoreCapture";
  if (!g.GPUDevice || !g.GPUCommandEncoder || !g.GPURenderPassEncoder || !g.GPUTexture) {
    g[KEY] = { supported: false };
    return;
  }
  const COPY_SRC = 0x01, RENDER_ATTACHMENT = 0x10, MAP_READ = 0x0001, COPY_DST = 0x0008;
  const TEXEL_BYTES = { r32float: 4, rg32float: 8, rgba32float: 16, rgba32uint: 16, depth32float: 4, r16float: 2, rg16float: 4, rgba16float: 8, r8unorm: 1, rg8unorm: 2, rgba8unorm: 4, "rgba8unorm-srgb": 4, bgra8unorm: 4, "bgra8unorm-srgb": 4 };
  // `<pass>/target/<name>` (the shared set) or `<pass>/target.<k>/<name>` (own set k)
  const TARGET_LABEL = /^([^/]+)\/target(?:\.([1-9]\d*))?\/(.+)$/;
  const MAX_PASSES = 2000;
  const MAX_DRAWS = 256;

  const viewTexture = new WeakMap(); // GPUTextureView -> GPUTexture
  const textureDevice = new WeakMap(); // GPUTexture -> GPUDevice
  const encoderDevice = new WeakMap(); // GPUCommandEncoder -> GPUDevice
  const groupTextures = new WeakMap(); // GPUBindGroup -> the textures its entries are views of
  const passes = new WeakMap(); // GPURenderPassEncoder -> its attachments (and, into the canvas, its draws' state)
  const canvasTextures = new WeakSet();
  const targets = new Map(); // key (`surface.<name>`, `own<k>.<name>`) -> { texture, set, name }: the live texture so labelled
  const state = { armed: false, passes: [], notes: [], slots: new Map(), bytes: new Map(), views: [], canvasPasses: 0 };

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
      if (m) {
        const set = m[2] ? Number(m[2]) : 0, name = m[3];
        targets.set(set ? `own${set}.${name}` : `surface.${name}`, { texture, set, name });
      }
      return texture;
    },
  );
  wrap(g.GPUTexture.prototype, "destroy", (original) =>
    function () {
      for (const [key, t] of targets) if (t.texture === this) targets.delete(key);
      return original.call(this);
    },
  );
  wrap(g.GPUDevice.prototype, "createBindGroup", (original) =>
    function (descriptor) {
      const group = original.call(this, descriptor);
      const textures = (descriptor?.entries ?? []).map((e) => textureOf(e?.resource)).filter(Boolean);
      if (textures.length && group && typeof group === "object") groupTextures.set(group, textures);
      return group;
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
        const attachments = [...colour, depth].filter(Boolean);
        const canvas = attachments.some((t) => canvasTextures.has(t));
        passes.set(pass, { encoder: this, label: descriptor?.label ?? "", attachments, canvas, groups: canvas ? [] : null, viewport: null, ordinal: canvas ? state.canvasPasses++ : null });
      }
      return pass;
    },
  );
  // Into the canvas (present's pass): what each draw reads, at which viewport.
  wrap(g.GPURenderPassEncoder.prototype, "setBindGroup", (original) =>
    function (index, group, ...rest) {
      const info = passes.get(this);
      if (info?.groups) info.groups[index] = group ?? null;
      return original.call(this, index, group, ...rest);
    },
  );
  wrap(g.GPURenderPassEncoder.prototype, "setViewport", (original) =>
    function (x, y, width, height, ...rest) {
      const info = passes.get(this);
      if (info?.groups) info.viewport = [x, y, width, height].map((v) => Math.round(v));
      return original.call(this, x, y, width, height, ...rest);
    },
  );
  for (const name of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) {
    wrap(g.GPURenderPassEncoder.prototype, name, (original) =>
      function (...args) {
        const info = passes.get(this);
        if (info?.groups && state.armed) drawn(info);
        return original.apply(this, args);
      },
    );
  }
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

  /** The target a texture is (`{ key, set, name }`), or null. */
  function targetOf(texture) {
    for (const [key, t] of targets) if (t.texture === texture) return { key, set: t.set, name: t.name };
    return canvasTextures.has(texture) ? { key: "surface.canvas", set: 0, name: "canvas" } : null;
  }

  /** A draw into the canvas: its viewport (null: none set, the whole canvas) and the targets its bind groups hold. */
  function drawn(info) {
    if (state.views.length >= MAX_DRAWS) return note(`more than ${MAX_DRAWS} draws into the canvas: the later ones are not recorded`);
    const reads = [];
    for (const group of info.groups) for (const t of (group && groupTextures.get(group)) || []) {
      const target = targetOf(t);
      if (target && !reads.includes(target.key)) reads.push(target.key);
    }
    state.views.push({ pass: info.label || "(unlabelled)", canvasPass: info.ordinal, viewport: info.viewport ? info.viewport.slice() : null, reads });
  }

  /** Copy `texture` on `encoder` into the target's buffer, made or remade to its size. */
  function copy(encoder, device, label, entry, texture, how) {
    const format = texture.format;
    const { key, set, name: target } = entry;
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
      slot = { key, set, target, gpuFormat: format, width, height, bytesPerRow, buffer, device };
      state.slots.set(key, slot);
    }
    Object.assign(slot, { pass: label, textureLabel: texture.label ?? "", identifiedBy: how });
    const aspect = format === "depth32float" ? "depth-only" : "all";
    encoder.copyTextureToBuffer({ texture, aspect }, { buffer: slot.buffer, bytesPerRow, rowsPerImage: height }, { width, height, depthOrArrayLayers: 1 });
  }

  function passEnded(info) {
    if (state.passes.length < MAX_PASSES) state.passes.push(info.label || "(unlabelled)");
    for (const t of info.attachments) {
      const target = targetOf(t);
      if (target) copy(info.encoder, encoderDevice.get(info.encoder), info.label, target, t, target.name === "canvas" && canvasTextures.has(t) ? "the canvas's texture" : "label");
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
      state.views = [];
      state.canvasPasses = 0;
      state.armed = true;
    },
    // Copies nothing more, keeping what the armed frames copied for collect (kinds/page.mjs `captureAtPhase`: one
    // engine frame at a chosen point of a cycle). Not `stop`: captureOneFrame stops only the captures that copy at stop.
    disarm() {
      state.armed = false;
    },
    async collect() {
      state.armed = false;
      // A live target no armed render pass drew into: read after the frame, on an encoder of its own.
      for (const [key, t] of targets) {
        if (state.slots.has(key)) continue;
        const device = textureDevice.get(t.texture);
        if (!device) continue;
        // One that compute alone writes, a volume of the fog's say, was not made to be copied.
        if (((t.texture.usage ?? COPY_SRC) & COPY_SRC) === 0) {
          note(`${key}: drawn in no render pass of the capture, and not made to be copied; left out`);
          continue;
        }
        const encoder = device.createCommandEncoder({ label: "f6 capture after the frame" });
        copy(encoder, device, "(after the frame)", { key, set: t.set, name: t.name }, t.texture, "label, read after the frame");
        device.queue.submit([encoder.finish()]);
        note(`${key}: drawn in no render pass of the capture; read after the frame`);
      }
      const devices = new Set([...state.slots.values()].map((s) => s.device));
      for (const d of devices) await d.queue.onSubmittedWorkDone();
      const out = [];
      for (const s of state.slots.values()) {
        await s.buffer.mapAsync(g.GPUMapMode?.READ ?? 1);
        state.bytes.set(s.key, new Uint8Array(s.buffer.getMappedRange().slice(0)));
        s.buffer.unmap();
        out.push({ key: s.key, camera: null, set: s.set, target: s.target, gpuFormat: s.gpuFormat, width: s.width, height: s.height, bytesPerRow: s.bytesPerRow, pass: s.pass, textureLabel: s.textureLabel, identifiedBy: s.identifiedBy });
      }
      return { targets: out, passes: state.passes.slice(), notes: state.notes.slice(), labelled: [...targets.keys()].sort(), views: state.views.slice() };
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
