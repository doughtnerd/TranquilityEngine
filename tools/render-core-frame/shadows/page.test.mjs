// shadows/page.mjs driven through the interface the page gives (`__mycoShadowCapture`, `captureOneFrame`, `applyStep`,
// `shadowScene`) on stand-ins for WebGPU and for the public `myco` API, made fresh for each test. A copy to a buffer
// fills it with the source texture's `fill` byte plus the layer, so what was read back says which layer it came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyStep, captureOneFrame, installFrameLog, installShadowCapture, shadowScene } from "./page.mjs";
import { layerState } from "./lib.mjs";

const RENDER_ATTACHMENT = 0x10, TEXTURE_BINDING = 0x04, COPY_SRC = 0x01, COPY_DST = 0x02;

function fakeGpu(frameCount = { n: 7 }) {
  const copies = [], submitted = [];
  class GPUTextureView {
    constructor(texture, d) {
      this.texture = texture;
      this.d = d;
    }
  }
  class GPUTexture {
    constructor(d) {
      const size = Array.isArray(d.size) ? { width: d.size[0], height: d.size[1], depthOrArrayLayers: d.size[2] ?? 1 } : d.size;
      Object.assign(this, { label: d.label ?? "", format: d.format, width: size.width, height: size.height, depthOrArrayLayers: size.depthOrArrayLayers ?? 1, sampleCount: d.sampleCount ?? 1, usage: d.usage, fill: d.fill ?? 0 });
    }
    createView(d) {
      return new GPUTextureView(this, d);
    }
    destroy() {
      this.destroyed = true;
    }
  }
  class GPUBuffer {
    constructor(d) {
      Object.assign(this, { size: d.size, usage: d.usage, label: d.label });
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
    setBindGroup() {}
    draw() {}
    drawIndexed() {}
    executeBundles() {}
    end() {}
  }
  // Babylon records its draws into render bundles and runs them when a pass ends.
  class GPURenderBundleEncoder {
    setBindGroup() {}
    draw() {}
    drawIndexed() {}
    finish() {
      return { bundle: true };
    }
  }
  class GPUCommandEncoder {
    constructor(label) {
      this.label = label;
    }
    beginRenderPass() {
      return new GPURenderPassEncoder();
    }
    copyTextureToBuffer(source, destination, size) {
      copies.push({ texture: source.texture, aspect: source.aspect, origin: source.origin, size, encoder: this });
      destination.buffer.data.fill(source.texture.fill + (source.origin?.z ?? 0));
    }
    copyTextureToTexture() {}
    finish() {
      return { encoder: this };
    }
  }
  class GPUDevice {
    constructor() {
      this.queue = { submit: (list) => submitted.push(...list), onSubmittedWorkDone: async () => {} };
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
    createBindGroup(d) {
      return { entries: d.entries };
    }
    createRenderBundleEncoder() {
      return new GPURenderBundleEncoder();
    }
  }
  const frames = [];
  const g = {
    GPUDevice,
    GPUTexture,
    GPUTextureView,
    GPUCommandEncoder,
    GPURenderPassEncoder,
    GPURenderBundleEncoder,
    GPUMapMode: { READ: 1 },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    __myco: { Time: { get frameCount() { return frameCount.n; } } },
    requestAnimationFrame: (f) => frames.push(f),
  };
  return { g, copies, submitted, frames, frameCount };
}

const usage = RENDER_ATTACHMENT | TEXTURE_BINDING;
const firstByte = async (capture, key) => Buffer.from(await capture.read(key), "base64")[0];

/** Babylon's maps as its WebGPU texture helper labels them (shadows/page.mjs head). */
function babylonMaps(device) {
  const tex = (label, format, layers, fill) => device.createTexture({ label, format, size: [8, 8, layers], usage, fill });
  return {
    cascades: tex("BabylonWebGPUDevice0_Texture2D_DepthStencilForCSMShadowGenerator-light:Sun_InternalUniqueId12_8x8x4_womips_depth32float_samples1", "depth32float", 4, 10),
    csmColour: tex("BabylonWebGPUDevice0_Texture2D_light:Sun_CSMShadowMap_InternalUniqueId11_8x8x4_womips_rgba16float_samples1", "rgba16float", 4, 90),
    spot: tex("BabylonWebGPUDevice0_Texture2D_DepthStencilForShadowGenerator-light:Spot Lamp_InternalUniqueId20_8x8x1_womips_depth32float_samples1", "depth32float", 1, 30),
    spotColour: tex("BabylonWebGPUDevice0_Texture2D_light:Spot Lamp_shadowMap_InternalUniqueId19_8x8x1_womips_rgba16float_samples1", "rgba16float", 1, 91),
    point: tex("BabylonWebGPUDevice0_TextureCube_light:Bulb_shadowMap_InternalUniqueId30_8x8x6_womips_rgba16float_samples1", "rgba16float", 6, 50),
    pointDepth: tex("BabylonWebGPUDevice0_Texture2D_DepthStencilForShadowGenerator-light:Bulb_InternalUniqueId31_8x8x6_womips_depth32float_samples1", "depth32float", 6, 92),
    pointCache: tex("BabylonWebGPUDevice0_TextureCube_light:Bulb_shadowMap_static_InternalUniqueId32_8x8x6_womips_rgba16float_samples1", "rgba16float", 6, 93),
    cascadeCache: device.createTexture({ label: "myco cascade 1 depth", format: "depth32float", size: [8, 8], usage: COPY_DST | TEXTURE_BINDING }),
  };
}

function setUp(arm = "babylon") {
  const env = fakeGpu();
  installShadowCapture(env.g, arm);
  const device = new env.g.GPUDevice();
  return { ...env, device, capture: env.g.__mycoShadowCapture };
}

test("without WebGPU the shadow capture says it is unsupported", () => {
  const g = {};
  installShadowCapture(g, "core");
  assert.deepEqual(g.__mycoShadowCapture, { supported: false });
});

test("Babylon's maps are found by label: each cascaded sun's depth array, each spot's depth, each point light's cube; their colours, caches and a point's depth are not", async () => {
  const { device, capture, copies } = setUp("babylon");
  const t = babylonMaps(device);
  assert.equal(t.cascades.usage, usage | COPY_SRC, "a map can be copied from");
  capture.arm();
  const found = await capture.collect();
  const keys = found.layers.map((l) => l.key).sort();
  assert.deepEqual(keys, [
    "shadow.cascades.light:Sun.layer0", "shadow.cascades.light:Sun.layer1", "shadow.cascades.light:Sun.layer2", "shadow.cascades.light:Sun.layer3",
    "shadow.point.light:Bulb.layer0", "shadow.point.light:Bulb.layer1", "shadow.point.light:Bulb.layer2", "shadow.point.light:Bulb.layer3", "shadow.point.light:Bulb.layer4", "shadow.point.light:Bulb.layer5",
    "shadow.spot.light:Spot Lamp.layer0",
  ]);
  const sun = found.layers.find((l) => l.key === "shadow.cascades.light:Sun.layer2");
  assert.deepEqual([sun.map, sun.light, sun.layer, sun.layers, sun.gpuFormat, sun.width, sun.bytesPerRow], ["shadow.cascades", "Sun", 2, 4, "depth32float", 8, 256]);
  assert.equal(await firstByte(capture, "shadow.cascades.light:Sun.layer2"), 12, "layer 2 of the array, read at its own origin");
  assert.equal(await firstByte(capture, "shadow.point.light:Bulb.layer5"), 55);
  assert.equal(copies.find((c) => c.texture === t.cascades).aspect, "depth-only");
  assert.equal(copies.find((c) => c.texture === t.point).aspect, "all");
  assert.ok(copies.every((c) => c.size.depthOrArrayLayers === 1));
  assert.deepEqual(found.labelled.length, 3);
});

test("the core's maps are found by the frame graph's labels; the caches and the point faces' depth are not read", async () => {
  const { device, capture } = setUp("core");
  const tex = (label, format, layers, fill) => device.createTexture({ label, format, size: { width: 4, height: 4, depthOrArrayLayers: layers }, usage, fill });
  tex("shadows/target/shadow.cascades", "depth32float", 8, 0);
  tex("shadows/target/shadow.cascades.saved", "depth32float", 2, 0);
  tex("local_shadows/target/shadow.spot", "depth32float", 1, 0);
  tex("local_shadows/target/shadow.point", "rgba16float", 6, 0);
  tex("local_shadows/target/shadow.point.depth", "depth32float", 1, 0);
  tex("local_shadows/target/shadow.point.saved", "rgba16float", 6, 0);
  tex("gbuffer/target/depth", "depth32float", 1, 0);
  capture.arm();
  const found = await capture.collect();
  const count = (map) => found.layers.filter((l) => l.map === map).length;
  assert.deepEqual([count("shadow.cascades"), count("shadow.spot"), count("shadow.point"), found.layers.length], [8, 1, 6, 15]);
  assert.ok(found.layers.every((l) => l.light === null));
  assert.ok(found.layers.some((l) => l.key === "shadow.cascades.layer7"));
});

test("C20: the core's local maps an array a size class; the class's depth buffer and cache are not read", async () => {
  const { device, capture } = setUp("core");
  const tex = (label, format, layers) => device.createTexture({ label, format, size: { width: 4, height: 4, depthOrArrayLayers: layers }, usage, fill: 0 });
  tex("shadows/target/shadow.cascades", "depth32float", 4);
  tex("local_shadows/target/shadow.spot.512", "depth32float", 2);
  tex("local_shadows/target/shadow.spot.1024", "depth32float", 1);
  tex("local_shadows/target/shadow.point.256", "rgba16float", 6);
  tex("local_shadows/target/shadow.point.256.depth", "depth32float", 1);
  tex("local_shadows/target/shadow.point.256.saved", "rgba16float", 6);
  capture.arm();
  const found = await capture.collect();
  const keys = found.layers.map((l) => l.key).sort();
  assert.deepEqual(keys.filter((k) => !k.startsWith("shadow.cascades")), ["shadow.point.256.layer0", "shadow.point.256.layer1", "shadow.point.256.layer2", "shadow.point.256.layer3", "shadow.point.256.layer4", "shadow.point.256.layer5", "shadow.spot.1024.layer0", "shadow.spot.512.layer0", "shadow.spot.512.layer1"]);
  assert.equal(new Set(keys).size, keys.length, "a key a layer, the classes apart");
  const spot = found.layers.find((l) => l.key === "shadow.spot.512.layer1");
  assert.deepEqual([spot.map, spot.sizeClass, spot.layers], ["shadow.spot", 512, 2]);
  assert.equal(found.layers.find((l) => l.key === "shadow.cascades.layer0").sizeClass, null);
});

test("a layer's draws, restores and saves are recorded with the engine frame, and say redrawn, restored or left", async () => {
  const { device, capture, frameCount } = setUp("babylon");
  const t = babylonMaps(device);
  const layerView = (texture, layer) => texture.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1 });
  const e = device.createCommandEncoder();
  capture.arm();
  // Cascade 0 drawn again from a cleared layer, saved, then a mover drawn over it.
  e.beginRenderPass({ label: "[3|1] - light:Sun_CSMShadowMap - RenderPass", colorAttachments: [], depthStencilAttachment: { view: layerView(t.cascades, 0), depthLoadOp: "clear" } }).end();
  e.copyTextureToTexture({ texture: t.cascades, origin: [0, 0, 0] }, { texture: t.cascadeCache }, [8, 8, 1]);
  e.beginRenderPass({ label: "[3|2] - light:Sun_CSMShadowMap - RenderPass", depthStencilAttachment: { view: layerView(t.cascades, 0), depthLoadOp: "load" } }).end();
  // Cascade 1 restored by Babylon's restore pass, then its mover drawn.
  e.beginRenderPass({ label: "myco cascade restore", colorAttachments: [], depthStencilAttachment: { view: layerView(t.cascades, 1), depthLoadOp: "load" } }).end();
  e.beginRenderPass({ label: "[3|4] - light:Sun_CSMShadowMap - RenderPass", depthStencilAttachment: { view: layerView(t.cascades, 1), depthLoadOp: "load" } }).end();
  // Point face +Z (layer 4): a pass that loads it and samples the cache cube, then a mover drawn: both draw over the face.
  const group = device.createBindGroup({ entries: [{ binding: 0, resource: t.pointCache.createView({ dimension: "cube" }) }] });
  const restore = e.beginRenderPass({ label: "[3|5] - light:Bulb_shadowMap - RenderPass", colorAttachments: [{ view: layerView(t.point, 4), loadOp: "load" }], depthStencilAttachment: { view: layerView(t.pointDepth, 4), depthLoadOp: "clear" } });
  restore.setBindGroup(0, group);
  restore.end();
  e.beginRenderPass({ label: "[3|6] - light:Bulb_shadowMap - RenderPass", colorAttachments: [{ view: layerView(t.point, 4), loadOp: "load" }] }).end();
  capture.stop();
  // After the stop nothing is recorded (another frame's draws).
  frameCount.n = 8;
  e.beginRenderPass({ label: "later", depthStencilAttachment: { view: layerView(t.cascades, 3), depthLoadOp: "clear" } }).end();
  const found = await capture.collect();
  const state = (key) => layerState(found.layers.find((l) => l.key === key).events);
  assert.deepEqual(state("shadow.cascades.light:Sun.layer0"), { state: "redrawn", movers: true, saved: true, frames: [7] });
  assert.deepEqual(state("shadow.cascades.light:Sun.layer1"), { state: "restored", movers: true, saved: false, frames: [7] });
  assert.deepEqual(state("shadow.cascades.light:Sun.layer3"), { state: "left", movers: false, saved: false, frames: [] });
  assert.deepEqual(state("shadow.point.light:Bulb.layer4"), { state: "drawn over", movers: true, saved: false, frames: [7] });
  assert.equal(state("shadow.point.light:Bulb.layer0").state, "left");
  assert.deepEqual(found.frames, [7]);
});

