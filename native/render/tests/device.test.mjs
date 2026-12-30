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
const Status = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7, NotReady: 8 };

/** WebGPU's `GPUTextureUsage` bits. */
const Usage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };

// What a page has and Node has not. wgpu looks for `navigator.gpu` only where the global is a window or a worker,
// which it tells by the global's `Window` (or `WorkerGlobalScope`) property.
globalThis.Window = class Window {};
/** What an error scope answers of an allocation there was no memory for. */
class GPUOutOfMemoryError {
  constructor(message) {
    this.message = message;
  }
}
globalThis.GPUOutOfMemoryError = GPUOutOfMemoryError;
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
    // WebGPU's defaults; every GPUDevice says all of these: a bind group is held to the four of bindings (FX22, Q4), a
    // buffer to its largest size (FX25, Q15), a layout to the textures (CM4, S1) and the storage buffers (S4) a stage sees
    limits: {
      maxBufferSize: 268435456,
      maxTextureDimension2D: 8192,
      maxTextureDimension3D: 2048,
      maxSampledTexturesPerShaderStage: 16,
      maxStorageTexturesPerShaderStage: 4,
      maxStorageBuffersPerShaderStage: 8,
      maxTextureArrayLayers: 256,
      maxUniformBufferBindingSize: 65536,
      maxStorageBufferBindingSize: 134217728,
      minUniformBufferOffsetAlignment: 256,
      minStorageBufferOffsetAlignment: 256,
    },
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
  assert.equal(glue.seam_texture_import(1, new GPUTexture({ format: "bc7-rgba-unorm" }), 0), Status.Ok); // a compressed one (CM4, S1)
  // the last slot: the alpha textures' slots start at 64 and there is one a texture id (layout revision 3)
  assert.equal(glue.seam_texture_import(4095, new GPUTexture(), 0), Status.Ok);
});

test("an import refuses what is not a texture the core can name, a slot past the last, and a record", () => {
  assert.equal(glue.seam_texture_import(2, {}, 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, undefined, 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, { format: "rgba8unorm", dimension: "2d", width: 4, height: 4 }, 0), Status.BadArgument); // looks like one, is not one
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ format: "r8snorm" }), 0), Status.BadArgument); // WebGPU's, and none the core draws with
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ format: undefined }), 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(2, new GPUTexture({ dimension: "1d" }), 0), Status.BadArgument);
  assert.equal(glue.seam_texture_import(4096, new GPUTexture(), 0), Status.BadArgument);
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

// ---------------------------------------------------------------------------------------------------------------------
// The cascade pass's calls (proof task P7b; rulings R48 to R51): the seams, the pipelines asked for ahead and a
// mesh's geometry. The device here also records what it is asked to make, and its pipelines finish when the test
// says. What the pass draws is checked natively on the recording device (`render-core/tests/passes.rs`) and on a
// real one by the seam proof's page.

const { CAPACITIES, CASTER_KEY, FRAME_SETTINGS, MESH, MESH_VERTEX_LAYOUT_POSITION, SEAM_CASCADES_AFTER, SEAM_CASCADES_BEFORE, WIRE_HEADER } = await import(new URL("../abi.generated.ts", wasmDir).href);

/** WebGPU's `GPUBufferUsage` bits. */
const BufferUsage = { COPY_DST: 8, INDEX: 16, VERTEX: 32 };

/**
 * A device that makes what it is asked for as plain objects and lists them in `made` (`kind`, `descriptor`), lists
 * the queue's buffer writes in `writes`, and leaves each `createRenderPipelineAsync` pending in `pipelines` until
 * the test calls its `resolve` or `reject`. While `full` it has no memory for a buffer, which it says as a browser does:
 * the buffer is made, and the error scope it was made in answers a GPUOutOfMemoryError. `scopes` counts those popped, `open` holds
 * those open.
 */
function recordingDevice() {
  const device = standInDevice();
  device.made = [];
  device.writes = [];
  device.pipelines = [];
  device.full = false;
  device.open = [];
  device.scopes = 0;
  device.pushErrorScope = (filter) => device.open.push({ filter, error: null });
  device.popErrorScope = () => (device.scopes++, Promise.resolve(device.open.pop().error));
  const make = (kind) => (descriptor) => {
    // `destroy`: the module destroys a buffer or a texture it lets go of
    const object = { kind, descriptor, destroyed: 0, destroy: () => void object.destroyed++ };
    device.made.push(object);
    const scope = device.open.at(-1);
    if (kind === "Buffer" && device.full && scope?.filter === "out-of-memory") scope.error ??= new GPUOutOfMemoryError("the stand-in is full");
    return object;
  };
  for (const kind of ["BindGroupLayout", "BindGroup", "PipelineLayout", "ShaderModule", "Sampler", "Buffer"]) device[`create${kind}`] = make(kind);
  device.createTexture = (descriptor) => Object.assign(make("Texture")(descriptor), { createView: make("TextureView") });
  device.createRenderPipelineAsync = (descriptor) =>
    new Promise((resolve, reject) => device.pipelines.push({ descriptor, resolve: () => resolve({ kind: "RenderPipeline" }), reject }));
  device.queue.writeTexture = () => {};
  device.queue.writeBuffer = (buffer, offset, data, dataOffset, size) => device.writes.push({ buffer, offset, bytes: Array.from(new Uint8Array(data, dataOffset, size)) });
  return device;
}

