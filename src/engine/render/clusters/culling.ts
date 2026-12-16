/**
 * The cluster scene and its culling (ADR 0781 §4): per view, instances against the planes, the smallest size and the
 * pyramid; the BVH one indirect dispatch a level, skipping slots whose parent error is already under a pixel; clusters
 * drawn where their own error is under a pixel or their finer group isn't resident; then binning (count, prefix sum,
 * scatter, arguments). Raw WebGPU on `render/gpuKernels/`, as `visibility/gpuCulling.ts`. Internal: not public API.
 *
 * Wave-1 task T5 wrote this file and `kernels/*.ts` (one phase); T13 (wave 3) added the late phase and the merge. It
 * composes `ClusterPool` (`pool.ts`) and `ClusterTables` (`tables.ts`), T4's.
 *
 * References: Bevy `cull_instances.wesl:40-74`, `cull_bvh.wesl:27-109`, `cull_clusters.wesl:27-92`, `cull_shared.wesl`,
 * `visibility_buffer_raster_node.rs:106-200` (two passes with the pyramid between) (MIT/Apache-2.0, `79896718`);
 * meshoptimizer `demo/clusterlod.h:134-164` (the draw rules for groups and BVH nodes); Karis, Stubbe, Wihlidal, "Nanite:
 * A Deep Dive", SIGGRAPH 2021 (two-pass occlusion culling: ideas only).
 *
 * **One view's early phase** (`encodeEarly`), one compute pass:
 * 1. `CLEAR`: the view's queues, bins and counters emptied.
 * 2. `INSTANCES` over every instance row: survivors push their mesh's root into queue A.
 * 3. For each BVH level (the deepest registered mesh's depth): `ARM` closes the queue the level reads, then `BVH`
 *    drains it indirectly into the other queue, and leaves into the cluster queue. Queues A and B swap each level.
 * 4. `ARM` the cluster queue, `CLUSTERS` drains it into the view's visible list (candidates).
 * 5. `ARM` the visible list, then `BIN_COUNT`, `BIN_PREFIX` (also each bin's arguments) and `BIN_SCATTER`.
 *
 * With a pyramid, what is behind it and only that (instances, BVH slots, clusters) is deferred to the late queues.
 *
 * **Its late phase** (`encodeLate`, once the early draws are in the depth and the pyramid is rebuilt from it), one compute
 * pass: `CLEAR` (the bins, and the late visible list placed after the early one), the late instances, the BVH levels from
 * `LATE_NODES` (A and B swapping after), the late clusters into the late visible list, and its binning: the bins' arguments
 * now draw only what the late phase found, into the same depth.
 *
 * **The merge** (`encodeMerge`, after the late draws): `CLEAR` makes the visible list cover both phases, and it is binned
 * again, so the render pass draws each bin once with both phases' clusters.
 *
 * **Regions.** View `v`'s rows are at index `v` of each per-view table, its queue headers from `v × QUEUES.PER_VIEW`
 * (`tables.ts`'s `QUEUES_PER_VIEW`), its items from `v × QUEUES.ITEM_QUEUES × queueItems`, its visible slots from
 * `v × visibleClusters` and its bins and argument records from `v × bins`: "the view's index × capacity", as `tables.ts`
 * writes `VISIBLE_FIRST`. The kernels take the view, its first queue, its first bin and the phase from `params` (one
 * uniform slot a view and step, written once), and `VISIBLE_FIRST` from its row.
 *
 * **Streaming** (wave 4's T18, `streaming.ts`): the cluster pass marks wanted and drawn groups after every view's
 * counters in the counters buffer (`layout.ts`'s `MARKS`; its first word is each slot's `PARAMS.MARKS`). They are read
 * back with the counters, cleared once copied, and at `upload` streaming takes them, places the pages that arrived within
 * the budget (`setMemoryBudget`) and evicts what it must, through the pool and `tables.setPage`, before the tables upload.
 *
 * **Per frame** this records into the caller's encoder and allocates nothing: the pipelines are made with the scene,
 * the kernels' bind groups when the tables' buffers first exist and again only when their `version` changes, and a
 * pyramid's bind group the first time a view brings that buffer.
 */
