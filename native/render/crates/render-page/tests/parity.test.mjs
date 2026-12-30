// Design row B18's second acceptance, module against module: the page-side module's queries "equal the core's on
// seeded cases (B10's vectors)", and its view planning equals the core's. Both built modules are loaded in Node and
// driven through the same exports with the same arguments, as a host drives them: `frame_begin`, the columns written
// through views made from `table_column_ptr` and `table_capacity`, the meshes' bytes through `mesh_alloc` and
// `mesh_commit` with `HAS_CPU_COPY`, one camera request through `plan_views`, then every ray, every drawable's box, a
// box select and every down grid of `native/render/testdata/query/query.vectors.txt`. The answers must be the same
// bytes. The handles are the core's (`table_alloc_batch`): the page hands out none, so the page's `gen` columns are
// written from them, as a worker build's writer writes the rows it packs.
//
// The core module is the committed src/engine/render/core/wasm/myco_render.wasm. The page module is
// MYCO_RENDER_PAGE_WASM when set, else src/engine/render/core/wasm/myco_render_page.wasm (where the build puts it).
// Run: node --test native/render/crates/render-page/tests/parity.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = new URL("../../../../../", import.meta.url);
const wasmDir = new URL("src/engine/render/core/wasm/", repo);
const { ABI_VERSION, CAPACITIES, DRAWABLE, DRAWABLE_FLAGS, FRAME_FLAGS, FRAME_SETTINGS, LIGHT, MATERIAL, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION, PACKET_HEADER, PACKET_SECTION, SKY_VALUES, SUBMESH, VIEW, VIEW_REQUEST, VIEW_KIND_CAMERA, WIRE_HEADER, makeViews } = await import(new URL("../abi.generated.ts", wasmDir).href);

const glue = await import(new URL("myco_render.js", wasmDir).href);
const core = glue.initSync({ module: readFileSync(fileURLToPath(new URL("myco_render.wasm", wasmDir))) });
const pagePath = process.env.MYCO_RENDER_PAGE_WASM ?? fileURLToPath(new URL("myco_render_page.wasm", wasmDir));
const { instance } = await WebAssembly.instantiate(readFileSync(pagePath), {});
const page = instance.exports;

const Status = { Ok: 0, NotInitialised: 2 };
const TEXT = readFileSync(fileURLToPath(new URL("native/render/testdata/query/query.vectors.txt", repo)), "utf8");
const INDEX_BITS = 22;

/** The bits of a hex word as an `f32`. */
const f = (hex) => new Float32Array(new Uint32Array([parseInt(hex, 16)]).buffer)[0];

/** B10's seeded cases: meshes (box, positions, indices), drawables (mesh, matrix), rays, down grids. */
function parse() {
  const cases = [];
  let c = null;
  for (const line of TEXT.split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    switch (w[0]) {
      case "case":
        c = { name: w[1], meshes: [], draws: [], rays: [], grids: [] };
        break;
      case "mesh":
        c.meshes.push({ box: w.slice(4, 10).map(f), positions: null, indices: null });
        break;
      case "pos":
        c.meshes[+w[1]].positions = w.slice(2).map(f);
        break;
      case "idx":
        c.meshes[+w[1]].indices = w.slice(2).map(Number);
        break;
      case "draw":
        c.draws.push({ mesh: +w[2], world: w.slice(3, 19).map(f) });
        break;
      case "ray": {
        const v = w.slice(2, 8).map(f);
        c.rays.push({ origin: v.slice(0, 3), direction: v.slice(3, 6) });
        break;
      }
      case "grid": {
        const v = w.slice(2, 8).map(f);
        c.grids.push({ origin: v.slice(0, 2), i: v.slice(2, 4), j: v.slice(4, 6), columns: +w[8], rowStart: +w[9], rowEnd: +w[10], top: f(w[11]), bottom: f(w[12]) });
        break;
      }
      case "end":
        cases.push(c);
        break;
    }
  }
  return cases;
}

