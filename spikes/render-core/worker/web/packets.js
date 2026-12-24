// The page's half of the packet phase (README.md, "Part B: the worker transport's packets"). The page holds an
// instance of the product's render module (src/engine/render/core/wasm/, copied to ./core/ by build.mjs) as a game's
// page thread would under transport T2: it writes changed drawable rows through the generated views, ends its frame
// with `packet_pack`, and posts the packet to the worker, whose own core applies it.
//
// What is timed, each frame, with `performance.now()` around each step and nothing else inside it:
//   begin   `frame_begin` on the page's core (the same call in any transport)
//   writes  the rows: a world matrix each, the dirty byte, the log (the loop of the product's MeshWriter.setWorld)
//   pack    `packet_pack` into the page core's frame arena
//   copy    the packet's bytes out of the module's memory into an ArrayBuffer of the pool
//   post    `postMessage` of that buffer, transferred, with the frame's stamp
// The worker times its side and sends the numbers back with the buffer (worker.js).
//
// Transport T1 beside it, where the page is cross-origin isolated: the same rows written through the same loop into a
// core on a shared WebAssembly.Memory that the worker instantiated (shared-core/). The page's cost is then the writes
// and the post of the frame's stamp; the worker's is `plan` and the next `frame_begin`.
import { round3 } from "./stats.js";

/** A handle's row is its low 22 bits; its generation is the bits above (ruling R6). */
const HANDLE_INDEX_MASK = 0x3fffff;
const HANDLE_GENERATION_SHIFT = 22;
/** Rows created in one frame while the tables are filled: a created row travels with every column. */
const CREATE_ROWS_A_FRAME = 4096;
/** Packets the worker may hold unanswered before the page skips an animation frame. */
const MAX_UNANSWERED = 3;
/**
 * The same under T1: the page writes a frame only when the worker has answered the frame before. The proof has no
 * other handoff: the worker reads the logs in `plan` and copies `world` in `frame_begin`, and the page must not write
 * in between (the design's atomic generation counter at the frame boundary is not built here).
 */
const MAX_UNANSWERED_SHARED = 1;
/** One frame in this many is checked: the worker's checksum of `world` against the page's. */
const CHECK_EVERY = 8;

/** The checksum both sides compute over a run of 32-bit words (proof/src/lib.rs, `world_checksum`). */
function checksum(words, first, count) {
  let sum = 0;
  for (let i = first; i < first + count; i++) sum = Math.imul(((sum << 5) | (sum >>> 27)) ^ words[i], 0x9e3779b1);
  return sum >>> 0;
}

