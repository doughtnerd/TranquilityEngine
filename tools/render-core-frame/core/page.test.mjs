// core/page.mjs driven through the interface the page gives (`__mycoCoreCapture`) on a stand-in for WebGPU: classes with
// the members wgpu's web backend calls, made fresh for each test (the capture wraps their prototypes). A copy fills its
// buffer with the source texture's `fill` byte, so what was read back says which texture it came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installCoreCapture } from "./page.mjs";

const RENDER_ATTACHMENT = 0x10, TEXTURE_BINDING = 0x04, COPY_SRC = 0x01;

function fakeGpu() {
  const copies = [], submitted = [];
  class GPUTextureView {}
  class GPUTexture {
    constructor(d) {
      Object.assign(this, { label: d.label ?? "", format: d.format, width: d.size.width, height: d.size.height, sampleCount: d.sampleCount ?? 1, usage: d.usage, fill: d.fill ?? 0, destroyed: false });
    }
    createView() {
      return new GPUTextureView();
    }
    destroy() {
      this.destroyed = true;
    }
  }
  class GPUBuffer {
    constructor(d) {
      Object.assign(this, { size: d.size, usage: d.usage, label: d.label, destroyed: false });
      this.data = new Uint8Array(d.size);
    }
    async mapAsync() {}
    getMappedRange() {
      return this.data.buffer;
    }
    unmap() {}
    destroy() {
      this.destroyed = true;
    }
  }
  class GPURenderPassEncoder {
    end() {}
    setBindGroup() {}
    setViewport() {}
    setPipeline() {}
    draw() {}
  }
  class GPUBindGroup {}
  class GPUCommandEncoder {
    constructor(label) {
      this.label = label;
    }
    beginRenderPass() {
      return new GPURenderPassEncoder();
    }
    copyTextureToBuffer(source, destination, size) {
      copies.push({ texture: source.texture, aspect: source.aspect, buffer: destination.buffer, size, encoder: this });
      destination.buffer.data.fill(source.texture.fill);
    }
    finish() {
      return { encoder: this };
    }
  }
  class GPUDevice {
    constructor() {
      this.waits = 0;
      this.queue = { submit: (list) => submitted.push(...list), onSubmittedWorkDone: async () => void this.waits++ };
    }
    createTexture(d) {
      return new GPUTexture(d);
    }
    createBuffer(d) {
      return new GPUBuffer(d);
    }
    createCommandEncoder(d) {
      return new GPUCommandEncoder(d?.label);
    }
    createBindGroup() {
      return new GPUBindGroup();
    }
  }
  class GPUCanvasContext {
    configure(d) {
      this.config = d;
    }
    getCurrentTexture() {
      return (this.texture ??= new GPUTexture({ format: "bgra8unorm", size: { width: 4, height: 2 }, usage: this.config.usage, fill: 99 }));
    }
  }
  const g = { GPUDevice, GPUTexture, GPUTextureView, GPUCommandEncoder, GPURenderPassEncoder, GPUCanvasContext, GPUMapMode: { READ: 1 }, btoa: (s) => Buffer.from(s, "binary").toString("base64") };
  return { g, copies, submitted };
}

/** The core frame's targets as the frame graph labels them (`graph/compile.rs`: `<creating pass>/target/<name>`). */
function coreTargets(device) {
  const tex = (label, format, fill) => device.createTexture({ label, format, size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill });
  return {
    depth: tex("gbuffer/target/depth", "depth32float", 1),
    normal: tex("gbuffer/target/gbuffer.normal", "rgba16float", 2),
    scene: tex("colour/target/scene_colour", "rgba16float", 3),
    finish: tex("tonemap/target/finish", "rgba8unorm", 4),
    other: tex("tonemap/values/finish", "rgba8unorm", 5), // not a target: a label of another feature
  };
}

/** One core frame: geometry (normal + depth), colour, tone map, present into the canvas. */
function drawFrame(device, t, context) {
  const e = device.createCommandEncoder();
  e.beginRenderPass({ label: "gbuffer", colorAttachments: [{ view: t.normal.createView() }], depthStencilAttachment: { view: t.depth.createView() } }).end();
  e.beginRenderPass({ label: "colour", colorAttachments: [{ view: t.scene.createView() }], depthStencilAttachment: { view: t.depth.createView() } }).end();
  e.beginRenderPass({ label: "tonemap", colorAttachments: [{ view: t.finish.createView() }] }).end();
  e.beginRenderPass({ label: "present", colorAttachments: [{ view: context.getCurrentTexture().createView() }] }).end();
  return e;
}

