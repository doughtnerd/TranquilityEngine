// The 2 GB budget run in the built module (ADR 0827 section 10.1, task B13; the stages plan's "Gates, classified": a hard
// gate, "wasm32's address space"). **The coordinator runs it, in wave 6**, with no agent running, on a quiet machine. It
// is not part of `npm run test:render` and no test runner picks it up: it is a script.
//
//   node native/render/testdata/budget/budget.module.mjs            (2,048 MiB)
//   MYCO_BUDGET_MIB=64 node native/render/testdata/budget/budget.module.mjs     (the quick run that shows it works)
//
// The Rust half, `render-core/tests/budget_2gb.rs`, holds the same sizing on the host; this one holds it in the
// committed module (`src/engine/render/core/wasm/myco_render.wasm`), whose linear memory is the 32-bit address space
// (4 GiB at most, `shared-memory/README.md` Q2) a browser grants the core. What it does: it sizes a scene of
// `MYCO_BUDGET_MIB` MiB of tables and frame arena by the generated layout rule (`columnOffsets`), calls `core_init`
// and one `frame_begin` for it, writes a byte into every 4 KiB page of every column of every table and the arena
// through the views a host makes, reads each back, runs `plan`, and runs a second frame at the same capacities, which
// must not grow the memory. It exits 1 when `frame_begin` refuses, a byte differs, a frame is skipped or the steady
// frame grows the memory. About 1 to 5 seconds for 2,048 MiB (1,024 MiB took 0.5 s to reserve), which the module reserves with `memory.grow`;
// its memory ends about 36% above the target (1,024 MiB asked, 1,391 MiB held), the stages' scratch.
//
// It prints the capacities, the tables' and the arena's bytes by the layout rule, the module's memory before and after
// (the stages' scratch is in the difference), the pages touched, and the milliseconds `frame_begin`, the touch, `plan`
// and the steady frame took. Readings, not gates, except the exit code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const wasmDir = new URL("../../../../src/engine/render/core/wasm/", import.meta.url);
const { CAPACITIES, CORE_CONFIG, FRAME_SETTINGS, PLAN_FLAGS, PLAN_SUMMARY, TABLES, WIRE_HEADER, columnOffsets } = await import(new URL("../abi.generated.ts", wasmDir).href);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const wasm = glue.initSync({ module: readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir))) });

const mib = Number(process.env.MYCO_BUDGET_MIB ?? 2048);
const target = mib * 1024 * 1024;
const view = () => new DataView(wasm.memory.buffer);

/** The rows of each table for `n` drawables, by table id minus one: the same proportions as `budget_2gb.rs`. */
function capacitiesOf(n, arenaBytes) {
  const c = {
    drawables: n, batches: Math.floor(n / 16) + 1, meshes: Math.floor(n / 64) + 1, submeshes: Math.floor(n / 32) + 1, materials: Math.floor(n / 128) + 1,
    views: 8, passes: 64, cascades: 16, visSlots: Math.floor(n / 8) + 1, instances: 2 * n, ranges: Math.floor(n / 16) + 1, casters: Math.floor(n / 2) + 1,
    arenaBytes, logRows: n, lights: Math.floor(n / 64) + 1, probes: 64, fogVolumes: 64, overlayVertices: Math.floor(n / 16) + 1, overlayRanges: 64,
  };
  c.rows = [c.drawables, c.batches, c.meshes, c.submeshes, c.materials, c.views * c.visSlots, c.views, c.passes, c.cascades, c.ranges, c.casters, c.casters, c.instances, c.lights, c.probes, c.fogVolumes, c.overlayVertices, c.overlayRanges];
  return c;
}

const tableBytes = (c) => TABLES.reduce((sum, table, i) => sum + columnOffsets(table, c.rows[i]).bytes, 0);

const arenaBytes = Math.floor(target / 8);
let [lo, hi] = [1, 2 ** 28];
while (lo < hi) {
  const mid = lo + Math.ceil((hi - lo) / 2);
  if (tableBytes(capacitiesOf(mid, arenaBytes)) <= target - arenaBytes) lo = mid;
  else hi = mid - 1;
}
const c = capacitiesOf(lo, arenaBytes);
const tables = tableBytes(c);
console.log(`capacities: ${c.drawables} drawables, ${c.batches} batches, ${c.instances} instances, ${c.casters} casters, ${c.views * c.visSlots} view inputs, 8 views, arena ${arenaBytes} B`);
console.log(`tables by the layout rule: ${tables} B (${(tables / 1048576).toFixed(1)} MiB); arena ${(arenaBytes / 1048576).toFixed(1)} MiB; target ${mib} MiB`);
assert.ok(tables + arenaBytes <= target && tables + arenaBytes >= target * 0.95, "the sizing is within 5% of the target");

