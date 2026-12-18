/**
 * Occlusion on a worker (ADR 0795): the core's raster and box tests run on a module Worker while the main thread goes on
 * with the frame, and a view applies the answer to the request it sent the frame before, as Unreal's software occlusion
 * applies the previous frame's task. Two halves over one message channel, apart from the worker global so both run in
 * tests: `serveOcclusion` (the worker's side: loads its own core, runs each request, sends the buffers back) and
 * `OcclusionRemote` (the main thread's: one request in flight per view, the latest answer per view, pooled buffers).
 * Every buffer is transferred, never copied, and comes back with its answer. ADR 0801: occluders go by id; the worker keeps
 * each one's triangles, so a request carries only the occluders it hasn't sent before (and the ids it may forget), as
 * Unreal's render side keeps a primitive's data until the game thread says it changed. Not public API.
 */
import type { OcclusionCamera, ViewKey, VisibilityView } from "../types";
import type { OcclusionCoreLoader, WasmOcclusionCore } from "./core";
import type { WorldOccluder } from "./occluders";

/** Sends after which an occluder no request used is forgotten by the worker, and how often that is checked. */
const FORGET_AFTER = 120;
const FORGET_EVERY = 30;

/** The header's layout: view-projection (16), eye (3), near, far, sx, sy (`core.ts`'s). */
const HEADER = 23;

/**
 * What the main thread sends: one view's occluders (by id, in order) and occludees, every array transferred. The
 * occluders the worker hasn't been sent yet come with their triangles, one after another (`fresh*`: `f` of them,
 * `freshCounts` triangles each); `dropped` lists the ids it may forget.
 */
export interface OcclusionRequest {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly header: Float32Array;
  readonly ids: Uint32Array;
  readonly k: number;
  readonly freshIds: Uint32Array;
  readonly freshCounts: Uint32Array;
  readonly f: number;
  readonly triangles: Float32Array;
  readonly errors: Float32Array;
  readonly neighbors: Uint32Array;
  readonly dropped: Uint32Array;
  readonly d: number;
  readonly boxes: Float32Array;
  readonly hidden: Uint8Array;
  /** Triangles of all `k` occluders, and boxes to read (the arrays may be longer). */
  readonly n: number;
  readonly m: number;
}

/** The worker's answer: the request's arrays back, `hidden` holding 1 for each box proven hidden. */
export interface OcclusionReply {
  readonly id: number;
  /** "unsupported": the worker's core can't load (no SIMD, or it failed); the arrays still come back. */
  readonly status: "done" | "unsupported";
  readonly tested: number;
  readonly header: Float32Array;
  readonly ids: Uint32Array;
  readonly freshIds: Uint32Array;
  readonly freshCounts: Uint32Array;
  readonly dropped: Uint32Array;
  readonly triangles: Float32Array;
  readonly errors: Float32Array;
  readonly neighbors: Uint32Array;
  readonly boxes: Float32Array;
  readonly hidden: Uint8Array;
}

/** Either end of the channel (a `Worker`, the worker's `self`, a `MessagePort`). */
export interface OcclusionPort<In, Out> {
  postMessage(message: Out, transfer: Transferable[]): void;
  onmessage: ((event: { readonly data: In }) => void) | null;
  terminate?(): void;
}

/** The arrays of a request or reply, in the order they're transferred. */
function transfers(m: OcclusionRequest | OcclusionReply, into: Transferable[]): Transferable[] {
  into.length = 0;
  into.push(m.ids.buffer as ArrayBuffer, m.freshIds.buffer as ArrayBuffer, m.freshCounts.buffer as ArrayBuffer, m.dropped.buffer as ArrayBuffer);
  into.push(m.header.buffer as ArrayBuffer, m.triangles.buffer as ArrayBuffer, m.errors.buffer as ArrayBuffer, m.neighbors.buffer as ArrayBuffer, m.boxes.buffer as ArrayBuffer, m.hidden.buffer as ArrayBuffer);
  return into;
}

