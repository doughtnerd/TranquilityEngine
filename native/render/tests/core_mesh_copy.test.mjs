// The core's CPU copy of a mesh for the queries (CM3 task F-A; ruling R108), through the built module's exports as a
// host calls them: the columns at `table_column_ptr`, then `mesh_alloc`, `mesh_commit`, `mesh_free` and `query_ray`.
//
// A mesh with streams after its interleaved vertices (`mesh_alloc`'s `layout` carries their bits in its high 16) is
// kept for picking from its interleaved block only, by the rule the page's module uses (`render-plan`'s
// `interleaved_bytes`); a copy the store refuses is said on the error ring; `mesh_free` forgets the copy, and a row
// handed out again answers with its new mesh. The default build, no device: `mesh_commit` keeps the copy before it
// gives the room back, as with one. Run by `node --test native/render/tests/` after `npm run build:render`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wasmDir = new URL("../../../src/engine/render/core/wasm/", import.meta.url);
const { CAPACITIES, CORE_CONFIG, DRAWABLE, DRAWABLE_FLAGS, ERROR, FRAME_SETTINGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_STREAMS, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, RAY_HIT_BOX, RING_HEADER, WIRE_HEADER, makeViews } = await import(new URL("../abi.generated.ts", wasmDir).href);
const glue = await import(new URL("myco_render.js", wasmDir).href);
const wasm = glue.initSync({ module: readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir))) });

const Status = { Ok: 0, BadArgument: 4 };
/** `render-core`'s `RING_DATA`: a ring's data starts this many bytes after its header. */
const RING_DATA = 32;
/** `render-plan`'s `QueryRay` (32 bytes) and `RayHit` (16) strides, as `Queries.ts` writes and reads them. */
const RAY = 32, HIT = 16;
/** POSITION_NORMAL_UV: 32 bytes a vertex; the COLOR stream after the interleaved vertices: 16. */
const STRIDE = 32, COLOR_BYTES = 16;

const view = () => new DataView(wasm.memory.buffer);

function writeHeader(record, at) {
  new Uint8Array(wasm.memory.buffer, at, record.stride).fill(0);
  view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  view().setUint16(at + WIRE_HEADER.version, record.version, true);
}

function frameBegin(frame) {
  const capacities = wasm.args_ptr();
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  writeHeader(CAPACITIES, capacities);
  writeHeader(FRAME_SETTINGS, settings);
  view().setUint32(capacities + CAPACITIES.fields.arenaBytes.offset, 65536, true);
  for (const [name, count] of Object.entries({ drawables: 8, meshes: 8, submeshes: 8, views: 1, logRows: 16 })) {
    view().setUint32(capacities + CAPACITIES.fields[name].offset, count, true);
  }
  view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frame, true);
  assert.equal(wasm.frame_begin(capacities, settings), Status.Ok);
}

function tableViews(table) {
  const ptr = table.columns.map((_, column) => wasm.table_column_ptr(table.id, column));
  return makeViews(wasm.memory, table, { ptr, capacity: wasm.table_capacity(table.id) });
}

/** The quad's corners, in the plane y = 0 from -1 to 1 in x and z. */
const QUAD = [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1]];

/**
 * A core with a ring, one drawable at the origin on layer 1, and a mesh row kept for picking (local box the quad's,
 * 32-bit indices). Returns the two handles.
 */
function scene() {
  wasm.core_dispose();
  const config = wasm.args_ptr();
  writeHeader(CORE_CONFIG, config);
  assert.equal(wasm.core_init(config, CORE_CONFIG.stride), Status.Ok);
  frameBegin(1);
  const mesh = wasm.table_try_alloc(MESH.id);
  const drawable = wasm.table_try_alloc(DRAWABLE.id);
  assert.ok(mesh !== 0 && drawable !== 0);
  writeMeshRow(mesh, MESH_FLAGS.HAS_CPU_COPY);
  const d = tableViews(DRAWABLE);
  const row = drawable & 0x3fffff;
  d.world.fill(0, row * 16, row * 16 + 16);
  for (const k of [0, 5, 10, 15]) d.world[row * 16 + k] = 1;
  d.flags[row] = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
  d.layerMask[row] = 1;
  d.mesh[row] = mesh;
  d.dirty[row] = DRAWABLE.groups.TRANSFORM | DRAWABLE.groups.MESH;
  return { mesh, drawable };
}

