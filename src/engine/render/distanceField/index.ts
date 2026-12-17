/**
 * The global distance field (ADR 0784 §2–§3): mesh fields and analytic shapes merged into `FIELD_CLIPMAPS` camera
 * clipmaps on the GPU, updated only where something scrolled in or moved, and the WGSL library that traces it. It serves
 * dynamic GI (`render/gi/`), 0783's shadow rays (`render/manyLights/`) and later fog and particles. Raw WebGPU,
 * renderer-neutral, no Babylon. Internal: not public API.
 *
 * README — who owns which file (ADR 0784, Build plan; one writer each):
 *
 * | File | Owner | What |
 * |---|---|---|
 * | `index.ts` (this) | M6 lead | The port: `DistanceField` and the shapes it takes. Contract; changes go through the lead |
 * | `layout.ts`, `layout.test.ts` | M6 lead (T1) | Every GPU record's words and the WGSL generated from them. Contract |
 * | `traceShader.ts` | M6 lead, then T17 (wave 2) | §3's WGSL library: stubs answering unknown until wave 2. Contract |
 * | `shapes.ts` | T6 | Analytic shapes and the heightmap distance, WGSL with a JavaScript mirror |
 * | `clipmapMath.ts` | T7 | Snapping, toroidal addresses, entering bricks, valid boxes, WGSL mirrored |
 * | `atlas.ts` | T8 | The mesh-field atlas: shelf allocation, streaming, the budget |
 * | `instances.ts` | T9 | The CPU instance table: rows, change tracking, still and moving |
 * | `counters.ts` | T13 | Counter readback |
 * | `merge.ts` | T16 (wave 2) | `createDistanceField`: the GPU resources and a frame's uploads and dispatches |
 * | `mergeSchedule.ts` | T16 (wave 2) | The merge's work on the CPU: scrolls, dirty and moving bricks, budget, stash, region cull |
 * | `mergeKernel.ts` | T16 (wave 2) | The merge kernel's WGSL and bindings |
 * | `mergeRules.ts` | T16 (wave 2) | The merge's rules in KSL (encoding, caps, culls), shared by the kernel and tests |
 * | `traceMath.ts` | T17 (wave 2) | A JavaScript march the trace library is tested against |
 *
 * Guards (`engine/tests/babylonImports.test.ts`): nothing here imports Babylon, `render/gi/` or `render/manyLights/`;
 * they import this.
 *
 * Handles (mesh fields) are plain numbers the caller chooses and reuses; every `set…` copies what it is given, so a
 * frame allocates nothing.
 */
import type { MeshField } from "../../models/distanceField/format";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { FieldSize } from "./layout";

export { FIELD_CLIPMAPS, FIELD_SIZES, type FieldSize } from "./layout";

/** What a field is built with (from the tier's GI rules, `gi/giRules.ts`). */
export interface DistanceFieldOptions {
  /** Voxels per axis of each clipmap (D36: 192 High, 256 Ultra, 128 low or for 0783 alone). */
  readonly fieldSize: FieldSize;
  /** Mesh-field atlas pages (`ATLAS_PAGE_SIZE`³ bytes each: 16 MB), at most `MAX_ATLAS_PAGES`. */
  readonly atlasPages: number;
  /** Bricks merged a frame at most (§2 "Budgets"): nearest clipmap first, far clipmaps on alternate frames. */
  readonly bricksPerFrame: number;
  /** Bricks the stash pool holds (§2 "Moving objects"; 16,384 is about 8 MB). */
  readonly stashBricks: number;
  /** Rows of the instance table. */
  readonly instances: number;
  /** Mesh fields registered at once (rows of the field-entry table). */
  readonly meshFields: number;
  /** The most steps a ray takes (`fieldSteps`). */
  readonly steps: number;
}

/**
 * What the field reads from the instance table each frame (`instances.ts`'s `FieldInstanceTable` implements it): rows
 * in `layout.ts`'s `INSTANCE` layout and what changed since the field last took them. Typed arrays and counts, so
 * reading it allocates nothing.
 */
