// Tests of the frame's own contract. A stage's task writes its own test file; it does not edit this one.
//
// The built module, as a host loads it (ADR 0827; api-and-models.md section 5.1): it instantiates, the exports of
// section 5.1 are there, `core_init` reads its configuration record and refuses bytes that are not one (ruling R45),
// and an empty frame runs: `frame_begin`, then `plan` with zero rows, which grows no memory; a `frame_begin` the
// module cannot hold is refused and its frame skipped (ruling R35). Nothing here depends on what a stage does with its
// rows. Run by `npm run test:render` (native/render/test.mjs) with `node --test`, against the
// committed src/engine/render/core/wasm/myco_render.wasm.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wasmDir = new URL("../../../src/engine/render/core/wasm/", import.meta.url);
// The boundary's layouts as the TypeScript side has them (render-abi-gen's output; Node strips its types).
const { ABI_VERSION, CAPACITIES, CORE_CONFIG, FRAME_FLAGS, FRAME_SETTINGS, PLAN_FLAGS, PLAN_SUMMARY, TABLES, WIRE_HEADER } = await import(new URL("../abi.generated.ts", wasmDir).href);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const bytes = readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir)));
const recorded = JSON.parse(readFileSync(fileURLToPath(new URL("hash.json", wasmDir)), "utf8"));
/** The raw exports: the plain C ABI. One instance for the file; the tests run in order. */
const wasm = glue.initSync({ module: bytes });

/** render-abi's status codes (`Status`). */
const Status = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7 };

/** The plain exports of section 5.1 (`device_attach_native` is the native host's, section 5.3), `args_ptr`, and `table_capacity` (ruling R38). */
const PLAIN_EXPORTS = [
  "abi_version",
  "core_init",
  "scene_create",
  "surface_create",
  "table_column_ptr",
  "table_capacity",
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

/** `plan_flags::MEMORY_REFUSED` and `frame_flags::FULL_RESYNC`. */
const PLAN_MEMORY_REFUSED = PLAN_FLAGS.MEMORY_REFUSED;
const FRAME_FULL_RESYNC = FRAME_FLAGS.FULL_RESYNC;

const view = () => new DataView(wasm.memory.buffer);
const memoryBytes = () => wasm.memory.buffer.byteLength;

/** Zeroes a record's bytes at `at` and writes its header (ruling R34: every record starts with one). */
function writeHeader(record, at) {
  new Uint8Array(wasm.memory.buffer, at, record.stride).fill(0);
  view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  view().setUint16(at + WIRE_HEADER.version, record.version, true);
}

/**
 * Writes the record `core_init` reads (`CoreConfig`, ruling R45) into the argument block and returns its address and
 * its length in bytes. A field left out is 0, which asks for the core's default.
 */
function writeConfig({ resultRingBytes = 0, errorRingBytes = 0, initialArenaBytes = 0, tier = 0 } = {}) {
  const config = wasm.args_ptr();
  writeHeader(CORE_CONFIG, config);
  view().setUint32(config + CORE_CONFIG.fields.resultRingBytes.offset, resultRingBytes, true);
  view().setUint32(config + CORE_CONFIG.fields.errorRingBytes.offset, errorRingBytes, true);
  view().setUint32(config + CORE_CONFIG.fields.initialArenaBytes.offset, initialArenaBytes, true);
  view().setUint32(config + CORE_CONFIG.fields.tier.offset, tier, true);
  return [config, CORE_CONFIG.stride];
}

/** Writes the two records `frame_begin` reads into the argument block and returns their addresses. */
function writeFrameRecords({ frame, arenaBytes, flags = 0 }) {
  const capacities = wasm.args_ptr();
  // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  writeHeader(CAPACITIES, capacities);
  writeHeader(FRAME_SETTINGS, settings);
  view().setUint32(capacities + CAPACITIES.fields.arenaBytes.offset, arenaBytes, true);
  view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frame, true);
  view().setUint32(settings + FRAME_SETTINGS.fields.flags.offset, flags, true);
  return [capacities, settings];
}

/** The plan summary at `at`: its header's opcode, and a reader of its `u32` fields by name (`lane` for an array). */
function readSummary(at) {
  const field = (name, lane = 0) => view().getUint32(at + PLAN_SUMMARY.fields[name].offset + lane * 4, true);
  return { opcode: view().getUint16(at + WIRE_HEADER.opcode, true), field };
}

test("the module is the one hash.json records", () => {
  assert.equal(bytes.length, recorded.bytes["myco_render.wasm"]);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), recorded.sha256["myco_render.wasm"]);
  assert.equal(glue.source_hash(), recorded.sourceHash);
});

test("every export of section 5.1 is there", () => {
  for (const name of PLAIN_EXPORTS) assert.equal(typeof wasm[name], "function", name);
  for (const name of GLUE_EXPORTS) assert.equal(typeof glue[name], "function", name);
  assert.ok(wasm.memory instanceof WebAssembly.Memory);
});

