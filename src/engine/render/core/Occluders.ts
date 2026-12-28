/**
 * The occluders' writer (ADR 0827; task B25): the page's side of the core's occlusion stage (`render_core::occlusion`,
 * task B5), which finds each view's occluded drawables as the TypeScript pass does (`visibility/occlusion/pass.ts`).
 *
 * **Declarations.** What a renderer occludes with (`occluders.ts`: its meshes' occluder geometries, the model-space
 * box of every mesh it draws, whether its material is opaque) is declared to the core once, and again only when it
 * changes, by ids this writer hands out: {@link Occluders.occluder} gives an owner (a renderer) its occluder's id,
 * which the caller writes in the owner's drawable row (`Drawable.occluder`, one row a renderer: the core rasterises a
 * row's occluder once for each row that names it), and {@link Occluders.release} gives it back. A geometry is declared
 * once a core, by identity (`occluderGeometry` keeps one object a mesh), whatever renderers use it, and given back once
 * no occluder the core holds names it: declared again with no triangles, which frees its room there, its id handed to
 * the next. So Worlds that stream proxies in and out hold what is loaded, not what ever was. The declarations
 * wait in a queue until {@link Occluders.flush}, after `beginFrame` and before `plan`, copies each record and its
 * arrays into the frame arena (`arena_ptr`; {@link Occluders.prepare} asks the frame for the room) and calls
 * `occlusion_geometry` / `occlusion_occluder`, which copy them into the stage's store. An occluder declared in a
 * frame is used by that frame's `plan`. Declarations are made only once the stage was asked for through this writer
 * ({@link Occluders.request}) and while `Graphics.renderCore.extraction` is on (the core occludes for no one else): a
 * World that never asks (one with no LOD group lists nothing in the core) declares nothing, and the queue keeps the
 * declarations until it asks. **The core frame's writer** (task O1; `new Occluders(true)`, one a World on the core
 * frame, shared by its renderers' rows and its HLOD proxies' rows, `frame/worldRows.ts`) declares whatever
 * `extraction` says: the core frame occludes for itself (its host ignores the hybrid switches, ADR 0834 decision 6).
 *
 * **Whom a flush tells.** An owner may name, as it is given its id, who hears that the core holds its occluder
 * ({@link Occluders.occluder}'s `declared`); one that names none is told through the callback the flush is given. So
 * two writers of rows sharing one `Occluders` each write their own rows, whichever of them flushes.
 *
 * **The stage.** The core occludes only in a frame a feed asks for the `OCCLUSION` stage ({@link Occluders.request},
 * in its `prepare`; only while `extraction` is on, `CoreHost.requestStages`), with the tier's buffer, budget and views
 * in the frame's settings ({@link occlusionTier}) and, for each view that asks, its occlusion inputs in its view rows
 * (the view rows' writer: `OCCLUDE` in the view table; eye, near, far and the projection's scales in table 20). After the frame's `plan`, {@link Occluders.read} looks up the occluded bit sets
 * (`occlusion_block`) and {@link Occluders.occluded} reads them in place. What `read` found holds until the next
 * `frame_begin` and until the memory grows.
 *
 * **In a worker** (task W12b; the port `workerCalls(host)`) a declaration goes with the frame's uploads, each a block of
 * its own (the record, then its arrays, its addresses counted from the block's start), and the worker's core has it
 * before that frame's `plan`, as on the page. Whatever waits goes at once: no arena bounds it. After a device replaced,
 * which may be a worker replaced, {@link Occluders.request} has everything declared again, once, under the ids it has.
 *
 * Allocates nothing per frame: a frame with nothing to declare makes no call. A declaration allocates (a view of the
 * memory, the core's copy), as an asset load does. Internal to the render core: never part of the public API. Imports
 * nothing of the renderer.
 */
import { FRAME_FLAGS, OCCLUDER, OCCLUDER_GEOMETRY, OCCLUSION_BUFFER_HIGH, OCCLUSION_BUFFER_LOW, OCCLUSION_BUFFER_OFF, STATUS_OK, WIRE_HEADER } from "./abi";
import type { CoreHost, FrameCapacities } from "./CoreHost";
import { renderCoreSwitches } from "./flags";
import { workerCalls, type WorkerCalls } from "./workerCalls";

/** One mesh's occluder geometry in model space, as `occluders.ts` gives it (`OccluderGeometry`). */
export interface OccluderGeometrySource {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Per triangle, its error as a share of `diagonal`, before doubling. */
  readonly errors: Float32Array;
  /** Per triangle, the triangle across edges a→b, b→c, c→a, or `0xFFFFFFFF`. */
  readonly neighbors: Uint32Array;
  readonly diagonal: number;
}

