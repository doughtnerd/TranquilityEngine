/**
 * The cluster pipeline's CPU tables (ADR 0781 §3): mesh records, BVH node slots, groups and clusters (per mesh, when it
 * loads; residency with pages), instances (a row when one changes), bin maps and views (a row a frame), kept in typed
 * arrays and uploaded where they changed, as `visibility/gpuCulling.ts`'s tables. Records are `layout.ts`'s; indices are
 * made global here. Fixed capacities: an `add…` that doesn't fit returns null. A still scene uploads nothing. Raw WebGPU,
 * no Babylon. Internal: not public API.
 *
 * Packing a cluster mesh: each `ClusterMesh` table goes to its GPU record (`MESH`, `NODE_SLOT`, `GROUP`, `CLUSTER`) with
 * the mesh's bases added to node, group, cluster and page indices. A cluster's pool addresses come from its group's
 * page (`setPage`): `VERTEX = page.word + vertexOffset × 8`, `COLOR = page.word + vertices × 8 + vertexOffset` (or
 * `NONE`), `INDEX = (page.word + vertices × (8 + colours)) × 4 + indexOffset`. `FINER_RESIDENT` is set on a cluster when
 * its `refined` group's page is resident, `GROUP_FLAGS.RESIDENT` on a group when its own is. An instance's world box and
 * `ERROR_SCALE` are computed from its matrix and its mesh's bounds.
 *
 * Tables grow toward their capacities (doubling, as `gpuCulling.ts`'s `Table`): a grown table gets a new buffer at the
 * next `upload`, which uploads it whole, bumps `version` and destroys the old one once submitted. The mesh table has no
 * capacity of its own: a mesh has at least one group, so the group capacity bounds it.
 *
 * Reference: the box through a matrix is Arvo's, "Transforming Axis-Aligned Bounding Boxes" (Graphics Gems, 1990).
 */
import { CLUSTER_STREAM, type ClusterMesh } from "../../models/clusters/types";
import type { GpuCommands } from "../gpuKernels/commands";
import { RangeAllocator, type Range } from "../gpuKernels/rangeAllocator";
import { BUFFER, type BufferFactory, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterCapacities, ClusterInstanceState, ClusterViewKind, ClusterViewState } from "./index";
import {
  BIN_MAP,
  BIN_SET_CAMERA,
  BIN_SET_SHADOW,
  CHILD_EMPTY,
  CHILD_LEAF,
  CLUSTER,
  CLUSTER_PACKED,
  GROUP,
  GROUP_FLAGS,
  INSTANCE,
  INSTANCE_FLAGS,
  MAX_PLANES,
  MESH,
  NODE_CHILDREN,
  NODE_SLOT,
  NONE,
  NO_BIN,
  VIEW,
  VIEW_FLAGS,
} from "./layout";
import type { PoolPage } from "./pool";

/**
 * Queue headers each view owns (`VIEW.FIRST_QUEUE` = view × this): room for both phases' instance, BVH (ping-pong) and
 * cluster queues. The culling (T5, T13) lays its queues out within it.
 */
export const QUEUES_PER_VIEW = 8;

/** The tables' GPU buffers, for the kernels' bind groups (and the draws', through `ClusterScene.buffers`). */
export interface ClusterTableBuffers {
  /** `array<ClusterMeshRecord>`. */
  readonly meshes: GpuBuffer;
  /** `array<ClusterNodeSlot>`, 8 a node. */
  readonly nodes: GpuBuffer;
  /** `array<ClusterGroup>`. */
  readonly groups: GpuBuffer;
  /** `array<Cluster>`. */
  readonly clusters: GpuBuffer;
  /** `array<ClusterInstance>`. */
  readonly instances: GpuBuffer;
  /** `array<ClusterBinMap>`. */
  readonly binMap: GpuBuffer;
  /** `array<ClusterView>`. */
  readonly views: GpuBuffer;
}

