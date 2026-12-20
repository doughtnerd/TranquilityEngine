/**
 * The caster feed of the virtual shadow maps on the Babylon backend (ADR 0782 §4, wave-2 task T13): each frame, the
 * frame's shadow casters (the meshes the cascades would draw, `meshes.ts`'s caster list) into the core's caster table
 * (`VirtualShadows.setCaster`) and their bins into the core and the raster (`addBin`, `VsmRaster.setBin`).
 *
 * - **Geometry is Babylon's own.** A bin draws a submesh's index range straight from the geometry's index and position
 *   `GPUBuffer`s (their usage has `STORAGE` and `INDEX`/`VERTEX`; `spikes/vsm-buffers/`, 0 wrong texels on SwiftShader),
 *   at the vertex buffer's stride and byte offset. No copy.
 * - **Bins:** one per (geometry, submesh range, pool) for opaque and skinned casters, and per (geometry, submesh range,
 *   material, pool) for cutout ones. The pool is the caster's: a mover's bin draws into the composite pool, a still
 *   caster's into the static pool, so a caster that starts or stops moving changes bin. Bins are counted and freed when
 *   their last caster goes.
 * - **Casters:** one per (mesh or instance, submesh). A mesh with thin instances has one per thin instance and submesh:
 *   world = mesh world × instance (`_thinInstanceDataStorage.matrixData`), box = the local box through it.
 * - **Movers** (0741's rule, `lights/casterMotion.ts`, shared with `cascadeCache.ts`'s `CasterWatch`): a skinned mesh
 *   (its positions are the skin kernel's output, `SKIN_STRIDE` bytes a vertex: ADR 0370), a mesh with morph targets or a
 *   Babylon skeleton, a material whose vertices move with time (`shadowMoves`), a fading LOD (`fadesIn`), and one that
 *   moved within its settle frames (doubled each time it moves again after settling). Motion is each caster's own (ADR
 *   0812, as Unreal invalidates instance by instance): a mesh's world matrix or thin-instance buffer changing only says
 *   to look, and a row moved when its world differs from the one it held, so one swaying instance of a caster batch
 *   doesn't send the batch's still instances (a building's walls and roof) to the composite pool.
 * - **Cutout:** a material that alpha-tests draws its albedo's (or opacity texture's) alpha against its cutoff; until
 *   the texture is on the GPU the caster is hidden.
 * - **Babylon-path casters** (wave 5, T26, `vsmBabylonPath`): a part whose material has its own shadow-depth shader
 *   (a graph's vertex offset or alpha, `shadowDepthWrapper`) keeps its row, hidden from the raw raster and moving (so
 *   its pages are composed), and is listed in `pageCasters` for the renderer to draw into placed pages
 *   (`virtualShadowPageDraws.ts`); a moving one past `shadowMovesDistance` of the camera draws raw instead, rigid.
 * - **Cluster casters** (ADR 0781 §7, 0782 T25): while the scene's cluster casters are drawn into the virtual maps (the
 *   `clusters` port given to `update`: the frame's cascade expander, `meshBatches.ts`), the rows of instances that cast
 *   through clusters are hidden, as the cascades leave their classic casters out: before, both drew (right depth, twice
 *   the cost). A row's world and box stay, so it shows again where it stands when the instance stops.
 * - **HLOD proxies** (ADR 0786 §2.4 "Shadows"): a proxy's casters draw into the sun levels whose texel is at least its
 *   layer's error or texel (`hlodCasterTexel`, `sunLevelForTexel`), the coarse levels only.
 * - **Change detection:** a caster's row is set only when something it holds changed (world, thin instances, mover,
 *   bin, hidden), so a still scene sets nothing. A steady frame allocates nothing: entries, rows and boxes are made when
 *   a mesh first appears, and the frame walks arrays by index.
 *
 * Also the world bounds of the casters fed now, for the sun's depth range (ADR 0782 §1 "Depth range"): the union of
 * their boxes, made again on a frame a caster comes, goes or moves (a mover each frame), so it shrinks when casters go
 * (a streamed cell or an HLOD proxy hidden, ADR 0786 §2.4). Never per frame otherwise.
 *
 * Relies on Babylon internals: `engine._device`, a vertex buffer's `effectiveByteStride`/`effectiveByteOffset` and
 * `getBuffer().underlyingResource`, `_thinInstanceDataStorage`, a texture's `_hardwareTexture.view`. Re-check on each
 * Babylon upgrade. Not public API (ADR 0010).
 */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { CascadeExpander } from "./shadowCulling";