import { BVH_LEAF, BVH_EMPTY, type ClusterBvh, type ClusterMesh } from "../../models/clusters/types";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, storageBufferFactory, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { PYRAMID_FLOATS } from "../visibility/pyramid";
import type { ClusterPageSource } from "../../models/clusters/pageSource";
import type { ClusterBinId, ClusterDrawBuffers, ClusterInstanceId, ClusterInstanceState, ClusterMeshId, ClusterScene, ClusterSceneOptions, ClusterViewCounters, ClusterViewId, ClusterViewKind, ClusterViewState } from "./index";
import { BVH_KERNEL } from "./kernels/bvh";
import { BIN_COUNT_KERNEL, BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL } from "./kernels/binning";
import { CLUSTERS_KERNEL } from "./kernels/clusters";
import { INSTANCES_KERNEL } from "./kernels/instances";
import { ARM_KERNEL, CLEAR_KERNEL } from "./kernels/queues";
import { NODE_LANES, PARAMS, PHASES, QUEUES, SLOTS, WORKGROUP, type ClusterKernelSpec, type ClusterResource } from "./kernels/shared";
import { BIN, COUNTERS, DRAW_ARGS, MAX_VISIBLE_SLOTS, marksWords, NONE, QUEUE, VISIBLE, WORK_ITEM } from "./layout";
import { ClusterCounterReadback } from "./counters";
import { ClusterPool, type PoolPage } from "./pool";
import { ClusterStreaming } from "./streaming";
import { ClusterTables, type ClusterTableBuffers } from "./tables";

/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x0100;
/** GPUShaderStage.COMPUTE. */
const COMPUTE = 0x4;
/** Widest a dispatch is in one dimension (`maxComputeWorkgroupsPerDimension`'s guaranteed value). */
const MAX_GROUPS = 65535;

/** A kernel made on the device: its pipeline, its group-0 layout, and the group bound now. */
interface Kernel {
  readonly spec: ClusterKernelSpec;
  readonly pipeline: unknown;
  readonly layout: unknown;
  /** Whether it binds the pyramid at group 1. */
  readonly pyramid: boolean;
  group: unknown;
}

/** The kernels by step. */
const SPECS = { clear: CLEAR_KERNEL, arm: ARM_KERNEL, instances: INSTANCES_KERNEL, bvh: BVH_KERNEL, clusters: CLUSTERS_KERNEL, binCount: BIN_COUNT_KERNEL, binPrefix: BIN_PREFIX_KERNEL, binScatter: BIN_SCATTER_KERNEL } as const;
type Step = keyof typeof SPECS;

/** `Scene.viewPhase`: no late phase pending, an early phase deferred work to one, the late phase ran (a merge is due). */
const IDLE = 0,
  DEFERRED = 1,
  LATE_DONE = 2;

/** The levels of `bvh` below and including its root (node 0): the BVH dispatches its mesh needs. */
function bvhDepth(bvh: ClusterBvh): number {
  let level = [0];
  let depth = 0;
  while (level.length > 0 && depth < bvh.count) {
    depth++;
    const next: number[] = [];
    for (const node of level) {
      for (let s = 0; s < 8; s++) {
        const child = bvh.children[node * 8 + s]!;
        if (child !== BVH_EMPTY && (child & BVH_LEAF) === 0) next.push(child);
      }
    }
    level = next;
  }
  return depth;
}

class Scene implements ClusterScene {
  readonly compiled: Promise<string[]>;
  readonly buffers: ClusterDrawBuffers;
  private isLost = false;
  private readonly pool: ClusterPool;
  private readonly tables: ClusterTables;
  private readonly kernels: Record<Step, Kernel>;
  private readonly pyramidLayout: unknown;
  /** Bind groups of the pyramids views have brought (by buffer), and of the placeholder. */
  private readonly pyramidGroups = new Map<GpuBuffer, unknown>();
  private readonly own: Record<Exclude<ClusterResource, keyof ClusterTableBuffers | "pyramid">, GpuBuffer>;
  /** Bound when a view has no pyramid (its `OCCLUSION` flag is clear, so it isn't read). */
  private readonly placeholder: GpuBuffer;
  private readonly bins: number;
  /** Each view's group-0 dynamic offsets, one array a step slot. */
  private readonly offsets: (readonly number[])[][];
  private readonly clearGroups: number;
  private readonly viewLive: boolean[];
  private readonly viewPyramid: (GpuBuffer | null)[];
  /** Where each view is in this frame's phases: `IDLE`, `DEFERRED` (an early phase tested a pyramid), `LATE_DONE`. */
  private readonly viewPhase: Uint8Array;
  /** Each view's counters, read back a few frames late (T12, `counters.ts`). */
  private readonly readback: ClusterCounterReadback;
  private readonly binLive: boolean[];
  private readonly freeBins: number[] = [];
  private binTop = 0;
  /** Each mesh's pages in the pool (null: not resident), placed and evicted by `streaming`. */
  private readonly meshPages = new Map<ClusterMeshId, (PoolPage | null)[]>();
  /** Page residency by marks and budget (T18). */
  private readonly streaming: ClusterStreaming;
  /** `readback.marksRead` when `streaming` last took the marks. */
  private marksTaken = 0;
  private readonly meshDepth = new Map<ClusterMeshId, number>();
  private levels = 0;
  private uploaded = false;
  /** The tables' `version` the kernels' bind groups were made for (-1: none yet). */
  private boundVersion = -1;