test("before core_init: the version and the static blocks answer, and nothing else does", () => {
  // a raw export returns a signed i32; the module was built from the descriptors the TypeScript was generated from
  assert.equal(wasm.abi_version() >>> 0, ABI_VERSION);
  assert.notEqual(wasm.args_ptr(), 0);
  assert.equal(wasm.args_ptr() % 16, 0);
  assert.notEqual(wasm.panic_ptr(), 0);
  assert.equal(view().getUint32(wasm.panic_ptr(), true), 0, "no panic has been recorded");

  assert.equal(wasm.plan(), 0);
  assert.equal(wasm.arena_ptr(), 0);
  for (const table of TABLES) {
    assert.equal(wasm.table_capacity(table.id), 0, `${table.name}: no rows are reserved without a core`);
    assert.equal(wasm.table_column_ptr(table.id, 0), 0, table.name);
  }
  const [capacities, settings] = writeFrameRecords({ frame: 1, arenaBytes: 0 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.NotInitialised);
  assert.equal(wasm.execute(), Status.NotInitialised);
});

test("core_init refuses a configuration that is not its record, and makes no core", () => {
  // another record's header
  const [config, length] = writeConfig({ resultRingBytes: 65536, errorRingBytes: 16384 });
  view().setUint16(config + WIRE_HEADER.opcode, CAPACITIES.opcode, true);
  assert.equal(wasm.core_init(config, length), Status.BadArgument);
  // another version of the family
  writeConfig();
  view().setUint16(config + WIRE_HEADER.version, CORE_CONFIG.version + 1, true);
  assert.equal(wasm.core_init(config, length), Status.BadArgument);
  // a length that cannot hold the record
  writeConfig();
  assert.equal(wasm.core_init(config, length - 1), Status.BadArgument);
  // a length and no address
  assert.equal(wasm.core_init(0, length), Status.BadArgument);

  // a refused core_init left no core behind
  assert.equal(wasm.plan(), 0);
  const [capacities, settings] = writeFrameRecords({ frame: 1, arenaBytes: 0 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.NotInitialised);
});

test("core_init makes the core once, from its configuration record", () => {
  assert.equal(wasm.core_init(...writeConfig({ resultRingBytes: 65536, errorRingBytes: 16384, initialArenaBytes: 0, tier: 2 })), Status.Ok);
  assert.equal(wasm.core_init(...writeConfig()), Status.AlreadyInitialised);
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
  const read = readSummary(summary);
  assert.equal(read.opcode, PLAN_SUMMARY.opcode, "the summary is a wire record");
  assert.equal(read.field("frame"), 7, "PlanSummary.frame");
  assert.equal(read.field("flags") & PLAN_MEMORY_REFUSED, 0, "PlanSummary.flags");
});

test("a second frame at the same capacities grows nothing and keeps the arena", () => {
  const arena = wasm.arena_ptr();
  const before = memoryBytes();
  const [capacities, settings] = writeFrameRecords({ frame: 8, arenaBytes: 3 * 65536 });
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
  const summary = wasm.plan();
  assert.equal(memoryBytes(), before);
  assert.equal(wasm.arena_ptr(), arena);
  assert.equal(readSummary(summary).field("frame"), 8);
});

test("frame_begin refuses a record with another record's header", () => {
  const [capacities, settings] = writeFrameRecords({ frame: 8, arenaBytes: 3 * 65536 });
  view().setUint16(capacities + WIRE_HEADER.opcode, FRAME_SETTINGS.opcode, true);
  assert.equal(wasm.frame_begin(capacities, settings), Status.BadArgument);
});

test("frame_begin refuses records it was not given", () => {
  assert.equal(wasm.frame_begin(0, 0), Status.BadArgument);
});

test("a frame_begin the module cannot hold is refused, and plan skips its frame", () => {
  const arena = wasm.arena_ptr();
  const before = memoryBytes();
  // more than a 32-bit module can hold in one block, whatever its memory's limit
  const [capacities, settings] = writeFrameRecords({ frame: 9, arenaBytes: 0xffff_ffff, flags: FRAME_FULL_RESYNC });
  assert.equal(wasm.frame_begin(capacities, settings), Status.MemoryRefused);
  assert.equal(memoryBytes(), before, "a refused frame_begin grew the memory");
  assert.equal(wasm.arena_ptr(), arena, "the arena keeps what it had");

  // no stage ran: the summary is the frame number and the flag, and the resync that was asked for is not acknowledged
  const summary = wasm.plan();
  assert.equal(memoryBytes(), before);
  const payload = [...new Uint32Array(wasm.memory.buffer, summary + WIRE_HEADER.bytes, (PLAN_SUMMARY.stride - WIRE_HEADER.bytes) / 4)];
  assert.deepEqual(payload, [9, PLAN_MEMORY_REFUSED, ...new Array(payload.length - 2).fill(0)]);

  // the next frame that fits is a frame again
  const [capacities2, settings2] = writeFrameRecords({ frame: 10, arenaBytes: 3 * 65536 });
  assert.equal(wasm.frame_begin(capacities2, settings2), Status.Ok);
  const next = readSummary(wasm.plan());
  assert.equal(next.field("frame"), 10);
  assert.equal(next.field("flags") & PLAN_MEMORY_REFUSED, 0);
  assert.equal(memoryBytes(), before);
  assert.equal(wasm.arena_ptr(), arena);
});

test("without a device, execute says so", () => {
  assert.equal(wasm.execute(), Status.NoDevice);
});

test("core_dispose drops the core, and core_init makes another", () => {
  wasm.core_dispose();
  assert.equal(wasm.plan(), 0);
  assert.equal(wasm.core_init(...writeConfig()), Status.Ok);
  assert.equal(wasm.arena_ptr(), 0, "a new core has reserved nothing");
  wasm.core_dispose();
});

test("core_init with a length of 0 takes the defaults: the record with every field 0", () => {
  assert.equal(wasm.core_init(0, 0), Status.Ok);
  wasm.core_dispose();
  // whatever the address: no byte is read
  assert.equal(wasm.core_init(wasm.args_ptr(), 0), Status.Ok);
  wasm.core_dispose();
  assert.equal(view().getUint32(wasm.panic_ptr(), true), 0, "no panic was recorded");
});
