/**
 * The render core's bounds and frustum cull against the TypeScript path (ADR 0827; the proof's task P4a). Both run
 * here on the same seeded local boxes, matrices and planes:
 *
 * - **TypeScript**: `transformAabb` (`visibility/bounds.ts`) for each world box, then `ScriptCasterCore.cull`
 *   (`visibility/casterCulling.ts`) for each view's six planes, as the engine runs them. The planes of the camera
 *   views come from `makeView` (`visibility/views.ts`).
 * - **The core**: the committed module, through what a host uses: `frame_begin`, the mesh, drawable and view rows
 *   written in place through the table views with their dirty bits and the log, `plan`, and `world_bounds` and
 *   `vis_mask` read back from the same columns.
 *
 * **The equality rule** (also at the top of `native/render/crates/render-core/src/cull/mod.rs`, with why it holds).
 * TypeScript computes in doubles and stores 32-bit results; the core computes in 32-bit floats. For a row, `S` (one
 * number an axis) is the size of the terms its bounds sum: `|m0|·(|cx| + ex) + |m1|·(|cy| + ey) + |m2|·(|cz| + ez) +
 * |t|` over the matrix's columns, the local box's centre and half-size.
 *
 * - **Bounds.** The core's box contains TypeScript's and is larger by at most `2⁻¹⁹·S` a face. The pad lanes are
 *   `+0`.
 * - **Cull, identical:** every row TypeScript keeps in a view has that view's bit, always. A row that is not live
 *   has no bit. No bit is set for a view the frame does not have.
 * - **Cull, allowed to differ, one way only:** the core may keep a row TypeScript culls, and only when TypeScript's
 *   value `s + 1e-3` is above `−δ` for every plane, `δ = 2⁻¹⁹·N·(Sx + Sy + Sz) + 10⁻⁹` (`N` the largest `|a|`,
 *   `|b|` or `|c|` of the view's planes): about 2 millionths of the scene's size. That is conservative: the row is
 *   drawn or tested again later, never dropped.
 * - **Excluded:** a NaN or an infinity in an input, and numbers a 32-bit product or sum overflows or underflows on.
 *   None is in these vectors.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { transformAabb } from "../visibility/bounds";
import { ScriptCasterCore } from "../visibility/casterCulling";
import { makeView } from "../visibility/views";
import { CAPACITIES, CORE_CONFIG, DRAWABLE, DRAWABLE_FLAGS, FRAME_SETTINGS, MESH, STATUS_OK, VIEW, WIRE_HEADER } from "./abi";
import { CoreMemory } from "./CoreMemory";

/** A handle's row: its low 22 bits (`proof-layouts.md` section 1.1). */
const INDEX_MASK = (1 << 22) - 1;
/** `casterCulling.ts`'s slack. */
const SLACK = 1e-3;

type Vec3 = readonly [number, number, number];

/** A fixed sequence of numbers in 0..1 (the generator `casterCulling.test.ts` uses). */
function sequence(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** The inputs both paths read: all of them 32-bit floats. */
interface Vectors {
  /** Six floats a mesh: min x, y, z, then max. */
  readonly locals: Float32Array;
  /** By drawable: which mesh. */
  readonly meshOf: Uint32Array;
  /** Sixteen floats a drawable, column-major. */
  readonly worlds: Float32Array;
  /** Six planes a view. */
  readonly planes: Float32Array[];
}

/** `rows` drawables of `meshes` meshes: each turned, scaled 0.25 to 4 an axis, and put within `extent` of the origin. */
function scene(next: () => number, rows: number, meshes: number, extent: number): Omit<Vectors, "planes"> {
  const locals = new Float32Array(meshes * 6);
  for (let m = 0; m < meshes; m++) {
    for (let a = 0; a < 3; a++) {
      const centre = next() * 4 - 2, half = 0.1 + next() * 2.9;
      locals[m * 6 + a] = centre - half;
      locals[m * 6 + 3 + a] = centre + half;
    }
  }
  const meshOf = new Uint32Array(rows), worlds = new Float32Array(rows * 16);
  for (let i = 0; i < rows; i++) {
    meshOf[i] = Math.min(meshes - 1, Math.floor(next() * meshes));
    let x = next() * 2 - 1, y = next() * 2 - 1, z = next() * 2 - 1, w = next() * 2 - 1;
    const l = Math.max(1e-3, Math.sqrt(x * x + y * y + z * z + w * w));
    x /= l, y /= l, z /= l, w /= l;
    const sx = 0.25 + next() * 3.75, sy = 0.25 + next() * 3.75, sz = 0.25 + next() * 3.75;
    worlds.set(
      [
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
        (next() * 2 - 1) * extent, (next() * 2 - 1) * extent, (next() * 2 - 1) * extent, 1,
      ],
      i * 16,
    );
  }
  return { locals, meshOf, worlds };
}

/** A camera's frame: at `position`, turned `yaw` about +Y from +Z and lifted `pitch`. */
interface Frame {
  readonly position: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
}

function frame(position: Vec3, yaw: number, pitch: number): Frame {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const f: Vec3 = [sy * cp, sp, cy * cp], r: Vec3 = [cy, 0, -sy];
  return { position, right: r, forward: f, up: [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]] };
}

