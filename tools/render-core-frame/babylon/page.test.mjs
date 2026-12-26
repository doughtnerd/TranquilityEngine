// page.mjs driven through the interface the page gives (`__mycoTargetCapture`) on a stand-in for WebGPU: classes with the
// members Babylon's frame calls, made fresh for each test (the capture wraps their prototypes). A copy fills its buffer
// with the source texture's `fill` byte, so what was read back says which texture it came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { configureEngine, installTargetCapture } from "./page.mjs";

const RENDER_ATTACHMENT = 0x10, TEXTURE_BINDING = 0x04, COPY_SRC = 0x01;

function fakeGpu() {
  const copies = [];
  class GPUTextureView {}
  class GPUTexture {
    constructor(d) {
      this.label = d.label ?? "";
      this.format = d.format;
      this.width = d.size.width;
      this.height = d.size.height;
      this.sampleCount = d.sampleCount ?? 1;
      this.usage = d.usage;
      this.fill = d.fill ?? 0;
    }
    createView() {
      return new GPUTextureView();
    }
  }
  class GPUBuffer {
    constructor(d) {
      Object.assign(this, { size: d.size, usage: d.usage, label: d.label, destroyed: false, mapped: false });
      this.data = new Uint8Array(d.size);
    }
    async mapAsync() {
      this.mapped = true;
    }
    getMappedRange() {
      return this.data.buffer;
    }
    unmap() {
      this.mapped = false;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  class GPURenderPassEncoder {
    setBindGroup() {}
    executeBundles() {}
    end() {}
  }
  class GPUCommandEncoder {
    beginRenderPass() {
      return new GPURenderPassEncoder();
    }
    copyTextureToBuffer(source, destination, size) {
      copies.push({ texture: source.texture, aspect: source.aspect, buffer: destination.buffer, bytesPerRow: destination.bytesPerRow, size });
      destination.buffer.data.fill(source.texture.fill);
    }
  }
  class GPURenderBundleEncoder {
    setBindGroup() {}
    finish() {
      return {};
    }
  }
  class GPUDevice {
    constructor() {
      this.submittedWaits = 0;
      this.queue = { onSubmittedWorkDone: async () => void this.submittedWaits++ };
    }
    createTexture(d) {
      return new GPUTexture(d);
    }
    createBuffer(d) {
      return new GPUBuffer(d);
    }
    createCommandEncoder() {
      return new GPUCommandEncoder();
    }
    createBindGroup(d) {
      return { entries: d.entries };
    }
    createRenderBundleEncoder() {
      return new GPURenderBundleEncoder();
    }
  }
  class GPUCanvasContext {
    configure(d) {
      this.config = d;
    }
    getCurrentTexture() {
      return (this.texture ??= new GPUTexture({ label: "", format: "bgra8unorm", size: { width: 4, height: 2 }, usage: this.config.usage, fill: 99 }));
    }
  }
  const g = { GPUDevice, GPUTexture, GPUTextureView, GPUCommandEncoder, GPURenderPassEncoder, GPURenderBundleEncoder, GPUCanvasContext, GPUMapMode: { READ: 1 }, btoa: (s) => Buffer.from(s, "binary").toString("base64") };
  return { g, copies };
}

/** Babylon's label for a frame graph texture (webgpuTextureManager.js `createTexture`). */
const babylonLabel = (name, format) => `BabylonWebGPUDevice0_Texture2D_${name}_InternalUniqueId7_4x2x1_womips_${format}_samples1`;

/** A device and the textures of one camera's frame, as the engine's tasks make them at the `targets` preset. */
function frameTextures(g, { labelled = true } = {}) {
  const device = new g.GPUDevice();
  const tex = (name, format, fill, size = { width: 4, height: 2 }) => device.createTexture({ label: labelled ? babylonLabel(name, format) : babylonLabel(`ldr${fill}`, format), format, size, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill });
  return {
    device,
    viewDepth: tex("ViewDepth", "r32float", 1),
    normal: tex("ViewNormal", "rgba16float", 2),
    velocity: tex("LinearVelocity", "rg16float", 3),
    reflectivity: tex("Reflectivity", "rgba8unorm", 4),
    albedo: tex("Albedo", "rgba8unorm", 5),
    depth: device.createTexture({ label: babylonLabel("geometryDepth0", "depth32float"), format: "depth32float", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill: 6 }),
    colour: device.createTexture({ label: babylonLabel("color0", "rgba16float"), format: "rgba16float", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill: 7 }),
    taa: device.createTexture({ label: babylonLabel("taa0", "rgba16float"), format: "rgba16float", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill: 8 }),
    bloom: device.createTexture({ label: babylonLabel("bloom0", "rgba16float"), format: "rgba16float", size: { width: 2, height: 1 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill: 9 }),
  };
}

/** One engine frame of camera 0: the geometry pass, the render pass, a post pass, and the finish in the canvas's main pass. */
function drawFrame(g, t, context, frame = 1) {
  const encoder = t.device.createCommandEncoder();
  const geometry = encoder.beginRenderPass({
    label: `[${frame}|0] - geometry0 - RenderPass`,
    colorAttachments: [t.viewDepth, t.normal, t.velocity, t.reflectivity, t.albedo].map((x) => ({ view: x.createView() })),
    depthStencilAttachment: { view: t.depth.createView() },
  });
  geometry.end();
  const render = encoder.beginRenderPass({ label: `[${frame}|1] - render0 - RenderPass`, colorAttachments: [{ view: t.colour.createView() }], depthStencilAttachment: { view: t.depth.createView() } });
  render.end();
  const taa = encoder.beginRenderPass({ label: `[${frame}|2] - taa0 - RenderPass`, colorAttachments: [{ view: t.taa.createView() }] });
  taa.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: t.colour.createView() }] }));
  taa.end();
  const main = encoder.beginRenderPass({ label: `[${frame}|3] - MainRenderPass`, colorAttachments: [{ view: context.getCurrentTexture().createView() }] });
  main.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: t.taa.createView() }, { binding: 1, resource: {} }, { binding: 2, resource: t.bloom.createView() }] }));
  main.end();
  return encoder;
}