/** The worker's side: runs each request on its own core, in order, and transfers the arrays back. */
export function serveOcclusion(port: OcclusionPort<OcclusionRequest, OcclusionReply>, load: OcclusionCoreLoader): void {
  let core: WasmOcclusionCore | null | undefined;
  let chain: Promise<void> = Promise.resolve();
  const list: Transferable[] = [];
  const view = { viewProjection: new Float32Array(16) } as { viewProjection: Float32Array };
  const camera = { near: 0, far: 0, sx: 1, sy: 1, eye: [0, 0, 0] as [number, number, number] };
  // The occluders it was sent, by id, and the scratch a request's occluders are laid out in for the core.
  const kept = new Map<number, WorldOccluder>();
  const scratch = { triangles: new Float32Array(0), errors: new Float32Array(0), neighbors: new Uint32Array(0) };
  const take = (q: OcclusionRequest): void => {
    for (let i = 0; i < q.d; i++) kept.delete(q.dropped[i]!);
    let t = 0;
    for (let i = 0; i < q.f; i++) {
      const count = q.freshCounts[i]!;
      kept.set(q.freshIds[i]!, { count, triangles: q.triangles.slice(t * 9, (t + count) * 9), errors: q.errors.slice(t, t + count), neighbors: q.neighbors.slice(t * 3, (t + count) * 3) });
      t += count;
    }
  };
  const layOut = (q: OcclusionRequest): number => {
    if (scratch.errors.length < q.n) {
      const size = Math.max(q.n, scratch.errors.length * 2, 1024);
      scratch.triangles = new Float32Array(size * 9);
      scratch.errors = new Float32Array(size);
      scratch.neighbors = new Uint32Array(size * 3);
    }
    let n = 0;
    for (let i = 0; i < q.k; i++) {
      const o = kept.get(q.ids[i]!);
      if (!o) continue;
      scratch.triangles.set(o.triangles.subarray(0, o.count * 9), n * 9);
      scratch.errors.set(o.errors.subarray(0, o.count), n);
      for (let e = 0; e < o.count * 3; e++) {
        const nb = o.neighbors[e]!;
        scratch.neighbors[n * 3 + e] = nb === 0xffffffff ? nb : nb + n;
      }
      n += o.count;
    }
    return n;
  };
  const run = (q: OcclusionRequest): void => {
    let tested = 0;
    take(q);
    if (core) {
      core.resize(q.width, q.height);
      const h = q.header;
      view.viewProjection.set(h.subarray(0, 16));
      camera.eye[0] = h[16]!;
      camera.eye[1] = h[17]!;
      camera.eye[2] = h[18]!;
      camera.near = h[19]!;
      camera.far = h[20]!;
      camera.sx = h[21]!;
      camera.sy = h[22]!;
      q.hidden.fill(0, 0, q.m);
      const n = layOut(q);
      tested = core.occlude(view as unknown as VisibilityView, camera, scratch.triangles, scratch.errors, scratch.neighbors, q.boxes, q.hidden, n, q.m).tested;
    }
    const reply: OcclusionReply = { id: q.id, status: core ? "done" : "unsupported", tested, header: q.header, ids: q.ids, freshIds: q.freshIds, freshCounts: q.freshCounts, dropped: q.dropped, triangles: q.triangles, errors: q.errors, neighbors: q.neighbors, boxes: q.boxes, hidden: q.hidden };
    port.postMessage(reply, transfers(reply, list));
  };
  port.onmessage = (event) => {
    const q = event.data;
    chain = chain.then(async () => {
      if (core === undefined) {
        const loaded = await load(q.width, q.height);
        core = loaded.status === "ready" ? loaded.core : null;
      }
      run(q);
    });
  };
}

/** One request's arrays and what it was sent for, pooled: free, in flight, or held as a view's latest answer. */
export interface OcclusionAnswer {
  id: number;
  key: ViewKey;
  /** The gather it was sent in, and the scene's membership version then (group indices hold while it's the same). */
  frame: number;
  version: number;
  /** The eye and forward direction it was sent with. */
  readonly eye: Float64Array;
  readonly forward: Float64Array;
  /** Per box: its group index, and (answered) 1 when proven hidden. */
  groups: Int32Array;
  m: number;
  tested: number;
  header: Float32Array;
  ids: Uint32Array;
  freshIds: Uint32Array;
  freshCounts: Uint32Array;
  dropped: Uint32Array;
  triangles: Float32Array;
  errors: Float32Array;
  neighbors: Uint32Array;
  boxes: Float32Array;
  hidden: Uint8Array;
}

/** What a run gathered (`OcclusionPass`'s): its first `count` occluders, in order, and its occludees' boxes by group. */
export interface OcclusionGathered {
  readonly occluders: readonly WorldOccluder[];
  readonly count: number;
  readonly boxes: Float32Array;
  readonly groups: readonly number[];
}

