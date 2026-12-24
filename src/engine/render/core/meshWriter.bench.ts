/**
 * What writing a moved drawable through the log costs beside writing it in place (ADR 0827; the proof's task P3).
 * A plain Vitest file, never part of `npm test` (whose include is `*.test.ts`) or of `npm run bench` (`bench/**`):
 * run it with a Vitest config whose `include` names it, as `tools/audio-bench/capture.vitest.config.mts` does for the
 * audio benches (one file at a time, `pool: "forks"`), and `--disable-console-intercept` to see the table.
 *
 * On the committed module's memory, in one process, for N drawable rows of which a share moved this frame:
 *
 * - **(a) the writer's path**: `MeshWriter.setWorld`, which checks the handle's generation, writes the 16 floats in
 *   place, sets the row's dirty bit and appends the row to the log (and, in a development build such as Vitest's,
 *   checks the views' epoch first).
 * - **(b) in place**: the same 16 floats written into the same column from the same source, and nothing else.
 *
 * Every sample is one frame: `beginFrame`, the timed writes, `plan` (which empties the log and clears the dirty
 * bytes, so the next frame's writes append again). The two are sampled in turn, (a) then (b), so the machine's state
 * is the same for both; the figure for each is the median over the frames, less the timer's own cost, which is
 * measured the same way around no work. The acceptance figure of the task's source is (a) ≤ 1.5 × (b).
 *
 * It prints a table and asserts nothing about time.
 */
import { afterAll, test } from "vitest";
import { DRAWABLE } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { HANDLE_INDEX_MASK } from "./MeshWriter";

const SIZES = [10_000, 100_000];
const SHARES = [0.01, 0.1, 1];
const FRAMES = 201;

const lines: string[] = [];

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

afterAll(() => {
  CoreHost.current?.dispose();
  console.log(["", "| rows | moved | (a) writer, ns a row | (b) in place, ns a row | (a) / (b) | (a) a frame, ms |", "|---|---|---|---|---|---|", ...lines].join("\n"));
});

for (const n of SIZES) {
  test(`${n} rows`, async () => {
    CoreHost.current?.dispose();
    const host = await CoreHost.create({});
    const capacities: FrameCapacities = { drawables: n, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
    const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
    const begin = (): void => {
      settings.frame++;
      if (!host.beginFrame(capacities, settings)) throw new Error("the core refused the frame");
    };
    // The adapter's matrices: 16 floats a drawable, in the order the drawables were made.
    const source = new Float32Array(n * 16);
    for (let i = 0; i < source.length; i++) source[i] = (i % 16) + i / 16;
    const handles = new Uint32Array(n);
    begin();
    for (let i = 0; i < n; i++) handles[i] = host.alloc(DRAWABLE.id);
    if (handles.includes(0)) throw new Error("a row was refused");
    const writer = host.meshes;
    for (let i = 0; i < n; i++) writer.setWorld(handles[i]!, source, i * 16);
    host.plan();

    for (const share of SHARES) {
      const step = Math.round(1 / share);
      const moved = Math.ceil(n / step);
      const a: number[] = [], b: number[] = [], none: number[] = [];
      for (let frame = 0; frame < FRAMES + 20; frame++) {
        begin();
        let start = performance.now();
        for (let i = 0; i < n; i += step) writer.setWorld(handles[i]!, source, i * 16);
        const ta = performance.now() - start;
        host.plan();

        begin();
        const world = host.memory.views(DRAWABLE).world;
        start = performance.now();
        for (let i = 0; i < n; i += step) inPlace(world, handles[i]! & HANDLE_INDEX_MASK, source, i * 16);
        const tb = performance.now() - start;
        host.plan();

        start = performance.now();
        const tn = performance.now() - start;
        if (frame < 20) continue; // warm-up
        a.push(ta);
        b.push(tb);
        none.push(tn);
      }
      const timer = median(none);
      const ma = Math.max(0, median(a) - timer), mb = Math.max(0, median(b) - timer);
      const ns = (ms: number): string => ((ms * 1e6) / moved).toFixed(1);
      lines.push(`| ${n} | ${share * 100} % (${moved}) | ${ns(ma)} | ${ns(mb)} | ${(ma / mb).toFixed(2)} | ${ma.toFixed(4)} |`);
    }
    // The log never overflowed: every frame's rows went through it.
    if (host.diagnostics().logOverflows !== 0) throw new Error("the log overflowed: the writer's path was not the one measured");
    host.dispose();
  }, 300_000);
}