test("the core's copy back from its cache restores a layer; a whole-array view draws every layer", async () => {
  const { device, capture } = setUp("core");
  const tex = (label, format, layers) => device.createTexture({ label, format, size: { width: 4, height: 4, depthOrArrayLayers: layers }, usage });
  const cascades = tex("shadows/target/shadow.cascades", "depth32float", 4);
  const saved = tex("shadows/target/shadow.cascades.saved", "depth32float", 2);
  const e = device.createCommandEncoder();
  capture.arm();
  e.copyTextureToTexture({ texture: saved, origin: { x: 0, y: 0, z: 1 } }, { texture: cascades, origin: { x: 0, y: 0, z: 2 } }, { width: 4, height: 4, depthOrArrayLayers: 1 });
  e.beginRenderPass({ label: "clear all", depthStencilAttachment: { view: cascades.createView(), depthLoadOp: "clear" } }).end();
  const found = await capture.collect();
  const layer = (n) => found.layers.find((l) => l.key === `shadow.cascades.layer${n}`);
  assert.deepEqual(layer(2).events.map((x) => x.op), ["restore", "draw"]);
  assert.equal(layer(2).events[0].fromCache, true);
  assert.equal(layerState(layer(2).events).state, "redrawn", "a clear after the restore draws it again");
  assert.deepEqual([0, 1, 3].map((n) => layerState(layer(n).events).state), ["redrawn", "redrawn", "redrawn"]);
});

