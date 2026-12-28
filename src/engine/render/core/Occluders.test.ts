// The occluders' writer (task B25) through `CoreHost`, the drawable writer and the built module: what the occlusion
// pass (`visibility/occlusion/pass.ts`) hid in B5's seeded scenes (`native/render/testdata/occlusion/
// occlusion.vectors.txt`, written by the real visibility service) is what the core leaves out of each view, with the
// occluders declared through this writer, the tier in the frame's settings and the views' inputs in their rows; an
// occluder added or moved is used the frame it is; with `extraction` off nothing is declared and nothing occluded.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { DRAWABLE, DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, VIEW, VIEW_FLAGS, VIEW_INPUTS, VIEW_PARAMS } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK } from "./MeshWriter";
import { occlusionTier, Occluders, type OccluderGeometrySource } from "./Occluders";

/** A view row's occlusion inputs, as the view rows' writer writes them (`babylon/coreViewRows.ts`). */
function writeOcclusionView(host: CoreHost, row: number, view: { occlude: boolean; eye: ArrayLike<number>; near: number; far: number; sx: number; sy: number }): void {
  const v = host.table(VIEW);
  v.flags[row] = view.occlude ? v.flags[row]! | VIEW_FLAGS.OCCLUDE : v.flags[row]! & ~VIEW_FLAGS.OCCLUDE;
  const p = host.table(VIEW_PARAMS);
  p.eye[row * 3] = view.eye[0]!;
  p.eye[row * 3 + 1] = view.eye[1]!;
  p.eye[row * 3 + 2] = view.eye[2]!;
  p.near[row] = view.near;
  p.far[row] = view.far;
  p.sx[row] = view.sx;
  p.sy[row] = view.sy;
}

const VECTORS = new URL("../../../../native/render/testdata/occlusion/occlusion.vectors.txt", import.meta.url);

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  renderCoreSwitches.extraction = false;
});

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const f32Of = (word: string): number => {
  u32[0] = parseInt(word, 16);
  return f32[0]!;
};
const f64 = new DataView(new ArrayBuffer(8));
const f64Of = (word: string): number => {
  f64.setBigUint64(0, BigInt(`0x${word}`));
  return f64.getFloat64(0);
};
const row = (handle: number): number => handle & HANDLE_INDEX_MASK;

/** A renderer of the vectors: drawable row `id` (1 and up). */
interface Renderer {
  slot: number;
  group: number;
  role: number;
  opaque: boolean;
  local: Float32Array;
  geometries: OccluderGeometrySource[];
  /** Its drawable and mesh handles once made. */
  handle: number;
  mesh: number;
}

/** A frame's view of the vectors: what the pass did. */
interface Expected {
  ran: boolean;
  hid: Set<number>;
}

const DRAWABLES = 64;

/** A core host and the writers a scene of the vectors goes through. */
class Scene {
  readonly occluders = new Occluders();
  readonly renderers: Renderer[] = [];
  readonly geometries = new Map<number, OccluderGeometrySource>();
  readonly tier: { occlusionBuffer: "off" | "low" | "high"; occluderBudget: number; occlusionViews: number };
  views = 0;
  expected: Expected[] = [];
  /** Views checked, and drawables the core found occluded, over the scene. */
  checked = 0;
  occluded = 0;
  private frameNumber = 0;

  constructor(
    readonly name: string,
    readonly host: CoreHost,
    buffer: number,
    budget: number,
    views: number,
    readonly slots: number,
  ) {
    this.tier = { occlusionBuffer: buffer === 0 ? "off" : buffer === 1 ? "low" : "high", occluderBudget: budget, occlusionViews: views };
  }