/** One module as the host sees it: its exports, a fresh view of its memory, its argument block. */
function host(exports) {
  return {
    x: exports,
    view: () => new DataView(exports.memory.buffer),
    bytes: (at, n) => new Uint8Array(exports.memory.buffer, at, n).slice(),
    args: () => exports.args_ptr(),
    table: (desc) => makeViews(exports.memory, desc, { ptr: desc.columns.map((_, c) => exports.table_column_ptr(desc.id, c)), capacity: exports.table_capacity(desc.id) }),
  };
}

function writeHeader(h, record, at) {
  new Uint8Array(h.x.memory.buffer, at, record.stride).fill(0);
  h.view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  h.view().setUint16(at + WIRE_HEADER.version, record.version, true);
}

/** `frame_begin` with room for case `c`. */
function frameBegin(h, c) {
  const capacities = h.args();
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  writeHeader(h, CAPACITIES, capacities);
  writeHeader(h, FRAME_SETTINGS, settings);
  const rows = { drawables: c.draws.length + 1, meshes: c.meshes.length + 1, submeshes: 1, views: 1, arenaBytes: 1 << 16, logRows: 256 };
  for (const [name, n] of Object.entries(rows)) h.view().setUint32(capacities + CAPACITIES.fields[name].offset, n, true);
  h.view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, 1, true);
  assert.equal(h.x.frame_begin(capacities, settings), Status.Ok);
}

/** The case's rows into module `h`, with the handles `drawables` and `meshes` (the core's). */
function writeScene(h, c, drawables, meshes, { writesGen }) {
  const m = h.table(MESH);
  c.meshes.forEach((mesh, k) => {
    const row = meshes[k] & ((1 << INDEX_BITS) - 1);
    m.localBounds.set(mesh.box, row * 6);
    m.flags[row] = MESH_FLAGS.LIVE | (mesh.positions ? MESH_FLAGS.HAS_CPU_COPY : 0);
    m.indexFormat[row] = MESH_INDEX_FORMAT_U32;
    if (writesGen) m.gen[row] = meshes[k] >>> INDEX_BITS;
  });
  const d = h.table(DRAWABLE);
  c.draws.forEach((draw, k) => {
    const row = drawables[k] & ((1 << INDEX_BITS) - 1);
    d.dirty[row] = DRAWABLE.groups.TRANSFORM;
    d.flags[row] = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
    d.layerMask[row] = 1;
    d.world.set(draw.world, row * 16);
    d.mesh[row] = meshes[draw.mesh];
    if (writesGen) d.gen[row] = drawables[k] >>> INDEX_BITS;
  });
  // the meshes' bytes (each call may grow the memory: no view is kept across it)
  c.meshes.forEach((mesh, k) => {
    if (!mesh.positions) return;
    const vertex = new Float32Array(mesh.positions), index = new Uint32Array(mesh.indices);
    const at = h.x.mesh_alloc(meshes[k], vertex.byteLength, index.byteLength, MESH_VERTEX_LAYOUT_POSITION);
    assert.notEqual(at, 0, `${c.name}: room for mesh ${k}`);
    new Uint8Array(h.x.memory.buffer, at, vertex.byteLength).set(new Uint8Array(vertex.buffer));
    new Uint8Array(h.x.memory.buffer, at + Math.ceil(vertex.byteLength / 4) * 4, index.byteLength).set(new Uint8Array(index.buffer));
    h.x.mesh_commit(meshes[k]);
  });
}