test("captureOneFrame arms in one animation frame callback and stops in the next: one engine frame between", async () => {
  const { g, frames, frameCount } = fakeGpu();
  const calls = [];
  g.__a = { arm: () => calls.push("arm a"), stop: () => calls.push("stop a") };
  g.__b = { arm: () => calls.push("arm b") }; // no stop: collected later
  const done = captureOneFrame(g, ["__a", "__b"], () => (calls.push("act"), "acted"));
  assert.equal(frames.length, 1);
  frames.shift()(); // the callback after the engine's frame 7
  assert.deepEqual(calls, ["arm a", "arm b", "act"]);
  frameCount.n = 8; // the engine draws frame 8, armed
  frames.shift()();
  assert.deepEqual(calls, ["arm a", "arm b", "act", "stop a"]);
  assert.deepEqual(await done, { before: 7, after: 8, acted: "acted" });
});

test("applyStep moves the shadowed local lights away and back, the cameras away, and the movers by whole steps from where they first stood", () => {
  const node = (name, p) => ({ name, transform: { _p: p, get position() { const [x, y, z] = this._p; return { x, y, z }; }, set position(v) { this._p = [...v]; } } });
  class Light {}
  class Camera {}
  class MeshRenderer {}
  const light = (name, type, castShadows, p) => Object.assign(new Light(), { type, castShadows, gameObject: node(name, p) });
  const lights = [light("Sun", "directional", true, [0, 6, 0]), light("Spot", "spot", true, [1, 4, -16]), light("Bulb", "point", true, [-2, 1.5, -16]), light("Lamp", "point", false, [5, 1, 5])];
  const cameras = [Object.assign(new Camera(), { gameObject: node("Camera", [0, 2.5, -8]) })];
  const renderers = [Object.assign(new MeshRenderer(), { gameObject: node("mover-sun", [1, 0.5, 2]) }), Object.assign(new MeshRenderer(), { gameObject: node("still", [3, 0.5, 2]) })];
  const engine = { Light, Camera, MeshRenderer, GameObject: { findObjectsOfType: (T) => (T === Light ? lights : T === Camera ? cameras : renderers) } };
  delete globalThis.__mycoHarnessBases;
  const offsets = { camera: [0, 0, -60], light: [0, 30, 0] };
  const step = (a) => applyStep(engine, { away: null, move: null, delta: [0.15, 0, 0.1], movers: "mover", offsets, ...a });
  assert.deepEqual(step({ away: true }), ["light Spot", "light Bulb", "camera Camera"]);
  assert.deepEqual(lights[1].gameObject.transform._p, [1, 34, -16]);
  assert.deepEqual(lights[0].gameObject.transform._p, [0, 6, 0], "a sun's position casts nothing");
  assert.deepEqual(lights[3].gameObject.transform._p, [5, 1, 5], "a light that casts no shadow stays");
  assert.deepEqual(cameras[0].gameObject.transform._p, [0, 2.5, -68]);
  assert.deepEqual(step({ away: false }), ["light Spot", "light Bulb"]);
  assert.deepEqual(lights[2].gameObject.transform._p, [-2, 1.5, -16]);
  step({ move: 2 });
  assert.deepEqual(renderers[0].gameObject.transform._p.map((v) => Math.round(v * 1e6) / 1e6), [1.3, 0.5, 2.2]);
  assert.deepEqual(renderers[1].gameObject.transform._p, [3, 0.5, 2]);
  step({ move: 0 });
  assert.deepEqual(renderers[0].gameObject.transform._p, [1, 0.5, 2]);
  delete globalThis.__mycoHarnessBases;
});

