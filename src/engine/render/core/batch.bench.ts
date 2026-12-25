/**
 * What the core's batch lists and instance streams cost (ADR 0827; the proof's task P4b). A plain Vitest file, never
 * part of `npm test` (whose include is `*.test.ts`) or of `npm run bench` (`bench/**`). Run it on an idle machine:
 *
 *   node native/render/build.mjs --scalar
 *   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts batch.bench --disable-console-intercept
 *
 * The first command makes the second arm: the same module without `+simd128`, in `test-results/render-core/scalar/`
 * (never committed). Without it the scalar columns are left out, and the table says so. (With the file's name after
 * the flag, Vitest takes it for the flag's value and runs the config's other benches too.)
 *
 * **The scene.** N drawables in 64 level-of-detail groups of four levels, each level a batch with its fading twin
 * (513 batch rows), a group's rows spread over the whole table as a scene's are. Every row casts and can crossfade.
 * A view sees 60 % of the rows (the rest are hidden, and its passes list only what it saw), each at the level its
 * place gives, and 2 % of the rows are part-way through a crossfade. The passes are one view's and the casters' (2),
 * or four views' and the casters' (5).
 *
 * **The frames.** Each line is one kind of frame, run 221 times (the first 20 not counted):
 *
 * - **nothing new**: no row written, the same view inputs. The stage compares the inputs and leaves its lists.
 * - **crossfades only**: no row written; the crossfading rows' values change, as they do every frame of a fade.
 * - **1 % moved**, **100 % moved**: that share of the rows gets another matrix (spread evenly over the table), with
 *   the crossfades running.
 * - **camera 0.5 %**, **2 %**, **10 %**: a moving camera. No row is written; in every view that share of the slots has
 *   other inputs than the frame before (half of them changed this frame, half put back to what they were): of the
 *   changed ones a quarter are seen or hidden anew, a quarter draw another level, and half start or go on with a
 *   crossfade to another level.
 *
 * Every frame is flagged `extraction`, as `CoreHost` flags it with the switch on: nothing reads `vis_mask` on such a
 * frame, so the cull stage does not run its loop and its column reads about 0 (`cull.bench.ts` times the loop).
 *
 * The figures are the plan summary's own stage timers (`stageUs`: lists, streams), which count whole microseconds, so
 * each is the mean of the middle half of the frames; `plan` is the time around the whole call (the median), with the
 * scene's reading of the log and the other stages in it. The writes before `plan` are not timed (the writer's cost
 * is the P3 bench's).
 *
 * The file prints its table and asserts nothing about time. It also prints how many ranges and instances a frame
 * lists, how many ranges the last frame marked changed, and whether both arms wrote the same bits.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, test } from "vitest";
import { FNV1A_OFFSET, fnv1aWord } from "../../core/hash";
import { BATCH, BATCH_FLAGS, CAPACITIES, checkAbiVersion, CORE_CONFIG, DRAWABLE, DRAWABLE_FLAGS, FRAME_FLAGS, FRAME_SETTINGS, INSTANCE, makeViews, PASS, PASS_FLAGS, PASS_KIND_CASTERS, PASS_KIND_VIEW, PASS_RANGE, PLAN_SUMMARY, RANGE_FLAGS, STATUS_OK, VIEW_INPUTS, WIRE_HEADER, type TableShape, type TableViews } from "./abi";

type Glue = typeof import("./wasm/myco_render.js");
type Raw = import("./wasm/myco_render.js").InitOutput;

/** 20,000 is the design's estimate of Night City's drawables (`architecture.md` section 8). */
const SIZES = [20_000, 50_000];
/** Passes: the view passes, then the casters'. */
const PASSES = [2, 5, 8];
const GROUPS = 64;
const LEVELS = 4;
const FRAMES = 201;
const WARM_UP = 20;
const KINDS = [
  { name: "nothing new", share: 0, fading: false, camera: 0 },
  { name: "crossfades only", share: 0, fading: true, camera: 0 },
  { name: "1 % moved", share: 0.01, fading: true, camera: 0 },
  { name: "100 % moved", share: 1, fading: true, camera: 0 },
  { name: "camera 0.5 %", share: 0, fading: false, camera: 0.005 },
  { name: "camera 2 %", share: 0, fading: false, camera: 0.02 },
  { name: "camera 10 %", share: 0, fading: false, camera: 0.1 },
] as const;

