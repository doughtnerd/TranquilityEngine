/**
 * What the core's bounds and frustum cull cost beside the TypeScript path's (ADR 0827; the proof's task P4a, whose
 * stop rule is a speed-up of at least 1.3). A plain Vitest file, never part of `npm test` (whose include is
 * `*.test.ts`) or of `npm run bench` (`bench/**`). Run it on an idle machine:
 *
 *   node native/render/build.mjs --scalar
 *   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts cull.bench --disable-console-intercept
 *
 * The first command makes the second arm: the same module without `+simd128`, in `test-results/render-core/scalar/`
 * (never committed). Without it the scalar columns are left out, and the table says so. (With the file's name after
 * the flag, Vitest takes it for the flag's value and runs the config's other bench too.)
 *
 * **One process, the same rows, in turn.** For N drawables of 64 meshes, each frame moves a share of the rows (their
 * matrices change) and culls every row against 1 view (a camera) or 5 (the camera and four cascades). Every sample
 * is one frame, and within a frame each side runs once, one after the other, on the same matrices:
 *
 * - **ts, the equivalent work.** Bounds: `transformAabb` (`visibility/bounds.ts`) for each moved row, into an array
 *   of boxes. Cull: the loop of `ScriptCasterCore.cull` (`visibility/casterCulling.ts`: the box's furthest corner
 *   against each plane, its slack, the early exit, the boxes as columns) for each view over every row, setting the
 *   view's bit in a mask. That loop is copied here without the caster culling's own bookkeeping.
 * - **ts, as the product runs it** (for reference): `RendererBounds.update` for each moved row, which also compares
 *   and copies the matrix and computes the bounding sphere; and `ScriptCasterCore.cull` itself, which also counts
 *   each owner's casters and bumps its version.
 * - **core** (the committed module with SIMD, and the scalar build): `plan`, with the moved rows written in place
 *   and through the log beforehand (not timed: the writer's cost is the P3 bench's). The stage figures are the
 *   plan summary's own timers (`stageUs`: bounds, cull), which count whole microseconds, so each is the mean of the
 *   middle half of the frames; `plan wall` is the time around the whole call (the median), which also holds the
 *   reading of the log and the later stages' share of an empty plan.
 *
 * **Left out of the TypeScript side**, because the core's two stages do not do it either: finding which rows moved
 * (the product compares a transform version for every renderer each frame, `membership.ts`; the core reads the
 * writer's log, inside `plan wall`); and the camera view's own test in the product, which is a sphere against the
 * planes for each LOD group inside level selection (`select.ts`) and cannot be timed apart from it. The box test
 * is what the product runs for the cascades.
 *
 * Wall times are medians over the frames, less the timer's own cost. A stage timer is as the core read it: nothing is
 * taken off. Where few rows moved (a hundred or two), both sides are bound by reaching rows scattered over the
 * table, about 20 ns a row for either, and the figures are a few microseconds.
 *
 * The file prints its tables and asserts nothing about time. It also prints what both arms wrote, compared bit for bit, and how many rows TypeScript keeps that the
 * core culled (the equality rule says none).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, test } from "vitest";
import type { ModelMesh } from "../../scene/models";
import { RendererBounds, transformAabb } from "../visibility/bounds";
import { ScriptCasterCore } from "../visibility/casterCulling";
import { makeView } from "../visibility/views";
import { CAPACITIES, checkAbiVersion, CORE_CONFIG, DRAWABLE, DRAWABLE_FLAGS, FRAME_SETTINGS, makeViews, MESH, PLAN_SUMMARY, STATUS_OK, VIEW, WIRE_HEADER, type TableShape, type TableViews } from "./abi";

type Glue = typeof import("./wasm/myco_render.js");
type Raw = import("./wasm/myco_render.js").InitOutput;

/** 20,000 is the design's estimate of Night City's drawables (`architecture.md` section 8). */
const SIZES = [10_000, 20_000, 100_000];
const VIEWS = [1, 5];
const SHARES = [0.01, 0.1, 1];
const MESHES = 64;
const FRAMES = 201;
const WARM_UP = 20;