function writeMeshRow(mesh, flags) {
  const m = tableViews(MESH);
  const row = mesh & 0x3fffff;
  m.localBounds.set([-1, -0.01, -1, 1, 0.01, 1], row * 6);
  m.flags[row] = flags;
  m.indexFormat[row] = MESH_INDEX_FORMAT_U32;
}

/**
 * Commits a POSITION_NORMAL_UV mesh with the COLOR stream: `positions` (one a vertex; normal and UV zero), then a
 * colour a vertex (`colours`, four floats each), then `indices` as u32.
 */
function commit(mesh, positions, colours, indices) {
  const n = positions.length;
  const vertexBytes = n * (STRIDE + COLOR_BYTES), indexBytes = indices.length * 4;
  const layout = MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV | (MESH_STREAMS.COLOR << 16);
  const at = wasm.mesh_alloc(mesh, vertexBytes, indexBytes, layout) >>> 0;
  assert.notEqual(at, 0, "mesh_alloc refused the mesh");
  const f = new Float32Array(wasm.memory.buffer, at, vertexBytes / 4);
  f.fill(0);
  positions.forEach((p, v) => f.set(p, v * (STRIDE / 4)));
  colours.forEach((c, v) => f.set(c, (n * STRIDE) / 4 + v * (COLOR_BYTES / 4)));
  new Uint32Array(wasm.memory.buffer, at + Math.ceil(vertexBytes / 4) * 4, indices.length).set(indices);
  wasm.mesh_commit(mesh);
}

/** A ray straight down from 10 m above `(x, z)`: the drawable's hit `{ distance, box }`, or null. */
function hit(drawable, x, z) {
  const at = wasm.args_ptr();
  const v = view();
  [x, 10, z, Infinity, 0, -1, 0].forEach((value, k) => v.setFloat32(at + 4 * k, value, true));
  v.setUint32(at + 28, 0, true);
  const n = wasm.query_ray(at, 1, at + RAY, 8) >>> 0;
  for (let i = 0; i < n; i++) {
    const h = at + RAY + i * HIT;
    if (view().getUint32(h, true) === drawable) {
      return { distance: view().getFloat32(h + 8, true), box: (view().getUint32(h + 12, true) & RAY_HIT_BOX) !== 0 };
    }
  }
  return null;
}

/** The error ring's unread records as `{ code, arg }`, acknowledged. */
function errors() {
  const ring = wasm.errors_ptr();
  assert.notEqual(ring, 0);
  const v = view();
  const capacity = v.getUint32(ring + RING_HEADER.fields.capacity.offset, true);
  const head = v.getUint32(ring + RING_HEADER.fields.head.offset, true);
  let tail = v.getUint32(ring + RING_HEADER.fields.tail.offset, true);
  const out = [];
  while (tail !== head) {
    const at = ring + RING_DATA + tail;
    if (capacity - tail < 4 || v.getUint16(at + WIRE_HEADER.opcode, true) === 0) {
      tail = 0;
      continue;
    }
    assert.equal(v.getUint16(at + WIRE_HEADER.opcode, true), ERROR.opcode);
    out.push({ code: v.getUint16(at + ERROR.fields.code.offset, true), arg: v.getUint32(at + ERROR.fields.arg.offset, true) });
    tail = (tail + ERROR.stride) % capacity;
  }
  if (out.length) wasm.errors_ack(out.length);
  return out;
}

const RED = [1, 0, 0, 1];