/** A handle's row: its low 22 bits (`proof-layouts.md` section 1.1). */
const INDEX_MASK = (1 << 22) - 1;
/** The plan summary's stage timers, by index. */
const CULL = 2, LISTS = 3, STREAMS = 4;

const ARMS = [
  { name: "simd", dir: new URL("./wasm/", import.meta.url) },
  { name: "scalar", dir: new URL("../../../../test-results/render-core/scalar/", import.meta.url) },
];

function median(samples: number[]): number {
  const sorted = [...samples].sort((x, y) => x - y);
  return sorted[sorted.length >> 1]!;
}

/** The mean of the middle half: for a timer that counts whole microseconds, whose median is a whole number. */
function middleMean(samples: number[]): number {
  const sorted = [...samples].sort((x, y) => x - y), from = sorted.length >> 2, to = sorted.length - from;
  let sum = 0;
  for (let i = from; i < to; i++) sum += sorted[i]!;
  return sum / (to - from);
}

function tableViews<T extends TableShape & { readonly id: number }>(raw: Raw, table: T): TableViews<T> {
  const ptr = table.columns.map((_, column) => raw.table_column_ptr(table.id, column) >>> 0);
  return makeViews(raw.memory.buffer, table, { ptr, capacity: raw.table_capacity(table.id) >>> 0 });
}

const WORLD = DRAWABLE.columns.findIndex((column) => column.name === "world");

/** One build of the module, and a host that writes rows the way the writer and the view feed do. */
class Arm {
  /** By drawable: its row. */
  rows = new Uint32Array(0);
  private frame = 0;
  private logRows = 0;
  private slots = 0;
  private drawable: TableViews<typeof DRAWABLE> | null = null;
  private inputs: TableViews<typeof VIEW_INPUTS> | null = null;
  private log = new Uint32Array(0);
  private buffer: ArrayBufferLike | null = null;

  constructor(readonly name: string, private readonly raw: Raw) {}

  private header(at: number, record: { readonly opcode: number; readonly version: number; readonly stride: number }): void {
    new Uint8Array(this.raw.memory.buffer, at, record.stride).fill(0);
    const data = new DataView(this.raw.memory.buffer);
    data.setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
    data.setUint16(at + WIRE_HEADER.version, record.version, true);
  }

  init(): void {
    const config = this.raw.args_ptr() >>> 0;
    this.header(config, CORE_CONFIG);
    if (this.raw.core_init(config, CORE_CONFIG.stride) !== STATUS_OK) throw new Error(`${this.name}: core_init was refused`);
    this.frame = 0;
    this.buffer = null;
  }

  dispose(): void {
    this.raw.core_dispose();
  }