  /** The frame's `prepare`, `beginFrame` and the feeds' writes: rows made on the first frame, matrices every frame. */
  begin(worlds: Float32Array[]): void {
    const host = this.host;
    // A feed's prepare: the stage, the arena for the declarations.
    for (const r of this.renderers) this.occluders.occluder(r, r.geometries, r.local, r.opaque);
    this.occluders.request(host);
    const c: FrameCapacities = { drawables: DRAWABLES + 1, batches: 0, meshes: 2 * DRAWABLES + 1, submeshes: 0, materials: 0, views: 4, passes: 0, cascades: 0, visSlots: this.slots, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: DRAWABLES + 1 };
    this.occluders.prepare(c);
    this.frameNumber++;
    const s: FrameInputs = { frame: this.frameNumber, dt: 1 / 60, time: this.frameNumber / 60, viewCount: this.views, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
    occlusionTier(this.tier, s);
    expect(host.beginFrame(c, s), `${this.name} frame ${this.frameNumber}`).toBe(true);
    // The feed's write: the declarations first, so the rows written after name what the core holds.
    expect(this.occluders.flush(host), "every declaration fits").toBe(true);
    const d = host.drawables, t = host.table(DRAWABLE);
    this.renderers.forEach((r, k) => {
      if (r.handle === 0) {
        r.mesh = host.alloc(MESH.id);
        host.meshes.writeMesh(r.mesh, MESH_FLAGS.LIVE, 0, MESH_INDEX_FORMAT_U32, 3, 3, r.local, 0, 0);
        r.handle = d.create(k + 1);
        expect(row(r.handle), "the rows are made in order").toBe(k + 1);
        d.setFlags(r.handle, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 0xffffffff, r.slot, 0, 0, 0);
        d.setLevels(r.handle, new Uint32Array(8), new Uint32Array(8), r.mesh);
        t.lodGroup[row(r.handle)] = r.group;
        d.setOcclusion(r.handle, r.role, this.occluders.idOf(r));
      }
      d.setTransform(r.handle, k + 1, worlds[k]!);
    });
    this.expected = [];
  }

  /** View row `view` of the vectors' `view` line. */
  view(w: string[]): void {
    const v = Number(w[1]), t = this.host.table(VIEW);
    t.keyHash[v] = Number(w[2]);
    t.kind[v] = Number(w[3]);
    t.flags[v] = 0;
    const d = w.slice(5, 12).map(f64Of);
    writeOcclusionView(this.host, v, { occlude: w[4] === "1", eye: d.slice(0, 3), near: d[3]!, far: d[4]!, sx: d[5]!, sy: d[6]! });
    for (let j = 0; j < 16; j++) t.viewProjection[v * 16 + j] = f32Of(w[12 + j]!);
    for (let j = 0; j < 24; j++) t.planes[v * 24 + j] = f32Of(w[28 + j]!);
  }

  input(w: string[]): void {
    const at = Number(w[1]) * this.slots + Number(w[2]), t = this.host.table(VIEW_INPUTS);
    t.levels[at] = Number(w[3]);
    t.hidden[at] = Number(w[4]);
  }

  /**
   * `plan`, then each view's occluded drawables against the slots the pass hid. (On a frame drawn from the core's lists
   * the core's frustum cull does not run, so every row is a candidate, as every selected renderer is the pass's.)
   */
  check(frame: number): void {
    expect(this.host.plan().refused).toBe(false);
    const ran = this.occluders.read(this.host);
    this.expected.forEach((e, v) => {
      const at = `${this.name} frame ${frame} view ${v}`;
      const slots = new Set<number>();
      for (const r of this.renderers) if (this.occluders.occluded(v, row(r.handle))) slots.add(r.slot);
      if (!e.ran) {
        expect([...slots], `${at}: the pass did not run the view`).toEqual([]);
      } else {
        expect(ran, `${at}: the core occluded`).toBe(true);
        expect([...slots].sort((a, b) => a - b), `${at}: the slots occluded`).toEqual([...e.hid].sort((a, b) => a - b));
      }
      for (const r of this.renderers) if (this.occluders.occluded(v, row(r.handle))) this.occluded++;
      this.checked++;
    });
  }
}

/** Replays every scene of the vectors; returns the scenes. */
async function replay(): Promise<Scene[]> {
  const scenes: Scene[] = [];
  let scene: Scene | null = null;
  let reading: { id: number; diagonal: number; positions?: Float32Array; indices?: Uint32Array; errors?: Float32Array } | null = null;
  let worlds: Float32Array[] = [];
  let frame = 0;
  for (const line of readFileSync(VECTORS, "utf8").split("\n")) {
    const w = line.trim().split(/\s+/);
    switch (w[0]) {
      case "scene": {
        // The module holds one core: the scene before is done.
        for (const old of made.splice(0)) old.dispose();
        const host = await CoreHost.create([]);
        made.push(host);
        scene = new Scene(w[1]!, host, Number(w[2]), Number(w[3]), Number(w[4]), Number(w[5]));
        scenes.push(scene);
        break;
      }
      case "geometry":
        reading = { id: Number(w[1]), diagonal: f64Of(w[2]!) };
        break;
      case "pos":
        reading!.positions = Float32Array.from(w.slice(1), f32Of);
        break;
      case "idx":
        reading!.indices = Uint32Array.from(w.slice(1), Number);
        break;
      case "err":
        reading!.errors = Float32Array.from(w.slice(1), f32Of);
        break;
      case "nbr": {
        const g = reading!;
        scene!.geometries.set(g.id, { positions: g.positions!, indices: g.indices!, errors: g.errors!, neighbors: Uint32Array.from(w.slice(1), Number), diagonal: g.diagonal });
        reading = null;
        break;
      }
      case "renderer":
        expect(Number(w[1])).toBe(scene!.renderers.length + 1);
        scene!.renderers.push({
          slot: Number(w[2]),
          group: Number(w[3]),
          role: Number(w[4]),
          opaque: w[5] === "1",
          local: Float32Array.from(w.slice(6, 12), f32Of),
          geometries: w.slice(12).map((id) => scene!.geometries.get(Number(id))!),
          handle: 0,
          mesh: 0,
        });
        break;
      case "frame":
        frame = Number(w[1]);
        scene!.views = Number(w[2]);
        worlds = scene!.renderers.map(() => new Float32Array(16));
        break;
      case "world": {
        const k = Number(w[1]) - 1;
        worlds[k]!.set(w.slice(2, 18).map(f32Of));
        if (k + 1 === scene!.renderers.length) scene!.begin(worlds);
        break;
      }
      case "view":
        scene!.view(w);
        break;
      case "input":
        scene!.input(w);
        break;
      case "ran":
        scene!.expected.push({ ran: true, hid: new Set() });
        break;
      case "skip":
        scene!.expected.push({ ran: false, hid: new Set() });
        break;
      case "hid":
        for (const slot of w.slice(2)) scene!.expected[Number(w[1])]!.hid.add(Number(slot));
        break;
      case "end":
        scene!.check(frame);
        break;
    }
  }
  return scenes;
}

/** The unit cube's occluder geometry (the vectors' first). */
function cube(): OccluderGeometrySource {
  const lines = readFileSync(VECTORS, "utf8").split("\n");
  const at = lines.findIndex((l) => l.startsWith("geometry 1 "));
  const words = (k: number): string[] => lines[at + k]!.trim().split(/\s+/).slice(1);
  return { positions: Float32Array.from(words(1), f32Of), indices: Uint32Array.from(words(2), Number), errors: Float32Array.from(words(3), f32Of), neighbors: Uint32Array.from(words(4), Number), diagonal: 0 };
}

const UNIT: readonly number[] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const placed = (x: number, y: number, z: number, sx: number, sy: number, sz: number): Float32Array => Float32Array.of(sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, x, y, z, 1);

/** A core with one view (a camera at the origin looking down +z, a 90 degree cone, near 0.1, far 100, occluding). */
async function small(): Promise<{ host: CoreHost; o: Occluders; frame: (write: () => void) => void; drawable: (slot: number, world: Float32Array, owner?: object) => number }> {
  const host = await CoreHost.create([]);
  made.push(host);
  const o = new Occluders();
  let n = 0;
  const frame = (write: () => void): void => {
    n++;
    o.request(host);
    const c: FrameCapacities = { drawables: 9, batches: 0, meshes: 9, submeshes: 0, materials: 0, views: 1, passes: 0, cascades: 0, visSlots: 4, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 9 };
    o.prepare(c);
    const s: FrameInputs = { frame: n, dt: 1 / 60, time: n / 60, viewCount: 1, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
    occlusionTier({ occlusionBuffer: "low", occluderBudget: 1000, occlusionViews: 1 }, s);
    expect(host.beginFrame(c, s)).toBe(true);
    o.flush(host, (owner, id) => host.drawables.setOcclusion(handles.get(owner)!, 0, id));
    const v = host.table(VIEW), f = 100, near = 0.1, a = f / (f - near), s2 = Math.SQRT1_2;
    v.keyHash[0] = 7;
    v.viewProjection.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, a, 1, 0, 0, -near * a, 0], 0);
    v.planes.set([0, 0, 1, -0.1, 0, 0, -1, 100, s2, 0, s2, 0, -s2, 0, s2, 0, 0, s2, s2, 0, 0, -s2, s2, 0], 0);
    writeOcclusionView(host, 0, { occlude: true, eye: [0, 0, 0], near, far: f, sx: 1, sy: 1 });
    const inputs = host.table(VIEW_INPUTS);
    inputs.levels.fill(0, 0, 4);
    inputs.hidden.fill(0, 0, 4);
    write();
    expect(host.plan().refused).toBe(false);
  };
  const handles = new Map<object, number>();
  const drawable = (slot: number, world: Float32Array, owner?: object): number => {
    const d = host.drawables;
    const mesh = host.alloc(MESH.id);
    host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE, 0, MESH_INDEX_FORMAT_U32, 3, 3, UNIT, 0, 0);
    const handle = d.create(slot + 1);
    d.setFlags(handle, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE, 0xffffffff, slot, 0, 0, 0);
    d.setLevels(handle, new Uint32Array(8), new Uint32Array(8), mesh);
    d.setTransform(handle, slot + 1, world);
    if (owner) {
      handles.set(owner, handle);
      d.setOcclusion(handle, 0, o.idOf(owner));
    }
    return handle;
  };
  return { host, o, frame, drawable };
}