/** One camera request, through `plan_views`; returns the outcome and the written rows' bytes, column by column. */
function planViews(h) {
  const at = h.args();
  writeHeader(h, VIEW_REQUEST, at);
  const v = h.view(), F = VIEW_REQUEST.fields;
  v.setUint32(at + F.keyHash.offset, 7, true);
  v.setUint32(at + F.owner.offset, 1, true);
  v.setUint32(at + F.layerMask.offset, 1, true);
  v.setUint8(at + F.kind.offset, VIEW_KIND_CAMERA);
  v.setUint16(at + F.targetWidth.offset, 800, true);
  v.setUint16(at + F.targetHeight.offset, 600, true);
  v.setFloat32(at + F.aspect.offset, 800 / 600, true);
  v.setFloat32(at + F.fovY.offset, 0.8, true);
  v.setFloat32(at + F.near.offset, 0.1, true);
  v.setFloat32(at + F.far.offset, 200, true);
  [0, 0, 1, 1].forEach((x, i) => v.setFloat32(at + F.rect.offset + 4 * i, x, true));
  // a camera 30 m back from the origin and 4 m up, looking along +z
  const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 4, -30, 1];
  world.forEach((x, i) => v.setFloat32(at + F.world.offset + 4 * i, x, true));
  assert.equal(h.x.plan_views(at, 1), Status.Ok);
  const outcome = [0, 1, 2].map((i) => h.view().getUint32(at + VIEW_REQUEST.stride + 4 * i, true));
  const views = h.table(VIEW);
  const rows = outcome[0];
  const columns = VIEW.columns.map((col) => {
    const a = views[col.name];
    return [col.name, new Uint8Array(a.buffer, a.byteOffset, rows * col.stride).slice()];
  });
  return { outcome, columns };
}

/** Every answer of every query of case `c` from module `h`, as bytes, in one list of `[what, bytes]`. */
function answers(h, c, drawables) {
  const out = [];
  const at = h.args();
  for (const [r, ray] of c.rays.entries()) {
    const v = h.view();
    [...ray.origin, Infinity, ...ray.direction].forEach((x, i) => v.setFloat32(at + 4 * i, x, true));
    v.setUint32(at + 28, 0, true);
    const n = h.x.query_ray(at, 1, at + 64, 64);
    out.push([`ray ${r}`, h.bytes(at + 64, n * 16)]);
  }
  for (const [k, handle] of drawables.entries()) {
    const wrote = h.x.query_bounds(handle, at);
    out.push([`bounds ${k}`, wrote ? h.bytes(at, 24) : new Uint8Array(0)]);
  }
  // box select: the whole of view 0, and its right half, from row 0
  for (const [x, width] of [[0, 1], [0.5, 0.5]]) {
    const v = h.view();
    v.setUint32(at, 0, true);
    [x, 0, width, 1].forEach((n, i) => v.setFloat32(at + 4 + 4 * i, n, true));
    v.setUint32(at + 20, 0, true);
    const n = h.x.query_rect(at, 1, at + 64, 512);
    out.push([`rect ${x}`, h.bytes(at + 64, n * 4)]);
  }
  // each down grid a few rows at a time, so a band's answer fits the argument block
  for (const [g, grid] of c.grids.entries()) {
    const band = Math.max(1, Math.floor(3000 / (18 * grid.columns)));
    for (let row = grid.rowStart; row < grid.rowEnd; row += band) {
      const end = Math.min(grid.rowEnd, row + band);
      const v = h.view();
      [grid.origin[0], grid.origin[1], ...grid.i, ...grid.j].forEach((n, i) => v.setFloat32(at + 4 * i, n, true));
      v.setUint32(at + 24, grid.columns, true);
      v.setInt32(at + 28, row, true);
      v.setInt32(at + 32, end, true);
      v.setFloat32(at + 36, grid.top, true);
      v.setFloat32(at + 40, grid.bottom, true);
      v.setUint32(at + 44, 1, true);
      const outAt = at + 64;
      const hits = h.x.query_probe_ray_down(at, outAt);
      const rays = grid.columns * (end - row);
      out.push([`grid ${g} rows ${row}-${end}`, new Uint8Array([...h.bytes(outAt, 4 * rays), ...h.bytes(outAt + 16 * rays, rays), hits])]);
    }
  }
  return out;
}

test("both modules are of this layout", () => {
  assert.equal(core.abi_version() >>> 0, ABI_VERSION);
  assert.equal(page.abi_version() >>> 0, ABI_VERSION);
  assert.equal(page.frame_begin(0, 0), 4, "BadArgument for records it was not given");
  assert.equal(page.scene_reserve(1, 4), Status.NotInitialised, "nothing before page_init");
});