/** A perspective camera's six planes, from `makeView`. */
function perspective(at: Frame, fovY: number, near: number, far: number): Float32Array {
  return makeView({ ...at, key: "camera", kind: "camera", projection: "perspective", fovY, orthoHalfHeight: 1, near, far, widthPx: 1600, heightPx: 900, persistent: true, occlusion: false }).planes;
}

/** An orthographic view's six planes (a cascade's shape), from `makeView`. */
function orthographic(at: Frame, halfHeight: number, near: number, far: number): Float32Array {
  return makeView({ ...at, key: "cascade", kind: "camera", projection: "orthographic", fovY: 1, orthoHalfHeight: halfHeight, near, far, widthPx: 1024, heightPx: 1024, persistent: true, occlusion: false }).planes;
}

/** Six planes any way round, each `lo` to `hi` from the origin: `casterCulling.test.ts`'s planes. */
function anyPlanes(next: () => number, lo: number, hi: number): Float32Array {
  const planes = new Float32Array(24);
  for (let p = 0; p < 24; p += 4) {
    const a = next() - 0.5, b = next() - 0.5, c = next() - 0.5, l = Math.hypot(a, b, c);
    planes.set([a / l, b / l, c / l, lo + next() * (hi - lo)], p);
  }
  return planes;
}

let memory: CoreMemory;

function header(at: number, record: { readonly opcode: number; readonly version: number; readonly stride: number }): void {
  new Uint8Array(memory.memory.buffer, at, record.stride).fill(0);
  memory.data.setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  memory.data.setUint16(at + WIRE_HEADER.version, record.version, true);
}

beforeEach(async () => {
  memory = await CoreMemory.load();
  const config = memory.call.args_ptr() >>> 0;
  header(config, CORE_CONFIG);
  expect(memory.call.core_init(config, CORE_CONFIG.stride)).toBe(STATUS_OK);
});

afterEach(() => memory.call.core_dispose());

/** `frame_begin` for a frame with room for the vectors and `views` views to cull. */
function begin(frameNumber: number, v: Vectors, views = v.planes.length): void {
  const capacities = memory.call.args_ptr() >>> 0;
  // FrameSettings holds f64 fields: it starts on an 8-byte boundary.
  const settings = capacities + Math.ceil(CAPACITIES.stride / 8) * 8;
  header(capacities, CAPACITIES);
  header(settings, FRAME_SETTINGS);
  const data = memory.data, rows = v.meshOf.length + 1;
  data.setUint32(capacities + CAPACITIES.fields.drawables.offset, rows, true);
  data.setUint32(capacities + CAPACITIES.fields.meshes.offset, v.locals.length / 6 + 1, true);
  data.setUint32(capacities + CAPACITIES.fields.views.offset, v.planes.length, true);
  data.setUint32(capacities + CAPACITIES.fields.logRows.offset, rows, true);
  data.setUint32(settings + FRAME_SETTINGS.fields.frame.offset, frameNumber, true);
  data.setUint16(settings + FRAME_SETTINGS.fields.viewCount.offset, views, true);
  expect(memory.call.frame_begin(capacities, settings)).toBe(STATUS_OK);
}

/** The writer's part of a write (ruling R40): the row's dirty bit, and the row into the log when it had none. */
function mark(dirty: Uint8Array, log: Uint32Array, row: number, group: number): void {
  const was = dirty[row]!;
  dirty[row] = was | group;
  if (was !== 0) return;
  const count = log[0]!;
  if (count < memory.logRows) log[1 + count] = row;
  log[0] = count + 1;
}