  constructor(
    private readonly device: GpuDevice,
    private readonly commands: GpuCommands,
    options: ClusterSceneOptions,
  ) {
    const c = options.capacities;
    if (c.views * c.visibleClusters > MAX_VISIBLE_SLOTS) throw new Error(`cluster scene: ${c.views} views × ${c.visibleClusters} visible slots pass the id's ${MAX_VISIBLE_SLOTS}`);
    const factory = options.factory ?? storageBufferFactory(device);
    this.pool = new ClusterPool(device, c.poolBytes, options.factory);
    this.tables = new ClusterTables(device, c, options.factory);
    this.bins = c.bins;
    const views = c.views;

    const storage = (name: string, bytes: number, usage = 0): GpuBuffer => device.createBuffer({ size: Math.max(16, bytes), usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC | usage, label: `cluster ${name}` });
    this.own = {
      params: device.createBuffer({ size: views * SLOTS.PER_VIEW * PARAMS.SLOT_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST, label: "cluster params" }),
      queues: storage("queues", views * QUEUES.PER_VIEW * QUEUE.WORDS * 4),
      dispatch: storage("dispatch", views * QUEUES.PER_VIEW * QUEUE.WORDS * 4, INDIRECT),
      items: storage("items", views * QUEUES.ITEM_QUEUES * c.queueItems * WORK_ITEM.WORDS * 4),
      candidates: storage("candidates", views * c.visibleClusters * VISIBLE.WORDS * 4),
      visible: factory(Math.max(16, views * c.visibleClusters * VISIBLE.WORDS * 4), "cluster visible"),
      bins: storage("bins", views * c.bins * BIN.WORDS * 4),
      args: storage("args", views * c.bins * DRAW_ARGS.WORDS * 4, INDIRECT),
      // Each view's counters, then streaming's marks (`layout.ts`'s `MARKS`).
      counters: storage("counters", (views * COUNTERS.WORDS + marksWords(c.groups)) * 4),
    };
    this.placeholder = device.createBuffer({ size: PYRAMID_FLOATS * 4, usage: BUFFER.STORAGE, label: "cluster pyramid" });

    // Each view's parameter slots and queue headers, written once: they depend only on the view's index.
    const params = new Uint32Array((views * SLOTS.PER_VIEW * PARAMS.SLOT_BYTES) / 4);
    const headers = new Uint32Array(views * QUEUES.PER_VIEW * QUEUE.WORDS);
    const { EARLY, LATE, MERGE } = PHASES;
    const slots: readonly (readonly [slot: number, read: number, write: number, lanes: number, phase: number])[] = [
      [SLOTS.NODES_A, QUEUES.NODES_A, QUEUES.NODES_B, NODE_LANES, EARLY],
      [SLOTS.NODES_B, QUEUES.NODES_B, QUEUES.NODES_A, NODE_LANES, EARLY],
      [SLOTS.CLUSTERS, QUEUES.CLUSTERS, NONE, 1, EARLY],
      [SLOTS.VISIBLE, QUEUES.VISIBLE, NONE, 1, EARLY],
      [SLOTS.LATE_INSTANCES, QUEUES.LATE_INSTANCES, NONE, 1, LATE],
      [SLOTS.LATE_FIRST, QUEUES.LATE_NODES, QUEUES.NODES_A, NODE_LANES, LATE],
      [SLOTS.LATE_NODES_A, QUEUES.NODES_A, QUEUES.NODES_B, NODE_LANES, LATE],
      [SLOTS.LATE_NODES_B, QUEUES.NODES_B, QUEUES.NODES_A, NODE_LANES, LATE],
      [SLOTS.LATE_CLUSTERS, QUEUES.LATE_CLUSTERS, NONE, 1, LATE],
      [SLOTS.LATE_VISIBLE, QUEUES.LATE_VISIBLE, NONE, 1, LATE],
      [SLOTS.MERGE, QUEUES.VISIBLE, NONE, 1, MERGE],
    ];
    this.offsets = [];
    for (let v = 0; v < views; v++) {
      const viewOffsets: number[][] = [];
      for (const [slot, read, write, lanes, phase] of slots) {
        const at = (v * SLOTS.PER_VIEW * PARAMS.SLOT_BYTES + slot * PARAMS.SLOT_BYTES) / 4;
        params[at + PARAMS.VIEW] = v;
        params[at + PARAMS.FIRST_QUEUE] = v * QUEUES.PER_VIEW;
        params[at + PARAMS.READ] = read;
        params[at + PARAMS.WRITE] = write;
        params[at + PARAMS.LANES] = lanes;
        params[at + PARAMS.BINS] = c.bins;
        params[at + PARAMS.FIRST_BIN] = v * c.bins;
        params[at + PARAMS.PHASE] = phase;
        params[at + PARAMS.MARKS] = views * COUNTERS.WORDS;
        viewOffsets[slot] = [at * 4];
      }
      this.offsets.push(viewOffsets);
      for (let q = 0; q < QUEUES.PER_VIEW; q++) {
        const h = (v * QUEUES.PER_VIEW + q) * QUEUE.WORDS;
        const visible = q === QUEUES.VISIBLE || q === QUEUES.LATE_VISIBLE;
        headers[h + QUEUE.FIRST] = visible ? v * c.visibleClusters : (v * QUEUES.ITEM_QUEUES + q) * c.queueItems;
        // The late visible list is placed and given room by the late phase's `CLEAR`.
        headers[h + QUEUE.CAPACITY] = q === QUEUES.LATE_VISIBLE ? 0 : visible ? c.visibleClusters : c.queueItems;
      }
    }
    commands.write(this.own.params, 0, params);
    commands.write(this.own.queues, 0, headers);

    // Pipelines: one module and one group-0 layout a kernel, the pyramid's group-1 layout shared.
    this.pyramidLayout = device.createBindGroupLayout!({ entries: [{ binding: 0, visibility: COMPUTE, buffer: { type: "read-only-storage" } }] });
    const errors: Promise<string[]>[] = [];
    const make = (spec: ClusterKernelSpec): Kernel => {
      const module = device.createShaderModule({ code: spec.code, label: spec.label });
      if (typeof module.getCompilationInfo === "function") {
        errors.push(module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${spec.label} ${m.lineNum}: ${m.message}`)));
      }
      const layout = device.createBindGroupLayout!({
        entries: spec.bindings
          .filter((b) => b.group === 0)
          .map((b) => ({ binding: b.binding, visibility: COMPUTE, buffer: b.kind === "uniform" ? { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAMS.WORDS * 4 } : { type: b.kind === "read" ? "read-only-storage" : "storage" } })),
      });
      const pyramid = spec.bindings.some((b) => b.group === 1);
      const pipelineLayout = device.createPipelineLayout!({ bindGroupLayouts: pyramid ? [layout, this.pyramidLayout] : [layout] });
      const pipeline = device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint: "main" }, label: spec.label });
      return { spec, pipeline, layout, pyramid, group: null };
    };
    this.kernels = Object.fromEntries(Object.entries(SPECS).map(([step, spec]) => [step, make(spec)])) as Record<Step, Kernel>;
    this.compiled = Promise.all(errors).then((e) => e.flat());

    this.clearGroups = Math.ceil(Math.max(c.bins, QUEUES.PER_VIEW) / WORKGROUP);
    this.viewLive = new Array<boolean>(views).fill(false);
    this.viewPyramid = new Array<GpuBuffer | null>(views).fill(null);
    this.viewPhase = new Uint8Array(views);
    this.readback = new ClusterCounterReadback(device, views, marksWords(c.groups));
    const pool = this.pool, tables = this.tables, meshPages = this.meshPages;
    this.streaming = new ClusterStreaming(
      {
        place: (mesh, page, bytes) => {
          const at = pool.addPage(bytes, commands);
          if (!at) return false;
          meshPages.get(mesh)![page] = at;
          tables.setPage(mesh, page, at);
          return true;
        },
        evict: (mesh, page) => {
          const pages = meshPages.get(mesh)!;
          tables.setPage(mesh, page, null);
          pool.removePage(pages[page]!);
          pages[page] = null;
        },
      },
      { groups: c.groups, budgetBytes: options.budgetBytes ?? c.poolBytes },
    );
    this.binLive = new Array<boolean>(c.bins).fill(false);

    const own = this.own;
    this.buffers = {
      get pool() {
        return pool.buffer;
      },
      get clusters() {
        return tables.buffers.clusters;
      },
      get instances() {
        return tables.buffers.instances;
      },
      visible: own.visible,
      args: own.args,
      get version() {
        return pool.version + tables.version;
      },
    };
    device.lost?.then(() => {
      this.isLost = true;
    });
  }

  get lost(): boolean {
    return this.isLost;
  }

  addMesh(mesh: ClusterMesh, pages?: ClusterPageSource): ClusterMeshId | null {
    if (this.isLost) return null;
    const id = this.tables.addMesh(mesh);
    if (id === null) return null;
    this.meshPages.set(id, new Array<PoolPage | null>(mesh.pages.count).fill(null));
    if (!this.streaming.addMesh(id, mesh, this.tables.groupBase(id), pages ?? null)) {
      this.freePages(id);
      this.tables.removeMesh(id);
      return null;
    }
    this.meshDepth.set(id, bvhDepth(mesh.bvh));
    this.levels = Math.max(this.levels, this.meshDepth.get(id)!);
    return id;
  }

  removeMesh(mesh: ClusterMeshId): void {
    if (this.isLost) return;
    this.streaming.removeMesh(mesh);
    this.freePages(mesh);
    this.meshDepth.delete(mesh);
    this.tables.removeMesh(mesh);
    this.levels = 0;
    for (const depth of this.meshDepth.values()) this.levels = Math.max(this.levels, depth);
  }

  setMemoryBudget(bytes: number): void {
    this.streaming.budgetBytes = bytes;
  }

  addInstance(mesh: ClusterMeshId): ClusterInstanceId | null {
    return this.isLost ? null : this.tables.addInstance(mesh);
  }

  setInstance(instance: ClusterInstanceId, state: ClusterInstanceState): void {
    if (!this.isLost) this.tables.setInstance(instance, state);
  }

  setInstanceBins(instance: ClusterInstanceId, camera: ArrayLike<number>, shadow: ArrayLike<number>): void {
    if (!this.isLost) this.tables.setInstanceBins(instance, camera, shadow);
  }

  removeInstance(instance: ClusterInstanceId): void {
    if (!this.isLost) this.tables.removeInstance(instance);
  }

  addBin(): ClusterBinId | null {
    if (this.isLost) return null;
    const bin = this.freeBins.pop() ?? (this.binTop < this.bins ? this.binTop++ : null);
    if (bin !== null) this.binLive[bin] = true;
    return bin;
  }

  removeBin(bin: ClusterBinId): void {
    if (!this.binLive[bin]) return;
    this.binLive[bin] = false;
    this.freeBins.push(bin);
  }

  addView(kind: ClusterViewKind): ClusterViewId | null {
    if (this.isLost) return null;
    const view = this.tables.addView(kind);
    if (view === null || view >= this.viewLive.length) return null;
    this.viewLive[view] = true;
    this.viewPyramid[view] = null;
    this.viewPhase[view] = IDLE;
    this.readback.reset(view);
    return view;
  }

  setView(view: ClusterViewId, state: ClusterViewState): void {
    if (this.isLost || !this.viewLive[view]) return;
    this.tables.setView(view, state);
    this.viewPyramid[view] = state.pyramid ? state.pyramid.buffer : null;
  }

  removeView(view: ClusterViewId): void {
    if (this.isLost || !this.viewLive[view]) return;
    this.viewLive[view] = false;
    this.viewPyramid[view] = null;
    this.viewPhase[view] = IDLE;
    this.tables.removeView(view);
  }

  upload(): void {
    if (this.isLost) return;
    // Streaming first (T18): the marks read back since last frame, then the pages that arrived, within the budget.
    if (this.readback.marksRead !== this.marksTaken) {
      this.marksTaken = this.readback.marksRead;
      this.streaming.marks(this.readback.marks);
    }
    this.streaming.update();
    this.tables.upload(this.commands);
    // Last frame's counters, copied before this frame's culling clears them (ADR 0781 §7: read a few frames late).
    this.readback.request(this.commands, this.own.counters);
    this.uploaded = true;
  }

  encodeEarly(encoder: GpuEncoder, view: ClusterViewId): void {
    if (this.isLost || !this.uploaded || !this.viewLive[view]) return;
    this.bind();
    const k = this.kernels, offsets = this.offsets[view]!, pyramid = this.pyramidGroup(this.viewPyramid[view] ?? this.placeholder);
    const nodesA = offsets[SLOTS.NODES_A]!;
    // With a pyramid, what is behind it is deferred to the late phase (`encodeLate`).
    this.viewPhase[view] = this.viewPyramid[view] ? DEFERRED : IDLE;
    const pass = encoder.beginComputePass();

    this.use(pass, k.clear, nodesA, pyramid);
    pass.dispatchWorkgroups(this.clearGroups, 1);

    const instances = this.tables.instanceCount;
    if (instances > 0) {
      const n = Math.ceil(instances / WORKGROUP), x = Math.min(n, MAX_GROUPS);
      this.use(pass, k.instances, nodesA, pyramid);
      pass.dispatchWorkgroups(x, Math.ceil(n / x));
    }

    for (let level = 0; level < this.levels; level++) {
      const read = level & 1 ? QUEUES.NODES_B : QUEUES.NODES_A;
      this.drain(pass, k.bvh, offsets[level & 1 ? SLOTS.NODES_B : SLOTS.NODES_A]!, pyramid, view, read);
    }

    this.drain(pass, k.clusters, offsets[SLOTS.CLUSTERS]!, pyramid, view, QUEUES.CLUSTERS);
    this.bin(pass, offsets[SLOTS.VISIBLE]!, pyramid, view, QUEUES.VISIBLE);
    pass.end();
  }

  encodeLate(encoder: GpuEncoder, view: ClusterViewId, pyramid: GpuBuffer): void {
    if (this.isLost || !this.viewLive[view] || this.viewPhase[view] !== DEFERRED) return;
    this.viewPhase[view] = LATE_DONE;
    this.bind();
    const k = this.kernels, offsets = this.offsets[view]!, group = this.pyramidGroup(pyramid);
    const instances = offsets[SLOTS.LATE_INSTANCES]!;
    const pass = encoder.beginComputePass();

    this.use(pass, k.clear, instances, group);
    pass.dispatchWorkgroups(this.clearGroups, 1);
    this.drain(pass, k.instances, instances, group, view, QUEUES.LATE_INSTANCES);
    // The first level drains `LATE_NODES` (deferred nodes, late instances' roots) into A; then A and B swap.
    for (let level = 0; level < this.levels; level++) {
      const read = level === 0 ? QUEUES.LATE_NODES : level & 1 ? QUEUES.NODES_A : QUEUES.NODES_B;
      const slot = offsets[level === 0 ? SLOTS.LATE_FIRST : level & 1 ? SLOTS.LATE_NODES_A : SLOTS.LATE_NODES_B]!;
      this.drain(pass, k.bvh, slot, group, view, read);
    }
    this.drain(pass, k.clusters, offsets[SLOTS.LATE_CLUSTERS]!, group, view, QUEUES.LATE_CLUSTERS);
    this.bin(pass, offsets[SLOTS.LATE_VISIBLE]!, group, view, QUEUES.LATE_VISIBLE);
    pass.end();
  }

  encodeMerge(encoder: GpuEncoder, view: ClusterViewId): void {
    if (this.isLost || !this.viewLive[view] || this.viewPhase[view] !== LATE_DONE) return;
    this.viewPhase[view] = IDLE;
    const k = this.kernels, merge = this.offsets[view]![SLOTS.MERGE]!, group = this.pyramidGroup(this.placeholder);
    const pass = encoder.beginComputePass();
    this.use(pass, k.clear, merge, group);
    pass.dispatchWorkgroups(this.clearGroups, 1);
    this.bin(pass, merge, group, view, QUEUES.VISIBLE);
    pass.end();
  }

  argsOffset(view: ClusterViewId, bin: ClusterBinId): number {
    return (view * this.bins + bin) * DRAW_ARGS.WORDS * 4;
  }

  counters(view: ClusterViewId): ClusterViewCounters {
    return this.readback.counters(view);
  }

  dispose(): void {
    this.pool.dispose(this.commands);
    this.tables.dispose(this.commands);
    const buffers = [...Object.values(this.own), this.placeholder];
    this.pyramidGroups.clear();
    const readback = this.readback;
    this.commands.submitted(() => {
      readback.dispose();
      for (const b of buffers) b.destroy();
    });
  }

  /** Frees `mesh`'s pool pages and forgets them. */
  private freePages(mesh: ClusterMeshId): void {
    for (const page of this.meshPages.get(mesh) ?? []) if (page) this.pool.removePage(page);
    this.meshPages.delete(mesh);
  }

  /** The byte offset of view `view`'s queue `queue` dispatch arguments in the dispatch buffer. */
  private dispatchAt(view: ClusterViewId, queue: number): number {
    return ((view * QUEUES.PER_VIEW + queue) * QUEUE.WORDS + QUEUE.DISPATCH_X) * 4;
  }

  /** `ARM` queue `queue` of `view`, then `kernel` drains it with one indirect dispatch (both with the step's `slot`). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private drain(pass: any, kernel: Kernel, slot: readonly number[], pyramid: unknown, view: ClusterViewId, queue: number): void {
    this.use(pass, this.kernels.arm, slot, pyramid);
    pass.dispatchWorkgroups(1, 1);
    this.use(pass, kernel, slot, pyramid);
    pass.dispatchWorkgroupsIndirect(this.own.dispatch, this.dispatchAt(view, queue));
  }

  /** Bins the visible list `queue` of `view` (`ARM`, count, prefix sum and arguments, scatter) with the step's `slot`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private bin(pass: any, slot: readonly number[], pyramid: unknown, view: ClusterViewId, queue: number): void {
    const k = this.kernels;
    this.drain(pass, k.binCount, slot, pyramid, view, queue);
    this.use(pass, k.binPrefix, slot, pyramid);
    pass.dispatchWorkgroups(1, 1);
    this.use(pass, k.binScatter, slot, pyramid);
    pass.dispatchWorkgroupsIndirect(this.own.dispatch, this.dispatchAt(view, queue));
  }

  /** Sets `kernel`'s pipeline and groups on `pass`, with the step's parameter slot. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private use(pass: any, kernel: Kernel, offsets: readonly number[], pyramid: unknown): void {
    pass.setPipeline(kernel.pipeline);
    pass.setBindGroup(0, kernel.group, offsets);
    if (kernel.pyramid) pass.setBindGroup(1, pyramid);
  }

  /** (Re)makes the kernels' bind groups when the tables' buffers are new. */
  private bind(): void {
    if (this.boundVersion === this.tables.version) return;
    this.boundVersion = this.tables.version;
    const tableBuffers = this.tables.buffers;
    const resource = (name: ClusterResource): GpuBuffer => (name in this.own ? this.own[name as keyof Scene["own"]] : tableBuffers[name as keyof ClusterTableBuffers]);
    for (const kernel of Object.values(this.kernels)) {
      const entries = kernel.spec.bindings
        .filter((b) => b.group === 0)
        .map((b) => ({ binding: b.binding, resource: b.kind === "uniform" ? { buffer: resource(b.name), size: PARAMS.WORDS * 4 } : { buffer: resource(b.name) } }));
      kernel.group = this.device.createBindGroup({ layout: kernel.layout, entries, label: kernel.spec.label });
    }
  }

  /** The pyramid's group-1 bind group, made the first time a view brings `buffer`. */
  private pyramidGroup(buffer: GpuBuffer): unknown {
    let group = this.pyramidGroups.get(buffer);
    if (group === undefined) {
      // A renderer that replaces its pyramid leaves the old buffer's group behind: keep only a few.
      if (this.pyramidGroups.size >= 8) this.pyramidGroups.clear();
      group = this.device.createBindGroup({ layout: this.pyramidLayout, entries: [{ binding: 0, resource: { buffer } }], label: "cluster pyramid" });
      this.pyramidGroups.set(buffer, group);
    }
    return group;
  }
}

/**
 * A cluster scene on `device` (Babylon's, or any). `commands` carries its uploads and buffer copies in the frame's
 * order (the renderer's `FrameCommands`; `ImmediateCommands` in tools and tests).
 */
export function createClusterScene(device: GpuDevice, commands: GpuCommands, options: ClusterSceneOptions): ClusterScene {
  return new Scene(device, commands, options);
}