const setUp = (options) => {
  const { g, copies } = fakeGpu();
  installTargetCapture(g);
  const context = new g.GPUCanvasContext();
  context.configure({ format: "bgra8unorm" });
  return { g, copies, context, t: frameTextures(g, options), capture: g.__mycoTargetCapture };
};

test("without WebGPU the capture says it is unsupported", () => {
  const g = {};
  installTargetCapture(g);
  assert.deepEqual(g.__mycoTargetCapture, { supported: false });
});

test("render targets and the canvas can be copied from; multisampled textures and others are left alone", () => {
  const { g, context } = setUp();
  const device = new g.GPUDevice();
  assert.equal(device.createTexture({ format: "rgba8unorm", size: { width: 1, height: 1 }, usage: RENDER_ATTACHMENT }).usage, RENDER_ATTACHMENT | COPY_SRC);
  assert.equal(device.createTexture({ format: "rgba8unorm", size: { width: 1, height: 1 }, usage: TEXTURE_BINDING }).usage, TEXTURE_BINDING);
  assert.equal(device.createTexture({ format: "rgba8unorm", size: { width: 1, height: 1 }, usage: RENDER_ATTACHMENT, sampleCount: 4 }).usage, RENDER_ATTACHMENT);
  assert.equal(context.config.usage, RENDER_ATTACHMENT | COPY_SRC);
});