test("shadowScene lists the World's lights and the tier's shadow settings through the public API", () => {
  class Light {}
  const l = Object.assign(new Light(), { type: "spot", castShadows: true, enabled: true, isActiveAndEnabled: true, sun: false, intensity: 2, color: { r: 1, g: 0.5, b: 0.25, a: 1 }, gameObject: { name: "Spot" } });
  const engine = { Light, GameObject: { findObjectsOfType: () => [l] }, Graphics: { tier: { name: "HarnessShadows", shadows: "medium", shadowCascades: 4, cascadedLights: 4, shadowDistance: 40, virtualShadows: false, softShadows: false } } };
  assert.deepEqual(shadowScene(engine), { lights: [{ name: "Spot", type: "spot", castShadows: true, enabled: true, sun: false, intensity: 2, color: { r: 1, g: 0.5, b: 0.25 } }], tier: { name: "HarnessShadows", shadows: "medium", shadowCascades: 4, cascadedLights: 4, shadowDistance: 40, virtualShadows: false, softShadows: false } });
});

test("the capture works from its source text alone, as the page gets it (no outer name)", async () => {
  const { g } = fakeGpu();
  new Function("g", `(${installShadowCapture.toString()})(g, "core");`)(g);
  const device = new g.GPUDevice();
  device.createTexture({ label: "s/target/shadow.spot", format: "depth32float", size: { width: 4, height: 4, depthOrArrayLayers: 2 }, usage });
  g.__mycoShadowCapture.arm();
  assert.equal((await g.__mycoShadowCapture.collect()).layers.length, 2);
});

