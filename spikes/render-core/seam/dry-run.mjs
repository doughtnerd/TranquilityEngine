#!/usr/bin/env node
// The proof module without a GPU: `node spikes/render-core/seam/dry-run.mjs`, after build.mjs.
//
// It runs the calls the page makes (attach, import, prepare, poll, two draws) on a stand-in device that records what
// it is asked, and checks the WebGPU calls the render core's backend made of them. It can't say a pixel is right;
// it says the module reaches the device with the calls the page's result depends on, and that nothing traps. When the
// page fails on a real GPU and this passes, the fault is in what a real device does with those calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const proof = await import(new URL("./out/seam_proof.js", import.meta.url).href);
proof.initSync({ module: readFileSync(new URL("./out/seam_proof_bg.wasm", import.meta.url)) });

/** Every call a stand-in received, in order. */
const calls = [];
/** An object that answers any property with a function that records its call, but for what `known` holds. */
function standIn(name, known = {}) {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key in known) return known[key];
        if (key === "then" || typeof key === "symbol") return undefined;
        return (known[key] = (...args) => (calls.push(`${name}.${key}`), standIn(`${name}.${key}()`, { label: args[0]?.label ?? "" })));
      },
    },
  );
}

// What a page has and Node has not: wgpu looks for `navigator.gpu` only where the global is a window or a worker.
globalThis.Window = class Window {};
class Gpu {
  requestAdapter() {
    throw new Error("the page's own requestAdapter was called");
  }
}
const gpu = new Gpu();
Object.defineProperty(globalThis, "navigator", { value: { gpu }, configurable: true });
globalThis.GPUTexture = class GPUTexture {};

const texture = Object.assign(new GPUTexture(), {
  width: 64,
  height: 64,
  depthOrArrayLayers: 1,
  mipLevelCount: 1,
  sampleCount: 1,
  dimension: "2d",
  format: "rgba8unorm",
  usage: 0x15,
  createView: (descriptor) => (calls.push(`texture.createView ${descriptor.dimension} layer ${descriptor.baseArrayLayer}+${descriptor.arrayLayerCount} mip ${descriptor.baseMipLevel}+${descriptor.mipLevelCount}`), { label: "" }),
  destroy: () => calls.push("texture.destroy"),
});
const queue = standIn("queue", { submit: (buffers) => calls.push(`queue.submit ${buffers.length}`) });
let answerPipeline;
const device = standIn("device", {
  queue,
  lost: new Promise(() => {}),
  limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
  features: new Set(),
  createRenderPipelineAsync: (descriptor) => {
    calls.push(`device.createRenderPipelineAsync ${descriptor.primitive.topology} cull ${descriptor.primitive.cullMode} target ${descriptor.fragment.targets.map((target) => target.format)}`);
    return new Promise((resolve) => (answerPipeline = resolve));
  },
  createCommandEncoder: (descriptor) => {
    calls.push(`device.createCommandEncoder ${descriptor.label}`);
    return standIn("encoder", {
      label: descriptor.label,
      beginRenderPass: (pass) => {
        const [target] = pass.colorAttachments;
        calls.push(`encoder.beginRenderPass ${target.loadOp} (${target.clearValue.r}, ${target.clearValue.g}, ${target.clearValue.b}, ${target.clearValue.a}) ${target.storeOp}`);
        return standIn("pass", { label: "", draw: (...args) => calls.push(`pass.draw ${args.join(" ")}`) });
      },
    });
  },
});

await proof.attach(device, queue);
assert.equal(Object.hasOwn(gpu, "requestAdapter"), false, "the shim was left on navigator.gpu");
proof.import_texture(texture);
proof.prepare();
assert.equal(proof.pipeline_state(), 0, "the pipeline is pending until the browser answers");
answerPipeline(standIn("pipeline", { label: "" }));
await new Promise((resolve) => setImmediate(resolve));
assert.equal(proof.pipeline_state(), 1, "the pipeline is ready once polled after the answer");
assert.equal(proof.pipeline_error(), undefined);
calls.length = 0;

proof.draw(0.2, 0.4, 0.8, false);
proof.draw(0.8, 0.2, 0.6, true);
assert.deepEqual(calls, [
  "device.createCommandEncoder seam-proof/frame",
  "encoder.beginRenderPass clear (0.2, 0.4, 0.8, 1) store",
  "pass.end",
  "encoder.finish",
  "queue.submit 1",
  "device.createCommandEncoder seam-proof/frame",
  "encoder.beginRenderPass clear (0.8, 0.2, 0.6, 1) store",
  "pass.setPipeline",
  "pass.draw 3 1 0 0",
  "pass.end",
  "encoder.finish",
  "queue.submit 1",
]);
console.log("dry run: the proof module made the expected WebGPU calls; each draw was submitted before it returned.");