test("a frame's targets are found by pass label and texture label, copied at their passes' ends, and read back", async () => {
  const { g, copies, context, t, capture } = setUp();
  drawFrame(g, t, context); // not armed: nothing is copied
  assert.equal(copies.length, 0);
  capture.arm();
  drawFrame(g, t, context, 2);
  const found = await capture.collect();
  const byKey = Object.fromEntries(found.targets.map((x) => [x.key, x]));
  assert.deepEqual(Object.keys(byKey).sort(), ["cam0.canvas", "cam0.depth", "cam0.gbuffer.albedo", "cam0.gbuffer.normal", "cam0.gbuffer.reflectivity", "cam0.gbuffer.velocity", "cam0.gbuffer.view_depth", "cam0.lit_opaque", "cam0.scene_colour"]);
  assert.equal(byKey["cam0.gbuffer.normal"].identifiedBy, "label");
  assert.equal(byKey["cam0.gbuffer.normal"].pass, "[2|0] - geometry0 - RenderPass");
  assert.equal(byKey["cam0.gbuffer.view_depth"].gpuFormat, "r32float");
  assert.equal(byKey["cam0.gbuffer.view_depth"].bytesPerRow, 256);
  assert.equal(byKey["cam0.canvas"].gpuFormat, "bgra8unorm");
  assert.equal(byKey["cam0.canvas"].identifiedBy, "the canvas's texture");
  assert.deepEqual(found.passes, ["geometry0", "render0", "taa0", "main"]);
  assert.equal(copies.find((c) => c.texture === t.depth).aspect, "depth-only");
  assert.equal(t.device.submittedWaits, 1, "the GPU's work is waited for before the buffers are mapped");

  // Each target's bytes came from its own texture (each texture fills a copy with its own byte).
  const firstByte = async (key) => Buffer.from(await capture.read(key), "base64")[0];
  assert.equal(await firstByte("cam0.gbuffer.view_depth"), 1);
  assert.equal(await firstByte("cam0.gbuffer.albedo"), 5);
  assert.equal(await firstByte("cam0.depth"), 6);
  assert.equal(await firstByte("cam0.lit_opaque"), 7);
  assert.equal(await firstByte("cam0.scene_colour"), 8, "the finish's full-size rgba16float input, not the half-size bloom");
  assert.equal(await firstByte("cam0.canvas"), 99);
  assert.equal(found.notes.length, 0);
  capture.forget();
  await assert.rejects(capture.read("cam0.depth"), /no collected target/);
});

test("disarm keeps the armed frame's copies and copies no later frame; it is not stop", async () => {
  const { g, copies, context, t, capture } = setUp();
  capture.arm();
  drawFrame(g, t, context, 2);
  const armed = copies.length;
  capture.disarm();
  t.viewDepth.fill = 42;
  drawFrame(g, t, context, 3);
  assert.equal(copies.length, armed, "a frame after disarm copies nothing");
  const found = await capture.collect();
  assert.equal(found.targets.find((x) => x.key === "cam0.gbuffer.view_depth").pass, "[2|0] - geometry0 - RenderPass");
  assert.equal(Buffer.from(await capture.read("cam0.gbuffer.view_depth"), "base64")[0], 1);
  assert.equal(capture.stop, undefined, "captureOneFrame stops only captures with stop");
});

test("the last pass that writes a target in the frame wins, into one buffer", async () => {
  const { g, copies, context, t, capture } = setUp();
  capture.arm();
  const encoder = drawFrame(g, t, context);
  // The write-back draws into the geometry pass's targets after the frame's first passes (geometryPasses.ts, ADR 0663).
  t.viewDepth.fill = 42;
  encoder.beginRenderPass({ label: "[1|9] - depthWriteBack0 - RenderPass", colorAttachments: [{ view: t.viewDepth.createView() }, { view: t.normal.createView() }], depthStencilAttachment: { view: t.depth.createView() } }).end();
  const found = await capture.collect();
  const depthCopies = copies.filter((c) => c.texture === t.viewDepth);
  assert.equal(depthCopies.length, 2);
  assert.equal(depthCopies[0].buffer, depthCopies[1].buffer);
  assert.equal(Buffer.from(await capture.read("cam0.gbuffer.view_depth"), "base64")[0], 42);
  assert.equal(found.targets.find((x) => x.key === "cam0.gbuffer.view_depth").pass, "[1|9] - depthWriteBack0 - RenderPass");
});

test("a geometry texture carrying another target's label is named by its place and format", async () => {
  const { g, context, t, capture } = setUp({ labelled: false });
  capture.arm();
  drawFrame(g, t, context);
  const found = await capture.collect();
  const named = Object.fromEntries(found.targets.filter((x) => x.key.includes("gbuffer")).map((x) => [x.target, x.identifiedBy]));
  assert.deepEqual(named, { "gbuffer.view_depth": "position", "gbuffer.normal": "position", "gbuffer.velocity": "position", "gbuffer.reflectivity": "position", "gbuffer.albedo": "position" });
  assert.equal(Buffer.from(await capture.read("cam0.gbuffer.reflectivity"), "base64")[0], 4);
});