test("Babylon's point map is the unnamed 6-layer colour target drawn with the light's depth cube; its cache is the target a pass fills while sampling it", async () => {
  const { device, capture } = setUp("babylon");
  const tex = (label, format, layers) => device.createTexture({ label, format, size: [8, 8, layers], usage });
  // As Babylon's helper labels them: the cube RTT's texture carries no name; its depth cube does.
  const cube = tex("BabylonWebGPUDevice0_TextureCube_InternalUniqueId30_8x8x6_womips_rgba16float_samples1", "rgba16float", 6);
  const depth = tex("BabylonWebGPUDevice0_TextureCube_DepthStencilForShadowGenerator-light:Bulb_InternalUniqueId31_8x8x6_womips_depth32float_samples1", "depth32float", 6);
  const cache = tex("BabylonWebGPUDevice0_TextureCube_InternalUniqueId32_8x8x6_womips_rgba16float_samples1", "rgba16float", 6);
  const other = tex("BabylonWebGPUDevice0_TextureCube_InternalUniqueId33_8x8x6_womips_rgba16float_samples1", "rgba16float", 6); // an environment cube
  const face = (t, f) => t.createView({ dimension: "2d", baseArrayLayer: f, arrayLayerCount: 1 });
  const e = device.createCommandEncoder();
  // Before anything draws it nothing names it.
  capture.arm();
  assert.equal((await capture.collect()).layers.length, 0);
  // Warm-up, unarmed: face 2 drawn with its depth: found.
  e.beginRenderPass({ label: "light:Bulb_shadowMap", colorAttachments: [{ view: face(cube, 2), loadOp: "clear" }], depthStencilAttachment: { view: face(depth, 2), depthLoadOp: "clear" } }).end();
  e.beginRenderPass({ label: "sky", colorAttachments: [{ view: face(other, 0), loadOp: "clear" }] }).end();
  capture.arm();
  // The cache filled from face 4 (a pass into the cache cube sampling the map), then face 4 restored from it.
  const fill = e.beginRenderPass({ label: "copy face", colorAttachments: [{ view: face(cache, 4), loadOp: "load" }] });
  fill.setBindGroup(0, device.createBindGroup({ entries: [{ binding: 0, resource: cube.createView({ dimension: "cube" }) }] }));
  fill.end();
  const restore = e.beginRenderPass({ label: "restore face", colorAttachments: [{ view: face(cube, 4), loadOp: "load" }], depthStencilAttachment: { view: face(depth, 4), depthLoadOp: "clear" } });
  restore.setBindGroup(0, device.createBindGroup({ entries: [{ binding: 0, resource: cache.createView({ dimension: "cube" }) }] }));
  restore.end();
  const found = await capture.collect();
  assert.deepEqual(found.layers.map((l) => l.key), [0, 1, 2, 3, 4, 5].map((n) => `shadow.point.light:Bulb.layer${n}`), "the map's six faces; neither the cache nor another cube");
  const four = found.layers.find((l) => l.layer === 4);
  assert.equal(four.foundBy, "drawn with DepthStencilForShadowGenerator-light:Bulb");
  assert.deepEqual(four.events.map((x) => [x.op, x.pass]), [["save", "copy face"], ["draw", "restore face"]]);
  assert.equal(four.events[0].intoCache, true);
  assert.equal(four.events[1].readsCache, true, "the pass that loads the face reads the cache: it is the movers drawn over it, not a restore");
  assert.equal(layerState(four.events).state, "drawn over");
});

