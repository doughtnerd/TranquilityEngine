// The profile's page part (task X2, F12's profile): what `--profile` puts in the page before any page script.
// `installRecorder` wraps WebGPU's own prototypes, as render-core-frame/core/page.mjs and babylon/page.mjs do; nothing of
// the engine is read here. Self-contained: it is sent to the page as its source text (no import, no outer name).
//
// WHAT A FRAME RECORDS. Between `begin(full)` and `end()` (the station's frame hook, page.mjs):
// - every command encoder made in the frame: its label, when it was asked for, when its `finish` returned;
// - every `queue.submit`: when it was called, when it returned;
// - the counts of draws, indirect draws and dispatches, a render bundle's draws counted each time it is played;
// - in a full frame, each pass by its label with its draws as `(index count, instance count)`.
// The recorder decides nothing: frameParts.mjs, groups.mjs and draws.mjs do, in Node, under test.
//
// AN INDIRECT DRAW'S ARGUMENTS. Babylon draws most meshes with `drawIndexedIndirect` from arguments the CPU wrote (its
// WebGPU engine out of compatibility mode, src/engine/render/babylon/drawBundles.ts), so an indirect draw left unread
// would leave nothing to compare. Every buffer made with INDIRECT usage has its `queue.writeBuffer`s copied here, and an
// indirect draw's arguments are read from that copy at the next `queue.submit` (when the GPU's own copy is settled; a
// played bundle reads them then too). A buffer the GPU may write has its instance count from there: it is `null` here,
// never a guess, and its index count is the one the CPU wrote (`null` when it wrote none). The GPU may write one that has
// STORAGE usage and was put in a bind group, or that was the destination of a buffer copy or a clear. STORAGE usage alone
// says nothing: Babylon gives it to every one of its own arguments buffers (webgpuDrawContext.js) and binds none.
// Each pass counts its indirect draws three ways: `read` (the CPU's arguments), `gpu` (the GPU's), `unseen` (nothing was
// seen to write them: the renderer writes them in a way this file does not wrap).

/** What must be there to wrap: without one of these the profile would leave something out in silence. */
export const REQUIRED = Object.freeze([
  "GPUDevice.createCommandEncoder", "GPUDevice.createBuffer", "GPUDevice.createBindGroup", "GPUCommandEncoder.beginRenderPass", "GPUCommandEncoder.beginComputePass", "GPUCommandEncoder.copyBufferToBuffer", "GPUCommandEncoder.clearBuffer",
  "GPUCommandEncoder.finish", "GPUQueue.submit", "GPUQueue.writeBuffer", "GPURenderPassEncoder.draw", "GPURenderPassEncoder.drawIndexed", "GPURenderPassEncoder.drawIndirect",
  "GPURenderPassEncoder.drawIndexedIndirect", "GPURenderPassEncoder.executeBundles", "GPURenderBundleEncoder.draw", "GPURenderBundleEncoder.drawIndexed", "GPURenderBundleEncoder.drawIndirect",
  "GPURenderBundleEncoder.drawIndexedIndirect", "GPURenderBundleEncoder.finish", "GPUComputePassEncoder.dispatchWorkgroups", "GPUComputePassEncoder.dispatchWorkgroupsIndirect",
]);

/**
 * Installs the recorder on the page's global object `g` as `g.__mycoProfile`: `{ supported, wrapped, begin(full), end() }`.
 * `supported` is false where the page has no WebGPU (nothing was wrapped); `wrapped` names each method that was. `end`
 * returns the frame, or null when none was begun: `{ encoders: [{ label, from, to }], submits: [{ from, to }], draws,
 * indirect, dispatches, passes }` in `performance.now()` milliseconds (`to` null for an encoder not finished in the frame),
 * `passes` null but in a full frame, where it is `[{ label, kind, count, draws, indirect, read, gpu, unseen, dispatches, list }]`, one a
 * label, `list` its distinct draws `[indexed, index or vertex count, instances, how many]` (null: written by the GPU).
 */