/** Writes every mesh, drawable and view of `v` into the frame that has begun. Returns each drawable's handle. */
function write(v: Vectors): Uint32Array {
  const meshes = new Uint32Array(v.locals.length / 6), handles = new Uint32Array(v.meshOf.length);
  for (let m = 0; m < meshes.length; m++) meshes[m] = memory.call.table_try_alloc(MESH.id) >>> 0;
  for (let i = 0; i < handles.length; i++) handles[i] = memory.call.table_try_alloc(DRAWABLE.id) >>> 0;
  expect(meshes.includes(0) || handles.includes(0), "a row was refused").toBe(false);

  const mesh = memory.views(MESH), meshLog = memory.log(MESH.id);
  for (let m = 0; m < meshes.length; m++) {
    const row = meshes[m]! & INDEX_MASK;
    mesh.localBounds.set(v.locals.subarray(m * 6, m * 6 + 6), row * 6);
    mark(mesh.dirty, meshLog, row, MESH.groups.ALL);
  }
  const drawable = memory.views(DRAWABLE), log = memory.log(DRAWABLE.id);
  for (let i = 0; i < handles.length; i++) {
    const row = handles[i]! & INDEX_MASK;
    drawable.flags[row] = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
    drawable.mesh[row] = meshes[v.meshOf[i]!]!;
    drawable.world.set(v.worlds.subarray(i * 16, i * 16 + 16), row * 16);
    mark(drawable.dirty, log, row, DRAWABLE.groups.FLAGS | DRAWABLE.groups.MESH | DRAWABLE.groups.TRANSFORM);
  }
  const view = memory.views(VIEW);
  v.planes.forEach((planes, i) => view.planes.set(planes, i * 24));
  return handles;
}

/** What the rule found: rows in at least one view, rows in none, and (row, view) pairs the core keeps where TypeScript culls. */
interface Found {
  inside: number;
  outside: number;
  kept: number;
  /** By view, by drawable: TypeScript's answer. */
  script: Uint8Array[];
  /** The first rows that broke the rule. */
  broken: string[];
}

/** Runs the TypeScript path over `v` and holds the core's columns (after its `plan`) to the rule. */
function compare(v: Vectors, handles: Uint32Array): Found {
  const n = handles.length, { locals, worlds } = v;
  // TypeScript: every world box, then every view's planes over the boxes as columns.
  const boxes = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) transformAabb(locals.subarray(v.meshOf[i]! * 6, v.meshOf[i]! * 6 + 6), worlds, i * 16, boxes, i * 6);
  const core = new ScriptCasterCore();
  core.reserve(n, 1);
  const columns = core.boxes();
  for (let i = 0; i < n; i++) for (let a = 0; a < 6; a++) columns[a * n + i] = boxes[i * 6 + a]!;
  const script = v.planes.map((planes, q) => core.cull(q, n, planes, null).inside);

  const { worldBounds, visMask } = memory.views(DRAWABLE);
  const found: Found = { inside: 0, outside: 0, kept: 0, script, broken: [] };
  const broke = (text: string): void => void (found.broken.length < 5 && found.broken.push(text));
  const size = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const row = handles[i]! & INDEX_MASK, l = v.meshOf[i]! * 6, m = i * 16;
    for (let r = 0; r < 3; r++) {
      size[r] = Math.abs(worlds[m + 12 + r]!);
      for (let a = 0; a < 3; a++) size[r]! += Math.abs(worlds[m + a * 4 + r]!) * (Math.abs((locals[l + a]! + locals[l + 3 + a]!) / 2) + Math.abs((locals[l + 3 + a]! - locals[l + a]!) / 2));
      const slack = size[r]! / 2 ** 19;
      const min = worldBounds[row * 8 + r]!, max = worldBounds[row * 8 + 4 + r]!, tsMin = boxes[i * 6 + r]!, tsMax = boxes[i * 6 + 3 + r]!;
      if (!(min <= tsMin && min >= tsMin - slack)) broke(`row ${i} axis ${r}: min ${min} against TypeScript's ${tsMin} (S ${size[r]})`);
      if (!(max >= tsMax && max <= tsMax + slack)) broke(`row ${i} axis ${r}: max ${max} against TypeScript's ${tsMax} (S ${size[r]})`);
    }
    if (!Object.is(worldBounds[row * 8 + 3], 0) || !Object.is(worldBounds[row * 8 + 7], 0)) broke(`row ${i}: a pad lane is not +0`);
    const vis = visMask[row]!;
    if (vis >>> v.planes.length !== 0 && v.planes.length < 32) broke(`row ${i}: a bit of no view (${vis.toString(2)})`);
    for (let q = 0; q < v.planes.length; q++) {
      const here = (vis & (1 << q)) !== 0;
      if (script[q]![i]) {
        if (!here) broke(`row ${i} view ${q}: culled, and TypeScript keeps it`);
        continue;
      }
      if (!here) continue;
      // Kept where TypeScript culls: only inside the band.
      const planes = v.planes[q]!;
      let margin = Infinity, normal = 0;
      for (let p = 0; p < 24; p += 4) {
        const a = planes[p]!, b = planes[p + 1]!, c = planes[p + 2]!, d = planes[p + 3]!;
        const s = a * boxes[i * 6 + (a >= 0 ? 3 : 0)]! + b * boxes[i * 6 + (b >= 0 ? 4 : 1)]! + c * boxes[i * 6 + (c >= 0 ? 5 : 2)]! + d + SLACK;
        margin = Math.min(margin, s);
        normal = Math.max(normal, Math.abs(a), Math.abs(b), Math.abs(c));
      }
      const band = (normal * (size[0]! + size[1]! + size[2]!)) / 2 ** 19 + 1e-9;
      if (!(margin >= -band)) broke(`row ${i} view ${q}: kept at ${margin}, outside the band of ${band}`);
      found.kept++;
    }
    if (vis !== 0) found.inside++;
    else found.outside++;
  }
  return found;
}

