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
 * **The culling** is recorded once a frame into Babylon's upload encoder (`encode`, after the mesh feature listed the
 * views), which is submitted before the frame's draws: instances, BVH, clusters and binning per view, one phase, against
 * the depth pyramid built from the view's geometry pass the frame before (`clusterViewDepthDrawn`; Bevy's meshlet
 * pipeline and Unreal's Nanite test against last frame's pyramid the same way: Bevy `cull_shared.wesl`, Karis, "Nanite: A
 * Deep Dive", 2021). Each view builds its own pyramid (`PYRAMID_KERNEL`, the same as the instance culling's, ADR 0740).
 *
 * Shadows stay classic in wave 2: instances name no shadow bins, and casters draw their classic meshes.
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
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.registerInstancedBuffer
import type { Scene } from "@babylonjs/core/scene.js";
import { Mat4 } from "../../core/mat4";
import type { ClusterMesh } from "../../models/clusters/types";
import { CLUSTER_STREAM } from "../../models/clusters/types";
import type { NodePose } from "../../scene/models";
import { createClusterScene, NO_BIN, type ClusterCapacities, type ClusterInstanceState, type ClusterPyramid, type ClusterScene, type ClusterViewState } from "../clusters";
import { clusterStatsOf, gatherClusterStats } from "../clusters/counters";
import { CLUSTER_DRAW_VERTICES } from "../clusters/layout";
import { FrameCommands, type GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { PYRAMID_KERNEL } from "../visibility/gpuCulling";
import { levelHeight, levelWidth, PYRAMID_FLOATS } from "../visibility/pyramid";
import type { VisibilityView } from "../visibility/types";
import { markClusterCarrier, type ClusterDrawStorage } from "./clusterVertexPull";
import { setMeshLayer } from "./layerMasks";
import { markLightmapSource } from "./lightmapPlugin";

/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x100;

/** The default capacities (ADR 0781 §3, the High tier's); the pool is capped by the device's binding size. */
const CAPACITIES: ClusterCapacities = {
  instances: 262_144,
  clusters: 2_097_152,
  nodes: 262_144,
  groups: 262_144,
  bins: 1024,
  binMapEntries: 1_048_576,
  views: 4,
  visibleClusters: 131_072,
  queueItems: 131_072,
  poolBytes: 256 * 1024 * 1024,
};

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

// --- Depth for the pyramids -----------------------------------------------------------------------------------------

/** Who wants each camera's depth. */
const wanted = new WeakMap<Camera, ClusterDraws>();

/** The geometry pass of `camera` drew its linear depth into `depth`, and nothing wrote to it since (ADR 0781 §4). */
export function clusterViewDepthDrawn(camera: Camera, depth: () => InternalTexture | null): void {
  wanted.get(camera)?.depthDrawn(camera, depth());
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

/** A camera's view this frame. */
interface View {
  readonly id: number;
  readonly camera: Camera;
  /** `ClusterViewState` as `setView` copies it, refilled each frame. */
  readonly state: { planes: Float32Array; clip: Float32Array; eye: Float32Array; orthographic: boolean; pixelScale: number; pixelError: number; near: number; minSize: number; layers: number; pyramid: ClusterPyramid | null };
  /** Its pyramid (made with its first depth) and the clip it was drawn with. */
  pyramid: GpuBuffer | null;
  readonly pyramidState: { buffer: GpuBuffer; clip: Float32Array };
  held: boolean;
  /** The depth texture the pyramid's bind group reads. */
  depth: unknown;
  readonly group: string;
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
  movedAt = -1;
  dirtyAt = -1;
  placed = false;
  released = false;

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

/** @internal One scene's cluster draws, on WebGPU only. */
export class ClusterDraws {
  /** The frame (`encode` calls) so far. */
  frame = 0;
  private readonly culling: ClusterScene;
  private readonly commands: FrameCommands;
  private readonly pyramids: GpuKernel;
  private readonly wrappers = new Map<GpuBuffer, StorageBuffer>();
  private storage: ClusterDrawStorage;
  private storageVersion = -1;
  /** Arguments of no instances, for a carrier drawn by a camera without a cluster view. */
  private readonly none: GpuBuffer;
  private readonly meshes = new Map<ClusterMesh, Registered>();
  private readonly bins = new Map<string, Bin>();
  private readonly carrierBins = new Map<AbstractMesh, Bin>();
  /** Carriers, listed into each cluster view. */
  private readonly carriers: Mesh[] = [];
  private readonly views = new Map<Camera, View>();
  private readonly viewList: View[] = [];
  private readonly drawnViews: number[] = [];
  /** Instances to upload this frame, and those that moved last frame (their previous matrix settles this one). */
  private dirty: ClusterDrawn[] = [];
  private settling: ClusterDrawn[] = [];
  private nextSettling: ClusterDrawn[] = [];
  private readonly noBins: number[] = [];
  private readonly camBins: number[] = [];
  private isReady = false;
  private drawing = true;
  private disposed = false;

  /**
   * The cluster draws of `scene`, or null where the engine can't (WebGL2, the null engine, a device without compute or
   * `indirect-first-instance`). `ready` is called once the culling's shaders compiled: until then renderers draw classic.
   */
  static create(scene: Scene, ready: () => void): ClusterDraws | null {
    const engine = scene.getEngine();
    const device = (engine as unknown as Internals)._device;
    if (!engine.isWebGPU || !device || !engine.getCaps().supportComputeShaders || !device.features?.has("indirect-first-instance")) return null;
    return new ClusterDraws(scene, device, ready);
  }

  private constructor(
    private readonly scene: Scene,
    private readonly device: NonNullable<Internals["_device"]>,
    ready: () => void,
  ) {
    const engine = scene.getEngine();
    const e = engine as unknown as Internals;
    this.commands = new FrameCommands(device, { encoder: () => e._uploadEncoder, afterFrame: (done) => void engine.onEndFrameObservable.addOnce(done) });
    const limits = device.limits;
    const poolBytes = Math.min(CAPACITIES.poolBytes, limits?.maxStorageBufferBindingSize ?? CAPACITIES.poolBytes, limits?.maxBufferSize ?? CAPACITIES.poolBytes);
    this.culling = createClusterScene(device, this.commands, {
      capacities: { ...CAPACITIES, poolBytes },
      factory: (size, label) => {
        const sb = new StorageBuffer(engine as never, size, Constants.BUFFER_CREATIONFLAG_READWRITE, label);
        const gpu = sb.getBuffer().underlyingResource as GpuBuffer;
        this.wrappers.set(gpu, sb);
        return gpu;
      },
    });
    this.storage = this.wrap();
    this.pyramids = new GpuKernel(device, PYRAMID_KERNEL);
    this.none = device.createBuffer({ size: 16, usage: INDIRECT | BUFFER.COPY_DST, label: "cluster no draw" }); // zeros: no instance
    keep(e, this.culling.buffers.args as object);
    keep(e, this.none as object);
    void Promise.all([this.culling.compiled, this.pyramids.ready]).then(([culling, pyramid]) => {
      const errors = [...culling, ...pyramid];
      if (this.disposed) return;
      if (errors.length) console.warn(`[myco] cluster culling: its shaders didn't compile, so cluster meshes draw their classic levels:\n${errors.join("\n")}`);
      else {
        this.isReady = true;
        ready();
      }
    });
  }

  /** Whether renderers may draw through clusters: the culling compiled and the device is there. */
  get ready(): boolean {
    return this.isReady && !this.culling.lost;
  }

  /**
   * An instance of `mesh` drawing surface `s` with `materials[s]` and `look`, through `pose` for a node-space part. Null
   * when the scene is full: the renderer draws classic.
   */
  acquire(mesh: ClusterMesh, materials: readonly Material[], look: ClusterLook, pose: NodePose | null): ClusterDrawn | null {
    let registered = this.meshes.get(mesh);
    if (!registered) {
      const id = this.culling.addMesh(mesh);
      if (id === null) return null;
      this.meshes.set(mesh, (registered = { id, refs: 0 }));
    }
    const id = this.culling.addInstance(registered.id);
    if (id === null) {
      if (registered.refs === 0) this.dropMesh(mesh, registered);
      return null;
    }
    registered.refs++;
    const drawn = new ClusterDrawn(this, mesh, registered, id, materials, look, pose);
    for (let s = 0; s < materials.length; s++) drawn.bins[s] = this.bin(materials[s]!, look, false, mesh.streams);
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
    this.culling.removeInstance(drawn.id);
    for (const b of drawn.bins) if (b) this.unbin(b);
    for (const b of drawn.mirroredBins ?? []) if (b) this.unbin(b);
    if (--drawn.registered.refs === 0) this.dropMesh(drawn.mesh, drawn.registered);
  }

  /** Whether `mesh` is a carrier: views list carriers only where they draw clusters. */
  owns(mesh: AbstractMesh): boolean {
    return this.carrierBins.has(mesh);
  }

  /** Append the carriers, which a cluster view draws. */
  carriersInto(out: AbstractMesh[]): void {
    for (const c of this.carriers) out.push(c);
  }

  /** Carriers draw (in views that list them) only while some view draws clusters. */
  setDrawing(drawing: boolean): void {
    if (this.drawing === drawing) return;
    this.drawing = drawing;
    for (const c of this.carriers) c.setEnabled(drawing);
  }

  /**
   * `camera` draws clusters this frame, as `view` sees it (a game camera's view, ADR 0781 §7). False when the scene has no
   * room for another view: the view draws classic.
   */
  useView(camera: Camera, view: VisibilityView, pixelError: number): boolean {
    if (!this.ready) return false;
    let v = this.views.get(camera);
    if (!v) {
      const id = this.culling.addView("camera");
      if (id === null) return false;
      const state = { planes: new Float32Array(24), clip: new Float32Array(16), eye: new Float32Array(3), orthographic: false, pixelScale: 1, pixelError: 1, near: 0.1, minSize: 0, layers: 0, pyramid: null };
      v = { id, camera, state, pyramid: null, pyramidState: { buffer: null as unknown as GpuBuffer, clip: new Float32Array(16) }, held: false, depth: null, group: `view${id}`, usedAt: -1, live: false };
      this.views.set(camera, v);
      this.viewList.push(v);
      wanted.set(camera, this);
    }
    const s = v.state;
    s.planes.set(view.planes);
    s.clip.set(view.viewProjection);
    s.eye[0] = view.position[0];
    s.eye[1] = view.position[1];
    s.eye[2] = view.position[2];
    s.orthographic = view.projection === "orthographic";
    // Pixels per unit of error at distance 1 (`ClusterViewState.pixelScale`).
    s.pixelScale = s.orthographic ? view.heightPx / Math.max(2 * view.orthoHalfHeight, 1e-6) : (view.heightPx * view.sy) / 2;
    s.pixelError = pixelError;
    s.near = view.near;
    s.layers = camera.layerMask >>> 0;
    s.pyramid = v.held && !s.orthographic ? v.pyramidState : null;
    this.culling.setView(v.id, s as ClusterViewState);
    v.usedAt = this.frame;
    return true;
  }

  /**
   * Record this frame's culling (after every `useView`): instances that changed go up, then each view used this frame is
   * culled and binned into the upload encoder, submitted before the frame's draws.
   */
  encode(): void {
    if (!this.ready) return;
    const frame = this.frame;
    // Moved last frame, still this one: last frame's matrix is this one's now (motion vectors settle).
    for (const d of this.settling) {
      if (d.released || d.movedAt === frame) continue;
      d.state.previous.set(d.state.world);
      this.changed(d);
    }
    this.settling.length = 0;
    const next = this.nextSettling;
    for (const d of this.dirty) {
      if (d.released) continue;
      this.culling.setInstance(d.id, d.state as ClusterInstanceState);
      if (d.movedAt === frame) next.push(d);
    }
    this.dirty.length = 0;
    this.nextSettling = this.settling;
    this.settling = next;
    this.culling.upload();
    if (this.culling.buffers.version !== this.storageVersion) this.storage = this.wrap();
    const encoder = (this.scene.getEngine() as unknown as Internals)._uploadEncoder;
    const drawn = this.drawnViews;
    drawn.length = 0;
    for (let i = this.viewList.length - 1; i >= 0; i--) {
      const v = this.viewList[i]!;
      v.live = v.usedAt === frame;
      if (v.live) {
        this.culling.encodeEarly(encoder, v.id);
        drawn.push(v.id);
      } else if (frame - v.usedAt > VIEW_FRAMES) this.dropView(v, i);
    }
    gatherClusterStats(this.culling, drawn, clusterStatsOf(this.scene));
    this.frame++;
  }

  /** `camera`'s geometry pass drew its linear depth into `depth`: its pyramid, tested against next frame. */
  depthDrawn(camera: Camera, depth: InternalTexture | null): void {
    const v = this.views.get(camera);
    const texture = depth?._hardwareTexture as { underlyingResource: { createView(d?: object): unknown } | null } | null | undefined;
    if (!v || !v.live || v.state.orthographic || !texture?.underlyingResource) return;
    const resource = texture.underlyingResource;
    if (!v.pyramid) {
      v.pyramid = this.device.createBuffer({ size: PYRAMID_FLOATS * 4, usage: BUFFER.STORAGE, label: `cluster pyramid ${v.id}` });
      (v.pyramidState as { buffer: GpuBuffer }).buffer = v.pyramid;
    }
    if (resource !== v.depth) {
      v.depth = resource;
      this.pyramids.invalidate();
    }
    const e = this.scene.getEngine() as unknown as Internals;
    e._endCurrentRenderPass();
    const pyramid = v.pyramid;
    this.pyramids.encode(e._renderEncoder, this.pyramids.group(v.group, () => [{ binding: 0, view: resource.createView() }, { binding: 1, buffer: pyramid }]), PYRAMID_DISPATCHES);
    v.pyramidState.clip.set(v.state.clip);
    v.held = true;
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.carriers) c.dispose();
    this.carriers.length = 0;
    this.carrierBins.clear();
    this.bins.clear();
    for (let i = this.viewList.length - 1; i >= 0; i--) this.dropView(this.viewList[i]!, i);
    this.culling.dispose();
    this.pyramids.dispose();
    this.commands.submitted(() => this.none.destroy());
    this.wrappers.clear();
  }

  // --- internals ------------------------------------------------------------------------------------------------------

  /** The scene's draw buffers as Babylon storage buffers; wrappers of buffers it replaced are forgotten. */
  private wrap(): ClusterDrawStorage {
    const b = this.culling.buffers;
    this.storageVersion = b.version;
    const of = (gpu: GpuBuffer) => this.wrappers.get(gpu) ?? null;
    const storage: ClusterDrawStorage = { pool: of(b.pool), clusters: of(b.clusters), instances: of(b.instances), visible: of(b.visible) };
    for (const gpu of this.wrappers.keys()) if (gpu !== b.pool && gpu !== b.clusters && gpu !== b.instances && gpu !== b.visible) this.wrappers.delete(gpu);
    return storage;
  }

  private setBins(drawn: ClusterDrawn): void {
    const bins = drawn.state.mirrored && drawn.mirroredBins ? drawn.mirroredBins : drawn.bins;
    const n = drawn.mesh.surfaces;
    const cam = this.camBins, none = this.noBins;
    cam.length = none.length = n;
    for (let s = 0; s < n; s++) {
      cam[s] = bins[s]?.id ?? NO_BIN;
      none[s] = NO_BIN;
    }
    this.culling.setInstanceBins(drawn.id, cam, none);
  }

  /** The bin of `material` in `look` and winding, made with its carrier the first time. Null when the scene is full. */
  private bin(material: Material, look: ClusterLook, mirrored: boolean, streams: number): Bin | null {
    const key = `${idOf(material)}|${look.receiveShadows ? 1 : 0}|${look.applyFog ? 1 : 0}|${look.layer}|${idOf(look.lightmap)}|${mirrored ? 1 : 0}|${streams}`;
    let bin = this.bins.get(key);
    if (!bin) {
      const id = this.culling.addBin();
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
    this.culling.removeBin(bin.id);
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
    if (!context || !bin) return;
    const camera = this.scene.activeCamera;
    const v = camera ? this.views.get(camera) : undefined;
    const live = !!v && v.live;
    const args = (live ? this.culling.buffers.args : this.none) as object;
    const offset = live ? this.culling.argsOffset(v!.id, bin.id) : 0;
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
    this.culling.removeMesh(registered.id);
  }

  private dropView(v: View, at: number): void {
    this.culling.removeView(v.id);
    this.views.delete(v.camera);
    this.viewList.splice(at, 1);
    if (wanted.get(v.camera) === this) wanted.delete(v.camera);
    const pyramid = v.pyramid;
    if (pyramid) this.commands.submitted(() => pyramid.destroy());
  }
}
