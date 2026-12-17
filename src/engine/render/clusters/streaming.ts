/**
 * Cluster page residency (ADR 0781 §6, wave 4's T18): which pages of which meshes are in the geometry pool, fetched by
 * need and evicted by budget. Renderer-neutral and GPU-free: it decides, and a `ClusterResidencyTarget` (the cluster
 * scene, `culling.ts`) places and removes the bytes. No Babylon. Internal: not public API.
 *
 * **Top-down.** A page is resident only if every page it depends on is (`ClusterPages.dependencies`: the pages holding
 * the coarser groups made from its groups), so the DAG is always cut above what is loaded. A mesh's root pages (no
 * dependencies, its coarsest level) are pinned while it is registered. A page being fetched holds its dependencies too,
 * so nothing it needs is evicted while it travels; a page is evicted only when nothing resident or travelling depends on
 * it. So a cluster whose finer group is missing always has itself to draw: the cut never has a hole.
 *
 * **Marks.** The cluster pass marks, per global group, `DRAWN` (a cluster of it was drawn) and `WANTED` (a drawn
 * cluster's finer group isn't resident and its own error is perceptible); `marks()` takes them as read back a few
 * frames late (`layout.ts`'s `MARKS`, interleaved words). A wanted group's page is requested: if a dependency of it is
 * missing that is requested first (top-down), and the page itself waits for a later mark. At most `maxInFlight` fetches
 * travel at once; a wanted page past that is asked for again by the next marks. A drawn group's page records the frame.
 *
 * **Budget.** Pages arrive in `update()` (once a frame, before the scene uploads), each placed only within the budget:
 * room is made by evicting pages no later than the latest marks saw drawn (and none placed in the last `GRACE` frames,
 * whose first marks haven't come back yet), least recently drawn first and, among equals, the finest level first
 * (bottom-up). A page that can't have room is dropped, and its coarser cluster keeps drawing. A lowered budget is met the
 * same way. Root pages count toward it but are never evicted.
 *
 * **Eager meshes.** A mesh whose pages are all in memory (`pageBytes`) places its roots at `addMesh` (refused, false,
 * when the pool can't hold them) and then as many more as the budget has room for, coarsest first; streaming takes over
 * from there. A mesh read by range places nothing at once: its roots are fetched like any page, and it draws once they
 * land.
 *
 * **Fetches.** A mesh read by range has its `pageSource` (or the one `addMesh` is given); a mesh in memory has its
 * `pageBytes`. Each fetch takes one of `maxInFlight` slots (mesh, page, generation), passed to the source as its tag; one
 * `landed` callback, made with the streaming, records every arrival by slot. So per frame `update` and `marks` allocate
 * nothing, and a fetch allocates no promise or closure here: a page from memory lands at once, and what a range read
 * allocates is its byte source's own I/O (`models/clusters/pageSource.ts`).
 */
import type { ClusterMesh, ClusterPageLanded, ClusterPageSource } from "../../models/clusters/types";
import { MARKS } from "./layout";

/** Where pages go: the pool and the tables. */
export interface ClusterResidencyTarget {
  /** Puts `bytes` as `mesh`'s page `page` (pool and tables). False when the pool has no room for it. */
  place(mesh: number, page: number, bytes: Uint8Array): boolean;
  /** Takes `mesh`'s page `page` out. */
  evict(mesh: number, page: number): void;
}

export interface ClusterStreamingOptions {
  /** Global groups (the tables' capacity): the marks' extent. */
  readonly groups: number;
  /** Resident bytes to stay under (the tier's `clusterMemory`). */
  readonly budgetBytes: number;
  /** Fetches travelling at once (default 16). */
  readonly maxInFlight?: number;
}

/** What streaming has done, updated in place. */
export interface ClusterStreamingStats {
  /** Bytes of resident pages (roots included). */
  residentBytes: number;
  residentPages: number;
  /** Fetches travelling. */
  inFlight: number;
  /** Pages placed by streaming since the start (eager ones not counted). */
  loaded: number;
  evicted: number;
  /** Pages dropped: no room within the budget or the pool, or a failed fetch. */
  dropped: number;
}

/** Frames a placed page is kept before marks may evict it: more than the marks' readback takes. */
export const GRACE = 4;

const ABSENT = 0;
const LOADING = 1;
const RESIDENT = 2;