test("the page plans the core's views and answers B10's seeded cases with the core's bytes", () => {
  const cases = parse();
  assert.equal(cases.length, 4);
  const C = host(core), P = host(page);
  let compared = 0, hits = 0, inside = 0, selected = 0;
  for (const c of cases) {
    assert.equal(core.core_init(0, 0), Status.Ok);
    assert.equal(page.page_init(), Status.Ok);
    frameBegin(C, c);
    frameBegin(P, c);
    // the core's handles, for both
    const handles = (table, n) => {
      const at = C.args() + 1024;
      assert.equal(core.table_alloc_batch(table, n, at), n);
      return [...new Uint32Array(core.memory.buffer, at, n)];
    };
    const meshes = handles(MESH.id, c.meshes.length);
    const drawables = handles(DRAWABLE.id, c.draws.length);
    writeScene(C, c, drawables, meshes, { writesGen: false });
    writeScene(P, c, drawables, meshes, { writesGen: true });
    // the page's gen columns now hold what the core's do
    assert.deepEqual([...P.table(DRAWABLE).gen], [...C.table(DRAWABLE).gen].slice(0, P.table(DRAWABLE).gen.length), `${c.name}: gen`);

    const cv = planViews(C), pv = planViews(P);
    assert.deepEqual(pv.outcome, cv.outcome, `${c.name}: plan_views' outcome`);
    assert.equal(cv.outcome[0], 1, "one view planned");
    for (const [k, [name, bytes]] of cv.columns.entries()) assert.deepEqual(pv.columns[k][1], bytes, `${c.name}: view column ${name}`);

    const want = answers(C, c, drawables), got = answers(P, c, drawables);
    assert.equal(got.length, want.length);
    for (const [k, [what, bytes]] of want.entries()) {
      assert.deepEqual(got[k][1], bytes, `${c.name}: ${what}`);
      compared++;
      if (what.startsWith("ray")) hits += bytes.length / 16;
      if (what.startsWith("grid")) inside += bytes[bytes.length - 1];
      if (what.startsWith("rect")) selected += bytes.length / 4;
    }
    core.core_dispose();
    page.page_dispose();
  }
  // the cases were not empty: B10's file has 208 hits over the four seeds
  assert.ok(hits > 100 && inside > 0 && selected > 0, `${compared} answers, ${hits} ray hits, ${inside} down hits, ${selected} drawables box-selected`);
  console.log(`[parity] ${compared} answers compared: ${hits} ray hits, ${inside} down-ray hits, ${selected} drawables box-selected`);
});

// Task W2: the page module is the worker build's staging store and packet writer. Driven through the same calls as
// the core (each hands out its own handles, `table_alloc_batch` and `table_try_alloc`; the rows written through
// views, their dirty bits and the logs as a host's writer writes them; `table_free`, `frame_open`, `scene_reserve`;
// `packet_pack` into the frame arena in place of `plan`), every frame's packet must be the core's, byte for byte.
// Frames: rows made in four row tables, moves and flag changes, a free and the reuse of its row after the cooling of
// R41, a table grown past its capacity, a log that overflows, a full resync, and the view rows TypeScript rewrites.

/** A writer of one module: writes a row's column values, sets its dirty bit and logs it as `MeshWriter` does. */
function writer(h) {
  return {
    /** Column `name` of row `handle` of table `desc` set to `values`, with dirty group `group`. */
    write(desc, handle, name, values, group) {
      const t = h.table(desc);
      const row = handle & ((1 << INDEX_BITS) - 1);
      const column = t[name];
      const lanes = column.length / h.x.table_capacity(desc.id);
      column.set(values, row * lanes);
      const was = t.dirty[row];
      t.dirty[row] = was | group;
      if (was === 0) {
        const at = h.x.log_ptr(desc.id);
        const log = new Uint32Array(h.x.memory.buffer, at, 2);
        const count = log[0];
        if (count < logRows) new Uint32Array(h.x.memory.buffer, at + 4 + 4 * count, 1)[0] = row;
        new Uint32Array(h.x.memory.buffer, at, 1)[0] = count + 1;
      }
    },
  };
}

