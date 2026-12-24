// The built module's device exports, as a host calls them (ADR 0827, rulings R14 and R37; api-and-models.md sections
// 5.1 and 5.5): `device_attach_web` takes the host's GPUDevice without asking the page for an adapter of its own, and
// `seam_texture_import` makes a slot hold a GPUTexture, reading what it is from the texture.
//
// There is no GPU in Node, so the page's objects are stand-ins: `navigator.gpu`, a device (its queue, its limits, its
// `lost` promise) and textures. Nothing here draws; what is checked is which objects the module asks for what, and
// the status every call answers with. Drawing on a real device is the proof page's (spikes/render-core/seam/).
//
// Run with `node --test native/render/tests/device.test.mjs`, against src/engine/render/core/wasm/myco_render.wasm
// built from these sources (`npm run build:render`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wasmDir = new URL("../../../src/engine/render/core/wasm/", import.meta.url);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const bytes = readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir)));
/** The raw exports: the plain C ABI. One instance for the file; the tests run in order. */
const wasm = glue.initSync({ module: bytes });

/** render-abi's status codes (`Status`). */
const Status = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7 };

/** WebGPU's `GPUTextureUsage` bits. */
const Usage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };

// What a page has and Node has not. wgpu looks for `navigator.gpu` only where the global is a window or a worker,
// which it tells by the global's `Window` (or `WorkerGlobalScope`) property.
globalThis.Window = class Window {};
/** The class the module's `instanceof GPUTexture` check finds. */
globalThis.GPUTexture = class GPUTexture {
  constructor(shape = {}) {
    Object.assign(this, { width: 64, height: 32, depthOrArrayLayers: 1, mipLevelCount: 1, sampleCount: 1, dimension: "2d", format: "rgba8unorm", usage: Usage.RENDER_ATTACHMENT | Usage.TEXTURE_BINDING }, shape);
    this.destroyed = 0;
  }
  destroy() {
    this.destroyed++;
  }
};

/** `navigator.gpu` as a browser has it: `requestAdapter` is on the prototype, and counts its calls. */
class StandInGpu {
  adapterRequests = 0;
  requestAdapter() {
    this.adapterRequests++;
    return Promise.resolve(null);
  }
}

/** Puts `gpu` where a page has `navigator.gpu` (`undefined`: a page without WebGPU). */
function page(gpu) {
  Object.defineProperty(globalThis, "navigator", { value: { gpu }, configurable: true, writable: true });
  return gpu;
}

/** A device: its queue, limits a core reads, and a `lost` promise the test settles with `lose()`. */
function standInDevice() {
  let lose;
  const lost = new Promise((resolve) => (lose = resolve));
  return {
    queue: { label: "queue" },
    features: new Set(),
    limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
    lost,
    lose: (reason = "unknown") => lose({ reason, message: "the stand-in was lost" }),
  };
}

/** Lets the promise callbacks that are due (a `lost` handler) run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** Attaches `device` with its own queue and no canvas, as the host does. */
const attach = (device) => glue.device_attach_web(device, device.queue, undefined);

test("before core_init an attach resolves to 'not initialised' and leaves the page's GPU alone", async () => {
  const gpu = page(new StandInGpu());
  assert.equal(await attach(standInDevice()), Status.NotInitialised);
  assert.equal(gpu.adapterRequests, 0);
  assert.equal(Object.hasOwn(gpu, "requestAdapter"), false);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NotInitialised);
});

test("an attach refuses what is not a device and its queue, and a canvas it can't yet draw to", async () => {
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  const gpu = page(new StandInGpu());
  const device = standInDevice();
  assert.equal(await glue.device_attach_web(undefined, undefined, undefined), Status.BadArgument);
  assert.equal(await glue.device_attach_web(null, null, null), Status.BadArgument);
  assert.equal(await glue.device_attach_web(7, undefined, undefined), Status.BadArgument);
  assert.equal(await glue.device_attach_web(device, { label: "another queue" }, undefined), Status.BadArgument);
  assert.equal(await glue.device_attach_web(device, undefined, undefined), Status.BadArgument);
  // what is not a canvas: an object that looks like one, a number
  assert.equal(await glue.device_attach_web(device, device.queue, { width: 1, height: 1, getContext: () => ({}) }), Status.BadArgument);
  assert.equal(await glue.device_attach_web(device, device.queue, 7), Status.BadArgument);
  assert.equal(gpu.adapterRequests, 0);
  assert.equal(wasm.execute(), Status.NoDevice);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NoDevice);
});

test("on a page without WebGPU an attach resolves to a device failure", async () => {
  page(undefined);
  assert.equal(await attach(standInDevice()), Status.Device);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NoDevice);
});