test("a mesh with a stream and an odd vertex count, kept for picking, is hit on its triangles", () => {
  const { mesh, drawable } = scene();
  // seven vertices: the quad's four and three that no index names; 7 × 48 bytes are not whole 32-byte vertices
  const positions = [...QUAD, [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  commit(mesh, positions, positions.map(() => RED), [0, 1, 2, 0, 2, 3]);
  assert.deepEqual(errors(), [], "the copy was refused");
  for (const [x, z] of [[0.25, 0.5], [-0.9, -0.9], [0.5, -0.5]]) {
    const h = hit(drawable, x, z);
    assert.ok(h, `(${x}, ${z}): no hit`);
    assert.equal(h.box, false, `(${x}, ${z}): a box hit, the core kept no copy`);
    assert.ok(Math.abs(h.distance - 10) < 1e-4, `(${x}, ${z}): ${h.distance}`);
  }
  wasm.core_dispose();
});

test("with an even count, a stream's bytes are never a vertex: an index past the mesh's vertices is refused and said", () => {
  const { mesh, drawable } = scene();
  // eight vertices: the quad's four, four more at its first corner. Vertex 2's colour is (-1, 0, 1): read as the
  // whole vertex bytes divided by 32, the colour block holds "vertex 9" at (-1, 0, 1), the quad's fourth corner
  const positions = [...QUAD.slice(0, 3), [-1, 0, -1], [-1, 0, -1], [-1, 0, -1], [-1, 0, -1], [-1, 0, -1]];
  const colours = positions.map(() => RED);
  colours[2] = [-1, 0, 1, 1];
  // the first triangle is real; the second names vertex 9, which the mesh does not have
  commit(mesh, positions, colours, [0, 1, 2, 0, 2, 9]);
  // no triangle made of colour bytes answers: the mesh has no copy, so the core answers on its box
  const phantom = hit(drawable, -0.5, 0.5);
  assert.ok(phantom, "the box answers");
  assert.equal(phantom.box, true, "a triangle hit on a vertex of stream bytes");
  // the refusal is on the error ring: BadArgument, the mesh's handle
  assert.deepEqual(errors(), [{ code: Status.BadArgument, arg: mesh }]);
  // the bounds are the mesh's local box
  const out = wasm.args_ptr();
  assert.equal(wasm.query_bounds(drawable, out), 1);
  assert.deepEqual([...new Float32Array(wasm.memory.buffer, out, 6)].map((x) => Math.round(x * 100) / 100), [-1, -0.01, -1, 1, 0.01, 1]);
  wasm.core_dispose();
});

test("with an even count and indices of its own, the copy is the interleaved block's: only the real triangle answers", () => {
  const { mesh, drawable } = scene();
  const positions = [...QUAD.slice(0, 3), [-1, 0, -1], [-1, 0, -1], [-1, 0, -1], [-1, 0, -1], [-1, 0, -1]];
  const colours = positions.map(() => RED);
  colours[2] = [-1, 0, 1, 1];
  commit(mesh, positions, colours, [0, 1, 2]);
  assert.deepEqual(errors(), []);
  const real = hit(drawable, 0.5, -0.5);
  assert.ok(real && !real.box && Math.abs(real.distance - 10) < 1e-4, "the real triangle");
  assert.equal(hit(drawable, -0.5, 0.5), null, "past the real triangle, inside the box: nothing");
  wasm.core_dispose();
});

test("mesh_free forgets the copy: the mesh answers on its box, and a row handed out again answers with its new mesh", () => {
  const { mesh, drawable } = scene();
  commit(mesh, QUAD, QUAD.map(() => RED), [0, 1, 2, 0, 2, 3]);
  assert.equal(hit(drawable, -0.5, 0.5).box, false, "kept");
  // no device: the commit gave the room back; the copy is what the core still held for the handle
  const held = wasm.mesh_free(mesh);
  const freed = hit(drawable, -0.5, 0.5);
  assert.ok(freed && freed.box, "a triangle hit on a freed mesh's copy");
  assert.equal(held, 1, "the core held the copy");
  assert.equal(wasm.mesh_free(mesh), 0, "nothing is left for the handle");

  // the row freed and handed out again: a new handle, the drawable on it, the first triangle only
  wasm.table_free(MESH.id, mesh);
  wasm.plan();
  frameBegin(2);
  const again = wasm.table_try_alloc(MESH.id);
  assert.equal(again & 0x3fffff, mesh & 0x3fffff, "the same row");
  assert.notEqual(again, mesh, "a new generation");
  writeMeshRow(again, MESH_FLAGS.HAS_CPU_COPY);
  const d = tableViews(DRAWABLE);
  d.mesh[drawable & 0x3fffff] = again;
  d.dirty[drawable & 0x3fffff] |= DRAWABLE.groups.MESH;
  commit(again, QUAD, QUAD.map(() => RED), [0, 1, 2]);
  assert.deepEqual(errors(), []);
  const now = hit(drawable, 0.5, -0.5);
  assert.ok(now && !now.box, "the new mesh's triangle");
  assert.equal(hit(drawable, -0.5, 0.5), null, "the old mesh's second triangle answers no more");

  // and the new mesh committed without a copy: its box, never the old geometry
  writeMeshRow(again, 0);
  commit(again, QUAD, QUAD.map(() => RED), [0, 1, 2, 0, 2, 3]);
  assert.equal(hit(drawable, 0.5, -0.5).box, true);
  wasm.core_dispose();
});
