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
const { ABI_VERSION, CAPACITIES, CORE_CONFIG, DIAGNOSTICS, DRAWABLE, EXPORT_CLASS, FRAME_FLAGS, FRAME_SETTINGS, MAY_GROW, PLAN_FLAGS, PLAN_SUMMARY, RING_HEADER, TABLES, WIRE_HEADER, makeViews } = await import(new URL("../abi.generated.ts", wasmDir).href);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const bytes = readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir)));
const recorded = JSON.parse(readFileSync(fileURLToPath(new URL("hash.json", wasmDir)), "utf8"));
/** The raw exports: the plain C ABI. One instance for the file; the tests run in order. */
const wasm = glue.initSync({ module: bytes });

/** render-abi's status codes (`Status`). */
const Status = { Ok: 0, NotImplemented: 1, NotInitialised: 2, AlreadyInitialised: 3, BadArgument: 4, MemoryRefused: 5, NoDevice: 6, Device: 7 };

/**
 * The plain exports of section 5.1 (`device_attach_native` is the native host's, section 5.3), `args_ptr`,
 * `table_capacity` (ruling R38), `table_stale` (task P3) and `frame_open` (ruling R55).
 */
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
  "table_stale",
  "scene_reserve",
  "log_ptr",
  "frame_open",
  "frame_begin",
  "plan_views",
  "plan",
  "arena_ptr",
  "execute",
  "execute_seam",
  "seam_texture_release",
  "packet_pack",
  "packet_apply",
  "packet_merge",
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
  // the core's texture table (C15's texture half; listed by layout revision 9)
  "texture_stage",
  "texture_free",
  // the host's buffers on the device and their readbacks (CM3, seam S0b)
  "buffer_stage",
  "buffer_alloc",
  "buffer_write",
  "buffer_free",
  "mesh_free",
  // what the device said since of a texture's memory (CM3, task Q34)
  "texture_answer",
  "readback_request",
  "readback_take",
  // the host's passes (CM3, task D8a)
  "pass_declare",
  "pass_free",
  "pass_ran",
  // the registry of material shaders, plugins and features (CM3, seam S0h)
  "material_shader_register",
  "material_plugin_register",
  "material_feature",
  "material_refusals",
  // the kernel modules' texts (CM4, task KT)
  "kernel_texts_wanted",
  "kernel_text_stage",
  "kernel_text",
  // a cluster model's records and pages (CM3, task D8b″)
  "cluster_records",
  "cluster_page",
  "cluster_pool_limit",
  "cluster_pixel_error",
  "cluster_state",
  "cluster_refusals",
  // a mesh's own distance field (CM4, task D8c1)
  "mesh_field",
  // the words of an error record's text id (CM3, task FX18)
  "error_text",
  "errors_forget",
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
  // layout revision 7 (`docs/plans/2026-12-render-core-stages-rev7.md` section 2)
  "execute_group",
  "seam_masks_ptr",
  "occlusion_geometry",
  "occlusion_occluder",
  "occlusion_block",
  "lights_block",
  "local_casters",
  "batch_writes",
  "batch_written",
  "skin_palette_ptr",
  // the core frame (ADR 0834; seam T11 of docs/plans/2026-12-core-frame.md), and the null build's attach (seam T15)
  "execute_frame",
  "present_surface_configure",
  "present_surface_release",
  "warm_request",
  "warm_progress",
  "draw_log",
  "device_attach_null",
];
/** The exports that take a browser object, through the glue; and `source_hash`. */
const GLUE_EXPORTS = ["device_attach_web", "texture_import", "seam_texture_import", "present_surface_attach", "source_hash"];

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

/**
 * Writes the two records `frame_begin` reads into the argument block and returns their addresses. `rows` gives
 * other capacities by field name (`drawables`, `logRows`, ...).
 */