/** The quality tier's occlusion fields (`QualityTier`). */
export interface OcclusionTierInput {
  readonly occlusionBuffer: "off" | "low" | "high";
  readonly occluderBudget: number;
  readonly occlusionViews: number;
}

/** Where the frame's occlusion tier goes: `FrameSettings.occlusion_buffer`, `occluder_budget`, `occlusion_views`. */
export interface OcclusionTierFields {
  occlusionBuffer?: number;
  occluderBudget?: number;
  occlusionViews?: number;
}

/** The most triangles a view's budget holds (`render_core::occlusion::MAX_BUDGET`). */
const MAX_BUDGET = 200_000;
/** The words `occlusion_block` writes. */
const BLOCK_WORDS = 6;
const NO_WORDS = new Uint32Array(0);
const NO_GEOMETRIES: readonly OccluderGeometrySource[] = [];
/** What a geometry given back is declared as: no triangles, no room. */
const NO_TRIANGLES: OccluderGeometrySource = { positions: new Float32Array(0), indices: new Uint32Array(0), errors: new Float32Array(0), neighbors: new Uint32Array(0), diagonal: 0 };

/** The tier's occlusion fields into the frame's settings, as the layout has them. */
export function occlusionTier(tier: OcclusionTierInput, out: OcclusionTierFields): void {
  out.occlusionBuffer = tier.occlusionBuffer === "high" ? OCCLUSION_BUFFER_HIGH : tier.occlusionBuffer === "low" ? OCCLUSION_BUFFER_LOW : OCCLUSION_BUFFER_OFF;
  out.occluderBudget = Math.max(0, Math.min(MAX_BUDGET, Math.floor(tier.occluderBudget)));
  out.occlusionViews = Math.max(0, Math.min(255, Math.floor(tier.occlusionViews)));
}

/** An occluder's declaration as it was last queued. */
interface Declared {
  /** The geometries, by identity: numbered for the core as the occluder is declared (a new core numbers them anew). */
  geometries: readonly OccluderGeometrySource[];
  /** The geometries the core's occluder names: `geometries` once declared, the list before while a change waits. */
  held: readonly OccluderGeometrySource[];
  readonly local: Float32Array;
  opaque: boolean;
  /** It was queued at least once (a new declaration is never "the same as before"). */
  made: boolean;
  /** The core holds it (it was declared to this core): until then its id names nothing there ({@link Occluders.idOf}). */
  live: boolean;
  /** Who it is: the owner {@link Occluders.occluder} was given; null once given back. */
  owner: object | null;
  /** Who hears that the core holds it (the owner's own, else the flush's); null: the flush's. */
  told: OccluderDeclared | null;
}

/** Called by {@link Occluders.flush} for an owner whose occluder the core holds from this frame on, with its id. */
export type OccluderDeclared = (owner: object, id: number) => void;

/** A geometry numbered for this core: its id, and how many times the occluders the core holds name it. */
interface Numbered {
  readonly id: number;
  uses: number;
}

/** See the file's header. */
export class Occluders {
  /** The geometries numbered for this core, the ids given back, and the next new id. */
  private numbered = new WeakMap<OccluderGeometrySource, Numbered>();
  private readonly freeGeometries: number[] = [];
  private nextGeometry = 1;
  /** Numbered geometries that no occluder the core holds may name: new ones, and those let go. Looked at by each flush. */
  private readonly unnamed: OccluderGeometrySource[] = [];
  /** Occluder ids by owner, each id's declaration, the ids given back, and the next new id. */
  private ids = new WeakMap<object, number>();
  private readonly declared: (Declared | undefined)[] = [];
  private readonly free: number[] = [];
  private nextOccluder = 1;
  /** Declarations waiting for {@link flush}: geometries (with their ids), then occluder ids. */
  private readonly pendingGeometries: OccluderGeometrySource[] = [];
  private readonly pendingIds: number[] = [];
  private readonly pendingOccluders: number[] = [];
  private readonly queued: boolean[] = [];
  // What the last `read` found.
  private viewsRead = 0;
  private rowsRead = 0;
  private wordsRead = 0;
  private bitsAt = 0;
  private testedRead = 0;
  private occludedRead = 0;
  private words: Uint32Array = NO_WORDS;
  /** The stage was asked for through {@link request}: declarations are made from then on (while `extraction` is on). */
  private wanted = false;
  /** The calls of a core in a worker, and the host's attach count they were last made for; null: the module's own. */
  private worker: WorkerCalls | null = null;
  private attaches = -1;