/** `count` indices in a fixed shuffled order (a seeded generator: the same order every run). */
function shuffled(count) {
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  let state = 0x2545f491;
  for (let i = count - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * The packet phase. `post(message, transfer)` posts to the worker; the page calls `tick(id)` in each of its animation
 * frames while `active`, and `applied(message)` for each of the worker's answers. `run()` resolves with the result.
 */
export function createPacketPhase({ post, params, say }) {
  let onTick = null;
  let onApplied = null;
  let onShared = null;
  let active = false;
  /** The page's next animation frame: resolves with its stamp id. What follows the `await` still runs inside it. */
  const nextTick = () => new Promise((resolve) => (onTick = resolve));

  async function run() {
    active = true;
    try {
      return await session();
    } finally {
      active = false;
      onTick = onApplied = onShared = null;
    }
  }

  async function session() {
    const abi = await import("./core/abi.generated.js");
    const glue = await import("./core/myco_render.js");
    const wasm = await glue.default({ module_or_path: new URL("./core/myco_render.wasm", import.meta.url) });
    const { CAPACITIES, CORE_CONFIG, DRAWABLE, DRAWABLE_FLAGS, FRAME_SETTINGS, WIRE_HEADER } = abi;
    if (wasm.abi_version() >>> 0 !== abi.ABI_VERSION) throw new Error("the page's module and its generated layouts are of different versions");

    const rowCounts = params.packetRows;
    const most = Math.max(...rowCounts);
    const drawables = most + 1; // row 0 is the null handle's
    /** A TRANSFORM row in a packet: its index, its dirty byte, its generation, its matrix. */
    const moveBytes = 4 + 1 + 2 + 64;
    /** Every column TypeScript writes in a drawable, for a created row. */
    const createBytes = 4 + 1 + 2 + DRAWABLE.columns.filter((column) => column.writer !== "core" && column.name !== "dirty").reduce((sum, column) => sum + column.stride, 0);
    // pack()'s own rule for the room a frame needs (render-core, scene/packet.rs), for the two kinds of frame here
    const room = (rows, bytes) => 640 + rows * bytes + 2 * (24 + 3 * (DRAWABLE.columns.length + 1));
    const arenaBytes = Math.ceil(Math.max(room(most, moveBytes + 19), room(CREATE_ROWS_A_FRAME, createBytes)) / 65536) * 65536;

    const view = () => new DataView(wasm.memory.buffer);
    const header = (record, at) => {
      new Uint8Array(wasm.memory.buffer, at, record.stride).fill(0);
      view().setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
      view().setUint16(at + WIRE_HEADER.version, record.version, true);
    };
    header(CORE_CONFIG, wasm.args_ptr());
    if (wasm.core_init(wasm.args_ptr(), CORE_CONFIG.stride) !== 0) throw new Error("the page's core_init was refused");

    // The two records every `frame_begin` reads, in the argument block: the capacities never change here.
    const capacities = wasm.args_ptr();
    const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
    header(CAPACITIES, capacities);
    header(FRAME_SETTINGS, settings);
    const sized = { drawables, batches: 16, meshes: 16, submeshes: 16, materials: 16, views: 1, passes: 4, cascades: 4, visSlots: 0, instances: 16, ranges: 16, casters: 16, arenaBytes, logRows: most };
    for (const [name, value] of Object.entries(sized)) view().setUint32(capacities + CAPACITIES.fields[name].offset, value, true);

    // The views a writer keeps, taken again when the module's memory moved.
    let bound = null;
    let world, worldWords, dirty, gen, flags, log;
    /** Views of the drawables in `buffer`: the columns at `ptr`, `capacity` rows, the log at `logAt`. */
    const bindTo = (buffer, ptr, capacity, logAt) => {
      const views = abi.makeViews(buffer, DRAWABLE, { ptr, capacity });
      ({ world, dirty, gen, flags } = views);
      worldWords = new Uint32Array(buffer, world.byteOffset, world.length);
      log = new Uint32Array(buffer, logAt, 1 + sized.logRows);
    };
    const bind = () => {
      bound = wasm.memory.buffer;
      bindTo(
        bound,
        DRAWABLE.columns.map((_, column) => wasm.table_column_ptr(DRAWABLE.id, column)),
        wasm.table_capacity(DRAWABLE.id),
        wasm.log_ptr(DRAWABLE.id),
      );
    };
    const TRANSFORM = DRAWABLE.groups.TRANSFORM;
    const FLAGS = DRAWABLE.groups.FLAGS;
    const logRows = sized.logRows;

    /**
     * `count` moved drawables: the loop of the product's `MeshWriter.setWorld` (src/engine/render/core/MeshWriter.ts),
     * with the writer's check of the handle's generation, and with `withFlags` also the row's `flags` (group FLAGS).
     * Returns the writes skipped for a stale handle.
     */
    function writeRows(handles, order, count, source, withFlags, flagBits) {
      let stale = 0;
      const mask = withFlags ? TRANSFORM | FLAGS : TRANSFORM;
      for (let i = 0; i < count; i++) {
        const handle = handles[order[i]];
        const row = handle & HANDLE_INDEX_MASK;
        if (gen[row] !== handle >>> HANDLE_GENERATION_SHIFT || row === 0) {
          stale++;
          continue;
        }
        const at = row << 4;
        const from = i << 4;
        world[at] = source[from];
        world[at + 1] = source[from + 1];
        world[at + 2] = source[from + 2];
        world[at + 3] = source[from + 3];
        world[at + 4] = source[from + 4];
        world[at + 5] = source[from + 5];
        world[at + 6] = source[from + 6];
        world[at + 7] = source[from + 7];
        world[at + 8] = source[from + 8];
        world[at + 9] = source[from + 9];
        world[at + 10] = source[from + 10];
        world[at + 11] = source[from + 11];
        world[at + 12] = source[from + 12];
        world[at + 13] = source[from + 13];
        world[at + 14] = source[from + 14];
        world[at + 15] = source[from + 15];
        if (withFlags) flags[row] = flagBits;
        const was = dirty[row];
        dirty[row] = was | mask;
        if (was === 0) {
          const n = log[0];
          if (n < logRows) log[1 + n] = row;
          log[0] = n + 1;
        }
      }
      return stale;
    }

    // The buffers packets travel in: the worker sends each back when it has applied it.
    const pool = [];
    let buffersMade = 0;
    let unanswered = 0;
    let frameNumber = 0;
    /** What each unanswered packet's answer is for, by stamp id. */
    const waiting = new Map();
    onApplied = (message) => {
      unanswered--;
      if (message.buffer) pool.push(message.buffer);
      const entry = waiting.get(message.id);
      waiting.delete(message.id);
      entry?.(message);
    };

    /**
     * One frame of the page: `frame_begin`, `write()`, `packet_pack`, the copy out, the post. `check` asks the worker
     * for its checksum of rows 1 to `check` of `world`. Returns the five times (ms) and the packet's length.
     */
    function frame(id, write, check, answered) {
      frameNumber++;
      const t0 = performance.now();
      view().setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frameNumber, true);
      if (wasm.frame_begin(capacities, settings) !== 0) throw new Error("the page's frame_begin was refused");
      if (bound !== wasm.memory.buffer) bind();
      const arena = wasm.arena_ptr();
      const t1 = performance.now();
      write();
      const t2 = performance.now();
      const length = wasm.packet_pack(arena, arenaBytes);
      const t3 = performance.now();
      if (length === 0) throw new Error(`packet_pack: the packet did not fit in ${arenaBytes} bytes`);
      let buffer = pool.pop();
      if (buffer === undefined || buffer.byteLength < length) {
        buffer = new ArrayBuffer(Math.ceil(length / 65536) * 65536);
        buffersMade++;
      }
      new Uint8Array(buffer, 0, length).set(new Uint8Array(wasm.memory.buffer, arena, length));
      const t4 = performance.now();
      post({ type: "packet", id, t: performance.timeOrigin + t4, buffer, length, check }, [buffer]);
      const t5 = performance.now();
      unanswered++;
      waiting.set(id, answered);
      return { beginMs: t1 - t0, writesMs: t2 - t1, packMs: t3 - t2, copyMs: t4 - t3, postMs: t5 - t4, length };
    }
    const answer = () => {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      return [promise, resolve];
    };

    // Fill the tables: `most` drawables, a few thousand a frame, each frame's packet applied before the next.
    say(`packet phase: creating ${most} drawables`);
    const handles = new Uint32Array(most);
    const identity = new Float32Array(16);
    identity[0] = identity[5] = identity[10] = identity[15] = 1;
    const ascending = Uint32Array.from({ length: most }, (_, i) => i);
    for (let made = 0; made < most; ) {
      const id = await nextTick();
      const count = Math.min(CREATE_ROWS_A_FRAME, most - made);
      const [applied, done] = answer();
      frame(
        id,
        () => {
          // the pool refill: handles as u32 in the frame arena, taken out before the packet is packed there
          const got = wasm.table_alloc_batch(DRAWABLE.id, count, wasm.arena_ptr());
          if (got !== count) throw new Error(`table_alloc_batch gave ${got} of ${count} handles`);
          if (bound !== wasm.memory.buffer) bind();
          handles.set(new Uint32Array(wasm.memory.buffer, wasm.arena_ptr(), count), made);
          const created = handles.subarray(made, made + count);
          const source = new Float32Array(count * 16);
          for (let i = 0; i < count; i++) source.set(identity, i * 16);
          writeRows(created, ascending, count, source, true, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
        },
        0,
        done,
      );
      const reply = await applied;
      if (!reply.applied || reply.written !== count) throw new Error(`the worker did not take a frame of created rows (applied ${reply.applied}, ${reply.written} of ${count} rows read)`);
      made += count;
    }
    // the rows are 1 to `most`, in order: the checksums below run over rows 1 to n
    for (let i = 0; i < most; i++) if (handles[i] !== i + 1) throw new Error(`handle ${i} is ${handles[i]}, not row ${i + 1} at generation 0`);

    const configs = [];
    for (const rows of rowCounts) configs.push({ rows, order: "ascending", groups: "TRANSFORM" });
    // beside the middle size: the same rows in a shuffled order, and with the FLAGS group written too
    const middle = rowCounts.includes(10000) ? 10000 : rowCounts[rowCounts.length >> 1];
    configs.push({ rows: middle, order: "shuffled", groups: "TRANSFORM" });
    configs.push({ rows: middle, order: "ascending", groups: "TRANSFORM+FLAGS" });

    /**
     * One configuration through one transport: `send(id, write, check, answered)` is the page's frame (`frame` for
     * packets, `sharedFrame` for the shared memory), and at most `mostUnanswered` frames wait for the worker's answer.
     */
    async function measure(config, transport, send, mostUnanswered) {
      const n = config.rows;
      say(`packet phase: ${transport}, ${n} rows a frame, ${config.order}, ${config.groups}`);
      const order = config.order === "shuffled" ? shuffled(n) : ascending;
      const withFlags = config.groups !== "TRANSFORM";
      const source = new Float32Array(n * 16);
      for (let i = 0; i < n; i++) source.set(identity, i * 16);
      const page = { beginMs: [], writesMs: [], packMs: [], copyMs: [], postMs: [] };
      const worker = { copyMs: [], beginMs: [], applyMs: [], planMs: [] };
      const bytes = [];
      const checks = { checked: 0, matched: 0, notApplied: 0, otherRowCount: 0, staleOnThePage: 0, staleOnTheWorker: 0 };
      let held = 0;
      const total = params.packetWarmup + params.packetFrames;
      const answers = [];
      for (let index = 0; index < total; index++) {
        let id = await nextTick();
        while (unanswered >= mostUnanswered) {
          held++;
          id = await nextTick();
        }
        // the game's own work, not timed: every matrix changes
        for (let i = 0; i < n; i++) source[(i << 4) + 12] = index + i * 0.25;
        const check = index % CHECK_EVERY === 0 ? n : 0;
        const kept = index >= params.packetWarmup;
        let expected = 0;
        const [applied, done] = answer();
        const times = send(id, () => (checks.staleOnThePage += writeRows(handles, order, n, source, withFlags, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | (index & 1 ? DRAWABLE_FLAGS.CAST_SHADOW : 0))), check, done);
        // the page's own checksum of the rows it just wrote, before the next frame writes them again
        if (check) expected = checksum(worldWords, 16, n * 16);
        if (kept) {
          for (const name of Object.keys(page)) page[name].push(round3(times[name]));
          bytes.push(times.length);
        }
        answers.push(
          applied.then((reply) => {
            if (!reply.applied) checks.notApplied++;
            if (reply.written !== n) checks.otherRowCount++;
            if (check) {
              checks.checked++;
              if (reply.checksum === expected) checks.matched++;
              checks.staleOnTheWorker = reply.stale;
            }
            if (kept) for (const name of Object.keys(worker)) worker[name].push(round3(reply[name]));
          }),
        );
      }
      await Promise.all(answers);
      return { ...config, transport, warmup: params.packetWarmup, frames: params.packetFrames, held, bytes: bytes[0], bytesTheSameEveryFrame: bytes.every((length) => length === bytes[0]), page, worker, checks };
    }

    const measured = [];
    for (const config of configs) measured.push(await measure(config, "T2", frame, MAX_UNANSWERED));

    // ---- Transport T1: the same rows into a core on a shared memory, which the worker made and instantiated.
    let t1 = { ran: false, why: "the page is not cross-origin isolated: no shared memory" };
    if (self.crossOriginIsolated) {
      const record = (at, bytes) => new Uint8Array(wasm.memory.buffer, at, bytes).slice();
      const [ready, started] = answer();
      onShared = started;
      post({ type: "t1Start", capacities: record(capacities, CAPACITIES.stride), settings: record(settings, FRAME_SETTINGS.stride), frameAt: FRAME_SETTINGS.fields.frame.offset, table: DRAWABLE.id, columns: DRAWABLE.columns.length, rows: most });
      const shared = await ready;
      if (shared.error) t1 = { ran: false, why: shared.error };
      else {
        if (shared.abiVersion !== abi.ABI_VERSION) throw new Error("the shared core and the page's generated layouts are of different versions");
        if (shared.handles.length !== most) throw new Error(`the shared core gave ${shared.handles.length} of ${most} handles`);
        // from here the writer's views are of the shared memory, and the handles are the worker core's
        bindTo(shared.memory.buffer, shared.ptr, shared.capacity, shared.log);
        handles.set(shared.handles);
        /** One frame of the page under T1: the writes, and the post of the frame's stamp. */
        const sharedFrame = (id, write, check, answered) => {
          const before = performance.now();
          write();
          const written = performance.now();
          post({ type: "t1", id, t: performance.timeOrigin + written, check });
          const posted = performance.now();
          unanswered++;
          waiting.set(id, answered);
          return { beginMs: 0, writesMs: written - before, packMs: 0, copyMs: 0, postMs: posted - written, length: 0 };
        };
        // every row made in one frame: flags and matrix
        {
          const id = await nextTick();
          const source = new Float32Array(most * 16);
          for (let i = 0; i < most; i++) source.set(identity, i * 16);
          const [applied, done] = answer();
          sharedFrame(id, () => writeRows(handles, ascending, most, source, true, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE), 0, done);
          const reply = await applied;
          if (reply.written !== most) throw new Error(`the shared core's plan read ${reply.written} of ${most} created rows`);
        }
        for (let i = 0; i < most; i++) if (handles[i] !== i + 1) throw new Error(`shared handle ${i} is ${handles[i]}, not row ${i + 1} at generation 0`);
        const sharedConfigs = [];
        for (const config of configs) sharedConfigs.push(await measure(config, "T1", sharedFrame, MAX_UNANSWERED_SHARED));
        post({ type: "t1End" });
        t1 = { ran: true, memoryBytes: shared.memory.buffer.byteLength, configs: sharedConfigs };
      }
    }
    wasm.core_dispose();

    return {
      abiVersion: abi.ABI_VERSION,
      capacities: sized,
      buffersMade,
      frames: frameNumber,
      configs: measured,
      t1,
    };
  }

  return {
    run,
    get active() {
      return active;
    },
    tick: (id) => {
      const resolve = onTick;
      onTick = null;
      resolve?.(id);
    },
    applied: (message) => (message.type === "t1Ready" ? onShared?.(message) : onApplied?.(message)),
  };
}
