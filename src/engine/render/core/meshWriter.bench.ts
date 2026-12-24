/**
 * What writing a moved drawable through the core's writer costs beside writing it in place (ADR 0827; the proof's
 * tasks P3 and P3b). A plain Vitest file, never part of `npm test` (whose include is `*.test.ts`) or of
 * `npm run bench` (`bench/**`): run it with `tools/render-core-proof/writer.vitest.config.mts` (one file at a time,
 * `pool: "forks"`), and `--disable-console-intercept` to see the table.
 *
 * On the committed module's memory, in one process, for N drawable rows of which a share moved this frame:
 *
 * - **(a) the writer's call**: `MeshWriter.setWorld`, which compares the views' epoch, checks the handle's
 *   generation, writes the 16 floats in place, sets the row's dirty bit and appends the row to the log.
 * - **(b) in place**: the same 16 floats written into the same column from the same source, and nothing else.
 * - **(c) the adapter's whole path** for a moved renderer (ruling R55): a renderer moves while the World is synced,
 *   after the last `plan` and before `frame_begin`, and its row is written there, once, into the table. The path is
 *   the **hook** where it moves (what `babylon/coreMeshRows.ts`'s `moved` does: the entry's rows object, one
 *   comparison, then `MeshWriter.setWorld` for each row it has), and it includes the window: the first write after
 *   the `plan` finds the views' epoch changed, so the host opens the window (`frame_open`, one call into the module)
 *   and binds the writer's views; every later write pays the one comparison. Each renderer has one row and its own
 *   16-float matrix, as the adapter's entries do, where (a) and (b) read one long array. The hook runs where the
 *   adapter's does: in the loop that has just stored the renderer's new matrix in its entry (the sync does that with
 *   the core off too), and its time is that loop's with the hook less that loop's without.
 * - **(d) in place where the hook is**: the same loop with the row written in place from the entry's matrix instead
 *   of the hook, less the loop alone. (c) / (d) is what the writer's checks, the dirty bit, the log and the window
 *   cost over the bare write at the same place.
 *
 * Every sample is one frame: `beginFrame`, the timed writes, `plan` (which empties the log and clears the dirty
 * bytes, so the next frame's writes append again); for (c), the timed writes come before `beginFrame`, where the
 * adapter's are. All are sampled in turn, so the machine's state is the same for all; the figure for each is the
 * median over the frames, less the timer's own cost, which is measured the same way around no work. The acceptance
 * figure of the task's source is 1.5 × (b), for (a) and for (c).
 *
 * It prints a table and asserts nothing about time.
 */
import { afterAll, test } from "vitest";
import { DRAWABLE } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK, type MeshWriter } from "./MeshWriter";

const SIZES = [10_000, 100_000];
const SHARES = [0.01, 0.1, 1];
const FRAMES = 201;

const lines: string[] = [];
let host: CoreHost | null = null;

function median(samples: number[]): number {
  const sorted = [...samples].sort((x, y) => x - y);
  return sorted[sorted.length >> 1]!;
}

/** (b): the 16 floats of `m` from `from` into row `row` of `world`, as `MeshWriter.setWorld` writes them. */
function inPlace(world: Float32Array, row: number, m: Float32Array, from: number): void {
  const at = row << 4;
  world[at] = m[from]!;
  world[at + 1] = m[from + 1]!;
  world[at + 2] = m[from + 2]!;
  world[at + 3] = m[from + 3]!;
  world[at + 4] = m[from + 4]!;
  world[at + 5] = m[from + 5]!;
  world[at + 6] = m[from + 6]!;
  world[at + 7] = m[from + 7]!;
  world[at + 8] = m[from + 8]!;
  world[at + 9] = m[from + 9]!;
  world[at + 10] = m[from + 10]!;
  world[at + 11] = m[from + 11]!;
  world[at + 12] = m[from + 12]!;
  world[at + 13] = m[from + 13]!;
  world[at + 14] = m[from + 14]!;
  world[at + 15] = m[from + 15]!;
}

/** A renderer as the adapter holds it: its matrix, and its rows in the core. */
interface Entry {
  matrix: Float32Array;
  core: { readonly handles: number[]; epoch: number } | null;
}

/** (c)'s hook: what the adapter does where a renderer moved (`CoreMeshRows.moved`): each of its rows, written now. */
function moved(writer: MeshWriter, epoch: number, e: Entry): void {
  const s = e.core;
  if (s === null || s.epoch !== epoch) return;
  const handles = s.handles, m = e.matrix;
  for (let i = 0; i < handles.length; i++) writer.setWorld(handles[i]!, m, 0);
}