  /**
   * @param coreFrame The core frame's writer (see the file's header): it declares whatever `extraction` says. Default
   *   false: the hybrid frame's, which declares only while `extraction` is on.
   */
  constructor(private readonly coreFrame = false) {}

  /** Whether declarations may be made now: the core frame's writer always; the hybrid frame's while `extraction` is on. */
  private get declaring(): boolean {
    return this.coreFrame || renderCoreSwitches.extraction;
  }

  /**
   * The occluder `owner` occludes with: its meshes' `geometries` (in order; an empty list occludes with nothing), the
   * model-space box of every mesh it draws (`local`: min x, y, z, max x, y, z) and whether its material is `opaque`.
   * Returns its id (1 and up), the same for the owner until {@link release}; queued for declaration when it is new or
   * says otherwise than it last did. `declared`, when given, is who hears (in place of the flush's callback) that the
   * core holds it.
   */
  occluder(owner: object, geometries: readonly OccluderGeometrySource[], local: ArrayLike<number>, opaque: boolean, declared?: OccluderDeclared): number {
    let id = this.ids.get(owner);
    if (id === undefined) {
      id = this.free.pop() ?? this.nextOccluder++;
      this.ids.set(owner, id);
    }
    let d = this.declared[id];
    if (!d) d = this.declared[id] = { geometries: NO_GEOMETRIES, held: NO_GEOMETRIES, local: new Float32Array(6), opaque: false, made: false, live: false, owner, told: null };
    d.owner = owner;
    d.told = declared ?? null;
    let same = d.made && d.opaque === opaque && d.geometries.length === geometries.length;
    for (let k = 0; same && k < 6; k++) same = d.local[k] === Math.fround(local[k]!);
    for (let k = 0; same && k < geometries.length; k++) same = d.geometries[k] === geometries[k];
    if (same) return id;
    d.geometries = geometries.slice();
    for (let k = 0; k < 6; k++) d.local[k] = local[k]!;
    d.opaque = opaque;
    d.made = true;
    this.queue(id);
    return id;
  }

  /**
   * The id `owner`'s drawable row names: its occluder's, once the core holds it (a {@link flush} declared it to this
   * core; {@link flush} says so as it happens), else 0.
   */
  idOf(owner: object): number {
    const id = this.ids.get(owner);
    return id !== undefined && this.declared[id]!.live ? id : 0;
  }

  /**
   * Gives back `owner`'s occluder id: it is declared again as occluding with nothing (a row still naming it hides
   * nothing), and handed to the next new owner.
   */
  release(owner: object): void {
    const id = this.ids.get(owner);
    if (id === undefined) return;
    this.ids.delete(owner);
    const d = this.declared[id]!;
    d.geometries = NO_GEOMETRIES;
    d.opaque = false;
    d.owner = null;
    d.told = null;
    this.queue(id);
    this.free.push(id);
  }

  /**
   * A new core (a host made again): every declaration was the old core's. The owners keep their ids, and every
   * occluder is declared again, its geometries numbered anew, at the next {@link flush}.
   */
  reset(): void {
    this.numbered = new WeakMap();
    this.freeGeometries.length = this.unnamed.length = 0;
    this.nextGeometry = 1;
    this.pendingGeometries.length = this.pendingIds.length = this.pendingOccluders.length = 0;
    this.queued.length = 0;
    this.viewsRead = 0;
    for (let id = 1; id < this.declared.length; id++) {
      const d = this.declared[id];
      if (!d?.made) continue;
      d.held = NO_GEOMETRIES;
      d.live = false;
      this.queue(id);
    }
  }

  /**
   * The core in the worker may be another, or the same with everything it was told: each occluder and each geometry
   * numbered is declared again under its id (not numbered anew as by {@link reset}: ids past the new ones would keep
   * their triangles in a core that lived on). Rows go on naming the ids: the declarations come before the frame's plan.
   */
  private again(): void {
    for (let id = 1; id < this.declared.length; id++) {
      const d = this.declared[id];
      if (!d?.made) continue;
      for (const g of d.held) {
        if (this.pendingGeometries.includes(g)) continue;
        this.pendingGeometries.push(g);
        this.pendingIds.push(this.numbered.get(g)!.id);
      }
      this.queue(id);
    }
  }