const memory = () => new DataView(wasm.memory.buffer);
/** The three counters `pipeline_stats` shows: pending, made, failed. */
const pipelineStats = () => Array.from(new Uint32Array(wasm.memory.buffer, wasm.pipeline_stats(), 3));

/** `frame_begin` with room for `meshes` mesh rows and nothing else. */
function beginFrame(frame, meshes) {
  const capacities = wasm.args_ptr();
  // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  for (const [record, at] of [[CAPACITIES, capacities], [FRAME_SETTINGS, settings]]) {
    new Uint8Array(wasm.memory.buffer, at, record.stride).fill(0);
    memory().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
    memory().setUint16(at + WIRE_HEADER.version, record.version, true);
  }
  memory().setUint32(capacities + CAPACITIES.fields.arenaBytes.offset, 65536, true);
  memory().setUint32(capacities + CAPACITIES.fields.meshes.offset, meshes, true);
  memory().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frame, true);
  return wasm.frame_begin(capacities, settings);
}

test("execute_seam says what it lacks: a core, a device, a seam it knows; with no cascade pass it draws nothing", async () => {
  assert.equal(wasm.execute_seam(SEAM_CASCADES_BEFORE), Status.NotInitialised);
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(wasm.execute_seam(SEAM_CASCADES_BEFORE), Status.NoDevice);
  page(new StandInGpu());
  const device = recordingDevice();
  assert.equal(await attach(device), Status.Ok);
  assert.equal(wasm.execute_seam(2), Status.BadArgument);
  // nothing is planned: both seams are done, and the device was asked for nothing
  assert.equal(wasm.execute_seam(SEAM_CASCADES_BEFORE), Status.Ok);
  assert.equal(wasm.execute_seam(SEAM_CASCADES_AFTER), Status.Ok);
  assert.deepEqual(device.made, []);
  assert.deepEqual(pipelineStats(), [0, 0, 0]);
});

