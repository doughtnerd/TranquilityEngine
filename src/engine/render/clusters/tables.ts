/**
 * The cluster pipeline's CPU tables (ADR 0781 §3): mesh records, BVH node slots, groups and clusters (per mesh, when it
 * loads; residency with pages), instances (a row when one changes), bin maps and views (a row a frame), kept in typed
 * arrays and uploaded where they changed, as `visibility/gpuCulling.ts`'s tables. Records are `layout.ts`'s; indices are
 * made global here. Fixed capacities: an `add…` that doesn't fit returns null. A still scene uploads nothing. Raw WebGPU,
 * no Babylon. Internal: not public API.
 *
 * Wave-1 task T4 fills this file. Until then the constructor throws "not built".
 *
 * Packing a cluster mesh: each `ClusterMesh` table goes to its GPU record (`MESH`, `NODE_SLOT`, `GROUP`, `CLUSTER`) with
 * the mesh's bases added to node, group, cluster and page indices. A cluster's pool addresses come from its group's
 * page (`setPage`): `VERTEX = page.word + vertexOffset × 8`, `COLOR = page.word + vertices × 8 + vertexOffset` (or
 * `NONE`), `INDEX = (page.word + vertices × (8 + colours)) × 4 + indexOffset`. `FINER_RESIDENT` is set on a cluster when
 * its `refined` group's page is resident, `GROUP_FLAGS.RESIDENT` on a group when its own is. An instance's world box and
 * `ERROR_SCALE` are computed from its matrix and its mesh's bounds.
 */
import type { ClusterMesh } from "../../models/clusters/types";
import type { GpuCommands } from "../gpuKernels/commands";
import type { BufferFactory, GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterCapacities, ClusterInstanceState, ClusterViewKind, ClusterViewState } from "./index";
import type { PoolPage } from "./pool";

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

export class ClusterTables {
  /**
   * Tables on `device` sized by `capacities` (instances, clusters, nodes, groups, views, bin-map entries: one per
   * instance surface, in ranges from a `RangeAllocator`). `factory` makes the buffers draws bind (clusters, instances);
   * default plain storage.
   */
  constructor(device: GpuDevice, capacities: ClusterCapacities, factory?: BufferFactory) {
    void device;
    void capacities;
    void factory;
    throw new Error("ClusterTables: not built (ADR 0781 wave 1, T4)");
  }

  /** The buffers, valid after the first `upload`. */
  get buffers(): ClusterTableBuffers {
    throw new Error("not built");
  }

  /** Bumped whenever a buffer is replaced (bind groups rebuild). */
  get version(): number {
    throw new Error("not built");
  }

  /** Instance rows in use (the highest handed out plus one): the instance pass's item count. */
  get instanceCount(): number {
    throw new Error("not built");
  }

  /**
   * Adds `mesh`'s records, every page not resident (its clusters' addresses `NONE`). Null when its nodes, groups or
   * clusters don't fit. Indices it returns are the mesh's handle.
   */
  addMesh(mesh: ClusterMesh): number | null {
    void mesh;
    throw new Error("not built");
  }

  /**
   * Page `page` of `mesh` is now at `at` in the pool, or not resident (null): rewrites its clusters' addresses, its
   * groups' `RESIDENT` flag and the `FINER_RESIDENT` bit of the clusters refined from its groups.
   */
  setPage(mesh: number, page: number, at: PoolPage | null): void {
    void mesh;
    void page;
    void at;
    throw new Error("not built");
  }

  /** Frees a mesh's records. */
  removeMesh(mesh: number): void {
    void mesh;
    throw new Error("not built");
  }

  /** A row for an instance of `mesh` (`HIDDEN`, no bins). Null when full. */
  addInstance(mesh: number): number | null {
    void mesh;
    throw new Error("not built");
  }

  setInstance(instance: number, state: ClusterInstanceState): void {
    void instance;
    void state;
    throw new Error("not built");
  }

  /** Each surface slot's camera and shadow bins (`NO_BIN`: none). */
  setInstanceBins(instance: number, camera: ArrayLike<number>, shadow: ArrayLike<number>): void {
    void instance;
    void camera;
    void shadow;
    throw new Error("not built");
  }

  removeInstance(instance: number): void {
    void instance;
    throw new Error("not built");
  }

  /** A view row of `kind` (its `BIN_SET`). Null when full. */
  addView(kind: ClusterViewKind): number | null {
    void kind;
    throw new Error("not built");
  }

  /** Writes `view`'s row: planes, matrices, the error terms; `VISIBLE_FIRST` and the other regions are the view's index × capacity. */
  setView(view: number, state: ClusterViewState): void {
    void view;
    void state;
    throw new Error("not built");
  }

  removeView(view: number): void {
    void view;
    throw new Error("not built");
  }

  /** Writes what changed through `commands`. True when a buffer was replaced. */
  upload(commands: GpuCommands): boolean {
    void commands;
    throw new Error("not built");
  }

  /** Destroys the buffers once recorded work that reads them is submitted. */
  dispose(commands: GpuCommands): void {
    void commands;
    throw new Error("not built");
  }
}