/** Records a table starts with room for (or its capacity, when smaller). */
const INITIAL_RECORDS = 64;
/** Unchanged records between two changed ones that are still uploaded in one write rather than two (`gpuCulling.ts`). */
const UPLOAD_GAP = 12;

/** One table: records of `width` words in CPU memory (u32 and f32 views of one buffer), uploaded where marked. */
class Table {
  u32: Uint32Array;
  f32: Float32Array;
  gpu: GpuBuffer;
  /** Records the GPU buffer holds. */
  private gpuRoom: number;
  private marks: Uint8Array;
  private low = Infinity;
  private high = -1;
  /** One past the highest record ever marked: what a new buffer uploads. */
  private top = 0;

  constructor(
    readonly width: number,
    readonly capacity: number,
    private readonly label: string,
    private readonly make: BufferFactory,
  ) {
    const room = Math.min(INITIAL_RECORDS, capacity);
    this.u32 = new Uint32Array(room * width);
    this.f32 = new Float32Array(this.u32.buffer);
    this.marks = new Uint8Array(room);
    this.gpuRoom = room;
    this.gpu = make(Math.max(16, room * width * 4), label);
  }

  /** Records the CPU side holds. */
  get room(): number {
    return this.marks.length;
  }

  /** Room for `records` (≤ the capacity); what was there stays. The GPU buffer follows at the next upload. */
  reserve(records: number): void {
    if (records <= this.room) return;
    const room = Math.min(this.capacity, Math.max(INITIAL_RECORDS, records, this.room * 2));
    const grown = new Uint32Array(room * this.width);
    grown.set(this.u32);
    this.u32 = grown;
    this.f32 = new Float32Array(grown.buffer);
    const marks = new Uint8Array(room);
    marks.set(this.marks);
    this.marks = marks;
  }

  /** `count` records from `record` changed. */
  changed(record: number, count = 1): void {
    if (count <= 0) return;
    if (record < this.low) this.low = record;
    if (record + count - 1 > this.high) this.high = record + count - 1;
    if (record + count > this.top) this.top = record + count;
    this.marks.fill(1, record, record + count);
  }

  /**
   * Copies `scratch`'s `width` words into `record` and marks it, when they differ from what it holds. False when they
   * were the same (nothing to upload).
   */
  commit(record: number, scratch: Uint32Array): boolean {
    const { u32, width } = this, at = record * width;
    let k = 0;
    while (k < width && u32[at + k] === scratch[k]) k++;
    if (k === width) return false;
    u32.set(scratch, at);
    this.changed(record);
    return true;
  }

  /** Uploads what changed through `commands`. True when the GPU buffer was replaced (it grew). */
  upload(commands: GpuCommands): boolean {
    let replaced = false;
    if (this.gpuRoom < this.room) {
      const old = this.gpu;
      commands.submitted(() => old.destroy());
      this.gpuRoom = this.room;
      this.gpu = this.make(this.room * this.width * 4, this.label);
      this.changed(0, this.top);
      replaced = true;
    }
    const { marks, high, u32 } = this, bytes = this.width * 4;
    for (let i = this.low; i <= high; i++) {
      if (!marks[i]) continue;
      let end = i; // the run's last changed record
      for (let k = i + 1; k <= high && k - end <= UPLOAD_GAP; k++) if (marks[k]) end = k;
      commands.write(this.gpu, i * bytes, new Uint32Array(u32.buffer, i * bytes, (end - i + 1) * this.width));
      marks.fill(0, i, end + 1);
      i = end;
    }
    this.low = Infinity;
    this.high = -1;
    return replaced;
  }

  dispose(commands: GpuCommands): void {
    const gpu = this.gpu;
    commands.submitted(() => gpu.destroy());
  }
}

/** A registered mesh: its source and where its records sit. */
interface MeshEntry {
  readonly mesh: ClusterMesh;
  readonly nodes: Range;
  readonly groups: Range;
  readonly clusters: Range;
  readonly pages: Range;
  readonly colors: boolean;
  /** The clusters simplified from each local group (CSR: `refinedStart` has `groups + 1` entries), local indices. */
  readonly refinedStart: Uint32Array;
  readonly refinedBy: Uint32Array;
}