  /** Whether declarations (a geometry given back among them) wait for {@link flush}. */
  get pending(): boolean {
    return this.pendingIds.length + this.pendingOccluders.length + this.unnamed.length > 0;
  }

  /** Arena bytes the largest declaration waiting needs: what {@link prepare} asks the frame for. */
  get bytes(): number {
    this.number();
    // an occluder declared again may let a geometry go, which is a record of its own
    let most = this.pending ? OCCLUDER_GEOMETRY.stride : 0;
    for (let k = 0; k < this.pendingGeometries.length; k++) most = Math.max(most, geometryBytes(this.pendingGeometries[k]!));
    for (let k = 0; k < this.pendingOccluders.length; k++) most = Math.max(most, OCCLUDER.stride + 4 * this.declared[this.pendingOccluders[k]!]!.geometries.length);
    return most;
  }

  /**
   * A feed's `prepare`: the frame arena holds the largest declaration waiting (only while `extraction` is on, or always
   * for the core frame's writer).
   */
  prepare(capacities: FrameCapacities): void {
    if (!this.wanted || !this.declaring || !this.pending || this.worker) return;
    capacities.arenaBytes = Math.max(capacities.arenaBytes, this.bytes);
  }

  /**
   * Declares what waits and fits in the frame arena, between `beginFrame` and `plan` (a feed's `write`), only while
   * `extraction` is on (always for the core frame's writer): the geometries first, then the occluders. A declaration
   * that does not fit, or that the core refused, waits for the next frame, and so does an occluder whose geometries
   * wait (it would count them as no triangles). Each owner whose occluder the core holds from now on (its first
   * declaration to this core) is told, through its own callback ({@link occluder}'s `declared`), else `declared`: its
   * rows name the id from then on. True when nothing waits any more.
   */
  flush(host: CoreHost, declared?: OccluderDeclared): boolean {
    if (!this.wanted || !this.declaring || !this.pending) return !this.pending;
    this.number();
    const room = this.worker ? Infinity : host.sent.arenaBytes;
    let kept = 0;
    for (let k = 0; k < this.pendingGeometries.length; k++) {
      const g = this.pendingGeometries[k]!, id = this.pendingIds[k]!;
      // A geometry the core refused (its arrays disagree; no memory) is not asked again: it counts no triangles.
      if (geometryBytes(g) > room || !this.declareGeometry(host, id, g)) {
        this.pendingGeometries[kept] = g;
        this.pendingIds[kept++] = id;
      }
    }
    this.pendingGeometries.length = this.pendingIds.length = kept;
    kept = 0;
    for (let k = 0; k < this.pendingOccluders.length; k++) {
      const id = this.pendingOccluders[k]!, d = this.declared[id]!;
      if (this.waitsOn(d) || OCCLUDER.stride + 4 * d.geometries.length > room || !this.declareOccluder(host, id, d)) this.pendingOccluders[kept++] = id;
      else {
        this.queued[id] = false;
        this.hold(d);
        if (!d.live) {
          d.live = true;
          const told = d.told ?? declared;
          if (d.owner && told) told(d.owner, id);
        }
      }
    }
    this.pendingOccluders.length = kept;
    if (this.unnamed.length > 0 && room >= OCCLUDER_GEOMETRY.stride) this.freeUnnamed(host);
    return !this.pending;
  }

  /**
   * Asks the host for the `OCCLUSION` stage this frame (a feed's `prepare`; only while `extraction` is on). Declarations
   * are made from then on, where the host's module takes them or its core is in a worker (the file's header).
   */
  request(host: CoreHost): void {
    this.worker = workerCalls(host);
    if (this.worker && this.attaches !== host.deviceAttaches) {
      if (this.attaches >= 0) this.again();
      this.attaches = host.deviceAttaches;
    }
    this.wanted = this.worker !== null || (!host.packets && "occlusion_geometry" in host.memory.call);
    host.requestStages(FRAME_FLAGS.OCCLUSION);
  }

  /**
   * Looks up the occluded bit sets of the last `plan` (`occlusion_block`). False when the core occluded in no view this
   * frame (the stage not asked for, `extraction` off, no view that asks, the frame refused) or the module does not
   * answer: {@link occluded} then reads false for every drawable.
   */
  read(host: CoreHost): boolean {
    const memory = host.memory;
    const out = memory.call.args_ptr() >>> 0;
    memory.sync();
    this.viewsRead = 0;
    if (memory.call.occlusion_block(out) !== STATUS_OK) return false;
    const w = memory.u32, at = out >>> 2;
    const views = w[at]!, bits = w[at + 3]!;
    this.rowsRead = w[at + 1]!;
    this.wordsRead = w[at + 2]!;
    this.testedRead = w[at + 4]!;
    this.occludedRead = w[at + 5]!;
    if (views === 0 || bits === 0) return false;
    this.bitsAt = bits >>> 2;
    this.words = w;
    this.viewsRead = views;
    return true;
  }