  /** `frame_begin` with room for `n` drawables listed by `passes` passes of `views` views. */
  begin(n: number, views: number, passes: number): void {
    const raw = this.raw, capacities = raw.args_ptr() >>> 0;
    // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
    const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
    this.header(capacities, CAPACITIES);
    this.header(settings, FRAME_SETTINGS);
    const data = new DataView(raw.memory.buffer);
    const most = Math.max(...PASSES);
    this.logRows = n + 1;
    this.slots = n;
    const c = CAPACITIES.fields;
    data.setUint32(capacities + c.drawables.offset, n + 1, true);
    data.setUint32(capacities + c.batches.offset, GROUPS * LEVELS * 2 + 1, true);
    data.setUint32(capacities + c.views.offset, most - 1, true);
    data.setUint32(capacities + c.passes.offset, most, true);
    data.setUint32(capacities + c.visSlots.offset, n, true);
    // as the view feed bounds them: a pass lists a row once, or twice while it crossfades
    data.setUint32(capacities + c.instances.offset, most * n * 2, true);
    data.setUint32(capacities + c.ranges.offset, most * GROUPS * LEVELS * 2, true);
    data.setUint32(capacities + c.logRows.offset, this.logRows, true);
    data.setUint32(settings + FRAME_SETTINGS.fields.frame.offset, ++this.frame, true);
    data.setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, views, true);
    data.setUint16(settings + FRAME_SETTINGS.fields.passCount.offset, passes, true);
    // the switch on, as check 1 runs it: the adapter draws from the lists, and nothing reads `vis_mask`
    data.setUint32(settings + FRAME_SETTINGS.fields.flags.offset, FRAME_FLAGS.EXTRACTION, true);
    if (raw.frame_begin(capacities, settings) !== STATUS_OK) throw new Error(`${this.name}: the core refused the frame`);
    // frame_begin may have moved the memory or a table: the views are taken again when it did.
    if (raw.memory.buffer !== this.buffer || !this.drawable || this.drawable.world.byteOffset !== raw.table_column_ptr(DRAWABLE.id, WORLD) >>> 0) {
      this.buffer = raw.memory.buffer;
      this.drawable = tableViews(raw, DRAWABLE);
      this.inputs = tableViews(raw, VIEW_INPUTS);
      this.log = new Uint32Array(raw.memory.buffer, raw.log_ptr(DRAWABLE.id) >>> 0, 1 + this.logRows);
    }
  }

  private mark(dirty: Uint8Array, log: Uint32Array, row: number, group: number): void {
    const was = dirty[row]!;
    dirty[row] = was | group;
    if (was !== 0) return;
    const count = log[0]!;
    if (count < this.logRows) log[1 + count] = row;
    log[0] = count + 1;
  }

  /** The first frame's rows: every batch with its twin, and every drawable. */
  fill(groupOf: Uint32Array, worlds: Float32Array): void {
    const raw = this.raw, n = groupOf.length;
    const made = GROUPS * LEVELS * 2;
    const batches = new Uint32Array(made);
    for (let b = 0; b < made; b++) batches[b] = (raw.table_try_alloc(BATCH.id) >>> 0) & INDEX_MASK;
    this.rows = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.rows[i] = (raw.table_try_alloc(DRAWABLE.id) >>> 0) & INDEX_MASK;
    if (batches.includes(0) || this.rows.includes(0)) throw new Error(`${this.name}: a row was refused`);
    const batch = tableViews(raw, BATCH), batchLog = new Uint32Array(raw.memory.buffer, raw.log_ptr(BATCH.id) >>> 0, 1 + this.logRows);
    for (let b = 0; b < made; b += 2) {
      const plain = batches[b]!, twin = batches[b + 1]!;
      batch.flags[plain] = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.CAST_SHADOW;
      batch.fadeBatch[plain] = twin;
      batch.flags[twin] = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.FADE;
      this.mark(batch.dirty, batchLog, plain, BATCH.groups.ALL);
      this.mark(batch.dirty, batchLog, twin, BATCH.groups.ALL);
    }
    const drawable = this.drawable!;
    for (let i = 0; i < n; i++) {
      const row = this.rows[i]!, group = groupOf[i]!;
      drawable.flags[row] = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.FADE;
      drawable.layerMask[row] = 0xffffffff;
      drawable.visSlot[row] = i;
      drawable.sortId[row] = i + 1;
      for (let level = 0; level < 8; level++) {
        const of = batches[(group * LEVELS + Math.min(level, LEVELS - 1)) * 2]!;
        drawable.levelBatch[row * 8 + level] = of;
        drawable.casterBatch[row * 8 + level] = of;
      }
      drawable.world.set(worlds.subarray(i * 16, i * 16 + 16), row * 16);
      this.mark(drawable.dirty, this.log, row, DRAWABLE.groups.FLAGS | DRAWABLE.groups.MESH | DRAWABLE.groups.TRANSFORM);
    }
  }

  /** The pass rows: `passes - 1` view passes, each of its own view, and the casters' of view 0. */
  passes(passes: number): void {
    const pass = tableViews(this.raw, PASS);
    for (let p = 0; p < passes; p++) {
      const casters = p === passes - 1;
      pass.kind[p] = casters ? PASS_KIND_CASTERS : PASS_KIND_VIEW;
      pass.which[p] = 0;
      pass.flags[p] = casters ? 0 : PASS_FLAGS.SEEN_ONLY;
      pass.view[p] = casters ? 0 : p;
      pass.layerMaskLo[p] = 0xffff;
      pass.layerMaskHi[p] = 0xffff;
    }
  }

  /** A view's block of the inputs: each slot's level, whether it is hidden, and its crossfade. */
  view(view: number, levels: Uint8Array, hidden: Uint8Array, fadeLevels: Uint8Array, fade: Float32Array): void {
    const inputs = this.inputs!, at = view * this.slots;
    inputs.levels.set(levels, at);
    inputs.hidden.set(hidden, at);
    inputs.fadeLevels.set(fadeLevels, at);
    inputs.casterLevels.set(levels, at);
    inputs.fade.set(fade, at);
  }

  /** One slot of a view's block. */
  slot(view: number, slot: number, level: number, hidden: number, fadeLevel: number, fade: number): void {
    const inputs = this.inputs!, at = view * this.slots + slot;
    inputs.levels[at] = level;
    inputs.casterLevels[at] = level;
    inputs.hidden[at] = hidden;
    inputs.fadeLevels[at] = fadeLevel;
    inputs.fade[at] = fade;
  }

  /** The crossfading slots' values of a view, as a frame of a fade changes them. */
  fades(view: number, slots: Uint32Array, value: number): void {
    const fade = this.inputs!.fade, at = view * this.slots;
    for (let k = 0; k < slots.length; k++) fade[at + slots[k]!] = value;
  }

  /** The writer's part of a moved row: its matrix in place, its dirty bit, the log. */
  move(i: number, worlds: Float32Array): void {
    const drawable = this.drawable!, row = this.rows[i]!, at = row * 16, from = i * 16, world = drawable.world;
    for (let k = 0; k < 16; k++) world[at + k] = worlds[from + k]!;
    this.mark(drawable.dirty, this.log, row, DRAWABLE.groups.TRANSFORM);
  }

  /** `plan`: the address of its summary. */
  plan(): number {
    return this.raw.plan() >>> 0;
  }

  /** A stage's microseconds from the summary at `summary`. */
  stage(summary: number, stage: number): number {
    return new Uint32Array(this.raw.memory.buffer, summary + PLAN_SUMMARY.fields.stageUs.offset, 6)[stage]!;
  }

  /** The lists' sizes from the summary at `summary`. */
  counts(summary: number): { ranges: number; instances: number } {
    const data = new DataView(this.raw.memory.buffer);
    return { ranges: data.getUint32(summary + PLAN_SUMMARY.fields.rangeCount.offset, true), instances: data.getUint32(summary + PLAN_SUMMARY.fields.instanceCount.offset, true) };
  }

  /** How many of the first `ranges` ranges are marked changed. */
  changed(ranges: number): number {
    const flags = tableViews(this.raw, PASS_RANGE).flags;
    let n = 0;
    for (let r = 0; r < ranges; r++) if (flags[r]! & RANGE_FLAGS.CHANGED) n++;
    return n;
  }

  /** A hash of everything the stage wrote for this frame: the ranges, and each stream's entries. */
  bits(ranges: number, instances: number): number {
    const range = tableViews(this.raw, PASS_RANGE), stream = tableViews(this.raw, INSTANCE);
    let h = FNV1A_OFFSET;
    const add = (words: Uint32Array | Uint16Array, count: number): void => {
      for (let i = 0; i < count; i++) h = fnv1aWord(h, words[i]!);
    };
    add(range.pass, ranges);
    add(range.flags, ranges);
    add(range.batch, ranges);
    add(range.first, ranges);
    add(range.count, ranges);
    const words = (floats: Float32Array): Uint32Array => new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
    add(words(stream.instWorld), instances * 16);
    add(words(stream.instPrev), instances * 16);
    add(stream.instRow, instances);
    return h >>> 0;
  }
}