import { casterMotion, stepCasterMotion, type CasterMotion } from "../lights/casterMotion";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { SKIN_STRIDE } from "../skinning/skinKernel";
import type { VirtualShadows, VsmBinId, VsmCasterId, VsmCasterState } from "../vsm/index";
import { vsmBabylonPath } from "../vsm/pageDraws";
import type { VsmAlphaSource, VsmRaster, VsmRasterBin, VsmVertexFormat } from "../vsm/raster";
import { thinInstancesVersion } from "./localShadows";
import { fadesIn } from "./lodFade";
import { shadowMoves } from "./movingShadows";
import { drawTakesPart, queueOfDraw } from "./queues";
import { sunLevelForTexel } from "../vsm/pageMath";
import { hlodCasterTexel } from "./hlodProxies";

/** A caster's row, kept and changed in place. */
interface Row {
  world: Float32Array;
  boxMin: Float32Array;
  boxMax: Float32Array;
  bin: VsmBinId;
  casts: boolean;
  cutout: boolean;
  mover: boolean;
  mirrored: boolean;
  hidden: boolean;
  geometry: number;
  material: number;
  version: number;
  /** The finest sun level it draws into (0: every level; an HLOD proxy's coarse levels, ADR 0786 §2.4). */
  minLevel: number;
  /** 0741's mover rule for this instance alone (ADR 0812): its own world decides whether it moved. */
  readonly motion: CasterMotion;
}

/** A bin and how many casters draw with it. */
interface Bin {
  readonly key: string;
  readonly id: VsmBinId;
  users: number;
}

/** One submesh's part of a mesh entry: its two bins (static, composite) and its alpha source. */
interface Part {
  readonly subMesh: SubMesh;
  readonly material: Material | null;
  /** The bins of its still and moving casters (null until first needed, or when the bin table is full). */
  bins: [Bin | null, Bin | null];
  readonly cutout: boolean;
  /** Its material has a shadow-depth shader of its own (Babylon's `shadowDepthWrapper`: a graph's vertex offset or alpha). */
  readonly wrapped: boolean;
  /** Its material's vertices move with time (`shadowMoves`). */
  readonly moves: boolean;
  /** Drawn by the renderer into placed pages this frame (T26, `vsmBabylonPath`), not by the raw raster. */
  babylon: boolean;
  /** Its alpha source once the texture is on the GPU. */
  alpha: VsmAlphaSource | null;
  readonly alphaTexture: BaseTexture | null;
}

/** A mesh the feed follows. */
interface Entry {
  readonly mesh: AbstractMesh;
  /** What its casters were made from: a change makes them again. */
  geometry: unknown;
  materials: unknown;
  parts: Part[];
  /** Its source's submesh count when built. */
  subMeshes: number;
  /** Casters: `instances × parts`, instance-major. */
  casters: VsmCasterId[];
  rows: Row[];
  instances: number;
  flag: number;
  thin: number;
  /** Whether its vertices move whatever its matrices do (skinned, morphs, a moving material, a fade, the Babylon path). */
  always: boolean;
  /** How many of its rows are movers (each row follows its own motion, ADR 0812). */
  moving: number;
  at: number;
  /** Where it was in the live list. */
  index: number;
  /** The clusters port's `clusterVersion` for it when its rows were last written (`NO_CLUSTERS`: no port). */
  clustered: number;
  /** Its world box (the union of its rows'), and its page draws' caster while some part takes the Babylon path (T26). */
  readonly box: Float32Array;
  page: VsmPageCaster | null;
}

