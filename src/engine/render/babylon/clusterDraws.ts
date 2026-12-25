/**
 * Cluster bins as draws (ADR 0781 §3–§5, §8): the Babylon side of `render/clusters/`. Renderers whose model meshes were
 * built into clusters draw, in a game camera's view, through one carrier mesh per bin instead of their classic meshes.
 *
 * **A bin** is one material (a PBR one, of the opaque or cutout queue), its receive-shadows and fog settings, its layer,
 * its lightmap atlas, its winding and the vertex streams its meshes carry. Its **carrier** is a Babylon mesh with the
 * material and next to no geometry: its draw is one `drawIndirect` of `CLUSTER_DRAW_VERTICES` vertices per visible
 * cluster, from the arguments the culling wrote for the bin in the view (`ClusterScene.argsOffset`), with
 * `instance_index` a slot of the visible list. The material's cluster variant (`clusterVertexPull.ts`) reads every vertex
 * from the cluster buffers, bound in group 3 as Babylon `StorageBuffer`s wrapping the scene's buffers. A carrier draws in
 * both of a view's passes, the geometry (depth, normals, velocity) pass and the main pass, as any mesh the view lists:
 * the mesh feature lists the carriers in each view that draws clusters (`meshes.ts`).
 *
 * **The arguments** are the GPU's: before each carrier draw its draw context is armed with the scene's argument buffer
 * and the bin's offset in the camera's view, and without Babylon's own CPU arguments (`_indirectDrawData`), so its
 * `setIndirectData` writes nothing over them. A draw context releases its indirect buffer when it is disposed (a material
 * change resets a mesh's draw caches), which would destroy the scene's: the engine's buffer manager is told to leave it
 * be. A carrier drawn by a camera that has no cluster view this frame (a probe capture drawing the whole scene) gets
 * arguments of zero instances.
 *
 * **Two-phase occlusion** (ADR 0781 §4; Karis, Stubbe, Wihlidal, "Nanite: A Deep Dive", SIGGRAPH 2021; Bevy
 * `visibility_buffer_raster_node.rs:106-200`), per view, all into the same per-view region of `visible` and arguments,
 * each step after the draws that read the one before (GPU order):
 * 1. **Early** (`encode`, once a frame into Babylon's upload encoder, submitted before the frame's draws): instances, BVH,
 *    clusters and binning, against the pyramid holding last frame's depth. What is behind it, and only that, is deferred.
 *    The geometry pass draws the bins.
 * 2. **Late** (`clusterViewDepthDrawn`, after the geometry pass): the pyramid is rebuilt from the depth just drawn and the
 *    deferred work tested against it; the late pass (`addClusterLatePass`, between the geometry pass and its write-back)
 *    draws the bins again, now holding only what the late phase found, into the geometry pass's targets.
 * 3. **Merge** (after the late pass): the pyramid is rebuilt once more, for next frame's early phase and the instance
 *    culling's (ADR 0740), and each bin made to hold both phases' clusters, which the render pass draws once.
 *
 * **The pyramid** is the instance culling's (`GpuCulling.pyramid`) when that culling tests the same camera's view
 * (`depthPyramidOf`): one pyramid of the view, built by `viewDepthDrawn` after the geometry pass and again here after the
 * late pass. A view the instance culling doesn't test (a second camera) builds its own (`PYRAMID_KERNEL`, the same
 * kernel). Either is built over the texels the camera drew into (`drawnRect`): with dynamic resolution, the upscaler's
 * sub-rectangle of a depth allocated at the max scale (ADR 0780 §2.1), so the tests' clip space spans exactly the view
 * at every scale. Occlusion follows the tier's `occlusionBuffer` and the view's own switch, as the instance culling's:
 * off, clusters are culled by the planes and the error alone, in one phase.
 *
 * **The error's pixels** are the view's internal (render) resolution, which the upscaler draws below the output (ADR 0780;
 * ADR 0781 §4.4): the height a carrier last drew at, measured as it draws (its camera's viewport on the target bound).
 *
 * **The cluster scene** (its ≈20 MB of per-view buffers and its kernels) is made when a renderer first qualifies
 * (`acquire`), so a scene that never draws a cluster mesh (thumbnails, previews, WebGPU games without them) never makes
 * it. Views draw clusters once its kernels compiled; until then, and wherever it can't, renderers draw classic.
 *
 * **Shadows** (ADR 0781 §7, wave 3): the cluster scene comes with the scene's cluster shadows (`clusterShadows.ts`), which
 * draw instances that cast (`ClusterDrawn.setCasts`) into the sun's cascades from their shadow bins (`shadowBin`). An
 * instance can cast through clusters only when each surface has one (a cutout whose alpha reads the second UV set
 * hasn't): else it casts its classic levels. Mirrored instances use the same shadow bins (the depth draw culls no face).
 * Before each upload the casters are settled as kept cascades need them (ADR 0741, as `meshBatches.ts`'s `settle`): one
 * that moved within its settle frames names the moving shadow bins and stands among the cache's movers; one that stands
 * still names the still bins, and where it came or went is noted. While no view draws clusters the instances aren't
 * uploaded, so the cluster shadows draw nothing and every caster casts classic.
 *
 * Relies on Babylon internals (`_device`, `_uploadEncoder`, `_renderEncoder`, `_endCurrentRenderPass`, the draw
 * context's indirect fields and `indirectDrawOffset` of our patch, the buffer manager's `releaseBuffer`): re-check on
 * each Babylon upgrade. Not public API (ADR 0010).
 */
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Sink } from "./refill";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.registerInstancedBuffer
import type { Scene } from "@babylonjs/core/scene.js";
import { Mat4 } from "../../core/mat4";
import type { ClusterMesh } from "../../models/clusters/types";
import { CLUSTER_STREAM } from "../../models/clusters/types";
import type { NodePose } from "../../scene/models";
import { createClusterScene, NO_BIN, type ClusterBinId, type ClusterCapacities, type ClusterInstanceState, type ClusterPyramid, type ClusterScene, type ClusterViewState } from "../clusters";
import { clusterStatsOf, gatherClusterStats } from "../clusters/counters";
import { CLUSTER_DRAW_VERTICES } from "../clusters/layout";
import { FrameCommands, type GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import { Graphics } from "../Graphics";
import { CASCADE_SETTLE_FRAMES, settleAgain } from "../lights/cachedCascade";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { transformAabb } from "../visibility/bounds";
import { PYRAMID_KERNEL, PyramidSource, type DepthRect } from "../visibility/gpuCulling";
import { levelHeight, levelWidth, PYRAMID_FLOATS } from "../visibility/pyramid";
import type { VisibilityView } from "../visibility/types";
import { drawnHeight } from "./drawnSize";
import { ClusterShadows, type ClusterShadowDevice } from "./clusterShadows";
import { markClusterCarrier, type ClusterDrawStorage } from "./clusterVertexPull";
import { depthPyramidOf, drawnRect, watchDrawnViewports } from "./gpuDraws";
import { setMeshLayer } from "./layerMasks";
import { markLightmapSource } from "./lightmapPlugin";
import type { DrawableId } from "../feature/ids";
import { meshOfDrawable } from "./drawableIds";

/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x100;

/**
 * The default capacities (ADR 0781 §3, the High tier's). The pool may grow to the largest tier's memory, capped by the
 * device's binding size; how much of it holds pages is the tier's `clusterMemory` (streaming's budget, ADR 0781 §6).
 */
const CAPACITIES: ClusterCapacities = {
  instances: 262_144,
  clusters: 2_097_152,
  nodes: 262_144,
  groups: 262_144,
  bins: 1024,
  binMapEntries: 1_048_576,
  // The cameras', four cascades', a cluster-caster view per virtual shadow view (ADR 0782 T25), and up to eight point and
  // spot light faces a frame (ADR 0781 wave 5, `clusterShadows.ts`'s pool; a face over the pool draws classic). About 8 MiB
  // of culling buffers each (items 6, candidates 1, visible 1): the eight faces' views cost about 64 MiB more.
  views: 16,
  visibleClusters: 131_072,
  queueItems: 131_072,
  poolBytes: 4096 * 1024 * 1024,
};

const MB = 1024 * 1024;

/** Frames a camera's cluster view is kept while no frame uses it. */
const VIEW_FRAMES = 60;

const PYRAMID_DISPATCHES = PYRAMID_KERNEL.entryPoints.map((entry, l) => ({ entry, items: levelWidth(l) * levelHeight(l) }));

/** The Babylon internals used. */
interface Internals {
  _device?: GpuDevice & { features?: { has(feature: string): boolean }; limits?: { maxStorageBufferBindingSize?: number; maxBufferSize?: number } };
  _uploadEncoder: GpuEncoder;
  _renderEncoder: GpuEncoder;
  _endCurrentRenderPass(): void;
  _currentDrawContext?: DrawContext;
  _bufferManager?: { releaseBuffer(buffer: object): boolean };
}

/** A WebGPU draw context's indirect fields (and our patch's offset). */
interface DrawContext {
  fastBundle?: object;
  indirectDrawBuffer?: object;
  indirectDrawOffset?: number;
  _indirectDrawData?: Uint32Array;
  _enableIndirectDrawInCompatMode: boolean;
}

// --- The argument buffers Babylon must not release ----------------------------------------------------------------

const kept = new WeakSet<object>();
const guarded = new WeakSet<object>();

/** Have `engine`'s buffer manager leave `buffer` alone when a draw context lets go of it. */
function keep(engine: Internals, buffer: object): void {
  kept.add(buffer);
  const manager = engine._bufferManager;
  if (!manager || guarded.has(manager)) return;
  guarded.add(manager);
  const release = manager.releaseBuffer;
  manager.releaseBuffer = function (b: object) {
    return kept.has(b) ? false : release.call(this, b);
  };
}

function sameBox(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 6; i++) if (a[i] !== b[i]) return false;
  return true;
}