function setUp() {
  const { g, copies, submitted } = fakeGpu();
  installCoreCapture(g);
  const device = new g.GPUDevice();
  const context = new g.GPUCanvasContext();
  context.configure({ format: "bgra8unorm" });
  return { g, copies, submitted, device, context, t: coreTargets(device), capture: g.__mycoCoreCapture };
}

const firstByte = async (capture, key) => Buffer.from(await capture.read(key), "base64")[0];

test("without WebGPU the capture says it is unsupported", () => {
  const g = {};
  installCoreCapture(g);
  assert.deepEqual(g.__mycoCoreCapture, { supported: false });
});

test("render targets and the canvas can be copied from; others are left alone", () => {
  const { device, context } = setUp();
  assert.equal(device.createTexture({ label: "x/target/y", format: "rgba8unorm", size: { width: 1, height: 1 }, usage: RENDER_ATTACHMENT }).usage, RENDER_ATTACHMENT | COPY_SRC);
  assert.equal(device.createTexture({ format: "rgba8unorm", size: { width: 1, height: 1 }, usage: TEXTURE_BINDING }).usage, TEXTURE_BINDING);
  assert.equal(context.config.usage, RENDER_ATTACHMENT | COPY_SRC);
});

test("the core's targets are found by label, copied at the end of the passes that draw them, the canvas after present", async () => {
  const { copies, device, context, t, capture } = setUp();
  drawFrame(device, t, context); // not armed: nothing is copied
  assert.equal(copies.length, 0);
  capture.arm();
  drawFrame(device, t, context);
  const found = await capture.collect();
  const byKey = Object.fromEntries(found.targets.map((x) => [x.key, x]));
  assert.deepEqual(Object.keys(byKey).sort(), ["surface.canvas", "surface.depth", "surface.finish", "surface.gbuffer.normal", "surface.scene_colour"]);
  assert.equal(byKey["surface.gbuffer.normal"].textureLabel, "gbuffer/target/gbuffer.normal");
  assert.equal(byKey["surface.gbuffer.normal"].identifiedBy, "label");
  assert.equal(byKey["surface.depth"].pass, "colour", "the last pass that draws it in the frame");
  assert.equal(byKey["surface.canvas"].identifiedBy, "the canvas's texture");
  assert.equal(byKey["surface.canvas"].camera, null);
  assert.equal(copies.find((c) => c.texture === t.depth).aspect, "depth-only");
  assert.equal(copies.filter((c) => c.texture === t.other).length, 0, "a label of another feature is not a target");
  assert.deepEqual(found.passes, ["gbuffer", "colour", "tonemap", "present"]);
  assert.deepEqual(found.labelled, ["surface.depth", "surface.finish", "surface.gbuffer.normal", "surface.scene_colour"]);
  assert.ok(found.targets.every((x) => x.set === 0), "every target the shared set's");
  assert.deepEqual(found.views, [], "present drew nothing (no draw call) in this frame");
  assert.equal(device.waits, 1);
  assert.equal(await firstByte(capture, "surface.scene_colour"), 3);
  assert.equal(await firstByte(capture, "surface.finish"), 4);
  assert.equal(await firstByte(capture, "surface.canvas"), 99);
  assert.deepEqual(found.notes, []);
  capture.forget();
  await assert.rejects(capture.read("surface.finish"), /no collected target/);
});

test("disarm keeps the armed frame's copies and copies no later frame; it is not stop", async () => {
  const { copies, device, context, t, capture } = setUp();
  capture.arm();
  drawFrame(device, t, context);
  const armed = copies.length;
  capture.disarm();
  drawFrame(device, t, context);
  assert.equal(copies.length, armed, "a frame after disarm copies nothing");
  const found = await capture.collect();
  assert.equal(found.targets.length, 5);
  assert.equal(await firstByte(capture, "surface.finish"), 4);
  assert.equal(capture.stop, undefined, "captureOneFrame stops only captures with stop");
});