test("an attachment that can't be named by label or place is a note, not a guess", async () => {
  const { g, capture } = setUp();
  const device = new g.GPUDevice();
  const tex = (format, fill) => device.createTexture({ label: `other${fill}`, format, size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT, fill });
  const a = tex("r32float", 1), b = tex("rgba16float", 2), c = tex("rgba8unorm", 3);
  capture.arm();
  device.createCommandEncoder().beginRenderPass({ label: "[1|0] - geometry1 - RenderPass", colorAttachments: [a, b, c].map((x) => ({ view: x.createView() })) }).end();
  const found = await capture.collect();
  assert.deepEqual(found.targets.map((x) => x.key), ["cam1.gbuffer.view_depth"]);
  assert.equal(found.notes.length, 2);
  assert.match(found.notes[0], /attachment 1 of geometry1 \(rgba16float, "other2"\) could not be named/);
});

test("a target whose size changes within a capture is a note and its buffer is made again", async () => {
  const { g, context, t, capture } = setUp();
  capture.arm();
  drawFrame(g, t, context);
  const small = t.device.createTexture({ label: babylonLabel("color0", "rgba16float"), format: "rgba16float", size: { width: 2, height: 2 }, usage: RENDER_ATTACHMENT, fill: 1 });
  t.device.createCommandEncoder().beginRenderPass({ label: "[2|1] - render0 - RenderPass", colorAttachments: [{ view: small.createView() }] }).end();
  const found = await capture.collect();
  assert.ok(found.notes.some((n) => /cam0.lit_opaque changed from 4x2 rgba16float to 2x2 rgba16float/.test(n)));
  assert.equal(found.targets.find((x) => x.key === "cam0.lit_opaque").width, 2);
});

test("a finish pass drawing to a texture gives the finish and the scene colour of its camera", async () => {
  const { g, t, capture } = setUp();
  const ldr = t.device.createTexture({ label: babylonLabel("ldr1", "rgba8unorm"), format: "rgba8unorm", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT, fill: 11 });
  capture.arm();
  const pass = t.device.createCommandEncoder().beginRenderPass({ label: "[1|5] - finish1 - RenderPass", colorAttachments: [{ view: ldr.createView() }] });
  const bundle = t.device.createRenderBundleEncoder();
  bundle.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: t.taa.createView() }] }));
  pass.executeBundles([bundle.finish()]);
  pass.end();
  const found = await capture.collect();
  assert.deepEqual(found.targets.map((x) => x.key).sort(), ["cam1.finish", "cam1.scene_colour"]);
  assert.equal(Buffer.from(await capture.read("cam1.scene_colour"), "base64")[0], 8, "through a render bundle's bind group too");
});

test("both functions work from their source text alone, as the page gets them (no outer name)", async () => {
  const { g, copies } = fakeGpu();
  new Function("g", `(${installTargetCapture.toString()})(g);`)(g);
  const context = new g.GPUCanvasContext();
  context.configure({ format: "bgra8unorm" });
  const t = frameTextures(g);
  g.__mycoTargetCapture.arm();
  drawFrame(g, t, context);
  assert.equal((await g.__mycoTargetCapture.collect()).targets.length, 9);
  assert.ok(copies.length >= 9);
  const { engine } = fakeEngine();
  const r = new Function("engine", `return (${configureEngine.toString()})(engine, ${JSON.stringify({ tier: "Ultra", gi: false, post: "targets" })});`)(engine);
  assert.equal(r.quality, "Ultra");
});

test("arming again drops the last capture's buffers", async () => {
  const { g, context, t, capture } = setUp();
  capture.arm();
  drawFrame(g, t, context);
  await capture.collect();
  capture.arm();
  const found = await capture.collect();
  assert.deepEqual(found.targets, []);
  assert.deepEqual(found.passes, []);
});