test("Babylon draws into render bundles: what a bundle samples and the draws it holds count for the pass that runs it", async () => {
  const { device, capture, g } = setUp("babylon");
  const tex = (label, format, layers) => device.createTexture({ label, format, size: [8, 8, layers], usage });
  const cube = tex("BabylonWebGPUDevice0_TextureCube_InternalUniqueId30_8x8x6_womips_rgba16float_samples1", "rgba16float", 6);
  const depth = tex("BabylonWebGPUDevice0_TextureCube_DepthStencilForShadowGenerator-light:Bulb_InternalUniqueId31_8x8x6_womips_depth32float_samples1", "depth32float", 6);
  const cache = tex("BabylonWebGPUDevice0_TextureCube_InternalUniqueId32_8x8x6_womips_rgba16float_samples1", "rgba16float", 6);
  const face = (t, f) => t.createView({ dimension: "2d", baseArrayLayer: f, arrayLayerCount: 1 });
  const e = device.createCommandEncoder();
  const sampling = (texture) => {
    const bundle = device.createRenderBundleEncoder({});
    bundle.setBindGroup(0, device.createBindGroup({ entries: [{ binding: 0, resource: texture.createView({ dimension: "cube" }) }] }));
    bundle.draw(3);
    return bundle.finish();
  };
  e.beginRenderPass({ label: "warm", colorAttachments: [{ view: face(cube, 0), loadOp: "clear" }], depthStencilAttachment: { view: face(depth, 0), depthLoadOp: "clear" } }).end(); // finds the map, unarmed
  capture.arm();
  // The statics drawn (two draws in a bundle), the cache filled by a pass whose bundle samples the map, then the face
  // restored and a mover drawn by a pass whose bundles sample the cache.
  const statics = e.beginRenderPass({ label: "[7|7] - light:Bulb_shadowMap - RenderPass", colorAttachments: [{ view: face(cube, 0), loadOp: "clear" }], depthStencilAttachment: { view: face(depth, 0), depthLoadOp: "clear" } });
  const two = device.createRenderBundleEncoder({});
  two.draw(36);
  two.drawIndexed(36);
  statics.executeBundles([two.finish()]);
  statics.end();
  const fill = e.beginRenderPass({ label: "[7|8] - light:Bulb_shadowMap_static - RenderPass", colorAttachments: [{ view: face(cache, 0), loadOp: "load" }] });
  fill.executeBundles([sampling(cube)]);
  fill.end();
  const movers = e.beginRenderPass({ label: "[7|9] - light:Bulb_shadowMap - RenderPass", colorAttachments: [{ view: face(cube, 0), loadOp: "load" }], depthStencilAttachment: { view: face(depth, 0), depthLoadOp: "clear" } });
  const mover = device.createRenderBundleEncoder({});
  mover.draw(36);
  movers.executeBundles([sampling(cache), mover.finish()]);
  movers.end();
  const found = await capture.collect();
  const zero = found.layers.find((l) => l.layer === 0);
  assert.deepEqual(zero.events.map((x) => [x.op, x.clear, x.draws ?? null, x.readsCache ?? false]), [["draw", true, 2, false], ["save", undefined, null, false], ["draw", false, 2, true]]);
  assert.deepEqual(layerState(zero.events), { state: "redrawn", movers: true, saved: true, frames: [7] });
  assert.deepEqual(found.layers.map((l) => l.key), [0, 1, 2, 3, 4, 5].map((n) => `shadow.point.light:Bulb.layer${n}`), "the cache is no map");
  assert.ok(g.GPURenderBundleEncoder);
});