// --- Depth for the pyramids -----------------------------------------------------------------------------------------

/** Who wants each camera's depth. */
const wanted = new WeakMap<Camera, ClusterDraws>();
/** Each camera's late pass (`addClusterLatePass`). */
const latePasses = new WeakMap<Camera, FrameGraphObjectRendererTask>();
/** Each scene's carriers: the late passes' object list, and the cluster draws' list. */
const carrierLists = new WeakMap<Scene, AbstractMesh[]>();

function carriersOf(scene: Scene): AbstractMesh[] {
  let list = carrierLists.get(scene);
  if (!list) carrierLists.set(scene, (list = []));
  return list;
}

/**
 * The geometry pass of `camera` drew its linear depth into `depth`, after `viewDepthDrawn` (ADR 0740) saw it: the late
 * phase of its cluster view, when its early phase tested a pyramid (ADR 0781 §4).
 */
export function clusterViewDepthDrawn(camera: Camera, depth: () => InternalTexture | null): void {
  wanted.get(camera)?.depthDrawn(camera, depth());
}

/**
 * ADR 0781 §4: `task` is `camera`'s late pass, which draws the bins of its cluster view a second time into the geometry
 * pass's targets, without clearing them, after `clusterViewDepthDrawn` (so between the geometry pass and anything that
 * reads its depth). Its object list becomes the scene's carriers; it runs only in frames whose late phase was recorded,
 * and after it runs the pyramid is rebuilt from `depth` and the phases merged. Made by the geometry passes on WebGPU.
 */
export function addClusterLatePass(scene: Scene, camera: Camera, task: FrameGraphObjectRendererTask, depth: () => InternalTexture | null): void {
  const objects = new FrameGraphObjectList();
  objects.meshes = carriersOf(scene);
  objects.particleSystems = [];
  task.objectList = objects;
  task.disabled = true;
  latePasses.set(camera, task);
  task.onAfterTaskExecute.add(() => {
    if (!task.disabled) wanted.get(camera)?.lateDrawn(camera, depth());
  });
}

// --- Bins -------------------------------------------------------------------------------------------------------------

/** What a renderer mesh's surfaces draw with, beside their materials (one bin per surface). */
export interface ClusterLook {
  readonly receiveShadows: boolean;
  readonly applyFog: boolean;
  readonly layer: number;
  /** The baked lightmap its surfaces sample (ADR 0690), or null. */
  readonly lightmap: LightmapAtlas | null;
}

interface Bin {
  readonly key: string;
  readonly id: number;
  readonly carrier: Mesh;
  refs: number;
}

/** Ids for objects in bin keys. */
const ids = new WeakMap<object, number>();
let nextId = 1;
function idOf(o: object | null): number {
  if (!o) return 0;
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = nextId++));
  return id;
}

/** A cluster mesh registered with the scene, and how many instances draw it. */
interface Registered {
  readonly id: number;
  refs: number;
}