async function loadArm(name: string, dir: URL): Promise<Arm | null> {
  const wasm = fileURLToPath(new URL("myco_render.wasm", dir));
  if (!existsSync(wasm)) return null;
  // Each arm has its own copy of the glue: one copy holds one instance.
  const glue = (await import(/* @vite-ignore */ new URL("myco_render.js", dir).href)) as Glue;
  const raw = glue.initSync({ module: readFileSync(wasm) });
  checkAbiVersion(raw.abi_version());
  return new Arm(name, raw);
}

/** A fixed sequence of numbers in 0..1. */
function sequence(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const lines: string[] = [];
const notes: string[] = [];

afterAll(() => {
  console.log(
    [
      "",
      "Times in microseconds a frame: the plan summary's stage timers (lists, streams), and the time around `plan`.",
      "",
      "| rows | passes | frame | ranges (changed) | instances | cull simd | scalar | lists simd | scalar | streams simd | scalar | plan simd | scalar |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
      ...lines,
      "",
      ...notes,
    ].join("\n"),
  );
});

for (const n of SIZES) {
  test(`${n} rows`, async () => {
    const arms = (await Promise.all(ARMS.map((arm) => loadArm(arm.name, arm.dir)))).filter((arm): arm is Arm => arm !== null);
    if (arms.length < ARMS.length && n === SIZES[0]) notes.push("The scalar arm is missing: build it with `node native/render/build.mjs --scalar`.");
    const simd = arms.find((arm) => arm.name === "simd"), scalar = arms.find((arm) => arm.name === "scalar");

    // The scene: N rows, each of a group (spread over the table), and the same rows a step to the side (a moved row
    // alternates between the two, so its matrix differs every frame).
    const next = sequence(n);
    const groupOf = new Uint32Array(n), here = new Float32Array(n * 16), there = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
      groupOf[i] = Math.min(GROUPS - 1, Math.floor(next() * GROUPS));
      here.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (next() * 2 - 1) * 500, next() * 60, (next() * 2 - 1) * 500, 1], i * 16);
    }
    there.set(here);
    for (let i = 0; i < n; i++) there[i * 16 + 12]! += 0.25;

    // Each view's inputs: 60 % of the slots seen, each at a level, 2 % part-way through a crossfade to the next.
    const views = Math.max(...PASSES) - 1;
    const inputs = Array.from({ length: views }, () => {
      const levels = new Uint8Array(n), hidden = new Uint8Array(n), fadeLevels = new Uint8Array(n).fill(255), fade = new Float32Array(n);
      const fading: number[] = [];
      for (let i = 0; i < n; i++) {
        levels[i] = Math.min(LEVELS - 1, Math.floor(next() * LEVELS));
        hidden[i] = next() < 0.4 ? 1 : 0;
        if (next() < 0.02) {
          fadeLevels[i] = (levels[i]! + 1) % LEVELS;
          fade[i] = 0.5;
          fading.push(i);
        }
      }
      return { levels, hidden, fadeLevels, fade, fading: Uint32Array.from(fading) };
    });

    // The camera frames: the order the slots are taken in, and what a taken slot's inputs become.
    const order = Uint32Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1)), t = order[i]!;
      order[i] = order[j]!;
      order[j] = t;
    }
    const base = (arm: Arm, v: number, i: number): void => arm.slot(v, i, inputs[v]!.levels[i]!, inputs[v]!.hidden[i]!, inputs[v]!.fadeLevels[i]!, inputs[v]!.fade[i]!);
    const take = (arm: Arm, v: number, i: number, how: number): void => {
      const level = inputs[v]!.levels[i]!, hidden = inputs[v]!.hidden[i]!, other = (level + 1) % LEVELS;
      if (how === 0) arm.slot(v, i, level, hidden ^ 1, inputs[v]!.fadeLevels[i]!, inputs[v]!.fade[i]!);
      else if (how === 1) arm.slot(v, i, other, hidden, inputs[v]!.fadeLevels[i]!, inputs[v]!.fade[i]!);
      else arm.slot(v, i, other, hidden, level, how === 2 ? -0.75 : 0.25);
    };

    let compared = 0, different = 0;
    for (const passes of PASSES) {
      for (const arm of arms) {
        arm.init();
        arm.begin(n, passes - 1, passes);
        arm.fill(groupOf, here);
        arm.passes(passes);
        for (let v = 0; v < passes - 1; v++) arm.view(v, inputs[v]!.levels, inputs[v]!.hidden, inputs[v]!.fadeLevels, inputs[v]!.fade);
        arm.plan();
      }
      for (const kind of KINDS) {
        const step = kind.share > 0 ? Math.round(1 / kind.share) : 0;
        const core = arms.map(() => ({ cull: [] as number[], lists: [] as number[], streams: [] as number[], wall: [] as number[] }));
        // every kind starts from the same inputs
        for (const arm of arms) for (let v = 0; v < passes - 1; v++) arm.view(v, inputs[v]!.levels, inputs[v]!.hidden, inputs[v]!.fadeLevels, inputs[v]!.fade);
        const half = Math.round((kind.camera * n) / 2);
        const none: number[] = [];
        let counts = { ranges: 0, instances: 0 }, changed = 0;
        for (let frame = 0; frame < FRAMES + WARM_UP; frame++) {
          const worlds = frame % 2 ? here : there;
          const value = 0.1 + 0.8 * ((frame % 20) / 20);
          const taken = arms.map((arm) => {
            arm.begin(n, passes - 1, passes);
            arm.passes(passes);
            if (kind.fading) for (let v = 0; v < passes - 1; v++) arm.fades(v, inputs[v]!.fading, value);
            if (step) for (let i = 0; i < n; i += step) arm.move(i, worlds);
            if (half) {
              for (let v = 0; v < passes - 1; v++) {
                // the slots the frame before took are put back, and the next ones taken (each view its own)
                const before = ((frame + n - 1) * half + v * 977) % n, now = (frame * half + v * 977) % n;
                if (frame > 0) for (let k = 0; k < half; k++) base(arm, v, order[(before + k) % n]!);
                for (let k = 0; k < half; k++) take(arm, v, order[(now + k) % n]!, k & 3);
              }
            }
            const start = performance.now();
            const summary = arm.plan();
            const wall = performance.now() - start;
            return { summary, cull: arm.stage(summary, CULL), lists: arm.stage(summary, LISTS), streams: arm.stage(summary, STREAMS), wall };
          });
          const start = performance.now();
          none.push(performance.now() - start);
          if (frame < WARM_UP) continue;
          taken.forEach((t, a) => {
            core[a]!.cull.push(t.cull);
            core[a]!.lists.push(t.lists);
            core[a]!.streams.push(t.streams);
            core[a]!.wall.push(t.wall);
          });
          if (frame !== FRAMES + WARM_UP - 1) continue;
          counts = arms[0]!.counts(taken[0]!.summary);
          changed = arms[0]!.changed(counts.ranges);
          if (simd && scalar) {
            const a = simd.counts(taken[arms.indexOf(simd)]!.summary), b = scalar.counts(taken[arms.indexOf(scalar)]!.summary);
            compared++;
            if (a.ranges !== b.ranges || a.instances !== b.instances || simd.bits(a.ranges, a.instances) !== scalar.bits(b.ranges, b.instances)) different++;
          }
        }
        const timer = median(none);
        const of = (arm: Arm | undefined): { cull: number; lists: number; streams: number; wall: number } | null => {
          const at = arm ? arms.indexOf(arm) : -1;
          return at < 0 ? null : { cull: middleMean(core[at]!.cull), lists: middleMean(core[at]!.lists), streams: middleMean(core[at]!.streams), wall: Math.max(0, median(core[at]!.wall) - timer) * 1000 };
        };
        const s = of(simd), c = of(scalar);
        const f = (value: number | undefined): string => (value === undefined ? "-" : value >= 100 ? value.toFixed(0) : value.toFixed(1));
        lines.push(`| ${n} | ${passes} | ${kind.name} | ${counts.ranges} (${changed}) | ${counts.instances} | ${f(s?.cull)} | ${f(c?.cull)} | ${f(s?.lists)} | ${f(c?.lists)} | ${f(s?.streams)} | ${f(c?.streams)} | ${f(s?.wall)} | ${f(c?.wall)} |`);
      }
      for (const arm of arms) arm.dispose();
    }
    if (simd && scalar) notes.push(`${n} rows: the SIMD and the scalar module wrote the same bits in ${compared - different} of ${compared} frames compared (the ranges, and the streams' matrices and rows).`);
  }, 600_000);
}