let logRows = 0;

/** `frame_begin` with these capacities and settings; the status. */
function begin(h, frame, rows, { flags = 0, viewCount = 0, records = new Uint8Array(0) } = {}) {
  const capacities = h.args();
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  writeHeader(h, CAPACITIES, capacities);
  writeHeader(h, FRAME_SETTINGS, settings);
  for (const [name, n] of Object.entries(rows)) h.view().setUint32(capacities + CAPACITIES.fields[name].offset, n, true);
  h.view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frame, true);
  h.view().setUint32(settings + FRAME_SETTINGS.fields.flags.offset, flags, true);
  h.view().setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, viewCount, true);
  h.view().setUint32(settings + FRAME_SETTINGS.fields.frameRecordBytes.offset, records.length, true);
  new Uint8Array(h.x.memory.buffer, settings + FRAME_SETTINGS.stride, records.length).set(records);
  return h.x.frame_begin(capacities, settings);
}

/** The frame's packet, packed into the frame arena: its bytes. */
function pack(h, room) {
  const at = h.x.arena_ptr();
  const n = h.x.packet_pack(at, room);
  return h.bytes(at, n);
}

/** `n` handles of table `id` from module `h`'s supply. */
function alloc(h, id, n) {
  const at = h.args() + 2048;
  const got = h.x.table_alloc_batch(id, n, at);
  return [...new Uint32Array(h.x.memory.buffer, at, got)];
}