/** A camera's view this frame, or a capture's (a probe's: no camera, its visibility key). */
interface View {
  readonly id: number;
  readonly camera: Camera | null;
  /** What it is found by: its camera, or its capture's visibility key. */
  readonly key: Camera | string;
  /** `ClusterViewState` as `setView` copies it, refilled each frame. */
  readonly state: { planes: Float32Array; clip: Float32Array; eye: Float32Array; orthographic: boolean; pixelScale: number; pixelError: number; near: number; minSize: number; layers: number; pyramid: ClusterPyramid | null };
  /** The pyramid the early phase tests this frame (`state.pyramid` when it tests one): the shared one or its own. */
  readonly pyramidState: { buffer: GpuBuffer; clip: Float32Array };
  /** This frame's view, as `useView` got it; whether it tests depth (the tier and the view allow it). */
  visibility: VisibilityView | null;
  occlusion: boolean;
  /**
   * Its own pyramid, while the instance culling's holds no view of its camera; where in the depth it is built from (the
   * texels its camera drew into, ADR 0780 §2.1); the clip it holds, once built.
   */
  own: GpuBuffer | null;
  ownSource: PyramidSource | null;
  readonly ownClip: Float32Array;
  ownHeld: boolean;
  /** The depth texture its own pyramid's bind group reads. */
  depth: unknown;
  readonly group: string;
  /** The pyramid this frame's late phase tested (rebuilt again after the late pass), while it is to be drawn. */
  late: GpuBuffer | null;
  /** The internal height in pixels a carrier last drew this view at (0: none yet: the output's). */
  internalHeight: number;
  /** The frame it was last used in, and whether this frame's culling was recorded for it. */
  usedAt: number;
  live: boolean;
}

/** @internal One renderer mesh's cluster instance (ADR 0781 §3): its matrix, visibility and lightmap placement. */
export class ClusterDrawn {
  /** The `prepareViews` frame a view last drew it in (the mesh feature's to set). */
  drawnAt = -1;
  readonly state: { world: Float32Array; previous: Float32Array; scaleOffset: Float32Array; casts: boolean; occludable: boolean; hidden: boolean; mirrored: boolean; layers: number };
  /** The model-to-node matrix of a node-space part (its pose's inverse), or null. */
  private readonly unposed: Float32Array | null;
  /** The bins of each surface, in both windings (the mirrored ones made the first time it mirrors). */
  readonly bins: (Bin | null)[];
  mirroredBins: (Bin | null)[] | null = null;
  /**
   * Each surface's shadow bins, for standing still and for moving (`ClusterShadows.shadowBin`): `NO_BIN` where it casts
   * nothing, null where it can't cast from clusters (then the instance casts classic).
   */
  readonly shadowBins: (ClusterBinId | null)[];
  readonly movingShadowBins: (ClusterBinId | null)[];
  /** Whether every surface has its shadow bins: it can cast through clusters. */
  castable = false;
  movedAt = -1;
  dirtyAt = -1;
  placed = false;
  released = false;
  /** As kept cascades see it (ADR 0741): casting standing still, or moving, as last settled; null when it casts nothing. */
  casting: "still" | "moving" | null = null;
  /** Frames it has to stand still to count as still. */
  settle = CASCADE_SETTLE_FRAMES;
  /** Among the casters to settle. */
  stirred = false;
  /** Where it stood when it became still, and its world box when last settled. */
  readonly stoodAt = new Float32Array(6);
  readonly box = new Float32Array(6);

  constructor(
    private readonly owner: ClusterDraws,
    readonly mesh: ClusterMesh,
    readonly registered: Registered,
    readonly id: number,
    readonly materials: readonly Material[],
    readonly look: ClusterLook,
    pose: NodePose | null,
  ) {
    this.state = { world: new Float32Array(16), previous: new Float32Array(16), scaleOffset: new Float32Array([1, 1, 0, 0]), casts: false, occludable: true, hidden: true, mirrored: false, layers: 1 << look.layer };
    this.bins = materials.map(() => null);
    this.shadowBins = materials.map(() => null);
    this.movingShadowBins = materials.map(() => null);
    if (pose) {
      const m = new Float32Array(16);
      Mat4.compose(m, 0, [...pose.position], 0, [...pose.rotation], 0, [...pose.scale], 0);
      Mat4.invert(m, 0, m, 0);
      this.unposed = m;
    } else this.unposed = null;
  }

  /** Whether it draws `mesh` (through `pose`) with these materials and look. */
  matches(mesh: ClusterMesh, materials: readonly Material[], look: ClusterLook, pose: NodePose | null): boolean {
    if (mesh !== this.mesh || materials.length !== this.materials.length || (pose === null) !== (this.unposed === null)) return false;
    for (let i = 0; i < materials.length; i++) if (materials[i] !== this.materials[i]) return false;
    const l = this.look;
    return l.receiveShadows === look.receiveShadows && l.applyFog === look.applyFog && l.layer === look.layer && l.lightmap === look.lightmap;
  }

  /** Its renderer's world matrix (16 numbers of `world` from `offset`), its node's model-space pose applied first. */
  setMatrix(world: Float32Array, offset: number): void {
    const s = this.state;
    const moved = this.placed;
    if (moved && this.movedAt !== this.owner.frame) s.previous.set(s.world);
    if (this.unposed) Mat4.multiply(s.world, 0, world, offset, this.unposed, 0);
    else for (let i = 0; i < 16; i++) s.world[i] = world[offset + i]!;
    if (!this.placed) s.previous.set(s.world);
    this.placed = true;
    const w = s.world;
    const det = w[0]! * (w[5]! * w[10]! - w[6]! * w[9]!) - w[4]! * (w[1]! * w[10]! - w[2]! * w[9]!) + w[8]! * (w[1]! * w[6]! - w[2]! * w[5]!);
    const mirrored = det < 0;
    if (mirrored !== s.mirrored) {
      s.mirrored = mirrored;
      this.owner.rebin(this);
    }
    if (moved) this.movedAt = this.owner.frame;
    if (s.casts) this.owner.stir(this);
    this.owner.changed(this);
  }

  /**
   * Whether it casts through clusters into the sun's cascades this frame (ADR 0781 §7): refused where it can't
   * (`castable`). While it does, its classic caster leaves the cascades that draw cluster casters.
   */
  setCasts(casts: boolean): void {
    const c = casts && this.placed && this.castable;
    if (this.state.casts === c) return;
    this.state.casts = c;
    this.owner.stir(this);
    this.owner.changed(this);
  }

  /** The lightmap scale and offset `[su, sv, ou, ov]` (ADR 0690). */
  setScaleOffset(st: ArrayLike<number>): void {
    const so = this.state.scaleOffset;
    if (so[0] === st[0] && so[1] === st[1] && so[2] === st[2] && so[3] === st[3]) return;
    for (let i = 0; i < 4; i++) so[i] = st[i]!;
    this.owner.changed(this);
  }

  /** Whether depth may hide it. */
  setOccludable(occludable: boolean): void {
    if (this.state.occludable === occludable) return;
    this.state.occludable = occludable;
    this.owner.changed(this);
  }