function header(record, at) {
  new Uint8Array(wasm.memory.buffer, at, record.stride).fill(0);
  view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  view().setUint16(at + WIRE_HEADER.version, record.version, true);
}

/** `frame_begin` for `c`, frame number `frame`. */
function begin(frame) {
  const capacities = wasm.args_ptr();
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  header(CAPACITIES, capacities);
  header(FRAME_SETTINGS, settings);
  for (const [name, field] of Object.entries(CAPACITIES.fields)) if (typeof c[name] === "number") view().setUint32(capacities + field.offset, c[name], true);
  view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frame, true);
  view().setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, 8, true);
  return wasm.frame_begin(capacities, settings);
}

header(CORE_CONFIG, wasm.args_ptr());
assert.equal(wasm.core_init(wasm.args_ptr(), CORE_CONFIG.stride), 0, "core_init");
const memoryBefore = wasm.memory.buffer.byteLength;
let at = performance.now();
const status = begin(1);
const reserveMs = performance.now() - at;
if (status !== 0) {
  console.error(`frame_begin refused the budget: status ${status}`);
  process.exit(1);
}
const memoryAfter = wasm.memory.buffer.byteLength;
console.log(`the module's memory: ${(memoryBefore / 1048576).toFixed(1)} MiB before, ${(memoryAfter / 1048576).toFixed(1)} MiB after (4096 MiB is the wasm32 cap)`);
assert.ok(memoryAfter >= tables + arenaBytes, "the module holds at least the tables and the arena");

// every page of every column and the arena, written and read back through views made after the call that grew the memory
at = performance.now();
const places = [];
for (const table of TABLES) {
  const capacity = wasm.table_capacity(table.id);
  table.columns.forEach((column, i) => {
    const value = ((table.id * 31 + i) & 0xff) | 1;
    places.push({ ptr: wasm.table_column_ptr(table.id, i), bytes: capacity * column.stride, value, what: `${table.name}.${column.name}` });
  });
}
places.push({ ptr: wasm.arena_ptr(), bytes: arenaBytes, value: 0xa7, what: "the arena" });
let pages = 0;
for (const { ptr, bytes, value } of places) {
  if (ptr === 0 || bytes === 0) continue;
  const all = new Uint8Array(wasm.memory.buffer, ptr, bytes);
  for (let i = 0; i < bytes; i += 4096) (all[i] = value), pages++;
  all[bytes - 1] = value;
  pages++;
}
const touchMs = performance.now() - at;
let read = 0;
for (const { ptr, bytes, value, what } of places) {
  if (ptr === 0 || bytes === 0) continue;
  const all = new Uint8Array(wasm.memory.buffer, ptr, bytes);
  for (let i = 0; i < bytes; i += 4096) assert.equal(all[i], value, `${what} at ${i}`), read++;
  assert.equal(all[bytes - 1], value, `${what}'s last byte`), read++;
}
assert.equal(read, pages);

at = performance.now();
const summary = wasm.plan();
const planMs = performance.now() - at;
assert.notEqual(summary, 0, "plan");
const flags = view().getUint32(summary + PLAN_SUMMARY.fields.flags.offset, true);
assert.equal(flags & PLAN_FLAGS.MEMORY_REFUSED, 0, "plan skipped the frame");
const memoryPlanned = wasm.memory.buffer.byteLength;

at = performance.now();
assert.equal(begin(2), 0, "the steady frame_begin");
wasm.plan();
const steadyMs = performance.now() - at;
assert.equal(wasm.memory.buffer.byteLength, memoryPlanned, "a steady frame grew the memory");
console.log(`${pages} pages touched and read back; frame_begin ${reserveMs.toFixed(1)} ms, touch ${touchMs.toFixed(1)} ms, plan ${planMs.toFixed(1)} ms, steady frame ${steadyMs.toFixed(1)} ms`);
wasm.core_dispose();