/**
 * A caster the renderer draws into placed pages this frame (ADR 0782 T26): its mesh, the submeshes taking the Babylon
 * path, and its world box (min x, y, z, max x, y, z).
 */
export interface VsmPageCaster {
  readonly mesh: AbstractMesh;
  readonly subMeshes: SubMesh[];
  readonly box: Float32Array;
}

/** Babylon internals read here. */
interface BabylonInternals {
  _thinInstanceDataStorage?: { instancesCount: number; matrixData: Float32Array | null };
  morphTargetManager?: unknown;
  skeleton?: unknown;
  sourceMesh?: AbstractMesh;
  geometry?: { uniqueId: number; readonly extend?: { minimum: Vector3; maximum: Vector3 }; getIndexBuffer(): { underlyingResource?: GpuBuffer; is32Bits?: boolean } | null } | null;
}

/**
 * Which casters' instances cast through clusters into the virtual maps this frame (the frame's cascade expander), for
 * `VsmCasterFeed.update`: null while the cluster casters aren't drawn into them.
 */
export type VsmClusteredCasters = Pick<CascadeExpander, "clusterVersion" | "castsThroughClusters">;

/** An entry's `clustered` without a clusters port (no int32 version equals it). */
const NO_CLUSTERS = Number.MIN_SAFE_INTEGER;

/** What the feed uses of the core. */
export type VsmFeedShadows = Pick<VirtualShadows, "addCaster" | "setCaster" | "removeCaster" | "addBin" | "removeBin">;

const VERTEX_FORMATS: Record<number, VsmVertexFormat | undefined> = { 2: "float32x2", 3: "float32x3", 4: "float32x4" };

/** The Babylon side of one scene's caster feed (see the head of this file). */
export class VsmCasterFeed {
  private readonly entries = new Map<AbstractMesh, Entry>();
  private readonly live: Entry[] = [];
  private readonly bins = new Map<string, Bin>();
  private frame = 0;
  private readonly sampler: unknown;
  /** The world box of the casters fed now: min x, y, z, max x, y, z (empty: none). */
  readonly bounds = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  /** Bumped when `bounds` changes. */
  boundsVersion = 0;
  /** Whether a caster came, went or moved this frame (`bounds` made again at its end). */
  private boundsStale = false;
  /** This frame's Babylon-path casters (T26), and their boxes six numbers each (both refilled in place each frame). */
  readonly pageCasters: VsmPageCaster[] = [];
  pageBoxes = new Float32Array(0);
  private readonly eye = new Float64Array(3);
  private movesDistance = Infinity;
  private clusters: VsmClusteredCasters | null = null;