/** The main thread's side: at most one request in flight per view, and each view's latest answer. */
export class OcclusionRemote {
  private nextId = 1;
  private readonly free: OcclusionAnswer[] = [];
  private readonly pending = new Map<number, OcclusionAnswer>();
  private readonly busy = new Set<ViewKey>();
  private readonly latest = new Map<ViewKey, OcclusionAnswer>();
  private readonly list: Transferable[] = [];
  /** Each occluder's id, and the ids the worker holds with the send that last used them. */
  private readonly ids = new WeakMap<WorldOccluder, number>();
  private nextOccluder = 1;
  private readonly known = new Map<number, number>();
  private sends = 0;
  private readonly dropping: number[] = [];
  /** The worker's core can't load: the caller occludes on its own thread instead. */
  unsupported = false;

  constructor(private readonly port: OcclusionPort<OcclusionReply, OcclusionRequest>) {
    port.onmessage = (event) => this.receive(event.data);
  }

  /** Whether `key` has a request in flight (a run then sends nothing). */
  inFlight(key: ViewKey): boolean {
    return this.busy.has(key);
  }

  /** Send one view's gathered occluders (`n` triangles in all) and occludees (`groups.length` boxes). */
  send(key: ViewKey, frame: number, version: number, view: VisibilityView, camera: OcclusionCamera, width: number, height: number, from: OcclusionGathered, n: number): void {
    const m = from.groups.length;
    const sends = ++this.sends;
    // The occluders the worker doesn't hold yet go with their triangles; the others by id.
    let fresh = 0, freshCount = 0;
    const k = from.count;
    for (let i = 0; i < k; i++) {
      const o = from.occluders[i]!;
      let id = this.ids.get(o);
      if (id === undefined) this.ids.set(o, (id = this.nextOccluder++));
      if (!this.known.has(id)) {
        fresh += o.count;
        freshCount++;
      }
    }
    const dropping = this.dropping;
    dropping.length = 0;
    if (sends % FORGET_EVERY === 0) this.known.forEach(this.ageOut);
    const a = this.take(fresh, m, k, freshCount, dropping.length);
    let f = 0, t = 0;
    for (let i = 0; i < k; i++) {
      const o = from.occluders[i]!;
      const id = this.ids.get(o)!;
      a.ids[i] = id;
      if (!this.known.has(id)) {
        a.freshIds[f] = id;
        a.freshCounts[f] = o.count;
        a.triangles.set(o.triangles.subarray(0, o.count * 9), t * 9);
        a.errors.set(o.errors.subarray(0, o.count), t);
        a.neighbors.set(o.neighbors.subarray(0, o.count * 3), t * 3);
        t += o.count;
        f++;
      }
      this.known.set(id, sends);
    }
    for (let i = 0; i < dropping.length; i++) {
      a.dropped[i] = dropping[i]!;
      this.known.delete(dropping[i]!);
    }
    a.id = this.nextId++;
    a.key = key;
    a.frame = frame;
    a.version = version;
    a.m = m;
    a.tested = 0;
    a.eye[0] = camera.eye[0];
    a.eye[1] = camera.eye[1];
    a.eye[2] = camera.eye[2];
    forwardOf(view.viewProjection, a.forward);
    const h = a.header;
    h.set(view.viewProjection, 0);
    h[16] = camera.eye[0];
    h[17] = camera.eye[1];
    h[18] = camera.eye[2];
    h[19] = camera.near;
    h[20] = camera.far;
    h[21] = camera.sx;
    h[22] = camera.sy;
    a.boxes.set(from.boxes.subarray(0, m * 6));
    for (let k = 0; k < m; k++) a.groups[k] = from.groups[k]!;
    this.pending.set(a.id, a);
    this.busy.add(key);
    const q: OcclusionRequest = { id: a.id, width, height, header: a.header, ids: a.ids, k, freshIds: a.freshIds, freshCounts: a.freshCounts, f, triangles: a.triangles, errors: a.errors, neighbors: a.neighbors, dropped: a.dropped, d: dropping.length, boxes: a.boxes, hidden: a.hidden, n, m };
    this.port.postMessage(q, transfers(q, this.list));
  }

