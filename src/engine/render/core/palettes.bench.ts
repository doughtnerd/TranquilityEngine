/**
 * What the frame's skin palette copy costs (ADR 0827, task B8; ruling R13): the joints copied from an animation module's
 * memory into the render core's palette arena a frame, against the time. R13 links the animation crate into the core's
 * module only if this copy is over **0.1 ms at p50**; the coordinator's timed run in the browser confirms the figures.
 * A plain Vitest file, never part of `npm test` (whose include is `*.test.ts`) or of `npm run bench` (`bench/**`). Run
 * it on an idle machine, after the render module is built with B8's arena (`node native/render/build.mjs`):
 *
 *   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts palettes.bench --disable-console-intercept
 *
 * **The source** is a second WebAssembly memory standing in for the animation module's (`AnimationCore.views().matrices`:
 * skeletons a fixed number of bones apart, 12 floats a joint), so the copy crosses two memories as it does on the page.
 *
 * **The arms**, each a line per joint count:
 *
 * - **one copy**: the whole block in one `Palettes.writePalette` (the crowd path: one run, one copy a frame), from a
 *   view of exactly its joints.
 * - **one copy, of a longer view**: the same joints from a view that goes on past them: the element loop.
 * - **a copy a skeleton**: one call per skeleton of 64 joints, each a view of its skeleton's joints (single characters,
 *   as the skinning sync writes them: `SkinHost.writePalette` once a frame per palette that changed).
 * - **a copy a skeleton, padded**: the same from a plain array (the sync's identity-padded copy): the element loop.
 *
 * Each line is 1,000 frames after 100 not counted; the figures are the median and the 90th percentile of the frames'
 * times in microseconds (`performance.now()` around the frame's copies), the bytes copied a frame, and whether the
 * median is over R13's 0.1 ms. The file prints its table and asserts nothing about time.
 */
import { afterAll, expect, test } from "vitest";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { PALETTE_JOINT_FLOATS } from "./Palettes";

/** Joints copied a frame: a character (64), a few, a town square, a crowd of 1,000 and of 4,000 skeletons of 64 joints. */
const JOINTS = [64, 512, 4_096, 16_384, 65_536, 262_144];
const SKELETON = 64;
const FRAMES = 1_000;
const WARM_UP = 100;
/** R13's threshold, in microseconds. */
const LINK_ABOVE_US = 100;

const capacities: FrameCapacities = { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
const settings: FrameInputs = { frame: 0, dt: 1 / 60, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };

const lines: string[] = [];
afterAll(() => {
  console.log(["", "Skin palette copy (B8, R13): microseconds a frame", "joints   | arm                        | bytes      | p50 µs  | p90 µs  | over 0.1 ms", ...lines].join("\n"));
});

function percentile(sorted: Float64Array, q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

test("the palette copy's cost, joints a frame against time", async () => {
  const host = await CoreHost.create([]);
  try {
    const most = JOINTS[JOINTS.length - 1]!;
    const floats = most * PALETTE_JOINT_FLOATS;
    // the animation module's memory: its own WebAssembly memory, as on the page
    const animation = new WebAssembly.Memory({ initial: Math.ceil((floats * 4) / 65_536) + 1 });
    const block = new Float32Array(animation.buffer, 0, floats);
    for (let k = 0; k < floats; k++) block[k] = (k % 97) / 13;
    const padded = Array.from({ length: SKELETON * PALETTE_JOINT_FLOATS }, (_, k) => (k % 89) / 11);
    const times = new Float64Array(FRAMES);
    for (const joints of JOINTS) {
      const skeletons = joints / SKELETON;
      const whole = host.palettes.allocate(joints);
      const runs = Array.from({ length: skeletons }, () => host.palettes.allocate(SKELETON));
      const views = runs.map((_, i) => block.subarray(i * SKELETON * PALETTE_JOINT_FLOATS, (i + 1) * SKELETON * PALETTE_JOINT_FLOATS));
      settings.frame++;
      expect(host.beginFrame(capacities, settings)).toBe(true);
      host.plan();
      // A view of exactly the run's joints: `writePalette` copies a Float32Array in one `set` only when it is the whole
      // source (a longer view, or a start past 0, is copied a float at a time, which allocates nothing).
      const run = block.subarray(0, joints * PALETTE_JOINT_FLOATS);
      const arms: [string, () => void][] = [
        ["one copy", () => void host.palettes.writePalette(whole, run, 0, joints)],
        ["one copy, of a longer view", () => void host.palettes.writePalette(whole, block, 0, joints)],
        ["a copy a skeleton", () => { for (let i = 0; i < skeletons; i++) host.palettes.writePalette(runs[i]!, views[i]!, 0, SKELETON); }],
        ["a copy a skeleton, padded", () => { for (let i = 0; i < skeletons; i++) host.palettes.writePalette(runs[i]!, padded, 0, SKELETON); }],
      ];
      for (const [name, copy] of arms) {
        const before = host.palettes.copiedBytes;
        for (let f = 0; f < WARM_UP; f++) copy();
        const bytes = (host.palettes.copiedBytes - before) / WARM_UP;
        expect(bytes).toBe(joints * PALETTE_JOINT_FLOATS * 4);
        for (let f = 0; f < FRAMES; f++) {
          const started = performance.now();
          copy();
          times[f] = (performance.now() - started) * 1000;
        }
        times.sort();
        const p50 = percentile(times, 0.5);
        const p90 = percentile(times, 0.9);
        lines.push(`${String(joints).padEnd(8)} | ${name.padEnd(26)} | ${String(bytes).padEnd(10)} | ${p50.toFixed(1).padStart(7)} | ${p90.toFixed(1).padStart(7)} | ${p50 > LINK_ABOVE_US ? "yes" : "no"}`);
      }
      host.palettes.free(whole);
      for (const run of runs) host.palettes.free(run);
    }
  } finally {
    host.dispose();
  }
}, 600_000);