test("the core's one-light spot array, drawn through a view of the whole texture, and its point faces through layer views: each layer's state", async () => {
  const { device, capture } = setUp("core");
  const tex = (label, format, layers) => device.createTexture({ label, format, size: { width: 4, height: 4, depthOrArrayLayers: layers }, usage });
  const spot = tex("local_shadows/target/shadow.spot", "depth32float", 1);
  const point = tex("local_shadows/target/shadow.point", "rgba16float", 6);
  const pointDepth = tex("local_shadows/target/shadow.point.depth", "depth32float", 1);
  const e = device.createCommandEncoder();
  capture.arm();
  e.beginRenderPass({ label: "local_shadows/spot0", colorAttachments: [], depthStencilAttachment: { view: spot.createView(), depthLoadOp: "clear" } }).end();
  e.beginRenderPass({ label: "local_shadows/point0.face3", colorAttachments: [{ view: point.createView({ dimension: "2d", baseArrayLayer: 3, arrayLayerCount: 1 }), loadOp: "clear" }], depthStencilAttachment: { view: pointDepth.createView(), depthLoadOp: "clear" } }).end();
  const found = await capture.collect();
  const state = (key) => layerState(found.layers.find((l) => l.key === key).events).state;
  assert.equal(state("shadow.spot.layer0"), "redrawn", "a whole-texture view of one layer is layer 0");
  assert.equal(state("shadow.point.layer3"), "redrawn");
  assert.equal(state("shadow.point.layer2"), "left");
  assert.ok(!found.layers.some((l) => /depth/.test(l.textureLabel)), "the point faces' depth buffer is no map");
});

