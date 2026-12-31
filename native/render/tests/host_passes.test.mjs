// Host passes through the built module (task D8a; `native/render/crates/render-wasm/src/exports/passes.rs`), on its
// null build: a host declares a kernel over a host buffer as a record, the core runs it inside the core frame once
// its pipelines are ready, and the buffer's bytes come back by a readback a frame later. The null device runs no
// kernel, so what comes back is what the host wrote; what a kernel writes is the browser case's, on a GPU
// (`tests/e2e/render-core-d8a.spec.ts`, which makes these same calls through `hostPass.mjs`).
//
// Run with `node --test native/render/tests/`, against src/engine/render/core/wasm/myco_render_null.wasm built from
// these sources (`npm run build:render`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BEFORE, BIND, DISPATCH, STATUS, TARGET, USAGE, WORK, encodePass, hostOf } from "./hostPass.mjs";

const wasmDir = new URL("../../../src/engine/render/core/wasm/", import.meta.url);
const layout = await import(new URL("../../../src/engine/render/core/abi.generated.ts", import.meta.url).href);
const glue = await import(new URL("myco_render_null.js", wasmDir).href);
const bytes = readFileSync(fileURLToPath(new URL("myco_render_null.wasm", wasmDir)));
/** The raw exports. One instance for the file; the tests run in order. */
const wasm = glue.initSync({ module: bytes });
const host = hostOf(wasm, layout);

const KERNEL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16) fn fill(@builtin(global_invocation_id) id: vec3u) { data[id.x] = id.x * 3u + 1u; }
`;
const kernelOver = (buffer, more = {}) => ({
  work: WORK.compute,
  before: BEFORE.gbuffer,
  bindings: [{ binding: 0, bind: BIND.storageReadWrite, buffer }],
  steps: [{ entry: "fill", dispatch: DISPATCH.fixed, x: 4, y: 1, z: 1 }],
  module: KERNEL,
  ...more,
});

test("the pass exports are there, and answer nothing before core_init", () => {
  for (const name of ["pass_declare", "pass_free", "pass_ran"]) assert.equal(typeof wasm[name], "function", name);
  assert.equal(wasm.pass_declare(0, 0), 0);
  assert.equal(wasm.pass_free(1) >>> 0, STATUS.NotInitialised);
  assert.equal(wasm.pass_ran(1), 0);
});

test("a declared kernel runs inside the core frame once its pipelines are ready, and its buffer is read back a frame later", () => {
  assert.equal(host.init(), STATUS.Ok);
  assert.equal(wasm.device_attach_null() >>> 0, STATUS.Ok);
  const data = host.alloc(256, USAGE.STORAGE | USAGE.COPY_SRC | USAGE.COPY_DST);
  assert.notEqual(data, 0);
  const written = new Uint8Array(256).map((_, at) => (at * 7) & 0xff);
  assert.equal(host.write(data, 0, written), STATUS.Ok);

  const kernel = host.declare(kernelOver(data));
  assert.notEqual(kernel, 0);
  assert.equal(host.ran(kernel), false, "not before a frame");
  let ranAt = 0;
  for (let frame = 1; frame <= 8 && ranAt === 0; frame++) {
    assert.equal(host.frame(), STATUS.Ok, `frame ${frame}`);
    if (host.ran(kernel)) ranAt = frame;
  }
  assert.ok(ranAt >= 2, `the pass ran, after the frame its layout was made in (ran at ${ranAt})`);

  // the buffer the kernel is bound to, back on the CPU: asked for now, answered at a later frame's poll
  assert.equal(host.request(data, 0, 64, 5), STATUS.Ok);
  assert.equal(host.take(), null, "never in the call");
  let answer = null;
  let waited = 0;
  while (answer === null && waited < 6) {
    assert.equal(host.frame(), STATUS.Ok);
    waited++;
    answer = host.take();
  }
  assert.ok(answer, "the readback was answered");
  assert.ok(waited >= 1);
  assert.equal(answer.channel, 5);
  assert.deepEqual([...answer.bytes], [...written.slice(0, 64)]);
  assert.equal(host.ran(kernel), true, "and the pass still runs every frame");

  // freed: its handle is dead and no later frame runs it
  assert.equal(host.free(kernel), STATUS.Ok);
  assert.equal(host.free(kernel), STATUS.BadArgument);
  assert.equal(host.frame(), STATUS.Ok);
  assert.equal(host.ran(kernel), false);
});

test("a pass whose buffer was freed records nothing, and the frame is drawn without it", () => {
  const data = host.alloc(64, USAGE.STORAGE);
  const kernel = host.declare(kernelOver(data));
  assert.notEqual(kernel, 0);
  for (let frame = 0; frame < 6; frame++) assert.equal(host.frame(), STATUS.Ok);
  assert.equal(host.ran(kernel), true);
  assert.equal(wasm.buffer_free(data) >>> 0, STATUS.Ok);
  assert.equal(host.frame(), STATUS.Ok);
  assert.equal(host.ran(kernel), false);
  assert.equal(host.free(kernel), STATUS.Ok);
});

test("a draw over the finished frame waits for a frame that finishes one, and bytes that are not a record declare nothing", () => {
  const data = host.alloc(64, USAGE.STORAGE);
  const draw = host.declare({
    work: WORK.fullscreen,
    before: BEFORE.present,
    target: TARGET.finish,
    bindings: [{ binding: 0, bind: BIND.storageRead, buffer: data }],
    steps: [{ entry: "fs_bars" }],
    module: `@group(0) @binding(0) var<storage, read> data: array<u32>;