export interface FieldInstanceSource {
  /** Rows the table holds. */
  readonly capacity: number;
  /** The rows (`capacity × INSTANCE.WORDS` words) as floats and as words, views of one buffer. */
  readonly f32: Float32Array;
  readonly u32: Uint32Array;
  /** Rows written since the last `takeChanges`, each once, in `changed[0 … changedCount)`. */
  readonly changed: Uint32Array;
  readonly changedCount: number;
  /**
   * World boxes (min xyz, max xyz) whose still content must re-merge from scratch: a still instance added, removed or
   * teleported (its old and its new box), and the box a moving instance settled in when it became still again.
   */
  readonly dirtyBoxes: Float32Array;
  readonly dirtyBoxCount: number;
  /** Rows of the instances moving now (`INSTANCE_FLAGS.MOVING`), in `moving[0 … movingCount)`. */
  readonly moving: Uint32Array;
  readonly movingCount: number;
  /** Marks this frame's changes and dirty boxes as taken (the moving list stays: it is state, not a change). */
  takeChanges(): void;
}

/** One frame of the field: where it is centred and whether history is void. */
export interface DistanceFieldFrame {
  /** The world position the clipmaps centre on (the first camera with the pass, §8). */
  readonly eye: ArrayLike<number>;
  /** A camera cut or teleport: every brick is invalid and rebuilds over the next frames, nearest first. */
  readonly cut: boolean;
  /**
   * The render origin's move since the last frame, metres (new − old; ADR 0786 §3.2), when it rebased: `eye` and the
   * instance rows are in the new render space. The clipmaps move with it (no re-merge where their period allows).
   */
  readonly originShift?: ArrayLike<number> | null;
  /**
   * Read the GPU counters back (only while something shows them: the Profiler, a debug view). Needs `afterSubmit`: the
   * readback maps its buffer once the frame is submitted.
   */
  readonly readCounters?: boolean;
  /** Calls `done` once the frame's work is submitted (the renderer's frame hook). */
  readonly afterSubmit?: (done: () => void) => void;
}

/** A terrain heightmap in the field (`INSTANCE_SOURCE.HEIGHTMAP`; `layout.ts`' `HEIGHTMAP` says its local space). */
export interface FieldHeightmap {
  /** Heights, row-major, x fastest: `columns × rows` (2 at least each). */
  readonly heights: Float32Array;
  readonly columns: number;
  readonly rows: number;
  /** The spacing of samples, local units. */
  readonly cell: number;
}

/**
 * The resources the trace library binds (`traceShader.ts`'s `FIELD_TRACE_BINDINGS` says where): the clipmap textures
 * (`r8unorm` 3D, mips 0–2), a linear sampler and the uniform block (`layout.ts`'s `FieldUniforms`). Texture and sampler
 * are the device's own objects (GPUTextureView, GPUSampler), opaque here.
 */
export interface DistanceFieldBindings {
  readonly clipmaps: readonly unknown[];
  readonly sampler: unknown;
  readonly uniforms: GpuBuffer;
  /** The counters (`layout.ts`' `FieldCounters`, read-write storage): the library adds its rays while they're read. */
  readonly counters: GpuBuffer;
  /** Bumped whenever any of the above is replaced, so callers rebuild their bind groups. */
  readonly version: number;
}

/**
 * The frame's merge (§2), for a pass that follows the same bricks (wave 3: GI's voxel surface, §4): the bricks whose
 * distance changed, by clipmap, and the resources an instance's distance reads (`instanceDistance.ts`' globals).
 * Buffers and textures are the device's own objects; one object, updated in place.
 */