test("the frame log reads the public figures once an engine frame and the page's [myco] warnings with their frame; drain empties it", () => {
  const callbacks = [];
  const warned = [];
  const clock = { n: 3 };
  const stats = { pipelinesMade: 0, shadersMade: 0, drawCalls: 5 };
  const g = {
    requestAnimationFrame: (f) => callbacks.push(f),
    console: { warn: (...a) => warned.push(a.join(" ")) },
    __myco: { Time: { get frameCount() { return clock.n; } }, Graphics: { frameStats: stats, deviceState: "ready" } },
  };
  installFrameLog(g);
  const run = () => callbacks.shift()();
  run(); // frame 3
  run(); // still frame 3: not logged twice
  clock.n = 4;
  stats.pipelinesMade = 2;
  g.console.warn("[myco] render core: cannot draw yet:", { feature: "spot shadows" });
  g.console.warn("something else");
  run();
  clock.n = 5;
  stats.pipelinesMade = 0;
  const out = g.__mycoFrameLog.drain(); // reads frame 5 itself
  assert.deepEqual(out.frames.map((f) => [f.frame, f.pipelinesMade, f.drawCalls, f.deviceState]), [[3, 0, 5, "ready"], [4, 2, 5, "ready"], [5, 0, 5, "ready"]]);
  assert.deepEqual(out.warnings, [{ text: '[myco] render core: cannot draw yet: {"feature":"spot shadows"}', frame: 4 }]);
  assert.equal(warned.length, 2, "every warning still reaches the console");
  assert.deepEqual(g.__mycoFrameLog.drain(), { frames: [], warnings: [] });
  // Its source text alone works, as the page gets it.
  const h = { requestAnimationFrame: () => {}, console: { warn() {} } };
  new Function("g", `(${installFrameLog.toString()})(g);`)(h);
  assert.deepEqual(h.__mycoFrameLog.drain(), { frames: [], warnings: [] });
});