interface MeshState {
  readonly mesh: ClusterMesh;
  readonly source: ClusterPageSource | null;
  readonly groupBase: number;
  /** One more than the handle's previous mesh's, so a fetch of that one that lands now is ignored. */
  readonly generation: number;
  readonly state: Uint8Array;
  /** The frame each page was last drawn (or placed); -1 never. */
  readonly lastDrawn: Int32Array;
  /** Resident or travelling pages that depend on each page. */
  readonly holders: Uint32Array;
}

export class ClusterStreaming {
  readonly stats: ClusterStreamingStats = { residentBytes: 0, residentPages: 0, inFlight: 0, loaded: 0, evicted: 0, dropped: 0 };
  /** Resident bytes to stay under. */
  budgetBytes: number;
  private readonly maxInFlight: number;
  private readonly meshes: (MeshState | null)[] = [];
  /** The last generation of each handle whose mesh was removed. */
  private readonly retired = new Map<number, number>();
  /** The mesh of each global group, -1 for none. */
  private readonly meshOfGroup: Int32Array;
  private frame = 0;
  /** The frame the latest marks were taken in (-1: none yet). */
  private markFrame = -1;
  // Fetch slots (`maxInFlight` of them): each travelling fetch's mesh, page and generation, its bytes once landed.
  private readonly slotMesh: Int32Array;
  private readonly slotPage: Int32Array;
  private readonly slotGeneration: Int32Array;
  private readonly slotBytes: (Uint8Array | null)[];
  /** Free slots, a stack of `freeSlotCount`. */
  private readonly freeSlots: Int32Array;
  private freeSlotCount: number;
  /** Slots that landed since the last `update`, `arrived` of them. */
  private readonly arrivedSlots: Int32Array;
  private arrived = 0;
  /** Every fetch's callback, made once: the source's tag is the slot. */
  private readonly landed: ClusterPageLanded = (slot, bytes) => {
    this.slotBytes[slot] = bytes;
    this.arrivedSlots[this.arrived++] = slot;
  };
  // `pickVictim`'s answer.
  private victimMesh = -1;
  private victimPage = -1;

  constructor(
    private readonly target: ClusterResidencyTarget,
    options: ClusterStreamingOptions,
  ) {
    this.budgetBytes = options.budgetBytes;
    this.maxInFlight = Math.max(1, options.maxInFlight ?? 16);
    this.meshOfGroup = new Int32Array(options.groups).fill(-1);
    const slots = this.maxInFlight;
    this.slotMesh = new Int32Array(slots);
    this.slotPage = new Int32Array(slots);
    this.slotGeneration = new Int32Array(slots);
    this.slotBytes = new Array<Uint8Array | null>(slots).fill(null);
    this.freeSlots = Int32Array.from({ length: slots }, (_, i) => slots - 1 - i);
    this.freeSlotCount = slots;
    this.arrivedSlots = new Int32Array(slots);
  }

  /**
   * Registers `mesh` as handle `id`, its groups from global group `groupBase`, its pages from `source` (null: from
   * `mesh.pageSource`, the file it was opened from by range, else `mesh.pageBytes`; with none, it never has pages). With
   * `pageBytes`, places its roots now (false, nothing kept, when the pool can't take them) and fills the budget's room
   * coarsest first.
   */
  addMesh(id: number, mesh: ClusterMesh, groupBase: number, source: ClusterPageSource | null): boolean {
    const pages = mesh.pages.count;
    const m: MeshState = {
      mesh,
      source: source ?? mesh.pageSource ?? null,
      groupBase,
      generation: (this.retired.get(id) ?? 0) + 1,
      state: new Uint8Array(pages),
      lastDrawn: new Int32Array(pages).fill(-1),
      holders: new Uint32Array(pages),
    };
    this.meshes[id] = m;
    const bytes = mesh.pageBytes;
    if (bytes) {
      // Coarsest first: a page's dependencies are of a coarser level, so they are placed before it.
      const order = Array.from({ length: pages }, (_, p) => p).sort((a, b) => mesh.pages.level[b] - mesh.pages.level[a]);
      for (const p of order) {
        const root = this.isRoot(m, p);
        if (!root && (!this.dependenciesResident(m, p) || this.stats.residentBytes + mesh.pages.byteLength[p] > this.budgetBytes)) continue;
        const at = mesh.pages.byteOffset[p];
        if (this.target.place(id, p, bytes.subarray(at, at + mesh.pages.byteLength[p]))) this.setResident(m, p);
        else if (root) {
          this.forget(id);
          return false;
        }
      }
    } else if (m.source) {
      for (let p = 0; p < pages; p++) if (this.isRoot(m, p)) this.request(id, p);
    }
    this.meshOfGroup.fill(id, groupBase, groupBase + mesh.groups.count);
    return true;
  }