export interface DistanceFieldMerge {
  /** The field's frame these bricks were merged in, and its latest frame: equal when this frame merged bricks. */
  readonly frame: number;
  readonly latest: number;
  /** The `BRICK` records (`layout.ts`), grouped by clipmap: `clipmapBricks[k]` from `clipmapFirst[k]`. */
  readonly bricks: GpuBuffer;
  readonly clipmapFirst: Uint32Array;
  readonly clipmapBricks: Uint32Array;
  /** Brick-instance pairs (rows) each `BRICK` lists. */
  readonly pairs: GpuBuffer;
  /** Each clipmap's minimum corner in voxels (x, y, z a clipmap) and voxel (world units). */
  readonly origins: Int32Array;
  readonly voxels: Float32Array;
  readonly instances: GpuBuffer;
  readonly entries: GpuBuffer;
  readonly heightmaps: GpuBuffer;
  readonly heights: GpuBuffer;
  readonly atlasPages: readonly unknown[];
  readonly sampler: unknown;
  /** Bumped whenever a buffer or page above is replaced, so callers rebuild their bind groups. */
  readonly version: number;
}

/** The field's counters (§11), read back a few frames late; zeros until they arrive. One object, updated in place. */
export interface DistanceFieldCounters {
  /** Instances in the field this frame, and those whose mesh has no resident field (left out, with a warning once). */
  readonly instances: number;
  readonly instancesWithoutField: number;
  /** Atlas bytes in use, and mesh fields dropped to their mip or out by the budget. */
  readonly atlasBytes: number;
  readonly meshesAtMip: number;
  readonly meshesDropped: number;
  /** Bricks merged, stashed, restored, and left pending for later frames. */
  readonly bricksMerged: number;
  readonly bricksStashed: number;
  readonly bricksRestored: number;
  readonly bricksPending: number;
  /** Brick-instance pairs the GPU tested and kept. */
  readonly pairsTested: number;
  readonly pairsKept: number;
  /** Rays traced (shadow and radiance), unknown, missed; mean steps a ray. */
  readonly raysShadow: number;
  readonly raysRadiance: number;
  readonly raysUnknown: number;
  readonly raysMissed: number;
  readonly meanSteps: number;
}

/**
 * One device's global distance field: the port the frame graph's task (`babylon/distanceFieldTask.ts`, wave 2) calls.
 * Once a frame, before the first camera's passes: `encodeFrame`.
 */
export interface DistanceField {
  /** The kernels' compile errors, once compiled (empty when they compiled). */
  readonly compiled: Promise<string[]>;
  /** The device was lost: every call does nothing and the owner builds a new field. */
  readonly lost: boolean;

  /** The instance table the field reads each frame (set once; the feed writes into it). */
  setInstances(table: FieldInstanceSource): void;
  /**
   * The field of mesh `mesh` (the caller's number for it, a `FIELD_ENTRY` row: below `meshFields`), copied; null
   * forgets it. It is uploaded into the atlas when an instance of it first comes within the field, dropped when the
   * last leaves (Lumen's streaming, §2).
   */
  setMeshField(mesh: number, field: MeshField | null): void;
  /** Heightmap `index` (an `INSTANCE_SOURCE.HEIGHTMAP` index, below 64), copied; null forgets it. */
  setHeightmap(index: number, map: FieldHeightmap | null): void;

  /**
   * Records the frame's update into `encoder` (outside a pass): the clipmaps scroll toward `frame.eye`, entering and
   * dirty bricks re-merge (at most `bricksPerFrame`), bricks under moving instances rebuild from their stash.
   */
  encodeFrame(encoder: GpuEncoder, frame: DistanceFieldFrame): void;

  /** What the trace library binds. */
  readonly bindings: DistanceFieldBindings;
  /** The frame's merge, for passes that follow its bricks. */
  readonly merge: DistanceFieldMerge;
  /** The latest counters. */
  readonly counters: DistanceFieldCounters;
  /** Voxels per axis of each clipmap. */
  readonly fieldSize: number;
  /**
   * Each brick's state for the `fieldUpdate` view (`mergeSchedule.ts`' `BRICK_STATE` bits: merged this frame, stashed,
   * not yet valid, stale), clipmap after clipmap, `(fieldSize / BRICK_VOXELS)³` words each, into `out`; returns the
   * words written.
   */
  brickStates(out: Uint32Array): number;

  dispose(): void;
}