  /** Views the last {@link read} found bit sets for (view rows `0..views`); 0 when it found none. */
  get views(): number {
    return this.viewsRead;
  }

  /** Drawable rows the bit sets cover: a row past them is not occluded. */
  get rows(): number {
    return this.viewsRead ? this.rowsRead : 0;
  }

  /** Drawables tested and found occluded, summed over the views, as the last {@link read} found them. */
  get tested(): number {
    return this.viewsRead ? this.testedRead : 0;
  }
  get occludedCount(): number {
    return this.viewsRead ? this.occludedRead : 0;
  }

  /** Whether drawable row `row` is occluded in view row `view`, as the last {@link read} found. */
  occluded(view: number, row: number): boolean {
    if (view < 0 || view >= this.viewsRead || row < 0 || row >= this.rowsRead) return false;
    return ((this.words[this.bitsAt + view * this.wordsRead + (row >>> 5)]! >>> (row & 31)) & 1) !== 0;
  }

  /** Geometry `g`'s id, numbered and queued on its first use with this core. */
  private geometryId(g: OccluderGeometrySource): number {
    let n = this.numbered.get(g);
    if (n === undefined) {
      n = { id: this.freeGeometries.pop() ?? this.nextGeometry++, uses: 0 };
      this.numbered.set(g, n);
      this.pendingGeometries.push(g);
      this.pendingIds.push(n.id);
      this.unnamed.push(g);
    }
    return n.id;
  }

  /** The core's occluder names `d`'s geometries from now on, and no longer the ones it named before. */
  private hold(d: Declared): void {
    for (let k = 0; k < d.geometries.length; k++) this.numbered.get(d.geometries[k]!)!.uses++;
    for (let k = 0; k < d.held.length; k++) {
      const g = d.held[k]!;
      if (--this.numbered.get(g)!.uses === 0 && !this.unnamed.includes(g)) this.unnamed.push(g);
    }
    d.held = d.geometries;
  }

  /**
   * Gives back each geometry no occluder names, neither one the core holds nor one waiting. Its id is used again only
   * from here on, when nothing in the core names it any more.
   */
  private freeUnnamed(host: CoreHost): void {
    let kept = 0;
    for (let k = 0; k < this.unnamed.length; k++) {
      const g = this.unnamed[k]!, n = this.numbered.get(g)!;
      if (n.uses > 0) continue;
      const waiting = this.pendingGeometries.indexOf(g);
      if (this.awaited(g) || (waiting < 0 && !this.declareGeometry(host, n.id, NO_TRIANGLES))) {
        this.unnamed[kept++] = g;
        continue;
      }
      if (waiting >= 0) {
        // never declared: nothing to free
        this.pendingGeometries.splice(waiting, 1);
        this.pendingIds.splice(waiting, 1);
      }
      this.numbered.delete(g);
      this.freeGeometries.push(n.id);
    }
    this.unnamed.length = kept;
  }

  /** Whether an occluder still waiting names geometry `g`. */
  private awaited(g: OccluderGeometrySource): boolean {
    for (let k = 0; k < this.pendingOccluders.length; k++) if (this.declared[this.pendingOccluders[k]!]!.geometries.includes(g)) return true;
    return false;
  }

  /** Numbers, for this core, every geometry a waiting occluder names (one not numbered yet waits to be declared). */
  private number(): void {
    for (let k = 0; k < this.pendingOccluders.length; k++) {
      const geometries = this.declared[this.pendingOccluders[k]!]!.geometries;
      for (let j = 0; j < geometries.length; j++) this.geometryId(geometries[j]!);
    }
  }

  /** Whether occluder `d` names a geometry still waiting. */
  private waitsOn(d: Declared): boolean {
    if (this.pendingGeometries.length === 0) return false;
    for (let k = 0; k < d.geometries.length; k++) if (this.pendingGeometries.includes(d.geometries[k]!)) return true;
    return false;
  }