test("an attach takes the host's device: the page's requestAdapter is never called and nothing is left on navigator.gpu", async () => {
  const gpu = page(new StandInGpu());
  const device = standInDevice();
  const pending = attach(device);
  // the shim lives only inside the call that made the promise: it is gone before anything else can run
  assert.equal(Object.hasOwn(gpu, "requestAdapter"), false);
  assert.equal(gpu.requestAdapter, StandInGpu.prototype.requestAdapter);
  assert.equal(await pending, Status.Ok);
  assert.equal(gpu.adapterRequests, 0);
  assert.equal(Object.hasOwn(gpu, "requestAdapter"), false);
  // attached: a texture can be imported
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.Ok);
});

test("a requestAdapter the page put on navigator.gpu itself is put back as it was", async () => {
  const gpu = page(new StandInGpu());
  let calls = 0;
  const wrapper = () => (calls++, Promise.resolve(null));
  Object.defineProperty(gpu, "requestAdapter", { value: wrapper, configurable: true, enumerable: true, writable: false });
  assert.equal(await attach(standInDevice()), Status.Ok);
  assert.deepEqual(Object.getOwnPropertyDescriptor(gpu, "requestAdapter"), { value: wrapper, configurable: true, enumerable: true, writable: false });
  assert.equal(calls, 0);
  assert.equal(gpu.adapterRequests, 0);
});

test("a texture is imported for what it says it is, with no record", () => {
  // every format the device interface names
  const formats = ["r8unorm", "rgba8unorm", "rgba8unorm-srgb", "bgra8unorm", "bgra8unorm-srgb", "rgba16float", "r32float", "depth16unorm", "depth24plus", "depth24plus-stencil8", "depth32float"];
  for (const format of formats) assert.equal(glue.seam_texture_import(1, new GPUTexture({ format }), 0), Status.Ok, format);
  // an array, a volume, mips, samples
  assert.equal(glue.seam_texture_import(1, new GPUTexture({ format: "depth32float", width: 2048, height: 2048, depthOrArrayLayers: 4 }), 0), Status.Ok);
  assert.equal(glue.seam_texture_import(1, new GPUTexture({ dimension: "3d", depthOrArrayLayers: 16 }), 0), Status.Ok);
  assert.equal(glue.seam_texture_import(1, new GPUTexture({ mipLevelCount: 6, sampleCount: 1 }), 0), Status.Ok);
  assert.equal(glue.seam_texture_import(255, new GPUTexture(), 0), Status.Ok);
});

test("an import refuses what is not a texture the core can name, a slot past the last, and a record", () => {
  assert.equal(glue.seam_texture_import(2, {}, 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, undefined, 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, { format: "rgba8unorm", dimension: "2d", width: 4, height: 4 }, 0), Status.BadArgument); // looks like one, is not one
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ format: "bc7-rgba-unorm" }), 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ format: undefined }), 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ dimension: "1d" }), 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(256, new GPUTexture(), 0), Status.BadArgument);
  // ruling R37: on the web the texture says what it is; a record is not read, and passing one is a mistake
  assert.equal(glue.seam_texture_import(2, new GPUTexture(), wasm.args_ptr()), Status.BadArgument);
});

test("an imported texture is never destroyed by the core: not when its slot takes another, not when the device is replaced or the core disposed", async () => {
  page(new StandInGpu());
  const first = new GPUTexture();
  const second = new GPUTexture();
  const third = new GPUTexture();
  assert.equal(glue.seam_texture_import(3, first, 0), Status.Ok);
  assert.equal(glue.seam_texture_import(3, second, 0), Status.Ok); // the slot lets go of `first`
  assert.equal(glue.seam_texture_import(4, third, 0), Status.Ok);
  // a second attach replaces the device, and drops everything the old one held
  assert.equal(await attach(standInDevice()), Status.Ok);
  assert.deepEqual([first.destroyed, second.destroyed, third.destroyed], [0, 0, 0]);
  const fourth = new GPUTexture();
  assert.equal(glue.seam_texture_import(3, fourth, 0), Status.Ok);
  wasm.core_dispose();
  assert.deepEqual([first.destroyed, second.destroyed, third.destroyed, fourth.destroyed], [0, 0, 0, 0]);
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(glue.seam_texture_import(3, fourth, 0), Status.NoDevice, "a new core has no device");
});

test("after the device is lost the core has no device, until the host attaches the replacement", async () => {
  page(new StandInGpu());
  const device = standInDevice();
  assert.equal(await attach(device), Status.Ok);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.Ok);

  device.lose();
  await settled();
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NoDevice);
  assert.equal(wasm.execute(), Status.NoDevice);

  const replacement = standInDevice();
  assert.equal(await attach(replacement), Status.Ok);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.Ok);
  // the old device's loss, long past, does not touch the new one
  device.lose();
  await settled();
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.Ok);
});