  /** Drawn by no view this frame (or by its impostor): culled at once. */
  setHidden(hidden: boolean): void {
    const h = hidden || !this.placed;
    if (this.state.hidden === h) return;
    this.state.hidden = h;
    this.owner.changed(this);
  }

  release(): void {
    this.owner.release(this);
  }
}

/** Each scene's cluster draws (the id pass reads a view's bins through them, `clusterDrawsOf`). */
const drawsOf = new WeakMap<Scene, ClusterDraws>();

/** @internal `scene`'s cluster draws, or null where it has none (WebGL2, a device without what clusters need). */
export function clusterDrawsOf(scene: Scene): ClusterDraws | null {
  return drawsOf.get(scene) ?? null;
}

/**
 * @internal ADR 0781 wave 5: the capture whose visibility key is `key` (a probe's faces) draws now through `scene`'s
 * carriers, with the cluster view its key named in `useView`; null when it is done. Carriers otherwise draw the active
 * camera's view.
 */
export function clusterCapture(scene: Scene, key: string | null): void {
  drawsOf.get(scene)?.capture(key);
}

/**
 * @internal Why `engine` can't draw clusters (ADR 0781 §5: WebGPU with compute and `indirect-first-instance`), or null
 * when it can. Shown where a feature needs clusters (the editor's cluster debug views).
 */
export function clustersUnsupported(engine: AbstractEngine): string | null {
  const device = (engine as unknown as Internals)._device;
  if (!engine.isWebGPU || !device) return "Clusters draw on WebGPU only; this view uses WebGL2.";
  if (!engine.getCaps().supportComputeShaders) return "Clusters need compute shaders, which this GPU doesn't offer.";
  if (!device.features?.has("indirect-first-instance")) return "Clusters need the GPU feature indirect-first-instance, which this GPU doesn't offer.";
  return null;
}

/** What a camera's cluster view draws, for the id pass (`ClusterDraws.idSource`; `clusters/idPass.ts`'s `ClusterIdSource`). */
export interface ClusterIdSourceOut {
  buffers: ClusterScene["buffers"] | null;
  readonly clip: Float32Array;
  readonly offsets: number[];
  count: number;
}

/** @internal One scene's cluster draws, on WebGPU only. */
export class ClusterDraws {
  /** The frame (`encode` calls) so far. */
  frame = 0;
  /** The cluster scene, made by the first `acquire`; null before. */
  private culling: ClusterScene | null = null;
  /** Its casters in the sun's cascades, made with it. */
  private shadows: ClusterShadows | null = null;
  /** Casters to settle (`ClusterDrawn.stirred`): ones whose casting, place or movement changed, until they stand still. */
  private readonly stirred: ClusterDrawn[] = [];
  private readonly commands: FrameCommands;
  /** Builds the pyramids of views the instance culling doesn't hold (made with the scene). */
  private pyramids: GpuKernel | null = null;
  /** The texels of a depth a view's camera drew into, refilled at each build of its own pyramid. */
  private readonly drawnRect: DepthRect = { x: 0, y: 0, width: 1, height: 1 };
  private readonly wrappers = new Map<GpuBuffer, StorageBuffer>();
  private storage: ClusterDrawStorage = { pool: null, clusters: null, instances: null, visible: null };
  private storageVersion = -1;
  /** Arguments of no instances, for a carrier drawn by a camera without a cluster view (made with the scene). */
  private none: GpuBuffer | null = null;
  private readonly meshes = new Map<ClusterMesh, Registered>();
  private readonly bins = new Map<string, Bin>();
  private readonly carrierBins = new Map<AbstractMesh, Bin>();
  /** Carriers, listed into each cluster view and the late passes (`carriersOf`). */
  private readonly carriers: AbstractMesh[];
  private readonly views = new Map<Camera | string, View>();
  /** The capture drawing now (`clusterCapture`: a probe's faces), whose view its carriers draw instead of the camera's. */
  private capturing: View | null = null;
  private readonly viewList: View[] = [];
  private readonly drawnViews: number[] = [];
  /** Instances to upload this frame, and those that moved last frame (their previous matrix settles this one). */
  private dirty: ClusterDrawn[] = [];
  private settling: ClusterDrawn[] = [];
  private nextSettling: ClusterDrawn[] = [];
  private readonly casterBins: number[] = [];
  private readonly camBins: number[] = [];
  /** The scene's kernels compiled (views draw clusters from then on), or failed to (renderers stay classic). */
  private compiled = false;
  private failed = false;
  private drawing = true;
  private disposed = false;

  /**
   * The cluster draws of `scene`, or null where the engine can't (WebGL2, the null engine, a device without compute or
   * `indirect-first-instance`). Makes nothing on the device until a renderer qualifies (`acquire`). `ready` is called
   * once the culling's shaders compiled: views draw classic until then.
   */
  static create(scene: Scene, ready: () => void): ClusterDraws | null {
    const engine = scene.getEngine();
    if (clustersUnsupported(engine) !== null) return null;
    watchDrawnViewports(scene); // where each camera drew, for its own pyramid (ADR 0780 §2.1)
    const draws = new ClusterDraws(scene, (engine as unknown as Internals)._device!, ready);
    drawsOf.set(scene, draws);
    return draws;
  }

  private constructor(
    private readonly scene: Scene,
    private readonly device: NonNullable<Internals["_device"]>,
    private readonly onReady: () => void,
  ) {
    const engine = scene.getEngine();
    const e = engine as unknown as Internals;
    this.commands = new FrameCommands(device, { encoder: () => e._uploadEncoder, afterFrame: (done) => void engine.onEndFrameObservable.addOnce(done) });
    this.carriers = carriersOf(scene);
  }

  /**
   * Whether renderers may draw through clusters: the device is there, the culling hasn't failed to compile and the switch
   * (`Graphics.clusters`, ADR 0781 §9's A/B) is on; off, renderers release their instances and draw classic. Renderers
   * that acquire instances draw them in views once it compiled (`useView`).
   */
  get ready(): boolean {
    return Graphics.clusters && !this.failed && !this.disposed && !(this.culling?.lost ?? false);
  }