  /** Occluder `id`'s record and its geometries' ids into the frame arena, and `occlusion_occluder` (or to the worker); false when there is no arena. */
  private declareOccluder(host: CoreHost, id: number, d: Declared): boolean {
    if (this.worker) {
      if (d.owner === null) this.worker.freeOccluder("occluder", id);
      else {
        const block = new ArrayBuffer(OCCLUDER.stride + 4 * d.geometries.length);
        this.layOccluder(new DataView(block), 0, d);
        this.worker.declareOccluder("occluder", id, new Uint8Array(block));
      }
      return true;
    }
    const memory = host.memory;
    const at = memory.call.arena_ptr() >>> 0;
    if (at === 0) return false;
    memory.sync();
    this.layOccluder(memory.data, at, d);
    memory.call.occlusion_occluder(id, at);
    return true;
  }

  /** Occluder `d`'s record at `at` of `data`, then its geometries' ids: the record's address is one of `data`'s. */
  private layOccluder(data: DataView, at: number, d: Declared): void {
    const f = OCCLUDER.fields, ids = at + OCCLUDER.stride;
    new Uint8Array(data.buffer, at, OCCLUDER.stride).fill(0);
    for (let k = 0; k < d.geometries.length; k++) data.setUint32(ids + k * 4, this.geometryId(d.geometries[k]!), true);
    data.setUint16(at + WIRE_HEADER.opcode, OCCLUDER.opcode, true);
    data.setUint16(at + WIRE_HEADER.version, OCCLUDER.version, true);
    data.setUint32(at + f.geometries.offset, ids, true);
    data.setUint32(at + f.geometryCount.offset, d.geometries.length, true);
    for (let k = 0; k < 6; k++) data.setFloat32(at + f.local.offset + k * 4, d.local[k]!, true);
    data.setUint32(at + f.opaque.offset, d.opaque ? 1 : 0, true);
  }

  /** `g`'s record and arrays into the frame arena, and `occlusion_geometry` (or to the worker); false when there is no arena (a refusal is not asked again). */
  private declareGeometry(host: CoreHost, id: number, g: OccluderGeometrySource): boolean {
    if (this.worker) {
      if (g === NO_TRIANGLES) this.worker.freeOccluder("geometry", id);
      else {
        const block = new ArrayBuffer(geometryBytes(g));
        layGeometry(new DataView(block), 0, g);
        this.worker.declareOccluder("geometry", id, new Uint8Array(block));
      }
      return true;
    }
    const memory = host.memory;
    const at = memory.call.arena_ptr() >>> 0;
    if (at === 0) return false;
    memory.sync();
    layGeometry(memory.data, at, g);
    memory.call.occlusion_geometry(id, at);
    return true;
  }

  /** Occluder `id` into the queue, once. */
  private queue(id: number): void {
    if (this.queued[id]) return;
    this.queued[id] = true;
    this.pendingOccluders.push(id);
  }
}

/** The arena bytes a geometry's declaration takes: its record, then its four arrays. */
function geometryBytes(g: OccluderGeometrySource): number {
  return OCCLUDER_GEOMETRY.stride + 4 * (g.positions.length + g.indices.length + g.errors.length + g.neighbors.length);
}

/** `g`'s record at `at` of `data`, then its arrays: the record's addresses are `data`'s. */
function layGeometry(data: DataView, at: number, g: OccluderGeometrySource): void {
  const f = OCCLUDER_GEOMETRY.fields, buffer = data.buffer;
  let next = at + OCCLUDER_GEOMETRY.stride;
  const place = (values: Float32Array | Uint32Array): number => {
    const from = next;
    if (values instanceof Float32Array) new Float32Array(buffer, from, values.length).set(values);
    else new Uint32Array(buffer, from, values.length).set(values);
    next += values.length * 4;
    return from;
  };
  new Uint8Array(buffer, at, OCCLUDER_GEOMETRY.stride).fill(0);
  data.setUint16(at + WIRE_HEADER.opcode, OCCLUDER_GEOMETRY.opcode, true);
  data.setUint16(at + WIRE_HEADER.version, OCCLUDER_GEOMETRY.version, true);
  data.setUint32(at + f.positions.offset, place(g.positions), true);
  data.setUint32(at + f.vertexCount.offset, g.positions.length / 3, true);
  data.setUint32(at + f.indices.offset, place(g.indices), true);
  data.setUint32(at + f.triangleCount.offset, g.errors.length, true);
  data.setUint32(at + f.errors.offset, place(g.errors), true);
  data.setUint32(at + f.neighbors.offset, place(g.neighbors), true);
  data.setFloat64(at + f.diagonal.offset, g.diagonal, true);
}