describe("Occluders", () => {
  it("the drawables the core leaves out of each view are the ones the TypeScript pass occluded in B5's seeded scenes", async () => {
    renderCoreSwitches.extraction = true;
    const scenes = await replay();
    expect(scenes.length).toBe(3);
    const checked = scenes.reduce((n, s) => n + s.checked, 0), occluded = scenes.reduce((n, s) => n + s.occluded, 0);
    // the Rust replay's counts (render-core/tests/occlusion_vectors.rs): every view of every frame, hundreds hidden
    expect(checked).toBe(123);
    expect(occluded).toBeGreaterThan(300);
  }, 60_000);

  it("an occluder added, moved or declared again is used the frame it is", async () => {
    renderCoreSwitches.extraction = true;
    const { host, o, frame, drawable } = await small();
    const wall = {}, geometry = cube();
    let behind = 0, before = 0, w = 0;
    frame(() => {
      behind = drawable(1, placed(0, 0, 20, 1, 1, 1));
      before = drawable(2, placed(0, 0, 2, 0.2, 0.2, 0.2));
    });
    o.read(host);
    expect(o.occluded(0, row(behind))).toBe(false);

    // Added: declared and named by its row in the frame it is made.
    o.occluder(wall, [geometry], UNIT, true);
    frame(() => {
      w = drawable(0, placed(0, 0, 5, 20, 20, 1), wall);
    });
    expect(host.table(DRAWABLE).occluder[row(w)]).toBe(o.idOf(wall));
    expect(o.idOf(wall)).toBeGreaterThan(0);
    expect(o.read(host)).toBe(true);
    expect([o.occluded(0, row(behind)), o.occluded(0, row(before)), o.occluded(0, row(w))]).toEqual([true, false, false]);
    expect(o.occludedCount).toBe(1);

    // Moved aside: the frame it moves, the box behind is drawn.
    frame(() => host.drawables.setTransform(w, 1, placed(40, 0, 5, 20, 20, 1)));
    o.read(host);
    expect(o.occluded(0, row(behind))).toBe(false);

    // Back, then its occluder declared again with its material not opaque: used the frame it is.
    frame(() => host.drawables.setTransform(w, 1, placed(0, 0, 5, 20, 20, 1)));
    expect(o.read(host) && o.occluded(0, row(behind))).toBe(true);
    o.occluder(wall, [geometry], UNIT, false);
    expect(o.pending).toBe(true);
    frame(() => {});
    expect(o.pending).toBe(false);
    o.read(host);
    expect(o.occluded(0, row(behind)), "a wall that is not opaque hides nothing").toBe(false);

    // Given back: its id occludes with nothing from the next frame.
    o.occluder(wall, [geometry], UNIT, true);
    frame(() => {});
    expect(o.read(host) && o.occluded(0, row(behind))).toBe(true);
    o.release(wall);
    expect(o.idOf(wall)).toBe(0);
    frame(() => {});
    o.read(host);
    expect(o.occluded(0, row(behind))).toBe(false);
  });

  it("gives the core's room back: declared and let go a hundred times, the occluders hold what the first few did (C6)", async () => {
    renderCoreSwitches.extraction = true;
    const { host, o, frame, drawable } = await small();
    const wall = {}, unit = cube();
    let behind = 0;
    o.occluder(wall, [unit], UNIT, true);
    frame(() => {
      behind = drawable(1, placed(0, 0, 20, 1, 1, 1));
      drawable(0, placed(0, 0, 5, 20, 20, 1), wall);
    });
    expect(o.read(host) && o.occluded(0, row(behind))).toBe(true);
    // each a mesh of its own, as a decoded proxy's: 2048 triangles, about 57 KB of arrays
    const big = (): OccluderGeometrySource => {
      const n = 2048;
      return { positions: new Float32Array(9), indices: new Uint32Array(n * 3), errors: new Float32Array(n), neighbors: new Uint32Array(n * 3).fill(0xffffffff), diagonal: 0 };
    };
    const held = (): number => host.memory.memory.buffer.byteLength;
    let settled = 0;
    for (let k = 0; k < 100; k++) {
      const proxy = {};
      // it shares the wall's geometry, which stays when it goes
      o.occluder(proxy, [big(), unit], UNIT, true);
      frame(() => {});
      expect(o.idOf(proxy)).toBeGreaterThan(0);
      o.release(proxy);
      if (k % 3 !== 0) frame(() => {}); // the next one comes the frame this one goes, or later
      if (k === 10) settled = held();
    }
    expect(held() - settled, "bytes the core's memory grew after the first ten").toBe(0);
    // one given back before the core ever held it, and one declared again as it was: nothing is left waiting
    const brief = {}, again = big();
    o.occluder(brief, [again], UNIT, true);
    o.release(brief);
    frame(() => {});
    expect(o.pending).toBe(false);
    o.occluder(brief, [again], UNIT, true);
    frame(() => {});
    expect(o.pending).toBe(false);
    expect(o.read(host) && o.occluded(0, row(behind)), "the wall still hides what is behind it").toBe(true);
  });

  it("numbers a geometry let go and used again for the core anew, and hides with it", async () => {
    renderCoreSwitches.extraction = true;
    const { host, o, frame, drawable } = await small();
    const wall = {}, unit = cube();
    let behind = 0;
    o.occluder(wall, [unit], UNIT, true);
    frame(() => {
      behind = drawable(1, placed(0, 0, 20, 1, 1, 1));
      drawable(0, placed(0, 0, 5, 20, 20, 1), wall);
    });
    const hides = (): boolean => o.read(host) && o.occluded(0, row(behind));
    expect(hides()).toBe(true);
    o.occluder(wall, [], UNIT, true); // drawn with nothing that occludes
    frame(() => {});
    expect(hides()).toBe(false);
    o.occluder(wall, [unit], UNIT, true);
    frame(() => {});
    expect(hides()).toBe(true);
    // let go and wanted again before the frame that would free it
    o.occluder(wall, [], UNIT, true);
    o.occluder(wall, [unit], UNIT, true);
    frame(() => {});
    expect(hides()).toBe(true);
  });

  it("with extraction off declares nothing and the core occludes nothing; a declaration waits until it is on", async () => {
    const { host, o, frame, drawable } = await small();
    const wall = {};
    o.occluder(wall, [cube()], UNIT, true);
    let behind = 0, w = 0;
    frame(() => {
      behind = drawable(1, placed(0, 0, 20, 1, 1, 1));
      w = drawable(0, placed(0, 0, 5, 20, 20, 1), wall);
    });
    expect(o.pending, "the declaration waits").toBe(true);
    expect(o.idOf(wall), "the core holds no occluder: the row names none").toBe(0);
    expect(host.table(DRAWABLE).occluder[row(w)]).toBe(0);
    expect(o.read(host)).toBe(false);
    expect([o.views, o.rows, o.occludedCount, o.occluded(0, row(behind))]).toEqual([0, 0, 0, false]);

    // Switched on: declared at the next flush, and the row named through `flush`'s callback that frame.
    renderCoreSwitches.extraction = true;
    frame(() => {});
    expect(o.pending).toBe(false);
    expect(host.table(DRAWABLE).occluder[row(w)]).toBe(o.idOf(wall));
    expect(o.read(host) && o.occluded(0, row(behind))).toBe(true);
  });

  it("maps the quality tier's occlusion fields to the frame's settings, clamped to what the core takes", () => {
    const s: { occlusionBuffer?: number; occluderBudget?: number; occlusionViews?: number } = {};
    occlusionTier({ occlusionBuffer: "high", occluderBudget: 1e9, occlusionViews: 3.7 }, s);
    expect(s).toEqual({ occlusionBuffer: 2, occluderBudget: 200_000, occlusionViews: 3 });
    occlusionTier({ occlusionBuffer: "off", occluderBudget: -4, occlusionViews: 0 }, s);
    expect(s).toEqual({ occlusionBuffer: 0, occluderBudget: 0, occlusionViews: 0 });
  });
});