export function installRecorder(g) {
  const KEY = "__mycoProfile";
  if (!g.GPUDevice || !g.GPUCommandEncoder || !g.GPURenderPassEncoder || !g.GPUQueue) {
    g[KEY] = { supported: false, wrapped: [] };
    return;
  }
  const INDIRECT = 0x100, STORAGE = 0x80;
  const wrapped = [];
  const now = () => g.performance.now();
  const wrap = (type, name, make) => {
    const proto = g[type]?.prototype;
    if (!proto || typeof proto[name] !== "function") return;
    proto[name] = make(proto[name]);
    wrapped.push(`${type}.${name}`);
  };

  let frame = null; // the frame being recorded
  const encoders = new WeakMap(); // GPUCommandEncoder -> its record, when made in a recorded frame
  const passes = new WeakMap(); // pass encoder -> its label's record, in a full frame
  const bundles = new WeakMap(); // GPURenderBundleEncoder or GPURenderBundle -> { draws, indirect, list }
  const shadows = new WeakMap(); // GPUBuffer with INDIRECT usage -> { size, bytes, storage, gpu }

  const passOf = (label, kind) => {
    const key = `${kind}/${label}`;
    let p = frame.passes.get(key);
    if (!p) frame.passes.set(key, (p = { label, kind, count: 0, draws: 0, indirect: 0, read: 0, gpu: 0, unseen: 0, dispatches: 0, list: new Map(), waiting: [] }));
    return p;
  };
  const count = (pass, indexed, n, instances) => {
    const key = `${indexed}/${n}/${instances}`;
    const seen = pass.list.get(key);
    if (seen) seen[3]++;
    else pass.list.set(key, [indexed, n, instances, 1]);
  };
  // The arguments of the indirect draws met since the last submit, as the CPU last wrote them.
  const settle = () => {
    if (!frame?.passes) return;
    for (const pass of frame.passes.values()) {
      for (const d of pass.waiting) {
        const shadow = shadows.get(d.buffer);
        let n = 0, instances = 0;
        if (shadow?.bytes && d.offset + 8 <= shadow.bytes.byteLength) {
          const words = new DataView(shadow.bytes.buffer, d.offset, 8);
          n = words.getUint32(0, true);
          instances = words.getUint32(4, true);
        }
        if (shadow?.gpu) pass.gpu++;
        else if (n) pass.read++;
        else pass.unseen++;
        count(pass, d.indexed, n || null, !n || shadow.gpu ? null : instances);
      }
      pass.waiting.length = 0;
    }
  };

  wrap("GPUDevice", "createBuffer", (original) => function (descriptor) {
    const buffer = original.apply(this, arguments);
    if (descriptor && descriptor.usage & INDIRECT) shadows.set(buffer, { size: Number(descriptor.size), bytes: null, storage: (descriptor.usage & STORAGE) !== 0, gpu: false });
    return buffer;
  });
  wrap("GPUDevice", "createBindGroup", (original) => function (descriptor) {
    for (const entry of descriptor?.entries ?? []) {
      const shadow = shadows.get(entry.resource?.buffer ?? entry.resource); // a GPUBufferBinding, or the buffer itself
      if (shadow?.storage) shadow.gpu = true;
    }
    return original.apply(this, arguments);
  });
  wrap("GPUQueue", "writeBuffer", (original) => function (buffer, at, data, dataOffset, size) {
    const shadow = shadows.get(buffer);
    if (shadow) {
      const view = ArrayBuffer.isView(data), unit = view ? (data.BYTES_PER_ELEMENT ?? 1) : 1;
      const skip = (dataOffset ?? 0) * unit, bytes = size === undefined ? data.byteLength - skip : size * unit;
      shadow.bytes ??= new Uint8Array(shadow.size);
      if (at + bytes <= shadow.size) shadow.bytes.set(new Uint8Array(view ? data.buffer : data, (view ? data.byteOffset : 0) + skip, bytes), at);
    }
    return original.apply(this, arguments);
  });
  wrap("GPUCommandEncoder", "copyBufferToBuffer", (original) => function (source, a, b) {
    const shadow = shadows.get(typeof a === "object" && a ? a : b); // (source, destination, size?) or (source, offset, destination, offset, size)
    if (shadow) shadow.gpu = true;
    return original.apply(this, arguments);
  });
  wrap("GPUCommandEncoder", "clearBuffer", (original) => function (buffer) {
    const shadow = shadows.get(buffer);
    if (shadow) shadow.gpu = true;
    return original.apply(this, arguments);
  });
  wrap("GPUDevice", "createCommandEncoder", (original) => function (descriptor) {
    if (!frame) return original.apply(this, arguments);
    const record = { label: descriptor?.label ?? "", from: now(), to: null };
    const encoder = original.apply(this, arguments);
    encoders.set(encoder, record);
    frame.encoders.push(record);
    return encoder;
  });
  wrap("GPUCommandEncoder", "finish", (original) => function () {
    const commands = original.apply(this, arguments);
    const record = encoders.get(this);
    if (record) record.to = now();
    return commands;
  });
  wrap("GPUQueue", "submit", (original) => function () {
    if (!frame) return original.apply(this, arguments);
    const from = now();
    const r = original.apply(this, arguments);
    frame.submits.push({ from, to: now() });
    settle();
    return r;
  });
  for (const [name, kind] of [["beginRenderPass", "render"], ["beginComputePass", "compute"]]) {
    wrap("GPUCommandEncoder", name, (original) => function (descriptor) {
      const pass = original.apply(this, arguments);
      if (frame?.passes) {
        const record = passOf(descriptor?.label ?? "", kind);
        record.count++;
        passes.set(pass, record);
      }
      return pass;
    });
  }
  const draw = (indexed) => (original) => function (n, instances) {
    if (frame) {
      frame.draws++;
      if (frame.passes) {
        const pass = passes.get(this) ?? passOf("(a pass begun before the frame)", "render");
        pass.draws++;
        count(pass, indexed, n, instances ?? 1);
      }
    }
    return original.apply(this, arguments);
  };
  const drawIndirect = (indexed) => (original) => function (buffer, offset) {
    if (frame) {
      frame.draws++;
      frame.indirect++;
      if (frame.passes) {
        const pass = passes.get(this) ?? passOf("(a pass begun before the frame)", "render");
        pass.draws++;
        pass.indirect++;
        pass.waiting.push({ indexed, buffer, offset });
      }
    }
    return original.apply(this, arguments);
  };
  wrap("GPURenderPassEncoder", "draw", draw(0));
  wrap("GPURenderPassEncoder", "drawIndexed", draw(1));
  wrap("GPURenderPassEncoder", "drawIndirect", drawIndirect(0));
  wrap("GPURenderPassEncoder", "drawIndexedIndirect", drawIndirect(1));
  // A bundle is kept and played over many frames, so what it holds is recorded whenever it is made.
  const held = (encoder) => {
    let b = bundles.get(encoder);
    if (!b) bundles.set(encoder, (b = { draws: 0, indirect: 0, list: [] }));
    return b;
  };
  const bundled = (indexed) => (original) => function (n, instances) {
    const b = held(this);
    b.draws++;
    b.list.push({ indexed, n, instances: instances ?? 1 });
    return original.apply(this, arguments);
  };
  const bundledIndirect = (indexed) => (original) => function (buffer, offset) {
    const b = held(this);
    b.draws++;
    b.indirect++;
    b.list.push({ indexed, buffer, offset });
    return original.apply(this, arguments);
  };
  wrap("GPURenderBundleEncoder", "draw", bundled(0));
  wrap("GPURenderBundleEncoder", "drawIndexed", bundled(1));
  wrap("GPURenderBundleEncoder", "drawIndirect", bundledIndirect(0));
  wrap("GPURenderBundleEncoder", "drawIndexedIndirect", bundledIndirect(1));
  wrap("GPURenderBundleEncoder", "finish", (original) => function () {
    const bundle = original.apply(this, arguments);
    bundles.set(bundle, held(this));
    return bundle;
  });
  wrap("GPURenderPassEncoder", "executeBundles", (original) => function (list) {
    if (!frame) return original.apply(this, arguments);
    const played = Array.from(list); // any iterable: read once here, and handed on
    const pass = frame.passes ? (passes.get(this) ?? passOf("(a pass begun before the frame)", "render")) : null;
    for (const bundle of played) {
      const b = bundles.get(bundle);
      if (!b) continue;
      frame.draws += b.draws;
      frame.indirect += b.indirect;
      if (!pass) continue;
      pass.draws += b.draws;
      pass.indirect += b.indirect;
      for (const d of b.list) {
        if (d.buffer) pass.waiting.push(d);
        else count(pass, d.indexed, d.n, d.instances);
      }
    }
    return original.call(this, played);
  });
  for (const name of ["dispatchWorkgroups", "dispatchWorkgroupsIndirect"]) {
    wrap("GPUComputePassEncoder", name, (original) => function () {
      if (frame) {
        frame.dispatches++;
        if (frame.passes) (passes.get(this) ?? passOf("(a pass begun before the frame)", "compute")).dispatches++;
      }
      return original.apply(this, arguments);
    });
  }

  g[KEY] = {
    supported: true,
    wrapped,
    begin(full) {
      frame = { encoders: [], submits: [], draws: 0, indirect: 0, dispatches: 0, passes: full ? new Map() : null };
    },
    end() {
      if (!frame) return null;
      settle(); // draws whose encoder the frame did not submit
      const f = frame;
      frame = null;
      if (f.passes) f.passes = [...f.passes.values()].map(({ list, waiting, ...p }) => ({ ...p, list: [...list.values()] }));
      return f;
    },
  };
}