/** Handles 0, 1, 2…, reusing released ones, up to a capacity. */
class Handles {
  private readonly free: number[] = [];
  top = 0;
  constructor(readonly capacity: number) {}
  /** The handle `take` would give, or -1 when full. */
  peek(): number {
    if (this.free.length > 0) return this.free[this.free.length - 1];
    return this.top < this.capacity ? this.top : -1;
  }
  take(): number {
    if (this.free.length > 0) return this.free.pop()!;
    return this.top++;
  }
  release(handle: number): void {
    this.free.push(handle);
  }
}

/** A range of `size` from `ranges` ending at or under `capacity`, or null (and the allocator as it was). */
function allocateWithin(ranges: RangeAllocator, size: number, capacity: number): Range | null {
  const r = ranges.allocate(size);
  if (r.offset + r.size <= capacity) return r;
  ranges.release(r);
  return null;
}

export class ClusterTables {
  private readonly meshTable: Table;
  private readonly nodeTable: Table;
  private readonly groupTable: Table;
  private readonly clusterTable: Table;
  private readonly instanceTable: Table;
  private readonly binTable: Table;
  private readonly viewTable: Table;
  private readonly tables: readonly Table[];
  private readonly current: { -readonly [K in keyof ClusterTableBuffers]: GpuBuffer };
  private replaced = 0;

  private readonly meshes: (MeshEntry | null)[] = [];
  private readonly meshHandles: Handles;
  private readonly nodeRanges = new RangeAllocator();
  private readonly groupRanges = new RangeAllocator();
  private readonly clusterRanges = new RangeAllocator();
  private readonly pageRanges = new RangeAllocator();

  private readonly instanceHandles: Handles;
  private readonly binRanges = new RangeAllocator();
  /** Each instance row's bin-map entries (its mesh's surfaces), 0 when free. */
  private instanceBins: Uint32Array;

  private readonly viewHandles: Handles;
  private readonly viewSets: Uint8Array;

  private readonly instanceScratch = new Uint32Array(INSTANCE.WORDS);
  private readonly instanceScratchF = new Float32Array(this.instanceScratch.buffer);
  private readonly viewScratch = new Uint32Array(VIEW.WORDS);
  private readonly viewScratchF = new Float32Array(this.viewScratch.buffer);

  /**
   * Tables on `device` sized by `capacities` (instances, clusters, nodes, groups, views, bin-map entries: one per
   * instance surface, in ranges from a `RangeAllocator`). `factory` makes the buffers draws bind (clusters, instances);
   * default plain storage.
   */
  constructor(
    device: GpuDevice,
    private readonly capacities: ClusterCapacities,
    factory?: BufferFactory,
  ) {
    const plain: BufferFactory = (size, label) => device.createBuffer({ size, usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC, label });
    const drawn = factory ?? plain;
    this.meshTable = new Table(MESH.WORDS, capacities.groups, "cluster meshes", plain);
    this.nodeTable = new Table(NODE_SLOT.WORDS * NODE_CHILDREN, capacities.nodes, "cluster nodes", plain);
    this.groupTable = new Table(GROUP.WORDS, capacities.groups, "cluster groups", plain);
    this.clusterTable = new Table(CLUSTER.WORDS, capacities.clusters, "clusters", drawn);
    this.instanceTable = new Table(INSTANCE.WORDS, capacities.instances, "cluster instances", drawn);
    this.binTable = new Table(BIN_MAP.WORDS, capacities.binMapEntries, "cluster bin map", plain);
    this.viewTable = new Table(VIEW.WORDS, capacities.views, "cluster views", plain);
    this.tables = [this.meshTable, this.nodeTable, this.groupTable, this.clusterTable, this.instanceTable, this.binTable, this.viewTable];
    this.current = { meshes: this.meshTable.gpu, nodes: this.nodeTable.gpu, groups: this.groupTable.gpu, clusters: this.clusterTable.gpu, instances: this.instanceTable.gpu, binMap: this.binTable.gpu, views: this.viewTable.gpu };
    this.meshHandles = new Handles(capacities.groups);
    this.instanceHandles = new Handles(capacities.instances);
    this.instanceBins = new Uint32Array(this.instanceTable.room);
    this.viewHandles = new Handles(capacities.views);
    this.viewSets = new Uint8Array(capacities.views);
  }

