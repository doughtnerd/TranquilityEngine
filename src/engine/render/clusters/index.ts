/**
 * GPU-culled clusters (ADR 0781 §3–§8): the renderer-neutral cluster pipeline, raw WebGPU, no Babylon. Its port is
 * `ClusterScene`: the Babylon side (`render/babylon/clusterDraws.ts`, wave 2) registers meshes, instances, bins and
 * views, records the culling into its encoders (`encodeEarly`, `encodeLate`) and draws each bin indirectly from the
 * arguments the GPU wrote. Internal: not public API.
 *
 * README — who owns which file (ADR 0781, Build plan; one writer each):
 *
 * | File | Owner | What |
 * |---|---|---|
 * | `index.ts` (this) | M3 lead | The port: `ClusterScene` and the shapes it takes. Contract; changes go through the lead |
 * | `layout.ts`, `layout.test.ts` | M3 lead | Every GPU record's words and the WGSL generated from them. Contract |
 * | `pool.ts`, `tables.ts`, tests | T4 (wave 1) | The geometry pool (ranges, page uploads, capacity) and the CPU tables uploaded where they changed |
 * | `culling.ts`, `kernels/*.ts` | T5 (wave 1), then T13 (wave 3) | `createClusterScene` and the kernels: instances, BVH levels, clusters, binning; one phase, then two |
 * | `counters.ts` | T12 (wave 2) | Counter readback into `RenderStats` |
 * | `depthDraw.ts` | T14 (wave 3) | The depth-only shadow draw; T14 adds views through this port only |
 * | `idPass.ts` | T15 (wave 3) | The `r32uint` id pass |
 * | `streaming.ts` | T18 (wave 4) | Residency, marks, eviction |
 * | `babylon/` (none yet) | — | Only a `babylon/` subfolder here may import Babylon |
 *
 * Elsewhere in wave 1: T1 `models/clusters/build.ts`; T2 `models/clusters/hierarchy.ts`, `pages.ts`; T3
 * `models/clusters/clusterFile.ts`; T6 `scene/importSettings.ts`, `scene/clusters/types.ts`; T7
 * `models/lod/workerGenerator.ts`, `models/lod/cache.ts`. The mesh data contract is `models/clusters/types.ts`.
 *
 * Handles (meshes, instances, bins, views) are plain numbers the scene hands out and reuses once released, so a frame
 * allocates nothing. Every `set…` copies what it's given; callers may reuse their arrays and state objects.
 */
import type { ClusterPageSource } from "../../models/clusters/pageSource";
import type { ClusterMesh } from "../../models/clusters/types";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { BufferFactory, GpuBuffer } from "../gpuKernels/webgpu";

export { createClusterScene } from "./culling";
export { MAX_PLANES, MAX_VISIBLE_SLOTS, NO_BIN } from "./layout";
/**
 * For another module's raw depth draws of a view's visible clusters (ADR 0782 T25: the virtual shadow maps' cluster
 * pairs, `render/vsm/clusterPairs.ts`): the records' WGSL, a draw's argument record (`drawIndirect`'s, one per view and
 * bin at `ClusterScene.argsOffset`), the vertices a cluster's draw runs, and the pulled vertex stage (`clusterPull`).
 */
export { clusterWgsl, CLUSTER_DRAW_VERTICES, DRAW_ARGS as CLUSTER_DRAW_ARGS } from "./layout";
export { clusterPullWgsl, CLUSTER_DRAW_BINDINGS, CLUSTER_DRAW_LAYOUT } from "./vertexPull";

/**
 * Fixed capacities, set per quality tier (ADR 0781 §3). A table never grows past its capacity: what doesn't fit is
 * refused (an `add…` returns null) or, on the GPU, dropped and counted (`ClusterViewCounters.dropped…`).
 */
export interface ClusterCapacities {
  /** Cluster instances, ≤ 250,000 budgeted. */
  readonly instances: number;
  /** Cluster records of every resident mesh together (2 million budgeted, about 128 MB at 64 bytes). */
  readonly clusters: number;
  /** BVH nodes of every resident mesh together (8 slots each). */
  readonly nodes: number;
  /** Groups of every resident mesh together. */
  readonly groups: number;
  /** Bins (material × pass kind × winding) in the scene. */
  readonly bins: number;
  /** Bin-map entries: the surface slots of every instance together. */
  readonly binMapEntries: number;
  /** Views at once (the camera, cascades). */
  readonly views: number;
  /** Visible-cluster slots per view (131,072 budgeted for the main view); all views together ≤ `MAX_VISIBLE_SLOTS`. */
  readonly visibleClusters: number;
  /** Items each work queue of a view holds (BVH nodes or clusters waiting to be tested). */
  readonly queueItems: number;
  /** The geometry pool's bytes (256 MB, 512 MB, 1 GB by tier); at most the device's `maxStorageBufferBindingSize`. */
  readonly poolBytes: number;
}