@fragment fn fs_bars(in: FullscreenOut) -> @location(0) vec4f { return vec4f(f32(data[0])); }
`,
  });
  assert.notEqual(draw, 0);
  // no present surface: no tone map, so nothing finishes a frame to draw over; the frame itself is not refused
  for (let frame = 0; frame < 4; frame++) assert.equal(host.frame(), STATUS.Ok);
  assert.equal(host.ran(draw), false);
  // with a present surface (the null build takes anything for a canvas) the tone map finishes a frame, the draw goes
  // over it and present shows it: a frame with no camera at all
  const surface = glue.present_surface_attach(undefined) >>> 0;
  assert.notEqual(surface, 0);
  assert.equal(wasm.present_surface_configure(surface, 256, 128) >>> 0, STATUS.Ok);
  let ranAt = 0;
  for (let frame = 1; frame <= 8 && ranAt === 0; frame++) {
    assert.equal(host.frame(surface), STATUS.Ok, `frame ${frame} on the surface`);
    if (host.ran(draw)) ranAt = frame;
  }
  assert.ok(ranAt >= 1, "the draw ran over the finished frame");
  // and with a camera shown on the surface (what the browser case's picture needs: present draws a view's finish):
  // the frame is drawn, the draw still runs, and the view's row names the surface over the whole of it
  assert.equal(host.frame(surface, { width: 256, height: 128 }), STATUS.Ok);
  assert.equal(host.ran(draw), true);
  const column = (name) => wasm.table_column_ptr(layout.VIEW.id, layout.VIEW.columns.findIndex((c) => c.name === name)) >>> 0;
  assert.equal(new Uint32Array(wasm.memory.buffer, column("presentSurface"), 1)[0], surface);
  assert.deepEqual([...new Float32Array(wasm.memory.buffer, column("rect"), 4)], [0, 0, 1, 1]);
  assert.deepEqual([...new Uint16Array(wasm.memory.buffer, column("width"), 1), ...new Uint16Array(wasm.memory.buffer, column("height"), 1)], [256, 128]);
  assert.equal(host.free(draw), STATUS.Ok);
  assert.equal(host.frame(surface), STATUS.Ok);
  assert.equal(host.ran(draw), false);
  assert.equal(wasm.present_surface_release(surface) >>> 0, STATUS.Ok);

  const good = kernelOver(data);
  const refused = [
    { ...good, version: 2 }, // another version's record
    { ...good, work: 2 }, // no such work
    { ...good, before: 0 }, // the hybrid frame's cascades: no module of the core frame
    { ...good, target: TARGET.finish }, // a compute pass with a target
    { ...good, work: WORK.fullscreen }, // a draw with none
    { ...good, steps: [] }, // no step
    { ...good, steps: [{ ...good.steps[0], entry: "fill();" }] }, // an entry point that is not a name
    { ...good, bindings: [{ ...good.bindings[0], bind: 3 }] }, // no such use
    { ...good, bindings: [{ ...good.bindings[0], buffer: 0 }] }, // no buffer
  ];
  for (const [at, pass] of refused.entries()) assert.equal(host.declare(pass), 0, `record ${at}`);
  const record = encodePass(good);
  assert.equal(host.declare(record.slice(0, record.length - 8)), 0, "a record cut short");
  assert.equal(host.declare(record.slice(0, 12)), 0, "a header cut short");
  // and the same record whole is one
  const kernel = host.declare(record);
  assert.notEqual(kernel, 0);
  assert.equal(host.free(kernel), STATUS.Ok);
});

test("eight passes at once, then a ninth is refused until one is freed", () => {
  const data = host.alloc(64, USAGE.STORAGE);
  const handles = Array.from({ length: 8 }, () => host.declare(kernelOver(data)));
  assert.ok(handles.every((handle) => handle !== 0));
  assert.equal(new Set(handles).size, 8);
  assert.equal(host.declare(kernelOver(data)), 0);
  assert.equal(host.free(handles[2]), STATUS.Ok);
  const again = host.declare(kernelOver(data));
  assert.notEqual(again, 0);
  assert.notEqual(again, handles[2]);
  assert.equal(again & 0xffff, handles[2] & 0xffff, "the slot, under another handle");
  // a frame starts two pipelines, or one after a frame that came late (`pipeline/pacing.rs`): eight take twelve at most
  const all = [...handles.filter((_, at) => at !== 2), again];
  for (let frame = 0; frame < 12 && !all.every((handle) => host.ran(handle)); frame++) assert.equal(host.frame(), STATUS.Ok);
  assert.ok(all.every((handle) => host.ran(handle)));
});