  /** The buffers, valid after the first `upload`. */
  get buffers(): ClusterTableBuffers {
    return this.current;
  }

  /** Bumped whenever a buffer is replaced (bind groups rebuild). */
  get version(): number {
    return this.replaced;
  }

  /** Instance rows in use (the highest handed out plus one): the instance pass's item count. */
  get instanceCount(): number {
    return this.instanceHandles.top;
  }

  /**
   * Adds `mesh`'s records, every page not resident (its clusters' addresses `NONE`). Null when its nodes, groups or
   * clusters don't fit. Indices it returns are the mesh's handle.
   */
  addMesh(mesh: ClusterMesh): number | null {
    const caps = this.capacities;
    const nodes = allocateWithin(this.nodeRanges, mesh.bvh.count, caps.nodes);
    const groups = nodes && allocateWithin(this.groupRanges, mesh.groups.count, caps.groups);
    const clusters = groups && allocateWithin(this.clusterRanges, mesh.clusters.count, caps.clusters);
    if (!nodes || !groups || !clusters || this.meshHandles.peek() < 0) {
      if (nodes) this.nodeRanges.release(nodes);
      if (groups) this.groupRanges.release(groups);
      if (clusters) this.clusterRanges.release(clusters);
      return null;
    }
    const pages = this.pageRanges.allocate(mesh.pages.count);
    const handle = this.meshHandles.take();

    // The clusters simplified from each group, for `FINER_RESIDENT` when that group's page comes and goes.
    const c = mesh.clusters, groupCount = mesh.groups.count;
    const refinedStart = new Uint32Array(groupCount + 1);
    for (let i = 0; i < c.count; i++) if (c.refined[i] !== NONE) refinedStart[c.refined[i] + 1]++;
    for (let g = 0; g < groupCount; g++) refinedStart[g + 1] += refinedStart[g];
    const refinedBy = new Uint32Array(refinedStart[groupCount]);
    const fill = refinedStart.slice(0, groupCount);
    for (let i = 0; i < c.count; i++) if (c.refined[i] !== NONE) refinedBy[fill[c.refined[i]]++] = i;

    const entry: MeshEntry = { mesh, nodes, groups, clusters, pages, colors: (mesh.streams & CLUSTER_STREAM.COLOR) !== 0, refinedStart, refinedBy };
    this.meshes[handle] = entry;
    this.writeMesh(handle, entry);
    return handle;
  }