  constructor(
    private readonly shadows: VsmFeedShadows,
    private readonly raster: Pick<VsmRaster, "setBin">,
    device: { createSampler?(d: object): unknown },
  ) {
    this.sampler = device.createSampler?.({ label: "vsm alpha", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" }) ?? null;
  }

  /** How many bins are in use. */
  get binCount(): number {
    return this.bins.size;
  }

  /**
   * This frame's casters (`meshes`, the cascades' caster list), seen from `eye` (the frame's camera; none: every
   * distance is 0), with the tier's `shadowMovesDistance` (T26: past it a moving graph caster draws raw, rigid). `clusters`
   * says which instances cast through clusters this frame (their rows hidden); null when cluster casters aren't drawn.
   */
  update(meshes: readonly AbstractMesh[], eye?: { readonly x: number; readonly y: number; readonly z: number }, movesDistance = Infinity, clusters: VsmClusteredCasters | null = null): void {
    const frame = ++this.frame;
    this.clusters = clusters;
    this.eye[0] = eye ? eye.x : NaN;
    this.eye[1] = eye ? eye.y : NaN;
    this.eye[2] = eye ? eye.z : NaN;
    this.movesDistance = movesDistance;
    this.pageCasters.length = 0;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh || !mesh.isEnabled() || !mesh.isVisible) continue;
      let e = this.entries.get(mesh);
      if (!e) {
        e = { mesh, geometry: null, materials: null, parts: [], subMeshes: -1, casters: [], rows: [], instances: 0, flag: -1, thin: -1, always: false, moving: 0, at: frame, index: this.live.length, clustered: NO_CLUSTERS, box: new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]), page: null };
        this.entries.set(mesh, e);
        this.live.push(e);
      }
      e.at = frame;
      this.follow(e, frame);
      if (e.page) this.pageCasters.push(e.page);
    }
    this.packPageBoxes();
    // Meshes gone this frame: their casters and bins go.
    for (let i = this.live.length - 1; i >= 0; i--) {
      const e = this.live[i]!;
      if (e.at === frame) continue;
      this.release(e);
      this.entries.delete(e.mesh);
      const last = this.live.pop()!;
      if (last !== e) {
        this.live[i] = last;
        last.index = i;
      }
      this.boundsStale = true;
    }
    if (this.boundsStale) this.unionBounds();
  }

  /** `bounds` as the union of the live casters' boxes. */
  private unionBounds(): void {
    this.boundsStale = false;
    const b = this.bounds;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let i = 0; i < this.live.length; i++) {
      const e = this.live[i]!;
      if (e.casters.length === 0 || !(e.box[0]! <= e.box[3]!)) continue;
      const x = e.box;
      if (x[0]! < lx) lx = x[0]!;
      if (x[1]! < ly) ly = x[1]!;
      if (x[2]! < lz) lz = x[2]!;
      if (x[3]! > hx) hx = x[3]!;
      if (x[4]! > hy) hy = x[4]!;
      if (x[5]! > hz) hz = x[5]!;
    }
    if (b[0] === lx && b[1] === ly && b[2] === lz && b[3] === hx && b[4] === hy && b[5] === hz) return;
    b[0] = lx;
    b[1] = ly;
    b[2] = lz;
    b[3] = hx;
    b[4] = hy;
    b[5] = hz;
    this.boundsVersion++;
  }

  /** Every caster and bin removed. */
  dispose(): void {
    for (const e of this.live) this.release(e);
    this.live.length = 0;
    this.entries.clear();
  }

  private follow(e: Entry, frame: number): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    mesh.computeWorldMatrix();
    const source = (mesh.sourceMesh ?? mesh) as AbstractMesh & BabylonInternals;
    const geometry = source.geometry ?? null;
    const materials = mesh.material;
    const thinStore = mesh._thinInstanceDataStorage;
    const instances = thinStore && thinStore.instancesCount > 0 && thinStore.matrixData ? thinStore.instancesCount : 1;
    // Made again when what its casters come from changed (geometry, materials, submeshes, thin instance count).
    if (e.geometry !== geometry || e.materials !== materials || e.instances !== instances || e.subMeshes !== (source.subMeshes?.length ?? 0)) {
      this.release(e);
      e.geometry = geometry;
      e.materials = materials;
      e.instances = instances;
      e.subMeshes = source.subMeshes?.length ?? 0;
      this.build(e, source);
      e.flag = -1;
    }
    const flag = mesh.getWorldMatrix().updateFlag, thin = thinInstancesVersion(mesh);
    const moved = e.flag !== flag || e.thin !== thin;
    // A first sight, or casters made again, isn't a move.
    const known = e.flag !== -1;
    if (moved) {
      e.flag = flag;
      e.thin = thin;
    }
    // T26: which parts the renderer draws into placed pages. Those are movers (their pages are composed each frame); a
    // moving graph material past `shadowMovesDistance` draws raw and rigid, in its rest pose.
    // Its rows' box (last written), or before any its mesh's world box.
    if (!(e.box[0]! <= e.box[3]!)) {
      const w = mesh.getBoundingInfo().boundingBox;
      e.box[0] = w.minimumWorld.x;
      e.box[1] = w.minimumWorld.y;
      e.box[2] = w.minimumWorld.z;
      e.box[3] = w.maximumWorld.x;
      e.box[4] = w.maximumWorld.y;
      e.box[5] = w.maximumWorld.z;
    }
    const distance = boxDistance(e.box, this.eye);
    let babylon = false, switched = false;
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      const b = vsmBabylonPath(part.wrapped, part.cutout, part.moves, distance, this.movesDistance);
      if (b !== part.babylon) ((part.babylon = b), (switched = true));
      if (b) babylon = true;
    }
    let always = !!mesh.skeleton || !!mesh.morphTargetManager || fadesIn(source) || babylon;
    for (let p = 0; p < e.parts.length; p++) if (this.skinned(e.parts[p]!) || movesHere(e.parts[p]!)) always = true;
    const turned = e.always !== always || switched;
    e.always = always;
    this.pageOf(e, babylon);
    const clustered = this.clusters ? this.clusters.clusterVersion(mesh) : NO_CLUSTERS;
    const reclustered = clustered !== e.clustered;
    e.clustered = clustered;
    // A row still settling steps its motion every frame until it is still again.
    if (!moved && !turned && e.moving === 0 && !reclustered && !this.pending(e)) return;
    this.write(e, moved, known, frame);
  }

  /** `e`'s page draws' caster: its Babylon-path parts' submeshes and its box, while it has some (`babylon`). */
  private pageOf(e: Entry, babylon: boolean): void {
    if (!babylon) {
      e.page = null;
      return;
    }
    const page = (e.page ??= { mesh: e.mesh, subMeshes: [], box: e.box });
    const subs = page.subMeshes;
    let n = 0;
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      if (!part.babylon) continue;
      if (subs[n] !== part.subMesh) subs[n] = part.subMesh;
      n++;
    }
    if (subs.length !== n) subs.length = n;
  }

  /** `pageBoxes` from this frame's page casters (grown to the most a frame has had). */
  private packPageBoxes(): void {
    const list = this.pageCasters;
    if (this.pageBoxes.length < list.length * 6) this.pageBoxes = new Float32Array(list.length * 6);
    for (let i = 0; i < list.length; i++) this.pageBoxes.set(list[i]!.box, i * 6);
  }

  /** Whether a cutout part's texture arrived since (its casters are hidden until it does). */
  private pending(e: Entry): boolean {
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      if (part.cutout && !part.alpha && this.alphaOf(part)) return true;
    }
    return false;
  }

  /** The parts and caster ids of `e` (its rows' boxes and worlds are written by `write`). */
  private build(e: Entry, source: AbstractMesh): void {
    e.parts = [];
    const subMeshes = source.subMeshes ?? [];
    for (let s = 0; s < subMeshes.length; s++) {
      const subMesh = subMeshes[s]!;
      const material = subMesh.getMaterial() ?? null;
      if (material && !drawTakesPart(e.mesh, material, "castShadows")) continue;
      const cutout = !!material && queueOfDraw(e.mesh, material) === "cutout"; // ADR 0779 §1: the queue decides, as `clusterShadows.ts`
      const wrapped = !!material?.shadowDepthWrapper;
      // A wrapped material's alpha is its graph's (its shadow shader clips by it): no texture for the raw raster to read.
      e.parts.push({ subMesh, material, bins: [null, null], cutout, wrapped, moves: shadowMoves(material), babylon: false, alpha: null, alphaTexture: cutout && !wrapped ? alphaTextureOf(material) : null });
    }
    const count = e.instances * e.parts.length;
    e.casters = [];
    e.rows = [];
    for (let c = 0; c < count; c++) {
      const id = this.shadows.addCaster();
      if (id === null) break;
      e.casters.push(id);
      e.rows.push({ world: new Float32Array(16), boxMin: new Float32Array(3), boxMax: new Float32Array(3), bin: -1, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 0, material: 0, version: 0, minLevel: 0, motion: casterMotion(this.frame) });
    }
  }

  /**
   * Writes `e`'s rows: worlds and boxes when its matrices may have changed (`moved`), bins and flags always. Each row
   * is a mover by its own motion (ADR 0812): a row moved when its world differs from the one it held (`known`: it held
   * one; a first sight isn't a move), so a buffer written again for one instance (a caster batch with a swaying member)
   * leaves its still neighbours in the static pool.
   */
  private write(e: Entry, moved: boolean, known: boolean, frame: number): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    const world = mesh.getWorldMatrix().m;
    const thin = e.instances > 1 || (mesh._thinInstanceDataStorage?.instancesCount ?? 0) > 0 ? mesh._thinInstanceDataStorage!.matrixData : null;
    // ADR 0812: an instance's box is its geometry's through its world. A thin-instanced mesh's own bounds cover every
    // instance (or nothing, for a batch whose bounds Babylon doesn't sync), so they can't box one.
    const extend = thin ? (e.geometry as BabylonInternals["geometry"])?.extend : undefined;
    const local = extend ?? ((mesh.sourceMesh ?? mesh) as AbstractMesh).getBoundingInfo().boundingBox;
    const geometryId = (e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0;
    const minLevel = sunLevelForTexel(hlodCasterTexel(e.mesh));
    if (moved) e.box.set(EMPTY_BOX);
    const clusters = this.clusters, next = SCRATCH_WORLD;
    let moving = 0;
    for (let c = 0; c < e.casters.length; c++) {
      const instance = (c / e.parts.length) | 0;
      const part = e.parts[c % e.parts.length]!;
      const row = e.rows[c]!;
      let rowMoved = false;
      if (moved) {
        if (thin) multiply(world, thin, instance * 16, next);
        else next.set(world);
        rowMoved = known && !sameMatrix(row.world, next);
        if (rowMoved || !known) {
          row.world.set(next);
          transformBox(row.world, local.minimum, local.maximum, row.boxMin, row.boxMax);
          row.mirrored = determinant3(row.world) < 0;
          this.boundsStale = true;
        }
        for (let k = 0; k < 3; k++) {
          if (row.boxMin[k]! < e.box[k]!) e.box[k] = row.boxMin[k]!;
          if (row.boxMax[k]! > e.box[3 + k]!) e.box[3 + k] = row.boxMax[k]!;
        }
      }
      const mover = !stepCasterMotion(row.motion, frame, rowMoved, e.always);
      if (mover) moving++;
      const bin = this.binOf(e, part, mover ? 1 : 0);
      row.bin = bin ? bin.id : -1;
      row.cutout = part.cutout;
      row.mover = mover;
      // A Babylon-path part's row stays (its box composes its pages) but draws nothing raw: the renderer draws it (T26).
      // One whose instance casts through clusters is drawn by the cluster pairs (T25).
      row.hidden = !bin || part.babylon || (part.cutout && !part.alpha) || (clusters !== null && clusters.castsThroughClusters(mesh, instance));
      row.geometry = geometryId;
      row.material = part.material?.uniqueId ?? 0;
      row.version = part.alpha ? alphaVersion(part.alpha) : 0;
      row.minLevel = minLevel;
      this.shadows.setCaster(e.casters[c]!, row as VsmCasterState);
    }
    e.moving = moving;
  }

  /** `part`'s bin for `pool` (0 static, 1 composite), made the first time. */
  private binOf(e: Entry, part: Part, pool: 0 | 1): Bin | null {
    const had = part.bins[pool];
    if (had) return had;
    if (part.cutout && !part.alpha && !this.alphaOf(part)) return null;
    const draw = this.rasterBin(e, part, pool);
    if (!draw) return null;
    const sub = part.subMesh;
    const key = `${(e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0}|${sub.indexStart}|${sub.indexCount}|${pool}|${part.cutout ? (part.material?.uniqueId ?? 0) : ""}|${draw.position.stride}|${draw.position.offset}`;
    let bin = this.bins.get(key);
    if (!bin) {
      const id = this.shadows.addBin({ indexCount: sub.indexCount, firstIndex: sub.indexStart, baseVertex: 0 });
      if (id === null) return null;
      this.raster.setBin(id, draw);
      bin = { key, id, users: 0 };
      this.bins.set(key, bin);
    }
    bin.users += e.instances;
    part.bins[pool] = bin;
    return bin;
  }

  /** The raster's description of `part`'s draws into `pool`, or null when its buffers aren't on the GPU. */
  private rasterBin(e: Entry, part: Part, pool: 0 | 1): VsmRasterBin | null {
    const mesh = (e.mesh as AbstractMesh & BabylonInternals).sourceMesh ?? e.mesh;
    const position = stream(mesh.getVertexBuffer(VertexBuffer.PositionKind));
    const geometry = e.geometry as BabylonInternals["geometry"];
    const index = geometry?.getIndexBuffer();
    if (!position || !index?.underlyingResource) return null;
    const uv = part.cutout ? stream(mesh.getVertexBuffer(VertexBuffer.UVKind)) : null;
    const cutout = part.cutout && !!uv && !!part.alpha;
    return {
      pool: pool === 1 ? "composite" : "static",
      kind: cutout ? "cutout" : position.stride === SKIN_STRIDE ? "skinned" : "opaque",
      position,
      index: { buffer: index.underlyingResource, format: index.is32Bits ? "uint32" : "uint16" },
      ...(cutout ? { uv: uv!, alpha: part.alpha! } : {}),
    };
  }

  /** Whether `part` draws the skin kernel's output (ADR 0370: `SKIN_STRIDE` bytes a vertex). */
  private skinned(part: Part): boolean {
    const mesh = part.subMesh.getMesh();
    const vb = mesh.getVertexBuffer(VertexBuffer.PositionKind);
    return !!vb && byteStride(vb) === SKIN_STRIDE;
  }

  /** `part`'s alpha source, once its texture is on the GPU. */
  private alphaOf(part: Part): VsmAlphaSource | null {
    if (part.alpha) return part.alpha;
    const texture = part.alphaTexture;
    const internal = texture?.getInternalTexture();
    const view = (internal?._hardwareTexture as { view?: unknown } | null | undefined)?.view;
    if (!texture || !internal?.isReady || !view || !this.sampler) return null;
    const m = part.material as { alphaCutOff?: number; opacityTexture?: unknown } & { getAlphaFromRGB?: boolean };
    const fromRgb = texture === m.opacityTexture && !!(texture as { getAlphaFromRGB?: boolean }).getAlphaFromRGB;
    const t = texture as { uScale?: number; vScale?: number; uOffset?: number; vOffset?: number };
    part.alpha = { view, sampler: this.sampler, channel: fromRgb ? 0 : 3, cutoff: m.alphaCutOff ?? 0.4, transform: [t.uScale ?? 1, t.vScale ?? 1, t.uOffset ?? 0, t.vOffset ?? 0] };
    return part.alpha;
  }

  /** Removes `e`'s casters and its parts' uses of their bins. */
  private release(e: Entry): void {
    for (const id of e.casters) this.shadows.removeCaster(id);
    e.casters = [];
    e.rows = [];
    for (const part of e.parts) {
      for (let pool = 0; pool < 2; pool++) {
        const bin = part.bins[pool];
        if (!bin) continue;
        bin.users -= e.instances;
        if (bin.users <= 0) {
          this.shadows.removeBin(bin.id);
          this.raster.setBin(bin.id, null);
          this.bins.delete(bin.key);
        }
      }
      part.bins = [null, null];
    }
    e.parts = [];
  }

}