  /** The cluster scene, made the first time a renderer qualifies (its buffers are ≈20 MB at the default capacities). */
  private sceneForDraws(): ClusterScene {
    if (this.culling) return this.culling;
    const engine = this.scene.getEngine();
    const e = engine as unknown as Internals;
    const device = this.device;
    const limits = device.limits;
    const poolBytes = Math.min(CAPACITIES.poolBytes, limits?.maxStorageBufferBindingSize ?? CAPACITIES.poolBytes, limits?.maxBufferSize ?? CAPACITIES.poolBytes);
    const culling = createClusterScene(device, this.commands, {
      capacities: { ...CAPACITIES, poolBytes },
      budgetBytes: Graphics.tier.clusterMemory * MB,
      factory: (size, label) => {
        const sb = new StorageBuffer(engine as never, size, Constants.BUFFER_CREATIONFLAG_READWRITE, label);
        const gpu = sb.getBuffer().underlyingResource as GpuBuffer;
        this.wrappers.set(gpu, sb);
        return gpu;
      },
    });
    this.culling = culling;
    this.shadows = ClusterShadows.attach(this.scene, culling, device as unknown as ClusterShadowDevice);
    this.shadows.setActive(this.drawing);
    this.storage = this.wrap(culling);
    this.none = device.createBuffer({ size: 16, usage: INDIRECT | BUFFER.COPY_DST, label: "cluster no draw" }); // zeros: no instance
    keep(e, culling.buffers.args as object);
    keep(e, this.none as object);
    const pyramids = (this.pyramids = new GpuKernel(device, PYRAMID_KERNEL));
    void Promise.all([culling.compiled, pyramids.ready]).then(([a, b]) => {
      const errors = [...a, ...b];
      if (this.disposed) return;
      if (errors.length) {
        this.failed = true;
        console.warn(`[myco] cluster culling: its shaders didn't compile, so cluster meshes draw their classic levels:\n${errors.join("\n")}`);
      } else {
        this.compiled = true;
        this.onReady();
      }
    });
    return culling;
  }

  /**
   * An instance of `mesh` drawing surface `s` with `materials[s]` and `look`, through `pose` for a node-space part. Null
   * when the scene is full: the renderer draws classic.
   */
  acquire(mesh: ClusterMesh, materials: readonly Material[], look: ClusterLook, pose: NodePose | null): ClusterDrawn | null {
    if (!this.ready) return null;
    const culling = this.sceneForDraws();
    let registered = this.meshes.get(mesh);
    if (!registered) {
      const id = culling.addMesh(mesh);
      if (id === null) return null;
      this.meshes.set(mesh, (registered = { id, refs: 0 }));
    }
    const id = culling.addInstance(registered.id);
    if (id === null) {
      if (registered.refs === 0) this.dropMesh(mesh, registered);
      return null;
    }
    registered.refs++;
    const drawn = new ClusterDrawn(this, mesh, registered, id, materials, look, pose);
    const shadows = this.shadows!;
    let castable = true;
    for (let s = 0; s < materials.length; s++) {
      drawn.bins[s] = this.bin(materials[s]!, look, false, mesh.streams);
      const still = (drawn.shadowBins[s] = shadows.shadowBin(materials[s]!));
      const moving = (drawn.movingShadowBins[s] = shadows.shadowBin(materials[s]!, true));
      castable &&= still !== null && moving !== null;
    }
    drawn.castable = castable;
    this.setBins(drawn);
    this.changed(drawn);
    return drawn;
  }

  /** `drawn` mirrors now, or no longer: its surfaces draw from the other winding's bins. */
  rebin(drawn: ClusterDrawn): void {
    if (drawn.state.mirrored && !drawn.mirroredBins) drawn.mirroredBins = drawn.materials.map((m) => this.bin(m, drawn.look, true, drawn.mesh.streams));
    this.setBins(drawn);
  }

  /** `drawn`'s state is to be uploaded this frame. */
  changed(drawn: ClusterDrawn): void {
    if (drawn.dirtyAt === this.frame) return;
    drawn.dirtyAt = this.frame;
    this.dirty.push(drawn);
  }

  release(drawn: ClusterDrawn): void {
    if (drawn.released) return;
    drawn.released = true;
    // Gone from the kept cascades: its classic caster may cast there again.
    if (drawn.casting) this.shadows!.note(drawn.casting === "still" ? drawn.stoodAt : drawn.box);
    drawn.casting = null;
    this.culling!.removeInstance(drawn.id);
    for (const b of drawn.bins) if (b) this.unbin(b);
    for (const b of drawn.mirroredBins ?? []) if (b) this.unbin(b);
    for (let s = 0; s < drawn.materials.length; s++) {
      const still = drawn.shadowBins[s], moving = drawn.movingShadowBins[s];
      if (still !== null && still !== NO_BIN) this.shadows!.releaseShadowBin(drawn.materials[s]!);
      if (moving !== null && moving !== NO_BIN) this.shadows!.releaseShadowBin(drawn.materials[s]!, true);
    }
    if (--drawn.registered.refs === 0) this.dropMesh(drawn.mesh, drawn.registered);
  }

  /** `drawn`'s casting or place changed: it is settled before the next upload. */
  stir(drawn: ClusterDrawn): void {
    if (drawn.stirred) return;
    drawn.stirred = true;
    this.stirred.push(drawn);
  }

  /** Whether drawable `d` is a carrier: views list carriers only where they draw clusters (`ViewDrawing.owns`, ADR 0827 A2). */
  owns(d: DrawableId): boolean {
    const mesh = meshOfDrawable(d);
    return mesh !== null && this.carrierBins.has(mesh);
  }

  /** Append the carriers, which a cluster view draws. */
  carriersInto(out: Sink<AbstractMesh>): void {
    for (const c of this.carriers) out.push(c);
  }

  /** Carriers draw (in views that list them) only while some view draws clusters. */
  setDrawing(drawing: boolean): void {
    if (this.drawing === drawing) return;
    this.drawing = drawing;
    for (const c of this.carriers) c.setEnabled(drawing);
    this.shadows?.setActive(drawing); // its instances are uploaded only while some view draws clusters
  }

  /** Capture `key` (a view `useView` was given without a camera) draws now, or none (null): see `clusterCapture`. */
  capture(key: string | null): void {
    this.capturing = key === null ? null : (this.views.get(key) ?? null);
  }