  /**
   * Page `page` of `mesh` is now at `at` in the pool, or not resident (null): rewrites its clusters' addresses, its
   * groups' `RESIDENT` flag and the `FINER_RESIDENT` bit of the clusters refined from its groups.
   */
  setPage(mesh: number, page: number, at: PoolPage | null): void {
    const e = this.meshes[mesh];
    if (!e) throw new Error(`cluster tables: no mesh ${mesh}`);
    const m = e.mesh, c = m.clusters;
    const groupT = this.groupTable, clusterT = this.clusterTable;
    const firstGroup = m.pages.firstGroup[page], groupEnd = firstGroup + m.pages.groupCount[page];
    const vertices = m.pages.vertices[page];
    const colors = e.colors ? 1 : 0;
    const gBase = e.groups.offset, cBase = e.clusters.offset;
    for (let g = firstGroup; g < groupEnd; g++) {
      const gr = (gBase + g) * GROUP.WORDS;
      groupT.u32[gr + GROUP.FLAGS] = at ? groupT.u32[gr + GROUP.FLAGS] | GROUP_FLAGS.RESIDENT : groupT.u32[gr + GROUP.FLAGS] & ~GROUP_FLAGS.RESIDENT;
      groupT.changed(gBase + g);
      const first = m.groups.firstCluster[g], end = first + m.groups.clusterCount[g];
      for (let i = first; i < end; i++) {
        const r = (cBase + i) * CLUSTER.WORDS;
        if (at) {
          clusterT.u32[r + CLUSTER.VERTEX] = at.word + c.vertexOffset[i] * 8;
          clusterT.u32[r + CLUSTER.COLOR] = colors ? at.word + vertices * 8 + c.vertexOffset[i] : NONE;
          clusterT.u32[r + CLUSTER.INDEX] = (at.word + vertices * (8 + colors)) * 4 + c.indexOffset[i];
        } else {
          clusterT.u32[r + CLUSTER.VERTEX] = NONE;
          clusterT.u32[r + CLUSTER.COLOR] = NONE;
          clusterT.u32[r + CLUSTER.INDEX] = NONE;
        }
      }
      clusterT.changed(cBase + first, end - first);
      for (let k = e.refinedStart[g]; k < e.refinedStart[g + 1]; k++) {
        const i = cBase + e.refinedBy[k], r = i * CLUSTER.WORDS + CLUSTER.PACKED;
        clusterT.u32[r] = at ? clusterT.u32[r] | CLUSTER_PACKED.FINER_RESIDENT : clusterT.u32[r] & ~CLUSTER_PACKED.FINER_RESIDENT;
        clusterT.changed(i);
      }
    }
  }

  /** Frees a mesh's records. */
  removeMesh(mesh: number): void {
    const e = this.meshes[mesh];
    if (!e) return;
    this.nodeRanges.release(e.nodes);
    this.groupRanges.release(e.groups);
    this.clusterRanges.release(e.clusters);
    this.pageRanges.release(e.pages);
    this.meshes[mesh] = null;
    this.meshHandles.release(mesh);
  }

  /** A row for an instance of `mesh` (`HIDDEN`, no bins). Null when full. */
  addInstance(mesh: number): number | null {
    const e = this.meshes[mesh];
    if (!e) throw new Error(`cluster tables: no mesh ${mesh}`);
    if (this.instanceHandles.peek() < 0) return null;
    const surfaces = Math.max(1, e.mesh.surfaces);
    const bins = allocateWithin(this.binRanges, surfaces, this.capacities.binMapEntries);
    if (!bins) return null;
    const row = this.instanceHandles.take();
    const it = this.instanceTable;
    it.reserve(row + 1);
    if (this.instanceBins.length < it.room) {
      const grown = new Uint32Array(it.room);
      grown.set(this.instanceBins);
      this.instanceBins = grown;
    }
    this.instanceBins[row] = surfaces;
    const at = row * INSTANCE.WORDS;
    it.u32.fill(0, at, at + INSTANCE.WORDS);
    it.f32[at + INSTANCE.SCALE_OFFSET] = 1;
    it.f32[at + INSTANCE.SCALE_OFFSET + 1] = 1;
    it.u32[at + INSTANCE.MESH] = mesh;
    it.u32[at + INSTANCE.FIRST_BIN] = bins.offset;
    it.u32[at + INSTANCE.FLAGS] = INSTANCE_FLAGS.HIDDEN;
    it.changed(row);
    const bt = this.binTable;
    bt.reserve(bins.offset + bins.size);
    bt.u32.fill(NO_BIN, bins.offset * BIN_MAP.WORDS, (bins.offset + bins.size) * BIN_MAP.WORDS);
    bt.changed(bins.offset, bins.size);
    return row;
  }