/** A handle's row: its low 22 bits (`proof-layouts.md` section 1.1). */
const INDEX_MASK = (1 << 22) - 1;
/** `casterCulling.ts`'s slack. */
const SLACK = 1e-3;
/** The plan summary's stage timers, by index. */
const BOUNDS = 1, CULL = 2;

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

/** One build of the module, and a host that writes rows the way the writer does. */
class Arm {
  /** By drawable: its row. */
  rows = new Uint32Array(0);
  private frame = 0;
  private logRows = 0;
  private drawable: TableViews<typeof DRAWABLE> | null = null;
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

  /** `frame_begin` with room for `n` drawables, and `views` views to cull. */
  begin(n: number, views: number): void {
    const raw = this.raw, capacities = raw.args_ptr() >>> 0;
    // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
    const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
    this.header(capacities, CAPACITIES);
    this.header(settings, FRAME_SETTINGS);
    const data = new DataView(raw.memory.buffer);
    this.logRows = n + 1;
    data.setUint32(capacities + CAPACITIES.fields.drawables.offset, n + 1, true);
    data.setUint32(capacities + CAPACITIES.fields.meshes.offset, MESHES + 1, true);
    data.setUint32(capacities + CAPACITIES.fields.views.offset, Math.max(...VIEWS), true);
    data.setUint32(capacities + CAPACITIES.fields.logRows.offset, this.logRows, true);
    data.setUint32(settings + FRAME_SETTINGS.fields.frame.offset, ++this.frame, true);
    data.setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, views, true);
    if (raw.frame_begin(capacities, settings) !== STATUS_OK) throw new Error(`${this.name}: the core refused the frame`);
    // frame_begin may have moved the memory or a table: the views are taken again when it did.
    if (raw.memory.buffer !== this.buffer || !this.drawable || this.drawable.world.byteOffset !== raw.table_column_ptr(DRAWABLE.id, WORLD) >>> 0) {
      this.buffer = raw.memory.buffer;
      this.drawable = tableViews(raw, DRAWABLE);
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

  /** The first frame's rows: every mesh, every drawable, and the views' planes. */
  fill(locals: Float32Array, meshOf: Uint32Array, worlds: Float32Array, planes: Float32Array[]): void {
    const raw = this.raw, n = meshOf.length;
    const meshes = new Uint32Array(MESHES);
    for (let m = 0; m < MESHES; m++) meshes[m] = raw.table_try_alloc(MESH.id) >>> 0;
    this.rows = new Uint32Array(n);
    const handles = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.rows[i] = (handles[i] = raw.table_try_alloc(DRAWABLE.id) >>> 0) & INDEX_MASK;
    if (meshes.includes(0) || handles.includes(0)) throw new Error(`${this.name}: a row was refused`);
    const mesh = tableViews(raw, MESH), meshLog = new Uint32Array(raw.memory.buffer, raw.log_ptr(MESH.id) >>> 0, 1 + this.logRows);
    for (let m = 0; m < MESHES; m++) {
      const row = meshes[m]! & INDEX_MASK;
      mesh.localBounds.set(locals.subarray(m * 6, m * 6 + 6), row * 6);
      this.mark(mesh.dirty, meshLog, row, MESH.groups.ALL);
    }
    const drawable = this.drawable!;
    for (let i = 0; i < n; i++) {
      const row = this.rows[i]!;
      drawable.flags[row] = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
      drawable.mesh[row] = meshes[meshOf[i]!]!;
      drawable.world.set(worlds.subarray(i * 16, i * 16 + 16), row * 16);
      this.mark(drawable.dirty, this.log, row, DRAWABLE.groups.FLAGS | DRAWABLE.groups.MESH | DRAWABLE.groups.TRANSFORM);
    }
    const view = tableViews(raw, VIEW);
    planes.forEach((six, v) => view.planes.set(six, v * 24));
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

  /** What the cull wrote, as bits: `world_bounds` (8 words a row) and `vis_mask`. */
  written(): { bounds: Uint32Array; vis: Uint32Array } {
    const drawable = tableViews(this.raw, DRAWABLE);
    return { bounds: new Uint32Array(drawable.worldBounds.buffer, drawable.worldBounds.byteOffset, drawable.worldBounds.length), vis: drawable.visMask };
  }
}

const WORLD = DRAWABLE.columns.findIndex((column) => column.name === "world");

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

type Vec3 = readonly [number, number, number];

/** The camera and four cascades around it: six planes each, from `makeView`. */
function viewPlanes(): Float32Array[] {
  const yaw = 0.6, pitch = -0.15;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const forward: Vec3 = [sy * cp, sp, cy * cp], right: Vec3 = [cy, 0, -sy];
  const up: Vec3 = [forward[1] * right[2] - forward[2] * right[1], forward[2] * right[0] - forward[0] * right[2], forward[0] * right[1] - forward[1] * right[0]];
  const base = { right, up, forward, kind: "camera", fovY: 1.0, widthPx: 1920, heightPx: 1080, persistent: true, occlusion: false } as const;
  const camera = makeView({ ...base, key: "camera", position: [-40, 30, -120], projection: "perspective", orthoHalfHeight: 1, near: 0.3, far: 600 }).planes;
  // The light looks down; each cascade is a box four times the last one's width.
  const down: Vec3 = [0.3, -0.9, 0.316], across: Vec3 = [0.7253, 0, -0.6885];
  const over: Vec3 = [down[1] * across[2] - down[2] * across[1], down[2] * across[0] - down[0] * across[2], down[0] * across[1] - down[1] * across[0]];
  const cascades = [12, 40, 130, 420].map((half, c) =>
    makeView({ ...base, key: `cascade ${c}`, right: across, up: over, forward: down, position: [-40 - down[0] * 600, 30 - down[1] * 600, -120 - down[2] * 600], projection: "orthographic", orthoHalfHeight: half, near: 0, far: 1200, widthPx: 2048, heightPx: 2048 }).planes,
  );
  return [camera, ...cascades];
}

/** `ScriptCasterCore.cull`'s test for one view over boxes kept as columns, without its owners: the view's bit into `vis`. */
function cullColumns(box: Float32Array, room: number, n: number, planes: Float32Array, bit: number, first: boolean, vis: Uint32Array): void {
  for (let i = 0; i < n; i++) {
    let now = bit;
    for (let p = 0; p < 24; p += 4) {
      // The box's corner furthest along the plane's normal.
      const a = planes[p]!, b = planes[p + 1]!, c = planes[p + 2]!;
      const x = box[(a >= 0 ? 3 * room : 0) + i]!, y = box[(b >= 0 ? 4 * room : room) + i]!, z = box[(c >= 0 ? 5 * room : 2 * room) + i]!;
      if (a * x + b * y + c * z + planes[p + 3]! + SLACK >= 0) continue;
      now = 0;
      break;
    }
    vis[i] = first ? now : vis[i]! | now;
  }
}

const lines: string[] = [];
const notes: string[] = [];

afterAll(() => {
  console.log(
    [
      "",
      "Times in microseconds a frame. ts = the equivalent work in TypeScript; core = the plan summary's stage timer; x = ts / core.",
      "",
      "| rows | views | moved | ts bounds | simd | scalar | x simd | x scalar | ts cull | simd | scalar | x simd | x scalar | ts both | plan wall simd | scalar | x simd | x scalar | product: bounds | cull |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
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

    // The scene: N rows of 64 meshes over a few hundred metres, and the same rows a step to the side (a moved row
    // alternates between the two, so its matrix differs every frame).
    const next = sequence(n);
    const locals = new Float32Array(MESHES * 6);
    for (let m = 0; m < MESHES; m++) {
      for (let a = 0; a < 3; a++) {
        const centre = next() * 2 - 1, half = 0.2 + next() * 3;
        locals[m * 6 + a] = centre - half;
        locals[m * 6 + 3 + a] = centre + half;
      }
    }
    const meshOf = new Uint32Array(n), here = new Float32Array(n * 16), there = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
      meshOf[i] = Math.min(MESHES - 1, Math.floor(next() * MESHES));
      let x = next() * 2 - 1, y = next() * 2 - 1, z = next() * 2 - 1, w = next() * 2 - 1;
      const l = Math.max(1e-3, Math.sqrt(x * x + y * y + z * z + w * w));
      x /= l, y /= l, z /= l, w /= l;
      const s = 0.5 + next() * 2;
      here.set(
        [
          (1 - 2 * (y * y + z * z)) * s, 2 * (x * y + z * w) * s, 2 * (x * z - y * w) * s, 0,
          2 * (x * y - z * w) * s, (1 - 2 * (x * x + z * z)) * s, 2 * (y * z + x * w) * s, 0,
          2 * (x * z + y * w) * s, 2 * (y * z - x * w) * s, (1 - 2 * (x * x + y * y)) * s, 0,
          (next() * 2 - 1) * 500, next() * 60, (next() * 2 - 1) * 500, 1,
        ],
        i * 16,
      );
    }
    there.set(here);
    for (let i = 0; i < n; i++) there[i * 16 + 12]! += 0.25;
    const planes = viewPlanes();

    // TypeScript's side: the boxes as an array (the equivalent work) and as the caster culling's columns; and the
    // product's own objects, one a renderer.
    const boxes = new Float32Array(n * 6), vis = new Uint32Array(n);
    const localOf = Array.from({ length: n }, (_, i) => locals.subarray(meshOf[i]! * 6, meshOf[i]! * 6 + 6));
    const caster = new ScriptCasterCore();
    caster.reserve(n, 1);
    const columns = caster.boxes();
    const meshes: ModelMesh[][] = Array.from({ length: MESHES }, (_, m) => [
      { name: `mesh ${m}`, data: { positions: locals.slice(m * 6, m * 6 + 6), normals: null, uvs: null, indices: new Uint32Array(0), groups: [] }, surfaces: [] },
    ]);
    const renderers = Array.from({ length: n }, () => new RendererBounds());
    for (let i = 0; i < n; i++) {
      transformAabb(localOf[i]!, here, i * 16, boxes, i * 6);
      for (let a = 0; a < 6; a++) columns[a * n + i] = boxes[i * 6 + a]!;
      renderers[i]!.update(meshes[meshOf[i]!]!, here, i * 16);
    }

    for (const arm of arms) {
      arm.init();
      arm.begin(n, planes.length);
      arm.fill(locals, meshOf, here, planes);
      arm.plan();
    }

    let lost = 0, different = 0, compared = 0;
    for (const share of SHARES) {
      const step = Math.round(1 / share), moved = Math.ceil(n / step);
      for (const views of VIEWS) {
        const samples = { tsBounds: [] as number[], tsCull: [] as number[], productBounds: [] as number[], productCull: [] as number[], none: [] as number[] };
        const core = arms.map(() => ({ bounds: [] as number[], cull: [] as number[], wall: [] as number[] }));
        let inside = 0;
        for (let frame = 0; frame < FRAMES + WARM_UP; frame++) {
          const worlds = frame % 2 ? here : there;

          // ts, the equivalent work
          let start = performance.now();
          for (let i = 0; i < n; i += step) transformAabb(localOf[i]!, worlds, i * 16, boxes, i * 6);
          const tsBounds = performance.now() - start;
          for (let i = 0; i < n; i += step) for (let a = 0; a < 6; a++) columns[a * n + i] = boxes[i * 6 + a]!;
          start = performance.now();
          for (let v = 0; v < views; v++) cullColumns(columns, n, n, planes[v]!, 1 << v, v === 0, vis);
          const tsCull = performance.now() - start;

          // ts, as the product runs it
          start = performance.now();
          for (let i = 0; i < n; i += step) renderers[i]!.update(meshes[meshOf[i]!]!, worlds, i * 16);
          const productBounds = performance.now() - start;
          start = performance.now();
          for (let v = 0; v < views; v++) caster.cull(v, n, planes[v]!, null);
          const productCull = performance.now() - start;

          // the core, each arm
          const taken = arms.map((arm) => {
            arm.begin(n, views);
            for (let i = 0; i < n; i += step) arm.move(i, worlds);
            start = performance.now();
            const summary = arm.plan();
            const wall = performance.now() - start;
            return { bounds: arm.stage(summary, BOUNDS), cull: arm.stage(summary, CULL), wall };
          });

          start = performance.now();
          const none = performance.now() - start;
          if (frame < WARM_UP) continue;
          samples.tsBounds.push(tsBounds);
          samples.tsCull.push(tsCull);
          samples.productBounds.push(productBounds);
          samples.productCull.push(productCull);
          samples.none.push(none);
          taken.forEach((t, a) => {
            core[a]!.bounds.push(t.bounds);
            core[a]!.cull.push(t.cull);
            core[a]!.wall.push(t.wall);
          });

          if (frame !== FRAMES + WARM_UP - 1) continue;
          // The last frame's answers: what both arms wrote, and TypeScript's rows against the core's.
          const out = arms.map((arm) => arm.written());
          if (simd && scalar) {
            const [a, b] = [out[arms.indexOf(simd)]!, out[arms.indexOf(scalar)]!];
            for (let i = 0; i < n; i++) {
              const ra = simd.rows[i]!, rb = scalar.rows[i]!;
              compared++;
              let same = a.vis[ra] === b.vis[rb];
              for (let k = 0; k < 8; k++) same &&= a.bounds[ra * 8 + k] === b.bounds[rb * 8 + k];
              if (!same) different++;
            }
          }
          for (let i = 0; i < n; i++) {
            if (vis[i] !== 0) inside++;
            for (let a = 0; a < arms.length; a++) if ((vis[i]! & ~out[a]!.vis[arms[a]!.rows[i]!]!) !== 0) lost++;
          }
        }

        const timer = median(samples.none);
        const us = (ms: number[]): number => Math.max(0, median(ms) - timer) * 1000;
        const ts = { bounds: us(samples.tsBounds), cull: us(samples.tsCull) };
        const of = (arm: Arm | undefined): { bounds: number; cull: number; wall: number } | null => {
          const at = arm ? arms.indexOf(arm) : -1;
          return at < 0 ? null : { bounds: middleMean(core[at]!.bounds), cull: middleMean(core[at]!.cull), wall: us(core[at]!.wall) };
        };
        const s = of(simd), c = of(scalar);
        const f = (value: number | undefined): string => (value === undefined ? "-" : value >= 100 ? value.toFixed(0) : value.toFixed(1));
        const x = (a: number, b: number | undefined): string => (b === undefined ? "-" : b > 0 ? (a / b).toFixed(2) : "n/a");
        lines.push(
          `| ${n} | ${views} | ${share * 100} % (${moved}) ` +
            `| ${f(ts.bounds)} | ${f(s?.bounds)} | ${f(c?.bounds)} | ${x(ts.bounds, s?.bounds)} | ${x(ts.bounds, c?.bounds)} ` +
            `| ${f(ts.cull)} | ${f(s?.cull)} | ${f(c?.cull)} | ${x(ts.cull, s?.cull)} | ${x(ts.cull, c?.cull)} ` +
            `| ${f(ts.bounds + ts.cull)} | ${f(s?.wall)} | ${f(c?.wall)} | ${x(ts.bounds + ts.cull, s?.wall)} | ${x(ts.bounds + ts.cull, c?.wall)} ` +
            `| ${f(us(samples.productBounds))} | ${f(us(samples.productCull))} |`,
        );
        if (share === SHARES[0]) notes.push(`${n} rows, ${views} view${views > 1 ? "s" : ""}: ${inside} rows are in a view (${((inside / n) * 100).toFixed(1)} %).`);
      }
    }
    notes.push(
      `${n} rows: ` +
        (simd && scalar ? `the SIMD and the scalar module wrote the same bits for ${compared - different} of ${compared} rows compared (world_bounds and vis_mask); ` : "") +
        `rows TypeScript keeps in a view that a core culled: ${lost}.`,
    );
    for (const arm of arms) arm.dispose();
  }, 600_000);
}