  /** Forgets mesh `id` (its pool pages are the caller's to free); fetches still travelling are ignored when they land. */
  removeMesh(id: number): void {
    this.forget(id);
  }

  /** Whether `id`'s page `page` is resident. */
  resident(id: number, page: number): boolean {
    return this.meshes[id]?.state[page] === RESIDENT;
  }

  /**
   * Takes the marks as read back (`layout.ts`'s `MARKS` words, interleaved per 32 groups): records each drawn group's
   * page as drawn this frame and requests each wanted group's page.
   */
  marks(words: Uint32Array): void {
    this.markFrame = this.frame;
    const n = Math.min(words.length, Math.ceil(this.meshOfGroup.length / 32) * MARKS.PER_32);
    for (let w = 0; w + MARKS.PER_32 <= n; w += MARKS.PER_32) {
      const base = (w / MARKS.PER_32) * 32;
      for (let bits = words[w + MARKS.DRAWN]; bits !== 0; bits &= bits - 1) {
        const group = base + 31 - Math.clz32(bits & -bits);
        const id = this.meshOfGroup[group];
        if (id < 0) continue;
        const m = this.meshes[id]!;
        const page = m.mesh.groups.page[group - m.groupBase];
        if (m.state[page] === RESIDENT) m.lastDrawn[page] = this.frame;
      }
      for (let bits = words[w + MARKS.WANTED]; bits !== 0; bits &= bits - 1) {
        const group = base + 31 - Math.clz32(bits & -bits);
        const id = this.meshOfGroup[group];
        if (id < 0) continue;
        const m = this.meshes[id]!;
        this.request(id, m.mesh.groups.page[group - m.groupBase]);
      }
    }
  }

  /** Once a frame, before the scene uploads: places what landed, within the budget, and meets a lowered budget. */
  update(): void {
    this.frame++;
    const arrived = this.arrived;
    this.arrived = 0;
    for (let i = 0; i < arrived; i++) {
      const slot = this.arrivedSlots[i];
      const id = this.slotMesh[slot], page = this.slotPage[slot], bytes = this.slotBytes[slot];
      this.slotBytes[slot] = null;
      this.freeSlots[this.freeSlotCount++] = slot;
      this.stats.inFlight--;
      const m = this.meshes[id];
      if (!m || m.generation !== this.slotGeneration[slot]) continue;
      if (!bytes || !this.makeRoom(m.mesh.pages.byteLength[page]) || !this.placeWithRoom(id, page, bytes)) {
        this.abandon(m, page);
        this.stats.dropped++;
        continue;
      }
      this.setResident(m, page);
      this.stats.loaded++;
    }
    while (this.stats.residentBytes > this.budgetBytes && this.pickVictim()) this.evict(this.victimMesh, this.victimPage);
  }

  // --- private ----------------------------------------------------------------------------------------------------

  private isRoot(m: MeshState, page: number): boolean {
    const d = m.mesh.pages.dependencyStart;
    return d[page] === d[page + 1];
  }

  private dependenciesResident(m: MeshState, page: number): boolean {
    const p = m.mesh.pages;
    for (let k = p.dependencyStart[page]; k < p.dependencyStart[page + 1]; k++) if (m.state[p.dependencies[k]] !== RESIDENT) return false;
    return true;
  }

  private hold(m: MeshState, page: number, by: 1 | -1): void {
    const p = m.mesh.pages;
    for (let k = p.dependencyStart[page]; k < p.dependencyStart[page + 1]; k++) m.holders[p.dependencies[k]] += by;
  }