  setInstance(instance: number, state: ClusterInstanceState): void {
    const it = this.instanceTable, at = instance * INSTANCE.WORDS;
    const s = this.instanceScratch, f = this.instanceScratchF;
    const mesh = it.u32[at + INSTANCE.MESH];
    const w = state.world;
    for (let k = 0; k < 16; k++) {
      f[INSTANCE.WORLD + k] = w[k];
      f[INSTANCE.PREVIOUS + k] = state.previous[k];
    }
    for (let k = 0; k < 4; k++) f[INSTANCE.SCALE_OFFSET + k] = state.scaleOffset[k];
    // The world box (Arvo): each world axis is the translation plus, per model axis, the smaller and larger of the
    // matrix entry times the bound's two ends.
    const b = this.meshes[mesh]!.mesh.bounds;
    let scale = 0;
    for (let i = 0; i < 3; i++) {
      let lo = w[12 + i], hi = lo;
      for (let j = 0; j < 3; j++) {
        const m = w[j * 4 + i], p = m * b[j], q = m * b[j + 3];
        lo += Math.min(p, q);
        hi += Math.max(p, q);
      }
      f[INSTANCE.BOX_MIN + i] = lo;
      f[INSTANCE.BOX_MAX + i] = hi;
      const x = w[i * 4], y = w[i * 4 + 1], z = w[i * 4 + 2];
      scale = Math.max(scale, x * x + y * y + z * z);
    }
    f[INSTANCE.ERROR_SCALE] = Math.sqrt(scale);
    s[INSTANCE.MESH] = mesh;
    s[INSTANCE.FIRST_BIN] = it.u32[at + INSTANCE.FIRST_BIN];
    s[INSTANCE.FLAGS] =
      (state.casts ? INSTANCE_FLAGS.CASTS : 0) | (state.occludable ? INSTANCE_FLAGS.OCCLUDABLE : 0) | (state.hidden ? INSTANCE_FLAGS.HIDDEN : 0) | (state.mirrored ? INSTANCE_FLAGS.MIRRORED : 0);
    s[INSTANCE.LAYERS] = state.layers >>> 0;
    s[INSTANCE.PAD] = 0;
    it.commit(instance, s);
  }

  /** Each surface slot's camera and shadow bins (`NO_BIN`: none). */
  setInstanceBins(instance: number, camera: ArrayLike<number>, shadow: ArrayLike<number>): void {
    const first = this.instanceTable.u32[instance * INSTANCE.WORDS + INSTANCE.FIRST_BIN];
    const n = this.instanceBins[instance], bt = this.binTable;
    for (let s = 0; s < n; s++) {
      const at = (first + s) * BIN_MAP.WORDS;
      const cam = s < camera.length ? camera[s] >>> 0 : NO_BIN;
      const sha = s < shadow.length ? shadow[s] >>> 0 : NO_BIN;
      if (bt.u32[at + BIN_MAP.CAMERA] === cam && bt.u32[at + BIN_MAP.SHADOW] === sha) continue;
      bt.u32[at + BIN_MAP.CAMERA] = cam;
      bt.u32[at + BIN_MAP.SHADOW] = sha;
      bt.changed(first + s);
    }
  }

  removeInstance(instance: number): void {
    const n = this.instanceBins[instance];
    if (n === 0) return;
    const it = this.instanceTable, at = instance * INSTANCE.WORDS;
    this.binRanges.release({ offset: it.u32[at + INSTANCE.FIRST_BIN], size: n });
    this.instanceBins[instance] = 0;
    // The row stays in the instance pass's range until reused: hidden, it is culled at once.
    it.u32[at + INSTANCE.FLAGS] |= INSTANCE_FLAGS.HIDDEN;
    it.changed(instance);
    this.instanceHandles.release(instance);
  }

  /** A view row of `kind` (its `BIN_SET`). Null when full. */
  addView(kind: ClusterViewKind): number | null {
    if (this.viewHandles.peek() < 0) return null;
    const view = this.viewHandles.take();
    this.viewSets[view] = kind === "shadow" ? BIN_SET_SHADOW : BIN_SET_CAMERA;
    const vt = this.viewTable;
    vt.reserve(view + 1);
    this.viewScratch.fill(0);
    this.writeViewRegions(view);
    vt.commit(view, this.viewScratch);
    return view;
  }