test("a device destroyed on purpose is lost to the core as well", async () => {
  page(new StandInGpu());
  const device = standInDevice();
  assert.equal(await attach(device), Status.Ok);
  device.lose("destroyed");
  await settled();
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NoDevice);
});

test("an attach that finishes after the core was disposed attaches nothing", async () => {
  page(new StandInGpu());
  const pending = attach(standInDevice());
  wasm.core_dispose();
  assert.equal(await pending, Status.NotInitialised);
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(glue.seam_texture_import(0, new GPUTexture(), 0), Status.NoDevice);
  wasm.core_dispose();
});

// ---------------------------------------------------------------------------------------------------------------------
// A canvas (proof task P8). The module makes the device's surface on the canvas's `webgpu` context; nothing in the
// module configures it or draws to it yet, so what is checked is which canvas is asked for which context, and that a
// frame with nothing acquired presents nothing. Drawing and presenting on a real device is the worker proof page's
// (spikes/render-core/worker/).

/**
 * What both kinds of canvas have: the contexts asked for, and one `webgpu` context that counts what it is asked.
 * wgpu makes a 1 x 1 `OffscreenCanvas` of its own at every attach, to learn whether the browser can configure a
 * canvas as `rgba16float` (it configures that one and unconfigures it); the canvases below are the host's.
 */
function canvasStandIn(self, width = 300, height = 150) {
  self.width = width;
  self.height = height;
  self.asked = [];
  // a canvas that already has a context of another kind answers null
  self.taken = false;
  self.context = {
    configured: 0,
    textures: 0,
    configure: () => self.context.configured++,
    unconfigure: () => {},
    getCurrentTexture: () => (self.context.textures++, new GPUTexture()),
  };
  self.getContext = (kind) => (self.asked.push(kind), self.taken ? null : self.context);
}
globalThis.OffscreenCanvas = class OffscreenCanvas {
  constructor(width, height) {
    canvasStandIn(this, width, height);
  }
};
globalThis.HTMLCanvasElement = class HTMLCanvasElement {
  constructor() {
    canvasStandIn(this);
  }
};

test("an attach with a canvas makes the device's surface on the canvas's webgpu context, and leaves it unconfigured", async () => {
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  const gpu = page(new StandInGpu());
  for (const canvas of [new OffscreenCanvas(300, 150), new HTMLCanvasElement()]) {
    const device = standInDevice();
    assert.equal(await glue.device_attach_web(device, device.queue, canvas), Status.Ok, canvas.constructor.name);
    assert.deepEqual(canvas.asked, ["webgpu"]);
    // the host says the size it draws at; until it does the canvas is as the page made it
    assert.equal(canvas.context.configured, 0);
    assert.deepEqual([canvas.width, canvas.height], [300, 150]);
  }
  assert.equal(gpu.adapterRequests, 0);
  assert.equal(Object.hasOwn(gpu, "requestAdapter"), false);
});

test("a frame that drew nothing to the surface takes no texture from the canvas", async () => {
  page(new StandInGpu());
  const device = standInDevice();
  const canvas = new OffscreenCanvas(300, 150);
  assert.equal(await glue.device_attach_web(device, device.queue, canvas), Status.Ok);
  wasm.execute();
  wasm.execute();
  assert.equal(canvas.context.textures, 0);
  assert.equal(canvas.context.configured, 0);
});

test("the replacement of a lost device takes the same canvas", async () => {
  page(new StandInGpu());
  const device = standInDevice();
  const canvas = new OffscreenCanvas(300, 150);
  assert.equal(await glue.device_attach_web(device, device.queue, canvas), Status.Ok);
  device.lose();
  await settled();
  assert.equal(wasm.execute(), Status.NoDevice);
  const replacement = standInDevice();
  assert.equal(await glue.device_attach_web(replacement, replacement.queue, canvas), Status.Ok);
  assert.deepEqual(canvas.asked, ["webgpu", "webgpu"]);
  assert.notEqual(wasm.execute(), Status.NoDevice);
});

test("a canvas that already has a context of another kind is a device failure, and no device is attached", async () => {
  wasm.core_dispose();
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  page(new StandInGpu());
  const device = standInDevice();
  const canvas = new OffscreenCanvas(300, 150);
  canvas.taken = true;
  assert.equal(await glue.device_attach_web(device, device.queue, canvas), Status.Device);
  assert.deepEqual(canvas.asked, ["webgpu"]);
  assert.equal(wasm.execute(), Status.NoDevice);
  wasm.core_dispose();
});

test("none of it recorded a panic", () => {
  assert.equal(new DataView(wasm.memory.buffer).getUint32(wasm.panic_ptr(), true), 0);
});