it("gives the 2,000 boxes of ADR 0739 the bounds and the views TypeScript gives them", () => {
  const next = sequence(7);
  const v: Vectors = {
    ...scene(next, 2000, 64, 40),
    planes: [
      perspective(frame([0, 0, -60], 0, 0), 1.0, 0.3, 120),
      orthographic(frame([-50, 10, 0], Math.PI / 2, -0.2), 15, 0, 100),
      perspective(frame([5, -3, 8], 2.2, 0.4), 0.7, 0.1, 45),
      anyPlanes(next, 8, 28),
      anyPlanes(next, 8, 28),
    ],
  };
  begin(1, v);
  const handles = write(v);
  expect(memory.call.plan()).not.toBe(0);
  const found = compare(v, handles);
  expect(found.broken).toEqual([]);
  expect(found.inside).toBeGreaterThan(100);
  expect(found.outside).toBeGreaterThan(100);
  // every view took part: each keeps some rows and culls some
  for (const inside of found.script) {
    const kept = inside.reduce((sum, bit) => sum + bit, 0);
    expect(kept).toBeGreaterThan(20);
    expect(kept).toBeLessThan(1980);
  }
  // the answers differ for next to no row
  expect(found.kept).toBeLessThanOrEqual(10);

  // A row that is freed is in no view; the others keep their bits. A frame with fewer views has no bit of the rest.
  const before = memory.views(DRAWABLE).visMask.slice();
  begin(2, v, 3);
  for (let i = 0; i < handles.length; i += 7) memory.call.table_free(DRAWABLE.id, handles[i]!);
  expect(memory.call.plan()).not.toBe(0);
  const after = memory.views(DRAWABLE).visMask;
  const wrong: number[] = [];
  handles.forEach((handle, i) => {
    const row = handle & INDEX_MASK;
    if (after[row] !== (i % 7 === 0 ? 0 : before[row]! & 0b111)) wrong.push(i);
  });
  expect(wrong).toEqual([]);
});