// --- configureEngine --------------------------------------------------------------------------------------------------

function fakeEngine({ withPost = true } = {}) {
  class Component {
    enabled = true;
  }
  class PostProcessing extends Component {
    bloom = true;
    ambientOcclusion = true;
    vignette = true;
    screenSpaceReflections = false;
    screenSpaceGI = false;
    depthOfField = false;
    motionBlur = true;
    exposureMode = "automatic";
    filmGrain = "fine";
    toneMapping = "agx";
  }
  class Camera {}
  const node = { components: [], getComponent: (type) => node.components.find((c) => c instanceof type) ?? null, addComponent: (type) => (node.components.push(new type()), node.components.at(-1)) };
  if (withPost) node.components.push(new PostProcessing());
  const camera = Object.assign(new Camera(), { gameObject: node });
  const Graphics = { quality: "Medium", globalIllumination: true, renderCore: { extraction: false, cascades: false, frame: false, version: 3 } };
  return { node, engine: { Graphics, Camera, getComponentClass: (id) => (id === "engine.PostProcessing" ? PostProcessing : null), GameObject: { findObjectsOfType: (type) => (type === Camera ? [camera] : []) } } };
}

test("the targets preset asks every camera for AO, SSR and SSGI and nothing that draws after the render pass", () => {
  const { engine, node } = fakeEngine();
  const r = configureEngine(engine, { tier: "Ultra", gi: false, post: "targets" });
  assert.equal(r.quality, "Ultra");
  assert.equal(r.gi, false);
  assert.deepEqual(r.switches, { extraction: false, cascades: false, frame: false });
  const pp = node.components[0];
  assert.deepEqual([pp.ambientOcclusion, pp.screenSpaceReflections, pp.screenSpaceGI], [true, true, true]);
  assert.deepEqual([pp.bloom, pp.vignette, pp.motionBlur, pp.depthOfField], [false, false, false, false]);
  assert.equal(pp.exposureMode, "manual");
  assert.equal(pp.filmGrain, "off");
  assert.equal("panini" in pp, false, "a field the component lacks is not added");
  assert.deepEqual(r.post, [{ camera: 0, enabled: true, toneMapping: "agx", ambientOcclusion: true, screenSpaceReflections: true, screenSpaceGI: true, bloom: false }]);
});

test("the flat preset keeps the component and its tone mapping with every effect off, AO, SSR and SSGI too; a tier already running is not set again", () => {
  const { engine, node } = fakeEngine();
  let sets = 0;
  let quality = "Harness";
  Object.defineProperty(engine.Graphics, "quality", { get: () => quality, set: (v) => void ((quality = v), sets++) });
  const r = configureEngine(engine, { tier: "Harness", gi: false, post: "flat" });
  const pp = node.components[0];
  assert.equal(pp.enabled, true);
  assert.deepEqual([pp.ambientOcclusion, pp.screenSpaceReflections, pp.screenSpaceGI, pp.bloom, pp.vignette, pp.motionBlur], [false, false, false, false, false, false]);
  assert.equal(pp.exposureMode, "manual");
  assert.equal(r.post[0].toneMapping, "agx");
  assert.equal(sets, 0);
  configureEngine(engine, { tier: null, gi: false, post: "flat" });
  assert.equal(sets, 0, "no tier asked: the page's own is kept");
});

// --- The scene colour's rule (task F6): recorded pass sequences ---------------------------------------------------------