test("pipelines asked for ahead are made by the host's device, and are pending until its promise settles", async () => {
  page(new StandInGpu());
  const device = recordingDevice();
  assert.equal(await attach(device), Status.Ok);
  // two keys: a mesh of positions only on a plain view; a cutout with normals on a view as Babylon draws its map
  const keys = wasm.args_ptr();
  memory().setUint32(keys, 0, true);
  memory().setUint32(keys + 4, CASTER_KEY.NORMAL | CASTER_KEY.UV | CASTER_KEY.CUTOUT | CASTER_KEY.CLAMP | CASTER_KEY.FLIP_Y, true);
  wasm.pipeline_request(keys, 2);
  assert.deepEqual(device.pipelines, [], "asked of the device at the next execute, not at the request");
  assert.equal(wasm.execute(), Status.Ok);
  assert.deepEqual(pipelineStats(), [2, 0, 0]);
  assert.equal(device.pipelines.length, 2);

  const [plain, cutout] = device.pipelines.map((pipeline) => pipeline.descriptor);
  assert.equal(plain.vertex.entryPoint, "vertex_all");
  assert.deepEqual(plain.vertex.buffers.map((buffer) => [buffer.arrayStride, buffer.attributes.length]), [[12, 1]]);
  assert.equal(plain.fragment, undefined, "depth only: no fragment stage");
  assert.equal(plain.depthStencil.format, "depth32float");
  assert.equal(plain.depthStencil.depthCompare, "less-equal");
  assert.equal(plain.depthStencil.depthWriteEnabled, true);
  assert.deepEqual([plain.primitive.cullMode, plain.primitive.frontFace], ["back", "ccw"]);
  assert.deepEqual(cutout.vertex.buffers.map((buffer) => [buffer.arrayStride, buffer.attributes.map((attribute) => attribute.shaderLocation)]), [[32, [0, 1, 2]]]);
  assert.equal(cutout.fragment.entryPoint, "fragment");
  assert.deepEqual(cutout.fragment.targets, []);
  // the map is drawn upside down, which turns the winding
  assert.deepEqual([cutout.primitive.cullMode, cutout.primitive.frontFace], ["back", "cw"]);
  // each variant is its own module: the text with the variant's lines, and no conditional left in it
  const modules = device.made.filter((object) => object.kind === "ShaderModule").map((object) => object.descriptor.code);
  assert.equal(modules.length, 2);
  assert.ok(modules.every((code) => !/^\s*#/m.test(code) && code.includes("fn vertex_all")));
  assert.ok(!modules[0].includes("textureSample") && modules[1].includes("textureSample"));
  // the three groups' layouts, shared by both
  assert.equal(device.made.filter((object) => object.kind === "BindGroupLayout").length, 3);

  // still pending at the next frame; the same pipelines are not asked for twice
  assert.equal(wasm.execute(), Status.Ok);
  assert.deepEqual(pipelineStats(), [2, 0, 0]);
  assert.equal(device.pipelines.length, 2);
  // one is made, the other the browser refuses
  device.pipelines[0].resolve();
  device.pipelines[1].reject({ reason: "validation", message: "the stand-in refused it" });
  await settled();
  assert.equal(wasm.execute(), Status.Ok);
  assert.deepEqual(pipelineStats(), [0, 1, 1]);
  assert.equal(device.pipelines.length, 2, "a failed pipeline is not asked for again");
});

test("a bind group the browser would find invalid is refused before the browser is asked (Q4)", async () => {
  // the groups the pass makes beside its pipelines: the uniform blocks are past what the second device lets one bind
  for (const [most, status, groups] of [
    [65536, Status.Ok, 3],
    [4, Status.Device, 0],
  ]) {
    page(new StandInGpu());
    const device = recordingDevice();
    device.limits.maxUniformBufferBindingSize = most;
    assert.equal(await attach(device), Status.Ok);
    memory().setUint32(wasm.args_ptr(), 0, true);
    wasm.pipeline_request(wasm.args_ptr(), 1);
    assert.equal(wasm.execute(), status, `at most ${most} bytes`);
    assert.equal(device.made.filter((object) => object.kind === "BindGroup").length, groups);
  }
});

test("a layout of more textures or storage buffers than the device lets a stage see is refused before the browser is asked (CM4, S1 and S4)", async () => {
  for (const [limit, most, status, some] of [
    ["maxSampledTexturesPerShaderStage", 1, Status.Ok, true],
    ["maxSampledTexturesPerShaderStage", 0, Status.Device, false],
    ["maxStorageBuffersPerShaderStage", 8, Status.Ok, true],
    ["maxStorageBuffersPerShaderStage", 0, Status.Device, false],
  ]) {
    page(new StandInGpu());
    const device = recordingDevice();
    device.limits[limit] = most;
    assert.equal(await attach(device), Status.Ok);
    memory().setUint32(wasm.args_ptr(), 0, true);
    wasm.pipeline_request(wasm.args_ptr(), 1);
    assert.equal(wasm.execute(), status, `${limit} ${most}`);
    assert.equal(device.pipelines.length > 0, some);
  }
});

test("a mesh's geometry goes to the device as a vertex buffer and an index buffer", async () => {
  page(new StandInGpu());
  const device = recordingDevice();
  assert.equal(await attach(device), Status.Ok);
  assert.equal(beginFrame(1, 4), Status.Ok);
  const mesh = wasm.table_try_alloc(MESH.id);
  assert.notEqual(mesh, 0);
  // no mesh; a layout that is none; bytes that are not whole vertices
  assert.equal(wasm.mesh_alloc(0, 36, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
  assert.equal(wasm.mesh_alloc(mesh, 36, 6, 9), 0);
  assert.equal(wasm.mesh_alloc(mesh, 34, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
  // a triangle: three positions, three 16-bit indices
  const at = wasm.mesh_alloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION);
  assert.notEqual(at, 0);
  assert.equal(at % 4, 0);
  new Float32Array(wasm.memory.buffer, at, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Uint16Array(wasm.memory.buffer, at + 36, 3).set([0, 1, 2]);
  assert.deepEqual(device.made, [], "nothing reaches the device before the commit");
  wasm.mesh_commit(mesh);
  const buffers = device.made.filter((object) => object.kind === "Buffer");
  // the index bytes are padded to whole words, as a queue write must be
  assert.deepEqual(buffers.map((buffer) => [buffer.descriptor.size, buffer.descriptor.usage]), [[36, BufferUsage.VERTEX | BufferUsage.COPY_DST], [8, BufferUsage.INDEX | BufferUsage.COPY_DST]]);
  assert.equal(device.writes.length, 2);
  assert.equal(device.writes[0].buffer, buffers[0]);
  assert.deepEqual(Array.from(new Float32Array(new Uint8Array(device.writes[0].bytes).buffer)), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.equal(device.writes[1].buffer, buffers[1]);
  assert.deepEqual(device.writes[1].bytes, [0, 0, 1, 0, 2, 0, 0, 0]);
  // a second commit of the same mesh has nothing to send
  wasm.mesh_commit(mesh);
  assert.equal(device.writes.length, 2);
  wasm.core_dispose();
});

test("a mesh past the device's maxBufferSize is refused before the browser is asked, and taken by a device with room (Q15)", async () => {
  page(new StandInGpu());
  const device = recordingDevice();
  device.limits.maxBufferSize = 32;
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(await attach(device), Status.Ok);
  assert.equal(beginFrame(1, 4), Status.Ok);
  const mesh = wasm.table_try_alloc(MESH.id);
  assert.notEqual(wasm.mesh_alloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
  const forGood = 2; // `mesh_commit`'s answer of a mesh the device can never hold: the core let the bytes go
  assert.equal(wasm.mesh_commit(mesh), forGood, "36 bytes of vertices on a device whose buffers hold 32");
  assert.equal(wasm.mesh_commit(mesh), forGood, "nor when asked again");
  assert.deepEqual(device.made.filter((object) => object.descriptor.size > 32), [], "the browser would have answered an invalid buffer");
  assert.deepEqual(device.writes, []);

  // the replacement of a lost device: the bytes are the host's to hand over again, as every mesh's are
  device.lose();
  await settled();
  const roomy = recordingDevice();
  assert.equal(await attach(roomy), Status.Ok);
  assert.equal(wasm.mesh_commit(mesh), forGood);
  assert.notEqual(wasm.mesh_alloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
  assert.equal(wasm.mesh_commit(mesh), 3, "taken; the browser's word on its memory still to come");
  assert.deepEqual(roomy.made.filter((object) => object.kind === "Buffer").map((buffer) => buffer.descriptor.size), [36, 8]);
  wasm.core_dispose();
});

test("a mesh the browser says later it had no memory for is asked for again, and written only once the browser has it (Q34)", async () => {
  page(new StandInGpu());
  const device = recordingDevice();
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(await attach(device), Status.Ok);
  assert.equal(beginFrame(1, 4), Status.Ok);
  const mesh = wasm.table_try_alloc(MESH.id);
  const [waits, lost] = [3, 4]; // `mesh_commit`'s answers: the browser's word to come; it had no memory and the bytes are gone
  const buffers = () => device.made.filter((object) => object.kind === "Buffer");
  const hand = () => {
    assert.notEqual(wasm.mesh_alloc(mesh, 36, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
    return wasm.mesh_commit(mesh);
  };
  device.full = true;
  assert.equal(hand(), waits);
  assert.deepEqual([device.scopes, device.open.length, buffers().length, device.writes.length], [1, 0, 2, 2], "one scope a mesh, closed");
  assert.equal(wasm.execute(), Status.Ok);
  assert.equal(wasm.mesh_commit(mesh), waits, "the promise has not settled");
  await settled();
  assert.equal(wasm.execute(), Status.Ok);
  assert.equal(wasm.mesh_commit(mesh), lost);
  assert.deepEqual(buffers().map((buffer) => buffer.destroyed), [1, 1]);

  // handed over again: kept until the browser has said yes, each commit a try
  assert.equal(hand(), waits);
  await settled();
  assert.equal(wasm.execute(), Status.Ok);
  device.full = false;
  assert.equal(wasm.mesh_commit(mesh), waits);
  assert.equal(device.writes.length, 2, "nothing of the tries after the first");
  await settled();
  assert.equal(wasm.execute(), Status.Ok);
  assert.equal(wasm.mesh_commit(mesh), 1);
  assert.deepEqual([buffers().length, device.writes.length], [6, 4]);
  assert.deepEqual(device.writes.slice(2).map((write) => write.buffer), buffers().slice(4));
  assert.deepEqual(buffers().map((buffer) => buffer.destroyed), [1, 1, 1, 1, 0, 0]);

  // a device lost with a scope still to answer: its answer is nobody's
  assert.equal(hand(), 1, "its buffers are used again: nothing is allocated, so nothing is asked");
  const other = wasm.table_try_alloc(MESH.id);
  assert.notEqual(wasm.mesh_alloc(other, 36, 6, MESH_VERTEX_LAYOUT_POSITION), 0);
  device.full = true;
  assert.equal(wasm.mesh_commit(other), waits);
  assert.equal(await attach(recordingDevice()), Status.Ok);
  await settled();
  assert.equal(wasm.execute(), Status.Ok);
  assert.equal(wasm.mesh_commit(other), 1, "neither lost nor waited for: handed over again as every mesh is");
  wasm.core_dispose();
});

test("none of it recorded a panic", () => {
  assert.equal(new DataView(wasm.memory.buffer).getUint32(wasm.panic_ptr(), true), 0);
});