  /**
   * `camera` draws clusters this frame, as `view` sees it (a game camera's view, a render texture's, the scene view; ADR
   * 0781 §7, wave 5), or with no camera a capture does (a probe's, found by `view.key`: `clusterCapture` names it while it
   * draws). False when the scene has no room for another view or `Graphics.clusters` is off: the view draws classic.
   * `pixelError` is the LOD bias's factor (`1 / lodBias`); the threshold is it times the tier's `clusterPixelError`.
   */
  useView(camera: Camera | null, view: VisibilityView, pixelError: number): boolean {
    const culling = this.culling;
    if (!this.ready || !this.compiled || !culling) return false;
    const key = camera ?? view.key;
    let v = this.views.get(key);
    if (!v) {
      const id = culling.addView("camera");
      if (id === null) return false;
      const state = { planes: new Float32Array(24), clip: new Float32Array(16), eye: new Float32Array(3), orthographic: false, pixelScale: 1, pixelError: 1, near: 0.1, minSize: 0, layers: 0, pyramid: null };
      v = {
        id,
        camera,
        key,
        state,
        pyramidState: { buffer: null as unknown as GpuBuffer, clip: new Float32Array(16) },
        visibility: null,
        occlusion: false,
        own: null,
        ownSource: null,
        ownClip: new Float32Array(16),
        ownHeld: false,
        depth: null,
        group: `view${id}`,
        late: null,
        internalHeight: 0,
        usedAt: -1,
        live: false,
      };
      this.views.set(key, v);
      this.viewList.push(v);
      if (camera) wanted.set(camera, this);
    }
    const s = v.state;
    s.planes.set(view.planes);
    s.clip.set(view.viewProjection);
    s.eye[0] = view.position[0];
    s.eye[1] = view.position[1];
    s.eye[2] = view.position[2];
    s.orthographic = view.projection === "orthographic";
    // Pixels per unit of error at distance 1 (`ClusterViewState.pixelScale`), at the internal resolution it draws at.
    // A view the frame graph draws takes its size now (its viewport already holds this frame's scale after the first frame).
    if (camera) v.internalHeight = Math.round(drawnHeight(camera, v.internalHeight));
    const height = v.internalHeight > 0 ? v.internalHeight : view.heightPx;
    s.pixelScale = s.orthographic ? height / Math.max(2 * view.orthoHalfHeight, 1e-6) : (height * view.sy) / 2;
    s.pixelError = pixelError * Graphics.tier.clusterPixelError; // the tier's threshold over its LOD bias
    s.near = view.near;
    s.layers = camera ? camera.layerMask >>> 0 : 0xffffffff; // a capture sees every layer
    v.visibility = view;
    v.occlusion = !!camera && !s.orthographic && view.occlusion && Graphics.tier.occlusionBuffer !== "off";
    s.pyramid = v.occlusion ? this.pyramidOf(v) : null;
    if (!v.occlusion) this.dropPyramid(v);
    culling.setView(v.id, s as ClusterViewState);
    v.usedAt = this.frame;
    return true;
  }

  /**
   * Record this frame's culling (after every `useView`): instances that changed go up, then each view used this frame is
   * culled and binned into the upload encoder, submitted before the frame's draws.
   */
  encode(): void {
    const culling = this.culling;
    if (!this.ready || !this.compiled || !culling) return;
    const frame = this.frame;
    // Moved last frame, still this one: last frame's matrix is this one's now (motion vectors settle).
    for (const d of this.settling) {
      if (d.released || d.movedAt === frame) continue;
      d.state.previous.set(d.state.world);
      this.changed(d);
    }
    this.settling.length = 0;
    this.settleCasters();
    const next = this.nextSettling;
    for (const d of this.dirty) {
      if (d.released) continue;
      culling.setInstance(d.id, d.state as ClusterInstanceState);
      if (d.movedAt === frame) next.push(d);
    }
    this.dirty.length = 0;
    this.nextSettling = this.settling;
    this.settling = next;
    // The tier's cluster memory, streaming's budget (ADR 0781 §6): a tier change takes effect from this frame.
    culling.setMemoryBudget(Graphics.tier.clusterMemory * MB);
    culling.upload();
    if (culling.buffers.version !== this.storageVersion) this.storage = this.wrap(culling);
    const encoder = (this.scene.getEngine() as unknown as Internals)._uploadEncoder;
    const drawn = this.drawnViews;
    drawn.length = 0;
    for (let i = this.viewList.length - 1; i >= 0; i--) {
      const v = this.viewList[i]!;
      v.live = v.usedAt === frame;
      if (v.late) this.endLate(v); // last frame's late pass never ran
      if (v.live) {
        culling.encodeEarly(encoder, v.id);
        drawn.push(v.id);
      } else if (frame - v.usedAt > VIEW_FRAMES) this.dropView(v, i);
    }
    gatherClusterStats(culling, drawn, clusterStatsOf(this.scene));
    this.frame++;
  }

  /**
   * `camera`'s geometry pass drew its linear depth into `depth` (after `viewDepthDrawn`): its pyramid is rebuilt from it
   * (the instance culling's, when that one was just built from this view, else its own), and when the early phase
   * deferred work, the late phase tests it and the late pass is turned on.
   */
  depthDrawn(camera: Camera, depth: InternalTexture | null): void {
    const v = this.views.get(camera);
    const culling = this.culling;
    const texture = depth?._hardwareTexture as { underlyingResource: { createView(d?: object): unknown } | null } | null | undefined;
    if (!v || !v.live || !v.occlusion || !culling || !texture?.underlyingResource) return;
    const pyramid = this.rebuild(v, depth!, texture.underlyingResource, false);
    const late = latePasses.get(camera);
    // The early phase tested a pyramid: what it deferred is tested against this one, and drawn by the late pass.
    if (!v.state.pyramid || !late) return;
    const e = this.scene.getEngine() as unknown as Internals;
    e._endCurrentRenderPass();
    culling.encodeLate(e._renderEncoder, v.id, pyramid);
    v.late = pyramid;
    late.disabled = false;
  }

  /** `camera`'s late pass drew into `depth`: the pyramid is rebuilt for next frame, and both phases merged for the render pass. */
  lateDrawn(camera: Camera, depth: InternalTexture | null): void {
    const v = this.views.get(camera);
    const culling = this.culling;
    if (!v || !v.late || !culling) return;
    const texture = depth?._hardwareTexture as { underlyingResource: { createView(d?: object): unknown } | null } | null | undefined;
    if (texture?.underlyingResource) this.rebuild(v, depth!, texture.underlyingResource, true);
    const e = this.scene.getEngine() as unknown as Internals;
    e._endCurrentRenderPass();
    culling.encodeMerge(e._renderEncoder, v.id);
    this.endLate(v);
  }

  /**
   * `v`'s pyramid, built from `depth` (`resource` its texture): the instance culling's when it was built from this
   * frame's view (`viewDepthDrawn` built it after the geometry pass; after the late pass, `again`, it is built here),
   * else its own.
   */
  private rebuild(v: View, depth: InternalTexture, resource: { createView(d?: object): unknown }, again: boolean): GpuBuffer {
    const shared = v.camera ? depthPyramidOf(v.camera) : null;
    if (shared && shared.pyramidView(v.camera!, "drawn") === v.visibility) {
      this.dropPyramid(v);
      if (again) shared.depthDrawn(depth);
      return shared.pyramid;
    }
    return this.buildOwn(v, depth, resource);
  }

