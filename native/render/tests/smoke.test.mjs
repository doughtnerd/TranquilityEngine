// The built module, as a host loads it (ADR 0827; api-and-models.md section 5.1): it instantiates, the exports of
// section 5.1 are there, and an empty frame runs: `frame_begin`, then `plan` with zero rows, which grows no memory.
// Run by `npm run test:render` (native/render/test.mjs) with `node --test`, against the committed
// src/engine/render/core/wasm/myco_render.wasm.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wasmDir = new URL("../../../src/engine/render/core/wasm/", import.meta.url);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const bytes = readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir)));
const recorded = JSON.parse(readFileSync(fileURLToPath(new URL("hash.json", wasmDir)), "utf8"));
/** The raw exports: the plain C ABI. One instance for the file; the tests run in order. */
const wasm = glue.initSync({ module: bytes });

/** render-abi's status codes (`Status`). */
const Status = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7 };

/** The plain exports of section 5.1 (`device_attach_native` is the native host's, section 5.3), and `args_ptr`. */
const PLAIN_EXPORTS = [
  "abi_version",
  "core_init",
  "scene_create",
  "surface_create",
  "table_column_ptr",
  "table_alloc_batch",
  "table_try_alloc",
  "table_free",
  "scene_reserve",
  "log_ptr",
  "frame_begin",
  "plan_views",
  "plan",
  "arena_ptr",
  "execute",
  "execute_seam",
  "packet_pack",
  "packet_apply",
  "results_ptr",
  "errors_ptr",
  "results_ack",
  "errors_ack",
  "panic_ptr",
  "asset_declare",
  "mesh_alloc",
  "mesh_commit",
  "texture_alloc",
  "texture_write",
  "shader_register",
  "shader_layout",
  "pipeline_request",
  "pipeline_stats",
  "query_ray",
  "query_bounds",
  "query_rect",
  "query_probe_ray_down",
  "diagnostics",
  "core_dispose",
  "args_ptr",
];
/** The exports that take a browser object, through the glue; and `source_hash`. */
const GLUE_EXPORTS = ["device_attach_web", "texture_import", "seam_texture_import", "source_hash"];

const CAPACITIES_BYTES = 64;
const SETTINGS_BYTES = 512;

const view = () => new DataView(wasm.memory.buffer);
const memoryBytes = () => wasm.memory.buffer.byteLength;

/** Writes the two records `frame_begin` reads into the argument block and returns their addresses. */
function writeFrameRecords({ frame, arenaBytes }) {
  const capacities = wasm.args_ptr();
  const settings = capacities + CAPACITIES_BYTES;
  new Uint8Array(wasm.memory.buffer, capacities, CAPACITIES_BYTES + SETTINGS_BYTES).fill(0);
  view().setUint32(capacities + 12 * 4, arenaBytes, true); // Capacities.arena_bytes
  view().setUint32(settings, frame, true); // FrameSettings.frame
  return [capacities, settings];
}

test("the module is the one hash.json records", () => {
  assert.equal(bytes.length, recorded.bytes["myco_render.wasm"]);
  assert.equal(glue.source_hash(), recorded.sourceHash);
});

test("every export of section 5.1 is there", () => {
  for (const name of PLAIN_EXPORTS) assert.equal(typeof wasm[name], "function", name);
  for (const name of GLUE_EXPORTS) assert.equal(typeof glue[name], "function", name);
  assert.ok(wasm.memory instanceof WebAssembly.Memory);
});

test("before core_init: the version and the static blocks answer, and nothing else does", () => {
  const version = wasm.abi_version();
  assert.ok(Number.isInteger(version) && version >= 0);
  assert.notEqual(wasm.args_ptr(), 0);
  assert.equal(wasm.args_ptr() % 16, 0);
  assert.notEqual(wasm.panic_ptr(), 0);
  assert.equal(view().getUint32(wasm.panic_ptr(), true), 0, "no panic has been recorded");

  assert.equal(wasm.plan(), 0);
  assert.equal(wasm.arena_ptr(), 0);
  const [capacities, settings] = writeFrameRecords({ frame: 1, arenaBytes: 0 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.NotInitialised);
  assert.equal(wasm.execute(), Status.NotInitialised);
});

test("core_init makes the core once", () => {
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(wasm.core_init(0, 0), Status.AlreadyInitialised);
});

test("an empty frame: frame_begin reserves, and plan with zero rows grows no memory", () => {
  const [capacities, settings] = writeFrameRecords({ frame: 7, arenaBytes: 3 * 65536 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
  const arena = wasm.arena_ptr();
  assert.notEqual(arena, 0);
  assert.equal(arena % 64, 0);
  // the arena is inside the memory, whole
  assert.ok(arena + 3 * 65536 <= memoryBytes());

  const before = memoryBytes();
  const summary = wasm.plan();
  assert.equal(memoryBytes(), before, "plan grew the memory");
  assert.notEqual(summary, 0);
  assert.equal(summary % 4, 0);
  const words = new Uint32Array(wasm.memory.buffer, summary, 24);
  assert.equal(words[0], 7, "PlanSummary.frame");
  // zero rows: no flags, no views, passes, ranges, instances, casters, moved rows, draws or triangles
  assert.deepEqual([...words.subarray(1, 10)], new Array(9).fill(0));
});

test("a second frame at the same capacities grows nothing and keeps the arena", () => {
  const arena = wasm.arena_ptr();
  const before = memoryBytes();
  const [capacities, settings] = writeFrameRecords({ frame: 8, arenaBytes: 3 * 65536 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
  const summary = wasm.plan();
  assert.equal(memoryBytes(), before);
  assert.equal(wasm.arena_ptr(), arena);
  assert.equal(view().getUint32(summary, true), 8);
});

test("frame_begin refuses records it was not given", () => {
  assert.equal(wasm.frame_begin(0, 0), Status.BadArgument);
});

test("without a device, execute says so and an attach that is not built yet resolves to its status", async () => {
  assert.equal(wasm.execute(), Status.NoDevice);
  // task P7a builds the attach; until then the promise resolves, with "not implemented"
  assert.equal(await glue.device_attach_web(undefined, undefined, undefined), Status.NotImplemented);
  assert.equal(wasm.execute(), Status.NoDevice);
});

test("core_dispose drops the core, and core_init makes another", () => {
  wasm.core_dispose();
  assert.equal(wasm.plan(), 0);
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  assert.equal(wasm.arena_ptr(), 0, "a new core has reserved nothing");
  wasm.core_dispose();
  assert.equal(view().getUint32(wasm.panic_ptr(), true), 0, "no panic was recorded");
});