function writeFrameRecords({ frame, arenaBytes, flags = 0, rows = {} }) {
  const capacities = wasm.args_ptr();
  // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  writeHeader(CAPACITIES, capacities);
  writeHeader(FRAME_SETTINGS, settings);
  view().setUint32(capacities + CAPACITIES.fields.arenaBytes.offset, arenaBytes, true);
  for (const [name, count] of Object.entries(rows)) view().setUint32(capacities + CAPACITIES.fields[name].offset, count, true);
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
  assert.equal(wasm.seam_texture_release(0), Status.NotInitialised);
  // layout revision 7's: a status export answers NotInitialised, an address or a count 0
  for (const name of ["execute_group", "occlusion_geometry", "occlusion_occluder", "occlusion_block", "lights_block", "local_casters"]) {
    assert.equal(wasm[name](1, 0), Status.NotInitialised, name);
  }
  for (const name of ["seam_masks_ptr", "batch_writes", "batch_written", "skin_palette_ptr"]) assert.equal(wasm[name](0, 0), 0, name);
  // the core frame's (seam T11) and the null build's attach (T15): the same
  for (const name of ["execute_frame", "present_surface_configure", "present_surface_release", "warm_request", "warm_progress", "device_attach_null"]) {
    assert.equal(wasm[name](0, 0, 0), Status.NotInitialised, name);
  }
  assert.equal(wasm.draw_log(0, 0), 0, "draw_log");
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
  // seam_texture_release checks the slot first: past `import_slots` (the backend's 4,096 while that is 0), then the device
  assert.equal(wasm.seam_texture_release(4096), Status.BadArgument);
  assert.equal(wasm.seam_texture_release(0), Status.NoDevice);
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

// ---------------------------------------------------------------------------------------------------------------------
// The scene store through the raw exports (task P3): the tables' memory, handles, the log, `prev_world`, the rings and
// the diagnostics record. The rules themselves are tested in render-core (`tests/scene*.rs`, `tests/results.rs`); here
// the built module answers the same through the addresses a host reads.

test("the generated export list is the module's: every export has a class, and MAY_GROW names real exports", () => {
  const listed = Object.keys(EXPORT_CLASS).sort();
  assert.deepEqual(listed, [...PLAIN_EXPORTS, ...GLUE_EXPORTS].sort());
  for (const name of MAY_GROW) assert.notEqual(EXPORT_CLASS[name], "A0", name);
  assert.deepEqual([...MAY_GROW].sort(), listed.filter((name) => EXPORT_CLASS[name] !== "A0"));
  // the calls of a frame
  assert.ok(MAY_GROW.includes("frame_begin") && MAY_GROW.includes("execute") && !MAY_GROW.includes("plan"));
});

/** The views of one table over the module's memory as it is now. */
function tableViews(table) {
  const ptr = table.columns.map((_, column) => wasm.table_column_ptr(table.id, column));
  return makeViews(wasm.memory, table, { ptr, capacity: wasm.table_capacity(table.id) });
}

/** The diagnostics record, read into the frame arena: a reader of its `u32` fields by name. */
function readDiagnostics() {
  const at = wasm.arena_ptr();
  assert.equal(wasm.diagnostics(at, DIAGNOSTICS.stride), DIAGNOSTICS.stride);
  assert.equal(view().getUint16(at + WIRE_HEADER.opcode, true), DIAGNOSTICS.opcode);
  return (name, lane = 0) => view().getUint32(at + DIAGNOSTICS.fields[name].offset + lane * 4, true);
}

const SCENE_ROWS = { drawables: 64, batches: 8, meshes: 8, submeshes: 8, materials: 8, views: 2, passes: 4, cascades: 4, visSlots: 32, instances: 128, ranges: 16, casters: 24, lights: 8, probes: 4, fogVolumes: 2, overlayVertices: 96, overlayRanges: 6, lodGroups: 4, logRows: 16 };

test("frame_begin reserves every table at its capacity, and the columns are where the layout rule puts them", () => {
  assert.equal(wasm.core_init(...writeConfig({ resultRingBytes: 4096, errorRingBytes: 1024 })), Status.Ok);
  assert.equal(wasm.results_ptr(), 0, "no ring before the first frame_begin");
  const [capacities, settings] = writeFrameRecords({ frame: 1, arenaBytes: 65536, rows: SCENE_ROWS });
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
  // by table id: R44 for the lists; the tables layout revision 6 declared (14 to 18) by their own counts; revision 7's
  // LOD groups (19) by theirs, and the views' parameters (20) a row a view
  const rows = [0, 64, 8, 8, 8, 8, 2 * 32, 2, 4, 4, 16, 24, 24, 128, 8, 4, 2, 96, 6, 4, 2];
  for (const table of TABLES) {
    assert.equal(wasm.table_capacity(table.id), rows[table.id] ?? 0, table.name);
    // makeViews checks each address against the column's alignment and the memory's size
    const views = tableViews(table);
    for (const column of table.columns) assert.equal(views[column.name].length, (rows[table.id] ?? 0) * column.lanes, `${table.name}.${column.name}`);
    assert.equal(wasm.table_column_ptr(table.id, table.columns.length), 0, `${table.name}: no column past the last`);
    // the row tables: 1 to 5, the light, probe and fog volume tables (14 to 16), and the LOD groups (19)
    const rowTable = table.id <= 5 || (table.id >= 14 && table.id <= 16) || table.id === 19;
    assert.equal(wasm.log_ptr(table.id) !== 0, rowTable, `${table.name}: a log for a row table only`);
  }
  // the rings: the header is in bytes
  for (const [ring, bytes] of [[wasm.results_ptr(), 4096], [wasm.errors_ptr(), 1024]]) {
    assert.notEqual(ring, 0);
    assert.equal(view().getUint16(ring + WIRE_HEADER.opcode, true), RING_HEADER.opcode);
    assert.equal(view().getUint32(ring + RING_HEADER.fields.capacity.offset, true), bytes);
    assert.equal(view().getUint32(ring + RING_HEADER.fields.head.offset, true), view().getUint32(ring + RING_HEADER.fields.tail.offset, true));
  }
  wasm.plan();
});

test("handles, the log and prev_world through the exports", () => {
  const before = memoryBytes();
  // a pool refill: handles as u32 in the frame arena
  const pool = wasm.arena_ptr();
  assert.equal(wasm.table_alloc_batch(DRAWABLE.id, 4, pool), 4);
  const handles = [...new Uint32Array(wasm.memory.buffer, pool, 4)];
  assert.deepEqual(handles, [1, 2, 3, 4], "rows 1 to 4 at generation 0: row 0 is the null handle's");
  assert.equal(wasm.table_try_alloc(DRAWABLE.id), 5);

  // the writer's protocol (R40): the value in place, the group's bit, the row in the log when the byte was zero
  const drawables = tableViews(DRAWABLE);
  const log = new Uint32Array(wasm.memory.buffer, wasm.log_ptr(DRAWABLE.id), 1 + SCENE_ROWS.logRows);
  const writeWorld = (row, value) => {
    drawables.world.fill(value, row * 16, row * 16 + 16);
    const old = drawables.dirty[row];
    drawables.dirty[row] = old | DRAWABLE.groups.TRANSFORM;
    if (old === 0) log[1 + log[0]++] = row;
  };
  writeWorld(1, 1.5);
  writeWorld(2, 2.5);
  writeWorld(1, 1.75);
  assert.equal(log[0], 2, "a row is in the log once");
  wasm.plan();
  assert.equal(log[0], 0, "plan emptied the log");
  assert.equal(drawables.dirty[1], 0);
  assert.equal(drawables.prevWorld[16], 1.75, "a row written for the first time: prev_world = world");
  assert.equal(readDiagnostics()("rowsLive", DRAWABLE.id), 2);

  // the next frame: prev_world is the frame before's world, taken before this frame's write
  const [capacities, settings] = writeFrameRecords({ frame: 2, arenaBytes: 65536, rows: SCENE_ROWS });
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
  assert.equal(memoryBytes(), before, "a frame at the same capacities grew the memory");
  writeWorld(1, 9);
  wasm.table_free(DRAWABLE.id, handles[1]);
  wasm.plan();
  assert.equal(drawables.world[16], 9);
  assert.equal(drawables.prevWorld[16], 1.75);
  // the free took effect at plan: the generation is bumped and the row is zero
  assert.equal(drawables.gen[2], 1);
  assert.equal(drawables.world[32], 0);
  // a free through the stale handle, and the writes the host's writer skipped, are counted
  wasm.table_free(DRAWABLE.id, handles[1]);
  wasm.table_stale(DRAWABLE.id, 2);
  const diagnostics = readDiagnostics();
  assert.equal(diagnostics("staleWrites"), 3);
  assert.equal(diagnostics("rowsLive", DRAWABLE.id), 1);
  assert.equal(diagnostics("logOverflows"), 0);
  assert.ok(diagnostics("memoryBytes") > 0 && diagnostics("memoryBytes") <= memoryBytes());
  assert.equal(memoryBytes(), before);
});

test("scene_reserve grows a table, and a table_try_alloc past the reserve is refused and counted", () => {
  assert.equal(wasm.scene_reserve(2, 4000), Status.Ok);
  assert.equal(wasm.table_capacity(2), 4000);
  assert.equal(wasm.scene_reserve(99, 1), Status.BadArgument);
  // the material table has 8 rows: 7 objects
  for (let i = 0; i < 7; i++) assert.notEqual(wasm.table_try_alloc(5), 0);
  assert.equal(wasm.table_try_alloc(5), 0);
  assert.equal(readDiagnostics()("createRefused"), 1);
  wasm.results_ack(1);
  wasm.errors_ack(1);
  wasm.core_dispose();
  assert.equal(view().getUint32(wasm.panic_ptr(), true), 0, "no panic was recorded");
});

// ---------------------------------------------------------------------------------------------------------------------
// The worker packet through the raw exports (task P8; proof-layouts.md section 5): a page instance packs its frame,
// a second instance of the module, the worker's, applies the packet to its own tables. What a packet holds and what
// a worker refuses is tested in render-core (`tests/packet.rs`); here the built module does it through the addresses
// a host passes.

const { PACKET_HEADER, PACKET_SECTION, PACKET_MAGIC, SECTION_FLAGS } = await import(new URL("../abi.generated.ts", wasmDir).href);
/** Where a packet holds the page's `Capacities` and `FrameSettings` records: after its header and the frame section's. */
const PACKET_CAPACITIES_AT = PACKET_HEADER.stride + PACKET_SECTION.stride;
const PACKET_SETTINGS_AT = PACKET_CAPACITIES_AT + CAPACITIES.stride;

test("a frame packed on the page is applied in a worker: packet_pack, packet_apply", async () => {
  // the worker's instance: the same module, its own memory and its own core
  const workerGlue = await import(`${new URL("myco_render.js", wasmDir).href}?worker`);
  const worker = workerGlue.initSync({ module: bytes });
  assert.notEqual(worker.memory, wasm.memory);
  const workerView = () => new DataView(worker.memory.buffer);
  const u8 = (instance, at, length) => new Uint8Array(instance.memory.buffer, at, length);
  const viewsOf = (instance, table) => makeViews(instance.memory, table, { ptr: table.columns.map((_, column) => instance.table_column_ptr(table.id, column)), capacity: instance.table_capacity(table.id) });
  const counter = (instance, name) => {
    const at = instance.arena_ptr();
    assert.equal(instance.diagnostics(at, DIAGNOSTICS.stride), DIAGNOSTICS.stride);
    return new DataView(instance.memory.buffer).getUint32(at + DIAGNOSTICS.fields[name].offset, true);
  };
  const staleWrites = (instance) => counter(instance, "staleWrites");

  assert.equal(wasm.core_init(...writeConfig()), Status.Ok);
  const config = worker.args_ptr();
  u8(worker, config, CORE_CONFIG.stride).fill(0);
  workerView().setUint16(config + WIRE_HEADER.opcode, CORE_CONFIG.opcode, true);
  workerView().setUint16(config + WIRE_HEADER.version, CORE_CONFIG.version, true);
  assert.equal(worker.core_init(config, CORE_CONFIG.stride), Status.Ok);

  const ARENA = 65536;
  /** The page's frame: `frame_begin`, the writes, the packet. Returns the packet's bytes, copied out of the arena. */
  const pageFrame = (frame, writes, cap = ARENA) => {
    const [capacities, settings] = writeFrameRecords({ frame, arenaBytes: ARENA, rows: SCENE_ROWS });
    assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
    const drawables = viewsOf(wasm, DRAWABLE);
    const log = new Uint32Array(wasm.memory.buffer, wasm.log_ptr(DRAWABLE.id), 1 + SCENE_ROWS.logRows);
    writes((row, value) => {
      drawables.world.fill(value, row * 16, row * 16 + 16);
      const old = drawables.dirty[row];
      drawables.dirty[row] = old | DRAWABLE.groups.TRANSFORM;
      if (old === 0) log[1 + log[0]++] = row;
    });
    const before = memoryBytes();
    const length = wasm.packet_pack(wasm.arena_ptr(), cap);
    assert.equal(memoryBytes(), before, "packet_pack grew the memory");
    assert.equal(log[0], 0, "packet_pack is the page's end of frame: it emptied the log");
    return u8(wasm, wasm.arena_ptr(), length).slice();
  };
  /** The worker's frame: `frame_begin` with the packet's own records, the packet in the arena, `packet_apply`, `plan`. */
  const workerFrame = (packet, records = packet) => {
    const capacities = worker.args_ptr();
    const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
    u8(worker, capacities, CAPACITIES.stride).set(records.subarray(PACKET_CAPACITIES_AT, PACKET_CAPACITIES_AT + CAPACITIES.stride));
    u8(worker, settings, FRAME_SETTINGS.stride).set(records.subarray(PACKET_SETTINGS_AT, PACKET_SETTINGS_AT + FRAME_SETTINGS.stride));
    assert.equal(worker.frame_begin(capacities, settings), Status.Ok);
    u8(worker, worker.arena_ptr(), packet.length).set(packet);
    worker.packet_apply(worker.arena_ptr(), packet.length);
    return readSummaryOf(worker, worker.plan());
  };
  const readSummaryOf = (instance, at) => (name) => new DataView(instance.memory.buffer).getUint32(at + PLAN_SUMMARY.fields[name].offset, true);

  // frame 1: four drawables created
  const handles = [];
  const first = pageFrame(1, (writeWorld) => {
    for (let i = 0; i < 4; i++) {
      handles.push(wasm.table_try_alloc(DRAWABLE.id));
      writeWorld(handles[i], 1 + i);
    }
  });
  const header = new DataView(first.buffer);
  assert.equal(header.getUint16(WIRE_HEADER.opcode, true), PACKET_HEADER.opcode);
  assert.equal(header.getUint32(PACKET_HEADER.fields.magic.offset, true), PACKET_MAGIC);
  assert.equal(header.getUint32(PACKET_HEADER.fields.abiVersion.offset, true), ABI_VERSION);
  assert.equal(header.getUint32(PACKET_HEADER.fields.frame.offset, true), 1);
  assert.equal(header.getUint32(PACKET_HEADER.fields.byteLength.offset, true), first.length);
  // the frame section, then the drawables': the page's records travel in the first
  assert.equal(header.getUint16(PACKET_HEADER.fields.sectionCount.offset, true), 2);
  assert.equal(header.getUint32(PACKET_HEADER.stride + PACKET_SECTION.fields.table.offset, true), 0);
  assert.equal(header.getUint32(PACKET_HEADER.stride + PACKET_SECTION.fields.flags.offset, true), SECTION_FLAGS.WHOLE);
  assert.equal(header.getUint16(PACKET_CAPACITIES_AT + WIRE_HEADER.opcode, true), CAPACITIES.opcode);
  assert.equal(header.getUint16(PACKET_SETTINGS_AT + WIRE_HEADER.opcode, true), FRAME_SETTINGS.opcode);
  const section = PACKET_SETTINGS_AT + FRAME_SETTINGS.stride;
  assert.equal(header.getUint32(section + PACKET_SECTION.fields.table.offset, true), DRAWABLE.id);
  assert.equal(header.getUint32(section + PACKET_SECTION.fields.rows.offset, true), 4);

  let summary = workerFrame(first);
  assert.equal(summary("frame"), 1);
  assert.equal(worker.table_capacity(DRAWABLE.id), SCENE_ROWS.drawables, "the worker's tables are the page's size");
  let rows = viewsOf(worker, DRAWABLE);
  for (let i = 0; i < 4; i++) {
    assert.equal(rows.world[handles[i] * 16], 1 + i);
    assert.equal(rows.prevWorld[handles[i] * 16], 1 + i, "a row created on the worker: prev_world = world");
  }
  assert.equal(staleWrites(worker), 0);

  // frame 2: two rows move and one is freed
  const second = pageFrame(2, (writeWorld) => {
    writeWorld(handles[0], 10);
    writeWorld(handles[2], 30);
    wasm.table_free(DRAWABLE.id, handles[1]);
  });
  const workerMemory = worker.memory.buffer.byteLength;
  summary = workerFrame(second);
  assert.equal(worker.memory.buffer.byteLength, workerMemory, "a frame at the same capacities grew the worker's memory");
  rows = viewsOf(worker, DRAWABLE);
  const page = viewsOf(wasm, DRAWABLE);
  assert.deepEqual([...rows.world.subarray(0, 5 * 16)], [...page.world.subarray(0, 5 * 16)]);
  assert.deepEqual([...rows.gen.subarray(0, 5)], [0, 0, 1, 0, 0], "the freed row's generation is bumped on the worker too");
  assert.deepEqual([...page.gen.subarray(0, 5)], [0, 0, 1, 0, 0]);
  assert.equal(rows.prevWorld[handles[0] * 16], 1, "R36 on the worker: the frame before's matrix");
  assert.equal(rows.prevWorld[handles[2] * 16], 3);

  // a packet of another layout version is dropped and counted; the same bytes with the version put back are applied
  const third = pageFrame(3, (writeWorld) => writeWorld(handles[3], 40));
  const wrong = third.slice();
  wrong[PACKET_HEADER.fields.abiVersion.offset] ^= 1;
  workerFrame(wrong);
  // counted as a dropped packet (layout revision 6, task B17), not as a stale write
  assert.equal(counter(worker, "packetsDropped"), 1);
  assert.equal(staleWrites(worker), 0);
  assert.equal(viewsOf(worker, DRAWABLE).world[handles[3] * 16], 4);
  workerFrame(third);
  assert.equal(counter(worker, "packetsDropped"), 1);
  assert.equal(staleWrites(worker), 0);
  assert.equal(viewsOf(worker, DRAWABLE).world[handles[3] * 16], 40);

  // a packet that does not fit is not written
  assert.equal(pageFrame(4, (writeWorld) => writeWorld(handles[0], 11), 600).length, 0);

  for (const instance of [wasm, worker]) {
    instance.core_dispose();
    assert.equal(new DataView(instance.memory.buffer).getUint32(instance.panic_ptr(), true), 0, "no panic was recorded");
  }
});