afterAll(() => {
  host?.dispose();
  console.log(
    [
      "",
      "| rows | moved | (a) writer's call, ns a row | (b) in place, ns a row | (a) / (b) | (c) whole path, ns a row | (c) / (b) | (d) in place where the hook is, ns a row | (c) / (d) | (c) a frame, ms |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...lines,
    ].join("\n"),
  );
});

for (const n of SIZES) {
  test(`${n} rows`, async () => {
    host?.dispose();
    const core = (host = await CoreHost.create([]));
    const capacities: FrameCapacities = { drawables: n, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
    const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
    const begin = (): void => {
      settings.frame++;
      if (!core.beginFrame(capacities, settings)) throw new Error("the core refused the frame");
    };
    // (a) and (b): the matrices as one array, 16 floats a drawable, in the order the drawables were made.
    const source = new Float32Array(n * 16);
    for (let i = 0; i < source.length; i++) source[i] = (i % 16) + i / 16;
    const handles = new Uint32Array(n);
    begin();
    for (let i = 0; i < n; i++) handles[i] = core.alloc(DRAWABLE.id);
    if (handles.includes(0)) throw new Error("a row was refused");
    const writer = core.meshes;
    for (let i = 0; i < n; i++) writer.setWorld(handles[i]!, source, i * 16);
    core.plan();
    // (c) and (d): a renderer a row, each with its own matrix and its rows object.
    const epoch = 1;
    const entries: Entry[] = [];
    for (let i = 0; i < n; i++) entries.push({ matrix: source.slice(i * 16, i * 16 + 16), core: { handles: [handles[i]!], epoch } });

    for (const share of SHARES) {
      const step = Math.round(1 / share);
      const count = Math.ceil(n / step);
      const a: number[] = [], b: number[] = [], sync: number[] = [], hook: number[] = [], d: number[] = [], none: number[] = [];
      for (let frame = 0; frame < FRAMES + 20; frame++) {
        begin();
        let start = performance.now();
        for (let i = 0; i < n; i += step) writer.setWorld(handles[i]!, source, i * 16);
        const ta = performance.now() - start;
        core.plan();

        begin();
        let world = core.memory.views(DRAWABLE).world;
        start = performance.now();
        for (let i = 0; i < n; i += step) inPlace(world, handles[i]! & HANDLE_INDEX_MASK, source, i * 16);
        const tb = performance.now() - start;
        core.plan();

        // The sync alone: each moved renderer's matrix stored in its entry, which the renderer does with the core off.
        start = performance.now();
        for (let i = 0; i < n; i += step) inPlace(entries[i]!.matrix, 0, source, i * 16);
        const ts = performance.now() - start;

        // (c): the sync with the hook, after the last `plan` and before `frame_begin`: its first write opens the window.
        start = performance.now();
        for (let i = 0; i < n; i += step) {
          const e = entries[i]!;
          inPlace(e.matrix, 0, source, i * 16);
          moved(writer, epoch, e);
        }
        const th = performance.now() - start;
        begin();
        core.plan();

        // (d): the sync with the row written in place where the hook is, as if the window were open then.
        begin();
        world = core.memory.views(DRAWABLE).world;
        start = performance.now();
        for (let i = 0; i < n; i += step) {
          const e = entries[i]!;
          inPlace(e.matrix, 0, source, i * 16);
          inPlace(world, handles[i]! & HANDLE_INDEX_MASK, e.matrix, 0);
        }
        const td = performance.now() - start;
        core.plan();

        start = performance.now();
        const tn = performance.now() - start;
        if (frame < 20) continue; // warm-up
        a.push(ta);
        b.push(tb);
        sync.push(ts);
        hook.push(th);
        d.push(td);
        none.push(tn);
      }
      const timer = median(none);
      const less = (samples: number[]): number => Math.max(0, median(samples) - timer);
      const ms = less(sync);
      const ma = less(a), mb = less(b), mc = Math.max(0, less(hook) - ms), md = Math.max(0, less(d) - ms);
      const ns = (time: number): string => ((time * 1e6) / count).toFixed(1);
      lines.push(`| ${n} | ${share * 100} % (${count}) | ${ns(ma)} | ${ns(mb)} | ${(ma / mb).toFixed(2)} | ${ns(mc)} | ${(mc / mb).toFixed(2)} | ${ns(md)} | ${(mc / md).toFixed(2)} | ${mc.toFixed(4)} |`);
    }
    // The log never overflowed and no write was refused: every frame's rows went through the path measured.
    const diagnostics = core.diagnostics();
    if (diagnostics.logOverflows !== 0) throw new Error("the log overflowed: the writer's path was not the one measured");
    if (diagnostics.staleWrites !== 0) throw new Error("a write was skipped for a stale handle: the path measured did less than the adapter's");
    core.dispose();
    host = null;
  }, 300_000);
}