  /** `v`'s late pass is done (or never ran): it is turned off. */
  private endLate(v: View): void {
    v.late = null;
    const late = v.camera ? latePasses.get(v.camera) : undefined;
    if (late) late.disabled = true;
  }

  /**
   * ADR 0781 §5, the id pass: what `camera`'s cluster view drew this frame, into `out` (the scene's buffers, the view's
   * world-to-clip, each bin's argument offset in the view). False when it has no cluster view this frame. Read after the
   * frame's passes, when the arguments hold both phases' clusters. Allocates nothing once `out.offsets` has grown.
   */
  idSource(camera: Camera, out: ClusterIdSourceOut): boolean {
    const v = this.views.get(camera);
    const culling = this.culling;
    if (!v || !v.live || !culling || !this.ready) return false;
    out.buffers = culling.buffers;
    out.clip.set(v.state.clip);
    const carriers = this.carriers;
    let n = 0;
    for (let i = 0; i < carriers.length; i++) {
      const bin = this.carrierBins.get(carriers[i]!);
      if (bin) out.offsets[n++] = culling.argsOffset(v.id, bin.id);
    }
    out.count = n;
    return true;
  }

  dispose(): void {
    this.disposed = true;
    if (drawsOf.get(this.scene) === this) drawsOf.delete(this.scene);
    for (const c of this.carriers) c.dispose();
    this.carriers.length = 0;
    this.carrierBins.clear();
    this.bins.clear();
    for (let i = this.viewList.length - 1; i >= 0; i--) this.dropView(this.viewList[i]!, i);
    this.shadows?.dispose();
    this.stirred.length = 0;
    this.culling?.dispose();
    this.pyramids?.dispose();
    const none = this.none;
    if (none) this.commands.submitted(() => none.destroy());
    this.wrappers.clear();
  }

  // --- internals ------------------------------------------------------------------------------------------------------

  /**
   * The pyramid `v`'s early phase tests this frame, or null: the instance culling's when it holds the depth of this
   * camera's view as last drawn (the same view's key), else the view's own once built.
   */
  private pyramidOf(v: View): ClusterPyramid | null {
    const p = v.pyramidState as { buffer: GpuBuffer; clip: Float32Array };
    const shared = v.camera ? depthPyramidOf(v.camera) : null;
    const held = shared?.pyramidView(v.camera!, "held");
    if (shared && held && held.projection === "perspective" && held.key === v.visibility!.key) {
      p.buffer = shared.pyramid;
      p.clip.set(held.viewProjection);
      return p;
    }
    if (!v.own || !v.ownHeld) return null;
    p.buffer = v.own;
    p.clip.set(v.ownClip);
    return p;
  }

  /** `v` no longer needs its own pyramid: it goes once the frames that may read it were submitted. */
  private dropPyramid(v: View): void {
    const own = v.own;
    const source = v.ownSource;
    if (!own) return;
    v.own = null;
    v.ownSource = null;
    v.ownHeld = false;
    v.depth = null;
    this.commands.submitted(() => {
      own.destroy();
      source?.buffer.destroy();
    });
  }

  /**
   * Build `v`'s own pyramid from `depth` (`resource` its texture), over the texels its camera drew into (ADR 0780 §2.1),
   * in the render encoder after the passes so far.
   */
  private buildOwn(v: View, depth: InternalTexture, resource: { createView(d?: object): unknown }): GpuBuffer {
    const e = this.scene.getEngine() as unknown as Internals;
    if (!v.own) {
      v.own = this.device.createBuffer({ size: PYRAMID_FLOATS * 4, usage: BUFFER.STORAGE, label: `cluster pyramid ${v.id}` });
      v.ownSource = new PyramidSource(this.device, `cluster depth source ${v.id}`);
      v.depth = null;
    }
    const pyramids = this.pyramids!;
    if (resource !== v.depth) {
      v.depth = resource;
      pyramids.invalidate();
    }
    e._endCurrentRenderPass();
    const own = v.own;
    const source = v.ownSource!;
    source.set(drawnRect(v.camera!, depth, this.drawnRect)); // own pyramids are a camera view's (occlusion needs one)
    pyramids.encode(e._renderEncoder, pyramids.group(v.group, () => [{ binding: 0, view: resource.createView() }, { binding: 1, buffer: own }, { binding: 2, buffer: source.buffer }]), PYRAMID_DISPATCHES);
    v.ownClip.set(v.state.clip);
    v.ownHeld = true;
    return own;
  }

  /** The scene's draw buffers as Babylon storage buffers; wrappers of buffers it replaced are forgotten. */
  private wrap(culling: ClusterScene): ClusterDrawStorage {
    const b = culling.buffers;
    this.storageVersion = b.version;
    const of = (gpu: GpuBuffer) => this.wrappers.get(gpu) ?? null;
    const storage: ClusterDrawStorage = { pool: of(b.pool), clusters: of(b.clusters), instances: of(b.instances), visible: of(b.visible) };
    for (const gpu of this.wrappers.keys()) if (gpu !== b.pool && gpu !== b.clusters && gpu !== b.instances && gpu !== b.visible) this.wrappers.delete(gpu);
    return storage;
  }