  /** Writes `view`'s row: planes, matrices, the error terms; `VISIBLE_FIRST` and the other regions are the view's index × capacity. */
  setView(view: number, state: ClusterViewState): void {
    const s = this.viewScratch, f = this.viewScratchF;
    const planes = state.planes.length >> 2;
    if (planes > MAX_PLANES) throw new Error(`cluster tables: a view has at most ${MAX_PLANES} planes, not ${planes}`);
    s.fill(0, VIEW.PLANES, VIEW.CLIP);
    for (let k = 0; k < planes * 4; k++) f[VIEW.PLANES + k] = state.planes[k];
    const pyramid = state.pyramid ? state.pyramid.clip : state.clip;
    for (let k = 0; k < 16; k++) {
      f[VIEW.CLIP + k] = state.clip[k];
      f[VIEW.PYRAMID_CLIP + k] = pyramid[k];
    }
    f[VIEW.EYE] = state.eye[0];
    f[VIEW.EYE + 1] = state.eye[1];
    f[VIEW.EYE + 2] = state.eye[2];
    f[VIEW.EYE + 3] = 0;
    f[VIEW.PIXEL_SCALE] = state.pixelScale;
    f[VIEW.PIXEL_ERROR] = state.pixelError;
    f[VIEW.NEAR] = state.near;
    f[VIEW.MIN_SIZE] = state.minSize;
    s[VIEW.PLANE_COUNT] = planes;
    s[VIEW.FLAGS] = (state.orthographic ? VIEW_FLAGS.ORTHOGRAPHIC : 0) | (state.pyramid ? VIEW_FLAGS.OCCLUSION : 0);
    s[VIEW.LAYERS] = state.layers >>> 0;
    this.writeViewRegions(view);
    this.viewTable.commit(view, s);
  }

  removeView(view: number): void {
    this.viewHandles.release(view);
  }

  /** Writes what changed through `commands`. True when a buffer was replaced. */
  upload(commands: GpuCommands): boolean {
    let replaced = false;
    for (let i = 0; i < this.tables.length; i++) if (this.tables[i].upload(commands)) replaced = true;
    if (!replaced) return false;
    const b = this.current;
    b.meshes = this.meshTable.gpu;
    b.nodes = this.nodeTable.gpu;
    b.groups = this.groupTable.gpu;
    b.clusters = this.clusterTable.gpu;
    b.instances = this.instanceTable.gpu;
    b.binMap = this.binTable.gpu;
    b.views = this.viewTable.gpu;
    this.replaced++;
    return true;
  }

  /** Destroys the buffers once recorded work that reads them is submitted. */
  dispose(commands: GpuCommands): void {
    for (const t of this.tables) t.dispose(commands);
  }

  /** The view's bin set and its regions, into the view scratch row. */
  private writeViewRegions(view: number): void {
    const s = this.viewScratch, caps = this.capacities;
    s[VIEW.BIN_SET] = this.viewSets[view];
    s[VIEW.VISIBLE_FIRST] = view * caps.visibleClusters;
    s[VIEW.VISIBLE_CAPACITY] = caps.visibleClusters;
    s[VIEW.FIRST_ARGS] = view * caps.bins;
    s[VIEW.FIRST_QUEUE] = view * QUEUES_PER_VIEW;
  }