  /** Fetches `id`'s page `page` if absent and its dependencies are resident; else requests those first (top-down). */
  private request(id: number, page: number): void {
    const m = this.meshes[id]!;
    if (m.state[page] !== ABSENT || (!m.source && !m.mesh.pageBytes)) return;
    if (!this.dependenciesResident(m, page)) {
      const p = m.mesh.pages;
      for (let k = p.dependencyStart[page]; k < p.dependencyStart[page + 1]; k++) this.request(id, p.dependencies[k]);
      return;
    }
    if (this.stats.inFlight >= this.maxInFlight) return;
    m.state[page] = LOADING;
    this.hold(m, page, 1);
    this.stats.inFlight++;
    // `inFlight` is below `maxInFlight`, so a slot is free; it's freed again when `update` takes its arrival.
    const slot = this.freeSlots[--this.freeSlotCount];
    this.slotMesh[slot] = id;
    this.slotPage[slot] = page;
    this.slotGeneration[slot] = m.generation;
    if (m.source) m.source.read(page, slot, this.landed);
    else this.landed(slot, this.memoryPage(m, page));
  }

  private memoryPage(m: MeshState, page: number): Uint8Array {
    const at = m.mesh.pages.byteOffset[page];
    return m.mesh.pageBytes!.subarray(at, at + m.mesh.pages.byteLength[page]);
  }

  /** Evicts until `bytes` more fit the budget. False when not enough can go. */
  private makeRoom(bytes: number): boolean {
    while (this.stats.residentBytes + bytes > this.budgetBytes) {
      if (!this.pickVictim()) return false;
      this.evict(this.victimMesh, this.victimPage);
    }
    return true;
  }

  /** Places the page, evicting more while the pool refuses it (fragmentation). */
  private placeWithRoom(id: number, page: number, bytes: Uint8Array): boolean {
    while (!this.target.place(id, page, bytes)) {
      if (!this.pickVictim()) return false;
      this.evict(this.victimMesh, this.victimPage);
    }
    return true;
  }

  /**
   * The page to evict next: resident, not a root, held by nothing, not drawn in the latest marks nor placed in the last
   * `GRACE` frames; least recently drawn, then finest. False when there is none.
   */
  private pickVictim(): boolean {
    let bestDrawn = Infinity, bestLevel = Infinity;
    this.victimMesh = -1;
    for (let id = 0; id < this.meshes.length; id++) {
      const m = this.meshes[id];
      if (!m) continue;
      const level = m.mesh.pages.level;
      for (let p = 0; p < m.state.length; p++) {
        if (m.state[p] !== RESIDENT || m.holders[p] !== 0 || this.isRoot(m, p)) continue;
        const drawn = m.lastDrawn[p];
        if (drawn >= this.markFrame || drawn + GRACE > this.frame) continue;
        if (drawn < bestDrawn || (drawn === bestDrawn && level[p] < bestLevel)) {
          bestDrawn = drawn;
          bestLevel = level[p];
          this.victimMesh = id;
          this.victimPage = p;
        }
      }
    }
    return this.victimMesh >= 0;
  }

  private setResident(m: MeshState, page: number): void {
    if (m.state[page] !== LOADING) this.hold(m, page, 1);
    m.state[page] = RESIDENT;
    m.lastDrawn[page] = this.frame;
    this.stats.residentBytes += m.mesh.pages.byteLength[page];
    this.stats.residentPages++;
  }

  private evict(id: number, page: number): void {
    const m = this.meshes[id]!;
    this.target.evict(id, page);
    m.state[page] = ABSENT;
    this.hold(m, page, -1);
    this.stats.residentBytes -= m.mesh.pages.byteLength[page];
    this.stats.residentPages--;
    this.stats.evicted++;
  }

  /** A travelling page that won't be placed. */
  private abandon(m: MeshState, page: number): void {
    m.state[page] = ABSENT;
    this.hold(m, page, -1);
  }

  private forget(id: number): void {
    const m = this.meshes[id];
    if (!m) return;
    for (let p = 0; p < m.state.length; p++) {
      if (m.state[p] !== RESIDENT) continue;
      this.stats.residentBytes -= m.mesh.pages.byteLength[p];
      this.stats.residentPages--;
    }
    this.meshOfGroup.fill(-1, m.groupBase, m.groupBase + m.mesh.groups.count);
    // A later mesh under the same handle gets a newer generation, so this one's fetches stay ignored when they land.
    this.retired.set(id, m.generation);
    this.meshes[id] = null;
  }
}