/** A part whose shadow moves by itself here: a moving material, unless a wrapped one past `shadowMovesDistance` (rigid). */
function movesHere(part: Part): boolean {
  return part.moves && (!part.wrapped || part.babylon);
}

const EMPTY_BOX = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

/** A row's world as computed this frame, before it is compared with the one it held. */
const SCRATCH_WORLD = new Float32Array(16);

/** Whether two 4×4 matrices are the same, value for value. */
function sameMatrix(a: Float32Array, b: Float32Array): boolean {
  for (let k = 0; k < 16; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** The distance from `eye` (NaN: none, 0) to world box `b` (0 inside; an empty box: 0). */
function boxDistance(b: Float32Array, eye: Float64Array): number {
  if (Number.isNaN(eye[0]) || !(b[0]! <= b[3]!)) return 0;
  let d = 0;
  for (let k = 0; k < 3; k++) {
    const p = eye[k]!, lo = b[k]!, hi = b[3 + k]!;
    const e = p < lo ? lo - p : p > hi ? p - hi : 0;
    d += e * e;
  }
  return Math.sqrt(d);
}

/** A vertex buffer as the raster reads it, or null when it isn't one it can (not float, or not on the GPU). */
function stream(vb: VertexBuffer | null | undefined): VsmRasterBin["position"] | null {
  if (!vb) return null;
  const buffer = (vb.effectiveBuffer ?? vb.getBuffer())?.underlyingResource as GpuBuffer | undefined;
  const format = vb.type === VertexBuffer.FLOAT && !vb.normalized ? VERTEX_FORMATS[vb.getSize()] : undefined;
  const offset = byteOffset(vb);
  if (!buffer || !format || offset % 4 !== 0) return null;
  return { buffer, stride: byteStride(vb), offset, format };
}

// The buffer WebGPU binds may be an aligned copy (Babylon's `buffer.align`, registered with the WebGPU engine): its
// stride and offset then; the buffer's own elsewhere.
const byteStride = (vb: VertexBuffer): number => vb.effectiveByteStride ?? vb.byteStride;
const byteOffset = (vb: VertexBuffer): number => vb.effectiveByteOffset ?? vb.byteOffset;

/** The texture a material's alpha test reads: its opacity texture, else its albedo (diffuse, base colour). */
function alphaTextureOf(material: Material): BaseTexture | null {
  const m = material as { opacityTexture?: BaseTexture | null; albedoTexture?: BaseTexture | null; diffuseTexture?: BaseTexture | null; baseTexture?: BaseTexture | null };
  return m.opacityTexture ?? m.albedoTexture ?? m.diffuseTexture ?? m.baseTexture ?? null;
}

/** A small number that changes with what an alpha test reads (`VsmCasterState.version`). */
function alphaVersion(a: VsmAlphaSource): number {
  return ((a.cutoff * 1024) | 0) ^ (a.channel << 12) ^ (((a.transform[0]! * 64) | 0) << 14) ^ (((a.transform[1]! * 64) | 0) << 20);
}

/** out = a × b (Babylon's row-vector order: b's instance matrix at `offset`, then a's world). Column-major 4 × 4. */
function multiply(a: ArrayLike<number>, b: ArrayLike<number>, offset: number, out: Float32Array): void {
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += b[offset + r * 4 + k]! * a[k * 4 + c]!;
      out[r * 4 + c] = s;
    }
  }
}

/** The world box of local box `lo`…`hi` through `m` (column-major), without corners: centre and absolute extents. */
function transformBox(m: Float32Array, lo: { x: number; y: number; z: number }, hi: { x: number; y: number; z: number }, outMin: Float32Array, outMax: Float32Array): void {
  const cx = (lo.x + hi.x) / 2, cy = (lo.y + hi.y) / 2, cz = (lo.z + hi.z) / 2;
  const ex = (hi.x - lo.x) / 2, ey = (hi.y - lo.y) / 2, ez = (hi.z - lo.z) / 2;
  for (let k = 0; k < 3; k++) {
    const centre = m[k]! * cx + m[4 + k]! * cy + m[8 + k]! * cz + m[12 + k]!;
    const extent = Math.abs(m[k]!) * ex + Math.abs(m[4 + k]!) * ey + Math.abs(m[8 + k]!) * ez;
    outMin[k] = centre - extent;
    outMax[k] = centre + extent;
  }
}

function determinant3(m: Float32Array): number {
  return m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
}