it("holds to the rule over 100,000 rows spread across kilometres", () => {
  const next = sequence(11);
  const v: Vectors = {
    ...scene(next, 100_000, 512, 4000),
    planes: [
      perspective(frame([0, 50, -3000], 0.3, -0.05), 1.0, 0.5, 5000),
      orthographic(frame([1000, 2500, 500], 0.4, -1.2), 800, 0, 6000),
      perspective(frame([200, 0, -100], 2.0, 0.1), 0.7, 0.3, 2500),
      anyPlanes(next, 400, 2400),
      anyPlanes(next, 400, 2400),
    ],
  };
  begin(1, v);
  const handles = write(v);
  expect(memory.call.plan()).not.toBe(0);
  const found = compare(v, handles);
  expect(found.broken).toEqual([]);
  expect(found.inside).toBeGreaterThan(1000);
  expect(found.outside).toBeGreaterThan(1000);
  for (const inside of found.script) expect(inside.reduce((sum, bit) => sum + bit, 0)).toBeGreaterThan(100);
  // 500,000 answers: those that differ are the rows within millimetres of a plane
  expect(found.kept).toBeLessThanOrEqual(50);
});

it("keeps every box on a plane's edge that TypeScript keeps, and culls those well outside", () => {
  // Boxes whose furthest corner is `depth` behind one plane of a view: around TypeScript's slack, and well past it.
  const DEPTHS = [0, 0.9e-3, 1e-3, 1.01e-3, 1.5e-3, 0.1], EACH = 60;
  const next = sequence(23);
  const frames = [frame([0, 2, -30], 0.2, 0.05), frame([400, 30, 900], 2.5, -0.3), frame([-700, 500, 100], 1.1, -0.9)];
  const planes = [perspective(frames[0]!, 1.0, 0.3, 200), perspective(frames[1]!, 0.6, 1, 1500), orthographic(frames[2]!, 120, 0, 900)];
  const reach = [200, 1500, 900];
  const rows = planes.length * 6 * EACH * DEPTHS.length;
  const locals = new Float32Array(rows * 6), worlds = new Float32Array(rows * 16), meshOf = new Uint32Array(rows);
  let i = 0;
  planes.forEach((six, q) => {
    const { position, forward, right, up } = frames[q]!;
    for (let p = 0; p < 24; p += 4) {
      const a = six[p]!, b = six[p + 1]!, c = six[p + 2]!, d = six[p + 3]!;
      for (let k = 0; k < EACH; k++) {
        for (const depth of DEPTHS) {
          const half = 0.1 + next() * 4.9;
          // a point in front of the camera, dropped onto the plane, then moved along the normal until the box's
          // furthest corner is `depth` behind the plane
          const ahead = reach[q]! * (0.1 + 0.8 * next()), side = ahead * 0.1 * (next() * 2 - 1), lift = ahead * 0.1 * (next() * 2 - 1);
          const x = position[0] + forward[0] * ahead + right[0] * side + up[0] * lift;
          const y = position[1] + forward[1] * ahead + right[1] * side + up[1] * lift;
          const z = position[2] + forward[2] * ahead + right[2] * side + up[2] * lift;
          const move = -(d + half * (Math.abs(a) + Math.abs(b) + Math.abs(c)) + depth) - (a * x + b * y + c * z);
          locals.set([-half, -half, -half, half, half, half], i * 6);
          worlds.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x + a * move, y + b * move, z + c * move, 1], i * 16);
          meshOf[i] = i;
          i++;
        }
      }
    }
  });
  const v: Vectors = { locals, meshOf, worlds, planes };
  begin(1, v);
  const handles = write(v);
  expect(memory.call.plan()).not.toBe(0);
  const found = compare(v, handles);
  expect(found.broken).toEqual([]);

  // The boxes were where they were meant to be. In its own view, by depth: TypeScript keeps most of those within its
  // slack (a box near a frustum's corner is outside a neighbouring plane) and none of those 10 cm out; the core keeps
  // every one TypeScript keeps (the rule, above), keeps some that TypeScript culls by a hair, and none 10 cm out.
  const { visMask } = memory.views(DRAWABLE);
  const per = 6 * EACH * DEPTHS.length;
  const kept = DEPTHS.map(() => ({ script: 0, core: 0 }));
  for (let r = 0; r < rows; r++) {
    const q = Math.floor(r / per), depth = r % DEPTHS.length;
    kept[depth]!.script += found.script[q]![r]!;
    kept[depth]!.core += (visMask[handles[r]! & INDEX_MASK]! >>> q) & 1;
  }
  const boxes = planes.length * 6 * EACH;
  expect(kept[0]!.script).toBeGreaterThan(boxes / 2);
  expect(kept[1]!.script).toBeGreaterThan(boxes / 2);
  expect(kept[5]).toEqual({ script: 0, core: 0 });
  expect(found.kept).toBeGreaterThan(0);
});