  /** Every record of a mesh just added, with global indices and no page resident. */
  private writeMesh(handle: number, e: MeshEntry): void {
    const m = e.mesh;
    const nBase = e.nodes.offset, gBase = e.groups.offset, cBase = e.clusters.offset, pBase = e.pages.offset;

    const mt = this.meshTable;
    mt.reserve(handle + 1);
    const ma = handle * MESH.WORDS;
    mt.u32[ma + MESH.FIRST_NODE] = nBase;
    mt.u32[ma + MESH.FIRST_GROUP] = gBase;
    mt.u32[ma + MESH.FIRST_CLUSTER] = cBase;
    mt.u32[ma + MESH.FIRST_PAGE] = pBase;
    mt.u32[ma + MESH.NODES] = m.bvh.count;
    mt.u32[ma + MESH.GROUPS] = m.groups.count;
    mt.u32[ma + MESH.CLUSTERS] = m.clusters.count;
    mt.u32[ma + MESH.SURFACES] = m.surfaces;
    mt.changed(handle);

    const nt = this.nodeTable, bvh = m.bvh, slots = bvh.count * NODE_CHILDREN;
    nt.reserve(nBase + bvh.count);
    for (let s = 0; s < slots; s++) {
      const at = (nBase * NODE_CHILDREN + s) * NODE_SLOT.WORDS;
      for (let k = 0; k < 4; k++) nt.f32[at + NODE_SLOT.SPHERE + k] = bvh.spheres[s * 4 + k];
      for (let k = 0; k < 3; k++) {
        nt.f32[at + NODE_SLOT.BOX_MIN + k] = bvh.boxes[s * 6 + k];
        nt.f32[at + NODE_SLOT.BOX_MAX + k] = bvh.boxes[s * 6 + 3 + k];
      }
      nt.f32[at + NODE_SLOT.ERROR] = bvh.errors[s];
      const child = bvh.children[s];
      nt.u32[at + NODE_SLOT.CHILD] = child === CHILD_EMPTY ? CHILD_EMPTY : child & CHILD_LEAF ? (CHILD_LEAF | ((child & ~CHILD_LEAF) + gBase)) >>> 0 : child + nBase;
    }
    nt.changed(nBase, bvh.count);

    const gt = this.groupTable, g = m.groups;
    gt.reserve(gBase + g.count);
    for (let i = 0; i < g.count; i++) {
      const at = (gBase + i) * GROUP.WORDS;
      gt.u32[at + GROUP.FIRST_CLUSTER] = g.firstCluster[i] + cBase;
      gt.u32[at + GROUP.CLUSTERS] = g.clusterCount[i];
      gt.u32[at + GROUP.PAGE] = g.page[i] + pBase;
      gt.u32[at + GROUP.FLAGS] = 0;
    }
    gt.changed(gBase, g.count);

    const ct = this.clusterTable, c = m.clusters;
    ct.reserve(cBase + c.count);
    for (let i = 0; i < c.count; i++) {
      const at = (cBase + i) * CLUSTER.WORDS;
      for (let k = 0; k < 4; k++) ct.f32[at + CLUSTER.SPHERE + k] = c.spheres[i * 4 + k];
      for (let k = 0; k < 3; k++) {
        ct.f32[at + CLUSTER.BOX_MIN + k] = c.boxes[i * 6 + k];
        ct.f32[at + CLUSTER.BOX_MAX + k] = c.boxes[i * 6 + 3 + k];
      }
      ct.f32[at + CLUSTER.ERROR] = c.errors[i];
      const level = Math.min(m.groups.depth[c.group[i]], CLUSTER_PACKED.LEVEL_MASK); // the id pass's level view (ADR 0781 §5)
      ct.u32[at + CLUSTER.PACKED] = (c.triangleCount[i] & CLUSTER_PACKED.TRIANGLES_MASK) | ((c.surface[i] & CLUSTER_PACKED.SURFACE_MASK) << CLUSTER_PACKED.SURFACE_SHIFT) | (level << CLUSTER_PACKED.LEVEL_SHIFT);
      ct.u32[at + CLUSTER.VERTEX] = NONE;
      ct.u32[at + CLUSTER.INDEX] = NONE;
      ct.u32[at + CLUSTER.COLOR] = NONE;
      ct.u32[at + CLUSTER.REFINED] = c.refined[i] === NONE ? NONE : c.refined[i] + gBase;
    }
    ct.changed(cBase, c.count);
  }
}