  /**
   * Settle the stirred casters before the upload (ADR 0741; `meshBatches.ts`'s `settle`, `cascadeCache.ts`'s
   * `CasterWatch`): one that moved within its settle frames is a mover, whose place this frame goes to the cluster
   * shadows' movers; one that stands still is noted where it came, and where it went. One that starts or stops casting is
   * noted where it stands: its classic caster leaves or comes back. A change of kind changes its shadow bins.
   */
  private settleCasters(): void {
    const shadows = this.shadows;
    if (!shadows) return;
    shadows.clearMovers();
    const frame = this.frame, list = this.stirred;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const d = list[i]!;
      if (d.released) {
        d.stirred = false;
        continue;
      }
      const s = d.state;
      const restless = d.movedAt >= 0 && frame - d.movedAt < d.settle;
      const casting = !s.casts ? null : restless ? "moving" : "still";
      const was = d.casting;
      transformAabb(d.mesh.bounds, s.world, 0, d.box);
      if (casting === "moving") {
        shadows.mover(d.box);
        list[kept++] = d; // until it stands still
      } else d.stirred = false;
      if (was === casting && (casting !== "still" || sameBox(d.stoodAt, d.box))) continue;
      shadows.note(was === "still" ? d.stoodAt : d.box);
      if (was === "still" && casting === "moving") d.settle = settleAgain(d.settle);
      if (casting === "still") {
        if (was === "still") shadows.note(d.box);
        d.stoodAt.set(d.box);
      }
      if (was === casting) continue;
      d.casting = casting;
      this.setBins(d);
      this.changed(d);
    }
    list.length = kept;
  }

  private setBins(drawn: ClusterDrawn): void {
    const bins = drawn.state.mirrored && drawn.mirroredBins ? drawn.mirroredBins : drawn.bins;
    // The depth draw culls no face: mirrored or not, the same shadow bins.
    const shadow = drawn.casting === "moving" ? drawn.movingShadowBins : drawn.shadowBins;
    const n = drawn.mesh.surfaces;
    const cam = this.camBins, caster = this.casterBins;
    cam.length = caster.length = n;
    for (let s = 0; s < n; s++) {
      cam[s] = bins[s]?.id ?? NO_BIN;
      caster[s] = shadow[s] ?? NO_BIN;
    }
    this.culling!.setInstanceBins(drawn.id, cam, caster);
  }

  /** The bin of `material` in `look` and winding, made with its carrier the first time. Null when the scene is full. */
  private bin(material: Material, look: ClusterLook, mirrored: boolean, streams: number): Bin | null {
    const key = `${idOf(material)}|${look.receiveShadows ? 1 : 0}|${look.applyFog ? 1 : 0}|${look.layer}|${idOf(look.lightmap)}|${mirrored ? 1 : 0}|${streams}`;
    let bin = this.bins.get(key);
    if (!bin) {
      const id = this.culling!.addBin();
      if (id === null) return null;
      bin = { key, id, carrier: this.carrier(material, look, mirrored, streams, key), refs: 0 };
      this.bins.set(key, bin);
      this.carrierBins.set(bin.carrier, bin);
      this.carriers.push(bin.carrier);
    }
    bin.refs++;
    return bin;
  }

  private unbin(bin: Bin): void {
    if (--bin.refs > 0) return;
    this.bins.delete(bin.key);
    this.carrierBins.delete(bin.carrier);
    const at = this.carriers.indexOf(bin.carrier);
    if (at >= 0) this.carriers.splice(at, 1);
    this.culling!.removeBin(bin.id);
    bin.carrier.dispose();
  }

  /** A bin's carrier: the material, a few vertices it never reads, and the bin's indirect draw. */
  private carrier(material: Material, look: ClusterLook, mirrored: boolean, streams: number, key: string): Mesh {
    const mesh = new Mesh(`clusters:${material.name}:${key}`, this.scene);
    const data = new VertexData();
    data.positions = new Float32Array(9);
    // The lightmap plugin lights a mesh with a second UV set; the pull reads the clusters' own (`streams`).
    if (look.lightmap) data.uvs2 = new Float32Array(6);
    data.applyToMesh(mesh);
    mesh.isUnIndexed = true;
    mesh.subMeshes = [];
    new SubMesh(0, 0, CLUSTER_DRAW_VERTICES, 0, 0, mesh, undefined, false); // no bounds: it has no such vertices
    mesh.material = material;
    mesh.receiveShadows = look.receiveShadows;
    mesh.applyFog = look.applyFog;
    mesh.isPickable = false;
    setMeshLayer(mesh, look.layer);
    // Its instances are culled on the GPU: never by Babylon, whose bounds it hasn't.
    const far = 1e30;
    mesh.setBoundingInfo(new BoundingInfo(new Vector3(-far, -far, -far), new Vector3(far, far, far)));
    mesh.doNotSyncBoundingInfo = true;
    mesh.alwaysSelectAsActiveMesh = true;
    // A mirrored bin's winding: Babylon flips a mesh's faces when its world matrix mirrors (the pull reads instances' own).
    mesh.freezeWorldMatrix(mirrored ? Matrix.Scaling(-1, 1, 1) : Matrix.Identity());
    // An instanced buffer makes Babylon draw it as one instance of itself, with `INSTANCES` as the cluster variant has it.
    if (look.lightmap && (streams & CLUSTER_STREAM.LIGHTMAP_UV) !== 0) markLightmapSource(mesh, look.lightmap);
    else {
      mesh.registerInstancedBuffer("mycoCluster", 1);
      mesh.instancedBuffers["mycoCluster"] = 0;
    }
    const owner = this;
    markClusterCarrier(mesh, {
      streams,
      get buffers() {
        return owner.storage;
      },
    });
    mesh.setEnabled(this.drawing);
    mesh.onBeforeDrawObservable.add(() => this.arm(mesh));
    return mesh;
  }

  /** Arm the draw about to run for `carrier`: the bin's arguments in the drawing camera's view, never Babylon's. */
  private arm(carrier: Mesh): void {
    const e = this.scene.getEngine() as unknown as Internals;
    const context = e._currentDrawContext;
    const bin = this.carrierBins.get(carrier);
    const culling = this.culling;
    if (!context || !bin || !culling || !this.none) return;
    const camera = this.scene.activeCamera;
    const capture = this.capturing;
    const v = capture ?? (camera ? this.views.get(camera) : undefined);
    const live = !!v && v.live;
    // The height it draws at: the internal size this frame's view draws (ADR 0780's, scaled by dynamic resolution; ADR 0821 gap 35); a capture's is its size.
    if (live && !capture) v!.internalHeight = Math.round(drawnHeight(camera, camera!.viewport.height * this.scene.getEngine().getRenderHeight()));
    const args = (live ? culling.buffers.args : this.none) as object;
    const offset = live ? culling.argsOffset(v!.id, bin.id) : 0;
    const own = context.indirectDrawBuffer;
    if (own !== args) {
      if (own && !kept.has(own)) e._bufferManager?.releaseBuffer(own); // Babylon's own, for its CPU-written arguments
      context.indirectDrawBuffer = args;
      context.fastBundle = undefined;
    }
    if (context.indirectDrawOffset !== offset) {
      context.indirectDrawOffset = offset;
      context.fastBundle = undefined;
    }
    context._indirectDrawData = undefined; // `setIndirectData` writes nothing over the GPU's arguments
    context._enableIndirectDrawInCompatMode = true;
  }

  private dropMesh(mesh: ClusterMesh, registered: Registered): void {
    this.meshes.delete(mesh);
    this.culling!.removeMesh(registered.id);
  }

  private dropView(v: View, at: number): void {
    this.culling!.removeView(v.id);
    this.views.delete(v.key);
    this.viewList.splice(at, 1);
    if (v.camera && wanted.get(v.camera) === this) wanted.delete(v.camera);
    if (this.capturing === v) this.capturing = null;
    if (v.late) this.endLate(v);
    this.dropPyramid(v);
  }
}