test("a live target no render pass of the capture drew is read after the frame, on its own submitted encoder, and said", async () => {
  const { copies, submitted, device, context, t, capture } = setUp();
  capture.arm();
  const e = device.createCommandEncoder();
  e.beginRenderPass({ label: "present", colorAttachments: [{ view: context.getCurrentTexture().createView() }] }).end();
  const found = await capture.collect();
  assert.deepEqual(found.targets.map((x) => x.key).sort(), ["surface.canvas", "surface.depth", "surface.finish", "surface.gbuffer.normal", "surface.scene_colour"]);
  const late = copies.filter((c) => c.encoder.label === "f6 capture after the frame");
  assert.equal(late.length, 4);
  assert.equal(submitted.length, 4);
  assert.equal(found.targets.find((x) => x.key === "surface.finish").identifiedBy, "label, read after the frame");
  assert.ok(found.notes.includes("surface.finish: drawn in no render pass of the capture; read after the frame"));
  assert.equal(await firstByte(capture, "surface.gbuffer.normal"), t.normal.fill);
});

test("a target made without the right to be copied is left out, and said: only compute writes it", async () => {
  const { copies, device, capture } = setUp();
  device.createTexture({ label: "fogWalk/target/fog.integrated", format: "rgba16float", size: { width: 4, height: 4, depthOrArrayLayers: 4 }, usage: 0x04 | 0x08 });
  capture.arm();
  const found = await capture.collect();
  assert.equal(found.targets.some((x) => x.target === "fog.integrated"), false);
  assert.equal(copies.length, 4, "the four targets of the frame, and no other");
  assert.ok(found.notes.some((n) => n.endsWith("fog.integrated: drawn in no render pass of the capture, and not made to be copied; left out")), found.notes.join("\n"));
});

test("a destroyed target is forgotten; one made again under its label replaces it (a resize)", async () => {
  const { device, t, capture } = setUp();
  t.finish.destroy();
  assert.equal(t.finish.destroyed, true);
  capture.arm();
  assert.equal((await capture.collect()).targets.some((x) => x.key === "surface.finish"), false, "a destroyed texture is never read");
  const bigger = device.createTexture({ label: "tonemap/target/finish", format: "rgba8unorm", size: { width: 8, height: 4 }, usage: RENDER_ATTACHMENT, fill: 44 });
  capture.arm();
  device.createCommandEncoder().beginRenderPass({ label: "tonemap", colorAttachments: [{ view: bigger.createView() }] }).end();
  const found = await capture.collect();
  const finish = found.targets.find((x) => x.key === "surface.finish");
  assert.deepEqual([finish.width, finish.height, finish.bytesPerRow], [8, 4, 256]);
  assert.equal(await firstByte(capture, "surface.finish"), 44);
  // The destroyed texture is not read after the frame in place of the new one.
  assert.equal(found.targets.filter((x) => x.key === "surface.finish").length, 1);
});

test("a frame the core does not make a target for yet (the geometry pass before C7b) leaves it out: nothing is guessed", async () => {
  const { g, copies } = fakeGpu();
  installCoreCapture(g);
  const device = new g.GPUDevice();
  const scene = device.createTexture({ label: "colour/target/scene_colour", format: "rgba16float", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT, fill: 3 });
  const capture = g.__mycoCoreCapture;
  capture.arm();
  device.createCommandEncoder().beginRenderPass({ label: "colour", colorAttachments: [{ view: scene.createView() }] }).end();
  const found = await capture.collect();
  assert.deepEqual(found.targets.map((x) => x.key), ["surface.scene_colour"]);
  assert.equal(copies.length, 1);
});

test("labels: `<pass>/target/<name>` is the shared set's, `<pass>/target.<k>/<name>` own set k's; anything else is no target", async () => {
  const { device, capture } = setUp();
  const tex = (label) => device.createTexture({ label, format: "rgba8unorm", size: { width: 1, height: 1 }, usage: RENDER_ATTACHMENT });
  for (const label of ["tonemap/target.2/finish", "gbuffer/target.12/gbuffer.normal", "tonemap/target.0/finish", "tonemap/target./finish", "tonemap/targets/finish", "tonemap/target.1x/finish", "target.1/finish"]) tex(label);
  capture.arm();
  const found = await capture.collect();
  assert.deepEqual(found.labelled, ["own12.gbuffer.normal", "own2.finish", "surface.depth", "surface.finish", "surface.gbuffer.normal", "surface.scene_colour"]);
  const own = found.targets.find((x) => x.key === "own12.gbuffer.normal");
  assert.deepEqual([own.set, own.target], [12, "gbuffer.normal"]);
});