  /** `key`'s latest answer, or undefined before its first. Valid until the next answer for `key` arrives. */
  answer(key: ViewKey): OcclusionAnswer | undefined {
    return this.latest.get(key);
  }

  /** Drop `key`'s answer (a view forgotten); a request still in flight is dropped when it comes back. */
  forget(key: ViewKey): void {
    const a = this.latest.get(key);
    if (!a) return;
    this.latest.delete(key);
    this.free.push(a);
  }

  /** An id no send used for `FORGET_AFTER` sends: the worker may forget it (`known.forEach`'s callback, made once). */
  private readonly ageOut = (last: number, id: number): void => {
    if (this.sends - last > FORGET_AFTER) this.dropping.push(id);
  };

  dispose(): void {
    this.port.onmessage = null;
    this.port.terminate?.();
    this.pending.clear();
    this.busy.clear();
    this.latest.clear();
  }

  private receive(r: OcclusionReply): void {
    const a = this.pending.get(r.id);
    if (!a) return;
    this.pending.delete(r.id);
    this.busy.delete(a.key);
    a.header = r.header;
    a.ids = r.ids;
    a.freshIds = r.freshIds;
    a.freshCounts = r.freshCounts;
    a.dropped = r.dropped;
    a.triangles = r.triangles;
    a.errors = r.errors;
    a.neighbors = r.neighbors;
    a.boxes = r.boxes;
    a.hidden = r.hidden;
    a.tested = r.tested;
    if (r.status === "unsupported") {
      this.unsupported = true;
      this.free.push(a);
      return;
    }
    const old = this.latest.get(a.key);
    if (old) this.free.push(old);
    this.latest.set(a.key, a);
  }

  /** A pooled answer with room for `n` fresh triangles, `m` boxes, `k` occluders, `f` fresh ones and `d` dropped ids. */
  private take(n: number, m: number, k: number, f: number, d: number): OcclusionAnswer {
    const a = this.free.pop() ?? {
      id: 0,
      key: "",
      frame: 0,
      version: 0,
      eye: new Float64Array(3),
      forward: new Float64Array(3),
      groups: new Int32Array(0),
      m: 0,
      tested: 0,
      header: new Float32Array(HEADER),
      ids: new Uint32Array(0),
      freshIds: new Uint32Array(0),
      freshCounts: new Uint32Array(0),
      dropped: new Uint32Array(0),
      triangles: new Float32Array(0),
      errors: new Float32Array(0),
      neighbors: new Uint32Array(0),
      boxes: new Float32Array(0),
      hidden: new Uint8Array(0),
    };
    if (a.errors.length < n) {
      const size = Math.max(n, a.errors.length * 2, 1024);
      a.triangles = new Float32Array(size * 9);
      a.errors = new Float32Array(size);
      a.neighbors = new Uint32Array(size * 3);
    }
    if (a.ids.length < k) a.ids = new Uint32Array(Math.max(k, a.ids.length * 2, 64));
    if (a.freshIds.length < f) {
      const size = Math.max(f, a.freshIds.length * 2, 64);
      a.freshIds = new Uint32Array(size);
      a.freshCounts = new Uint32Array(size);
    }
    if (a.dropped.length < d) a.dropped = new Uint32Array(Math.max(d, a.dropped.length * 2, 64));
    if (a.hidden.length < m) {
      const size = Math.max(m, a.hidden.length * 2, 256);
      a.boxes = new Float32Array(size * 6);
      a.hidden = new Uint8Array(size);
      a.groups = new Int32Array(size);
    }
    return a;
  }
}

/** A perspective view-projection's forward direction (its w row, normalised) into `out`. */
function forwardOf(vp: Float32Array, out: Float64Array): Float64Array {
  const x = vp[3]!, y = vp[7]!, z = vp[11]!;
  const l = Math.hypot(x, y, z) || 1;
  out[0] = x / l;
  out[1] = y / l;
  out[2] = z / l;
  return out;
}

/** The page's worker, or null where there is none (Node, a dedicated server): occlusion then runs on its own thread. */
export function occlusionWorker(): OcclusionPort<OcclusionReply, OcclusionRequest> | null {
  if (typeof Worker === "undefined" || typeof window === "undefined") return null;
  return new Worker(new URL("./occlusion.worker.ts", import.meta.url), { type: "module" }) as unknown as OcclusionPort<OcclusionReply, OcclusionRequest>;
}