/** Wave 2's frame at Ultra: the upscaler's output is what the finish samples in one main pass; another main pass samples none. */
function upscaledFrame(g, t, context, { uiFirst = true } = {}) {
  const upscaled = t.device.createTexture({ label: babylonLabel("upscale0_output", "rgba16float"), format: "rgba16float", size: { width: 4, height: 2 }, usage: RENDER_ATTACHMENT | TEXTURE_BINDING, fill: 21 });
  const lut = t.device.createTexture({ label: babylonLabel("identity", "rgba16float"), format: "rgba16float", size: { width: 4, height: 2 }, usage: TEXTURE_BINDING, fill: 22 });
  const encoder = t.device.createCommandEncoder();
  encoder.beginRenderPass({ label: "[1|1] - render0 - RenderPass", colorAttachments: [{ view: t.colour.createView() }] }).end();
  const up = encoder.beginRenderPass({ label: "[1|2] - upscale0 - RenderPass", colorAttachments: [{ view: upscaled.createView() }] });
  up.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: t.colour.createView() }] }));
  up.end();
  const canvas = () => [{ view: context.getCurrentTexture().createView() }];
  if (uiFirst) encoder.beginRenderPass({ label: "[1|3] - MainRenderPass", colorAttachments: canvas() }).end(); // a clear: samples nothing
  const finish = encoder.beginRenderPass({ label: "[1|4] - MainRenderPass", colorAttachments: canvas() });
  // The finish's own lookup table is bound too, at the same size: written by no pass of the frame.
  finish.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: lut.createView() }, { binding: 1, resource: upscaled.createView() }] }));
  finish.end();
  return { encoder, upscaled, lut, canvas };
}

test("scene colour: a main pass that samples nothing is no problem; the finish's source is the candidate this capture drew", async () => {
  const { g, context, t, capture } = setUp();
  capture.arm();
  upscaledFrame(g, t, context);
  const found = await capture.collect();
  assert.deepEqual(found.notes, [], "wave 2's four problems came from the main pass that samples nothing");
  const scene = found.targets.find((x) => x.key === "cam0.scene_colour");
  assert.equal(scene.textureLabel, babylonLabel("upscale0_output", "rgba16float"));
  assert.equal(Buffer.from(await capture.read("cam0.scene_colour"), "base64")[0], 21, "not the same-sized lookup table no pass drew");
});

test("scene colour: the texture first taken is kept when a later main pass samples another (a UI layer); a later frame copies it again", async () => {
  const { g, copies, context, t, capture } = setUp();
  capture.arm();
  const { encoder, upscaled, canvas } = upscaledFrame(g, t, context, { uiFirst: false });
  const ui = encoder.beginRenderPass({ label: "[1|5] - MainRenderPass", colorAttachments: canvas() });
  ui.setBindGroup(0, t.device.createBindGroup({ entries: [{ binding: 0, resource: t.taa.createView() }] }));
  ui.end();
  upscaledFrame(g, t, context); // the capture's second engine frame
  const found = await capture.collect();
  assert.equal(found.targets.find((x) => x.key === "cam0.scene_colour").textureLabel, babylonLabel("upscale0_output", "rgba16float"));
  assert.ok(copies.some((c) => c.texture === upscaled));
  assert.equal(copies.filter((c) => c.texture === t.taa).length, 0);
  assert.deepEqual(found.notes, []);
});

test("scene colour: a capture in which no pass that draws the finish sampled one says so once", async () => {
  const { g, context, t, capture } = setUp();
  capture.arm();
  for (let i = 0; i < 3; i++) t.device.createCommandEncoder().beginRenderPass({ label: `[1|${i}] - MainRenderPass`, colorAttachments: [{ view: context.getCurrentTexture().createView() }] }).end();
  const found = await capture.collect();
  assert.deepEqual(found.notes, ["cam0.scene_colour: no pass that draws the finish sampled an rgba16float texture"]);
  assert.equal(found.targets.some((x) => x.target === "scene_colour"), false);
});

test("a camera without PostProcessing gets one under the targets preset; off disables it; scene leaves it", () => {
  const bare = fakeEngine({ withPost: false });
  const r = configureEngine(bare.engine, { tier: "Ultra", gi: false, post: "targets" });
  assert.equal(bare.node.components.length, 1);
  assert.match(r.notes[0], /camera 0 had no PostProcessing: one was added/);
  const off = fakeEngine();
  configureEngine(off.engine, { tier: "High", gi: true, post: "off" });
  assert.equal(off.node.components[0].enabled, false);
  assert.equal(off.engine.Graphics.globalIllumination, true);
  const scene = fakeEngine();
  configureEngine(scene.engine, { tier: "High", gi: false, post: "scene" });
  assert.equal(scene.node.components[0].bloom, true);
});