/**
 * The cameras3d frame on a 40 x 20 canvas: the main view shares the surface's targets, the inset (own set 1) and the
 * overlay (own set 2) have their own, each the size of the camera's texture; present draws the three in the cameras'
 * order, each with the finish it reads bound and a viewport of the camera's rectangle.
 */
function ownSetFrame(g, device, context) {
  const shared = coreTargets(device);
  const tex = (label, format, w, h, fill) => device.createTexture({ label, format, size: { width: w, height: h }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill });
  const own = [1, 2].map((k) => ({ depth: tex(`gbuffer/target.${k}/depth`, "depth32float", 13, 7, 10 * k + 1), scene: tex(`colour/target.${k}/scene_colour`, "rgba16float", 13, 7, 10 * k + 3), finish: tex(`tonemap/target.${k}/finish`, "rgba8unorm", 13, 7, 10 * k + 4) }));
  const e = device.createCommandEncoder();
  drawFrame(device, shared, context).finish();
  for (const o of own) {
    e.beginRenderPass({ label: "gbuffer", colorAttachments: [], depthStencilAttachment: { view: o.depth.createView() } }).end();
    e.beginRenderPass({ label: "colour", colorAttachments: [{ view: o.scene.createView() }], depthStencilAttachment: { view: o.depth.createView() } }).end();
    e.beginRenderPass({ label: "tonemap", colorAttachments: [{ view: o.finish.createView() }] }).end();
  }
  const group = (t) => device.createBindGroup({ label: "present/canvas/finish", entries: [{ binding: 0, resource: t.createView() }] });
  const pass = e.beginRenderPass({ label: "present/canvas/surface", colorAttachments: [{ view: context.getCurrentTexture().createView() }] });
  for (const [finish, viewport] of [[shared.finish, [0, 0, 40, 20]], [own[0].finish, [26.4, 0.6, 12.8, 6.8]], [own[1].finish, [0, 13, 12, 6]]]) {
    pass.setBindGroup(0, group(finish));
    pass.setViewport(...viewport, 0, 1);
    pass.draw(3);
  }
  pass.end();
  return { shared, own };
}

test("own sets: each name's instances are filed by set, and present's draws say which finish each viewport read", async () => {
  const { g, device, context, capture } = setUp();
  capture.arm();
  ownSetFrame(g, device, context);
  const found = await capture.collect();
  const byKey = Object.fromEntries(found.targets.map((x) => [x.key, x]));
  for (const k of [1, 2]) {
    for (const name of ["depth", "scene_colour", "finish"]) {
      const t = byKey[`own${k}.${name}`];
      assert.ok(t, `own${k}.${name}`);
      assert.deepEqual([t.set, t.target, t.width, t.height], [k, name, 13, 7]);
    }
    assert.equal(await firstByte(capture, `own${k}.finish`), 10 * k + 4, "its own texture, not the shared one");
  }
  assert.deepEqual([byKey["surface.finish"].set, byKey["surface.finish"].width], [0, 4]);
  assert.equal(await firstByte(capture, "surface.finish"), 4);
  assert.deepEqual(found.views, [
    { pass: "present/canvas/surface", canvasPass: 1, viewport: [0, 0, 40, 20], reads: ["surface.finish"] },
    { pass: "present/canvas/surface", canvasPass: 1, viewport: [26, 1, 13, 7], reads: ["own1.finish"] },
    { pass: "present/canvas/surface", canvasPass: 1, viewport: [0, 13, 12, 6], reads: ["own2.finish"] },
  ]);
  assert.ok(!found.notes.some((n) => /own\d/.test(n)), "every own target was drawn in the capture");
  // Not armed: no draw is recorded.
  ownSetFrame(g, device, context);
  capture.arm();
  assert.deepEqual((await capture.collect()).views, []);
});

test("the capture works from its source text alone, as the page gets it (no outer name)", async () => {
  const { g } = fakeGpu();
  new Function("g", `(${installCoreCapture.toString()})(g);`)(g);
  const device = new g.GPUDevice();
  const context = new g.GPUCanvasContext();
  context.configure({ format: "bgra8unorm" });
  const t = coreTargets(device);
  g.__mycoCoreCapture.arm();
  drawFrame(device, t, context);
  assert.equal((await g.__mycoCoreCapture.collect()).targets.length, 5);
});