/** What `createClusterScene` (in `culling.ts`) takes. */
export interface ClusterSceneOptions {
  readonly capacities: ClusterCapacities;
  /** Resident page bytes to stay under (the tier's `clusterMemory`; default `capacities.poolBytes`). `setMemoryBudget` changes it. */
  readonly budgetBytes?: number;
  /**
   * Makes the buffers a draw binds (`ClusterDrawBuffers`), so the renderer can wrap them (Babylon `StorageBuffer`s).
   * Default: plain storage buffers on the device.
   */
  readonly factory?: BufferFactory;
}

/** A mesh registered with `addMesh`. */
export type ClusterMeshId = number;
/** An instance registered with `addInstance`. */
export type ClusterInstanceId = number;
/** A bin registered with `addBin`. */
export type ClusterBinId = number;
/** A view registered with `addView`. */
export type ClusterViewId = number;

/** Which column of an instance's bins a view draws with: camera views the material bins, shadow views the caster bins. */
export type ClusterViewKind = "camera" | "shadow";

/**
 * An instance's state, as `setInstance` copies it. Matrices are column-major 4 × 4 (16 numbers), model to world.
 */
export interface ClusterInstanceState {
  /** This frame's model-to-world matrix. */
  readonly world: ArrayLike<number>;
  /** Last frame's (equal to `world` on the first frame), for motion vectors. */
  readonly previous: ArrayLike<number>;
  /** The lightmap scale (u, v) and offset (u, v), ADR 0690; `[1, 1, 0, 0]` without a lightmap. */
  readonly scaleOffset: ArrayLike<number>;
  /** It casts shadows (shadow views skip it otherwise). */
  readonly casts: boolean;
  /** Depth may hide it (false for an instance that must always draw, e.g. one the camera is inside). */
  readonly occludable: boolean;
  /** Drawn by something else this frame (its impostor, ADR 0781 §7); culled at once. */
  readonly hidden: boolean;
  /** Its world matrix mirrors (negative determinant): its surfaces use the mirrored bins. */
  readonly mirrored: boolean;
  /** Its layer bits (a view draws it when they share one). */
  readonly layers: number;
}

/** A view's depth pyramid (`visibility/gpuCulling.ts`'s `PYRAMID_KERNEL` layout, 512 × 256 and its levels in one f32 buffer). */
export interface ClusterPyramid {
  readonly buffer: GpuBuffer;
  /** World to clip as the pyramid's depth was drawn (column-major, 16). */
  readonly clip: ArrayLike<number>;
}

/** A view's state, as `setView` copies it each frame (the error rule: `layout.ts`'s `VIEW`). */
export interface ClusterViewState {
  /** Inward planes, 4 numbers each (normal, distance), at most `MAX_PLANES`. */
  readonly planes: ArrayLike<number>;
  /** World to clip this frame (column-major, 16). */
  readonly clip: ArrayLike<number>;
  /** The eye's world position (3). */
  readonly eye: ArrayLike<number>;
  /** An orthographic view (a sun cascade): the error divides by no distance. */
  readonly orthographic: boolean;
  /**
   * Pixels per unit of error at distance 1: the internal viewport height × `projection[1][1] / 2` (perspective), or the
   * viewport height ÷ the view's height in world units (orthographic; a cascade's texel count over its extent).
   */
  readonly pixelScale: number;
  /** The threshold in pixels: 1 × the tier's LOD bias (`clusterPixelError`). */
  readonly pixelError: number;
  /** The near distance the error's distance is clamped to. */
  readonly near: number;
  /** The smallest projected size to draw, ADR 0710 (0: none). */
  readonly minSize: number;
  /** Layer bits drawn. */
  readonly layers: number;
  /** The pyramid to test occlusion against, or null for none (cascades, the first frame). */
  readonly pyramid: ClusterPyramid | null;
}

/** The buffers a bin's draw binds as its extra bind group (ADR 0781 §8), the vertex stage's 4 storage buffers. */
export interface ClusterDrawBuffers {
  /** The geometry pool (`array<u32>`): vertex records, colours, indices. */
  readonly pool: GpuBuffer;
  /** Cluster records (`array<Cluster>`). */
  readonly clusters: GpuBuffer;
  /** Instance records (`array<ClusterInstance>`). */
  readonly instances: GpuBuffer;
  /** Visible clusters of every view (`array<ClusterVisible>`); a draw's `instance_index` indexes it. */
  readonly visible: GpuBuffer;
  /** Indirect draw arguments (`array<ClusterDrawArgs>`, INDIRECT usage), one record per view and bin. */
  readonly args: GpuBuffer;
  /** Bumped whenever any buffer above is replaced, so the renderer rebuilds its bind groups. */
  readonly version: number;
}