test("the page packs the core's packet, frame after frame", () => {
  const C = host(core), P = host(page);
  assert.equal(core.core_init(0, 0), Status.Ok);
  assert.equal(page.core_init(0, 0), Status.Ok, "core_init makes the page");
  const both = (run) => {
    const c = run(C), p = run(P);
    assert.deepEqual(p, c);
    return c;
  };
  const room = 1 << 16;
  logRows = 16;
  let rows = { drawables: 33, meshes: 9, submeshes: 9, materials: 9, lights: 5, views: 2, passes: 2, visSlots: 1, arenaBytes: room, logRows };
  const packets = [];
  let last = null;
  const frame = (n, write, options) => {
    for (const h of [C, P]) h.x.frame_open();
    const status = both((h) => begin(h, n, rows, options));
    assert.equal(status, Status.Ok, `frame ${n} begins`);
    for (const h of [C, P]) write(h, writer(h));
    const c = pack(C, room), p = pack(P, room);
    assert.ok(c.length > 0, `frame ${n}: a packet`);
    last = c;
    assert.deepEqual(p, c, `frame ${n}: the page's packet is the core's`);
    packets.push(c.length);
  };

  // frame 1: rows of four tables, written for the first time
  const handles = both((h) => ({ d: alloc(h, DRAWABLE.id, 12), m: alloc(h, MESH.id, 3), s: alloc(h, SUBMESH.id, 3), mat: alloc(h, MATERIAL.id, 2) }));
  frame(1, (h, w) => {
    handles.m.forEach((m, k) => {
      w.write(MESH, m, "localBounds", [-k, -1, -1, k + 1, 1, 1], MESH.groups.ALL);
      w.write(MESH, m, "flags", [MESH_FLAGS.LIVE], MESH.groups.ALL);
    });
    handles.d.forEach((d, k) => {
      w.write(DRAWABLE, d, "world", Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0) + (i === 12 ? k : 0)), DRAWABLE.groups.TRANSFORM);
      w.write(DRAWABLE, d, "flags", [DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE], DRAWABLE.groups.FLAGS);
      w.write(DRAWABLE, d, "mesh", [handles.m[k % 3]], DRAWABLE.groups.MESH);
    });
    handles.mat.forEach((m, k) => w.write(MATERIAL, m, "alphaCutoff", [0.25 * (k + 1)], MATERIAL.groups.ALL));
    // the view row TypeScript rewrites each frame (none this frame: viewCount 0)
  });

  // frame 2: three moves, two flag changes, a free, one view row
  frame(
    2,
    (h, w) => {
      for (const k of [1, 4, 7]) w.write(DRAWABLE, handles.d[k], "world", Array.from({ length: 16 }, (_, i) => i + k), DRAWABLE.groups.TRANSFORM);
      for (const k of [2, 4]) w.write(DRAWABLE, handles.d[k], "flags", [DRAWABLE_FLAGS.LIVE], DRAWABLE.groups.FLAGS);
      h.x.table_free(DRAWABLE.id, handles.d[9]);
      h.table(VIEW).viewProjection.set(Array.from({ length: 16 }, (_, i) => i * 0.5), 0);
    },
    { viewCount: 1 },
  );

  // frames 3 and 4: the freed row cools (R41), then a light table asked for on demand and new drawables
  frame(3, () => {});
  rows = { ...rows, lights: 5 };
  const more = both((h) => ({ d: alloc(h, DRAWABLE.id, 4), l: alloc(h, LIGHT.id, 2) }));
  frame(4, (h, w) => {
    more.d.forEach((d, k) => w.write(DRAWABLE, d, "world", Array.from({ length: 16 }, () => k + 0.5), DRAWABLE.groups.TRANSFORM));
    more.l.forEach((l, k) => w.write(LIGHT, l, "intensity", [k + 2], LIGHT.groups.ALL));
  });

  // frame 5: the drawable table grown past its capacity between frames (`scene_reserve`), then more rows than the log
  // holds: the table travels whole
  both((h) => h.x.scene_reserve(DRAWABLE.id, 80));
  rows = { ...rows, drawables: 80 };
  const many = both((h) => alloc(h, DRAWABLE.id, 40));
  frame(5, (h, w) => many.forEach((d, k) => w.write(DRAWABLE, d, "world", Array.from({ length: 16 }, () => k), DRAWABLE.groups.TRANSFORM)));

  // frame 6: a full resync
  frame(6, () => {}, { flags: FRAME_FLAGS.FULL_RESYNC });

  // frame 7: the frame's records behind the settings (layout revision 15), which the packet carries behind its own
  const sky = new Uint8Array(SKY_VALUES.stride);
  const fields = new DataView(sky.buffer);
  fields.setUint16(WIRE_HEADER.opcode, SKY_VALUES.opcode, true);
  fields.setUint16(WIRE_HEADER.version, SKY_VALUES.version, true);
  fields.setFloat32(SKY_VALUES.fields.exposure.offset, 1.5, true);
  frame(7, () => {}, { records: sky });
  const behind = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride + FRAME_SETTINGS.stride;
  assert.deepEqual(last.slice(behind, behind + sky.length), sky);
  assert.equal(new DataView(last.buffer).getUint32(PACKET_HEADER.stride + PACKET_SECTION.fields.byteLength.offset, true), behind - PACKET_HEADER.stride + sky.length);

  // a record of a kind no layout has is refused by both, and the frame after it is not
  const unknown = sky.slice();
  new DataView(unknown.buffer).setUint16(WIRE_HEADER.opcode, 0x20ee, true);
  assert.equal(both((h) => begin(h, 8, rows, { records: unknown })), 4, "BadArgument");
  both((h) => pack(h, room).length);
  frame(9, () => {});

  // the two modules counted the same
  const diag = (h) => {
    const at = h.args();
    h.x.diagnostics(at, 256);
    return h.bytes(at, 64);
  };
  assert.deepEqual(diag(P).slice(0, 12), diag(C).slice(0, 12), "stale writes, refused creates, log overflows");
  core.core_dispose();
  page.core_dispose();
  console.log(`[parity] eight frames' packets equal: ${packets.join(", ")} bytes`);
});