/** A view's counters, read back a few frames late (zeros until they arrive; T12 reads them into `RenderStats`). */
export interface ClusterViewCounters {
  readonly visibleInstances: number;
  readonly visibleClusters: number;
  readonly triangles: number;
  readonly testedClusters: number;
  /** Work dropped because a queue or the visible list was full (raise the tier's capacities). */
  readonly droppedNodes: number;
  readonly droppedClusters: number;
  readonly droppedVisible: number;
}

/**
 * One device's cluster meshes, instances, bins and views, and the culling that fills each view's bins. The port the
 * Babylon side calls (ADR 0781 §8). Each frame a view runs `encodeEarly` (against the pyramid it was given, last frame's)
 * and, with a pyramid, `encodeLate` once the early draws are in the depth and `encodeMerge` after the late draws.
 */
export interface ClusterScene {
  /** The kernels' compile errors, once compiled (empty when they compiled). */
  readonly compiled: Promise<string[]>;
  /** The device was lost: every call does nothing and the owner builds a new scene. */
  readonly lost: boolean;

  /**
   * Registers `mesh`: its cull data goes into the tables, its pages into the pool by need and budget
   * (`streaming.ts`, ADR 0781 §6). Pages come from `pages`, else `mesh.pageSource` (a file opened by range,
   * `models/clusters/pageSource.ts`), else `mesh.pageBytes`; with those in memory its root pages are placed now and as
   * many more as the budget has room for. Null when it doesn't fit the capacities or its roots don't fit the pool: the caller draws it
   * classically.
   */
  addMesh(mesh: ClusterMesh, pages?: ClusterPageSource): ClusterMeshId | null;
  /** Releases a mesh and its pages. Its instances must have been removed. */
  removeMesh(mesh: ClusterMeshId): void;

  /** An instance of `mesh` (hidden and with no bins until set). Null when the instance table is full. */
  addInstance(mesh: ClusterMeshId): ClusterInstanceId | null;
  /** Copies `state` into the instance's row (uploaded at the next `upload`). */
  setInstance(instance: ClusterInstanceId, state: ClusterInstanceState): void;
  /**
   * Each surface slot's bins: `camera[s]` in camera views and `shadow[s]` in shadow views (`NO_BIN`: not drawn there),
   * one entry per surface of its mesh. A mirrored instance gets mirrored bins.
   */
  setInstanceBins(instance: ClusterInstanceId, camera: ArrayLike<number>, shadow: ArrayLike<number>): void;
  removeInstance(instance: ClusterInstanceId): void;

  /** A bin (one material, pass kind and winding; the renderer keeps what it means and draws them in its order). Null when full. */
  addBin(): ClusterBinId | null;
  /** Releases a bin; instances must no longer name it. */
  removeBin(bin: ClusterBinId): void;

  /** A view of `kind`. Null when full. */
  addView(kind: ClusterViewKind): ClusterViewId | null;
  /** Copies `state` for this frame. */
  setView(view: ClusterViewId, state: ClusterViewState): void;
  removeView(view: ClusterViewId): void;

  /** Resident page bytes to stay under from now on (pages over it are evicted as marks allow). */
  setMemoryBudget(bytes: number): void;

  /**
   * Writes what changed since the last call (tables, pages) through the device's queue, after streaming has taken the
   * latest marks and placed the pages that arrived. Once a frame, before any encode.
   */
  upload(): void;
  /**
   * Records `view`'s culling and binning into `encoder` (outside a pass): instances, BVH levels, clusters against the
   * view's pyramid as given, then each bin's arguments. Draws of the view's bins read them after this.
   */
  encodeEarly(encoder: GpuEncoder, view: ClusterViewId): void;
  /**
   * Records `view`'s late phase (ADR 0781 §4, two-phase occlusion) into `encoder`: what the early phase found behind its
   * pyramid, and only that, tested against `pyramid` (rebuilt from the depth the early phase's draws are in, through this
   * frame's view), then binned: until `encodeMerge`, each bin's arguments draw only the late phase's clusters, for a pass
   * over the same depth. Records nothing when this frame's early phase of `view` had no pyramid (nothing was deferred).
   */
  encodeLate(encoder: GpuEncoder, view: ClusterViewId, pyramid: GpuBuffer): void;
  /**
   * Records the merge of `view`'s two phases (after the late phase's draws): each bin's arguments draw both phases'
   * clusters from then on, so a later pass draws each bin once. Records nothing unless the late phase ran this frame (then
   * the early phase's arguments already draw everything).
   */
  encodeMerge(encoder: GpuEncoder, view: ClusterViewId): void;

  /** The buffers draws bind. */
  readonly buffers: ClusterDrawBuffers;
  /** The byte offset in `buffers.args` of `bin`'s arguments in `view`. */
  argsOffset(view: ClusterViewId, bin: ClusterBinId): number;
  /** `view`'s latest counters (one object per view, updated in place). */
  counters(view: ClusterViewId): ClusterViewCounters;

  dispose(): void;
}
