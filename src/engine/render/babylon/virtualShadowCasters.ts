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
 *   doesn't send the batch's still instances (a building's walls and roof) to the composite pool. A thin-instance
 *   count that changes (a member of a caster batch joins or leaves, as its caster LOD or the shadow distance has it)
 *   keeps the row of every instance still in the buffer, wherever it now sits in it, and adds or removes the rest.
 * - **The render origin** (ADR 0786 §3.2): a rebase moves every row by the origin's move, as the caster table moves
 *   its own (`vsm/casters.ts`), so a row whose mesh the rebase moved with the space is the same place, not a mover.
 * - **Cutout:** a material that alpha-tests draws its albedo's (or opacity texture's) alpha against its cutoff; until
 *   the texture is on the GPU the caster is hidden.
 * - **Babylon-path casters** (wave 5, T26, `vsmBabylonPath`): a part whose material has its own shadow-depth shader
 *   (a graph's vertex offset or alpha, `shadowDepthWrapper`) keeps its row, hidden from the raw raster and moving (so
 *   its pages are composed), and is listed in `pageCasters` for the renderer to draw into placed pages
 *   (`virtualShadowPageDraws.ts`); a moving one past `shadowMovesDistance` of the camera draws raw instead, rigid.
 *   Its pages are found by its instances' boxes (`pageBoxes`, `pageOwners`: ADR 0821 gap 23), since one box around
 *   every instance of a caster batch is the scene's.
 * - **Heightfield casters** (ADR 0823): a mesh marked as lifted from a heights texture (`heightfieldCasters.ts`: a
 *   terrain's patches) never takes the Babylon path. Its parts' bins are the raster's `heightfield` kind (its heights
 *   and the inverse of its world, set again when it moves or the space does), a row's box is its patch's footprint
 *   over the patch's own height range, and its rows are still like any other's, so the static pool keeps the terrain.
 *   A change of heights or shape (`HeightfieldCaster.version`) is a move of every row; another heights texture makes
 *   its casters again. Until the heights are on the GPU its rows are hidden.
 * - **Cluster casters** (ADR 0781 §7, 0782 T25): while the scene's cluster casters are drawn into the virtual maps (the
 *   `clusters` port given to `update`: the frame's cascade expander, `meshBatches.ts`), the rows of instances that cast
 *   through clusters are hidden, as the cascades leave their classic casters out: before, both drew (right depth, twice
 *   the cost). A row's world and box stay, so it shows again where it stands when the instance stops.
 * - **HLOD proxies** (ADR 0786 §2.4 "Shadows"): a proxy's casters draw into the sun levels whose texel is at least its
 *   layer's error or texel (`hlodCasterTexel`, `sunLevelForTexel`), the coarse levels only.
 * - **Change detection:** a caster's row is set only when something it holds changed (world, thin instances, mover,
 *   bin, hidden), so a still scene sets nothing, and neither does a caster whose vertices alone move (a skinned mesh, a
 *   wind material: a mover whatever its rows hold). While some rows settle after a move, only those are stepped, and
 *   one is set again when it turns still. A steady frame allocates nothing: entries, rows and boxes are made when a
 *   mesh first appears, and the frame walks arrays by index.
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
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { CoreCasterFeed, CoreCasterRow, CoreCasterSink, CoreHeld } from "./coreCasterFeed";
import type { CascadeExpander } from "./shadowCulling";
import { FNV1A_OFFSET, fnv1aWord } from "../../core/hash";
import { casterMotion, resetCasterMotion, stepCasterMotion, type CasterMotion } from "../lights/casterMotion";
import { OriginFollower, type RenderOriginFrame } from "../renderOrigin";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import { SKIN_STRIDE } from "../skinning/skinKernel";
import type { VirtualShadows, VsmBinId, VsmCasterId, VsmCasterState } from "../vsm/index";
import { vsmBabylonPath } from "../vsm/pageDraws";
import type { VsmAlphaSource, VsmHeightfield, VsmRaster, VsmRasterBin, VsmVertexFormat } from "../vsm/raster";
import { heightfieldCasterOf, type HeightfieldCaster } from "./heightfieldCasters";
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
  /** Whether `world` is where its instance was last seen (false until first written: a first sight isn't a move). */
  placed: boolean;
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
  /** How its vertices are lifted, when its mesh is a heightfield's (ADR 0823): drawn by the raster's own lift. */
  readonly field: HeightfieldCaster | null;
  /** Whether a bin of its was made with the field's heights (false while they aren't on the GPU). */
  fieldReady: boolean;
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
  /**
   * Its rows that are movers by their own motion alone (each row follows its own, ADR 0812), the first `settlingCount`
   * of `settling`: the ones to step each frame until they are still. Rows of an entry that always moves aren't listed
   * (nothing about them changes with time).
   */
  settling: Int32Array;
  settlingCount: number;
  at: number;
  /** Where it was in the live list. */
  index: number;
  /** The clusters port's `clusterVersion` for it when its rows were last written (`NO_CLUSTERS`: no port). */
  clustered: number;
  /** Its world box (the union of its rows'), and its page draws' caster while some part takes the Babylon path (T26). */
  readonly box: Float32Array;
  page: VsmPageCaster | null;
  /** A heightfield's mesh (ADR 0823): the heights texture its casters were made with, and the version its rows hold. */
  heights: BaseTexture | null;
  fieldVersion: number;
  /**
   * While the render core's caster rows feed it (ADR 0827, `followCore`): the feed and the casters it holds there. It
   * then has no `rows` and no `casters`, and `instances` is 1 (one use of each bin).
   */
  core: CoreCasterFeed | null;
  held: CoreHeld | null;
  /** The feed `coreKey` was asked of, and its answer (`CoreCasterFeed.keyOf`: null, not a source the core's lists fill). */
  coreAsked: CoreCasterFeed | null;
  coreKey: string | null;
  /** The materials and geometry it had when it was found to be one the rows can't feed (`coverable`); `NEVER`: not found so. */
  uncovered: unknown;
  uncoveredGeometry: unknown;
  /** The core's submeshes an instance of its batch has, the part each is (-1: none casts), and the ones with a part as bits. */
  coreEach: number;
  partOf: number[];
  coreMask: number;
  /** How far past the core's box a row's own box has reached, a face (`putCore`): `box` is the core's boxes with it. */
  slack: Float32Array | null;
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
  /**
   * This frame's Babylon-path casters (T26), and the boxes their pages are found by, six numbers each: one an instance
   * (ADR 0821 gap 23), the first `pageBoxCount` of `pageBoxes`, box `i` an instance of caster `pageOwners[i]`, a
   * caster's boxes together. All refilled in place each frame.
   */
  readonly pageCasters: VsmPageCaster[] = [];
  pageBoxes = new Float32Array(0);
  pageOwners = new Int32Array(0);
  pageBoxCount = 0;
  /** The entries of `pageCasters`, in step with it. */
  private readonly pageEntries: Entry[] = [];
  private readonly eye = new Float64Array(3);
  private movesDistance = Infinity;
  private clusters: VsmClusteredCasters | null = null;
  /** The render origin the rows' worlds and boxes are in, and whether this update moved them to a new one. */
  private readonly origin = new OriginFollower();
  private rebased = false;
  /** Scratch for matching a mesh's instances when their count changes (`resize`), grown to the most needed. */
  private slots = new Int32Array(0);
  private matched = new Int32Array(0);
  /** The entry whose run of the core's caster rows is being walked (`followCore`), and what every row of it has. */
  private coreEntry: Entry | null = null;
  private coreGeometry = 0;
  private coreMinLevel = 0;
  private coreLocal: { minimum: Vector3; maximum: Vector3 } | null = null;
  /** What the core's feed asks of the table while it walks a run (`CoreCasterFeed.walk`, `drop`). */
  private readonly coreSink: CoreCasterSink = {
    addCoreCaster: () => this.shadows.addCaster(),
    putCoreCaster: (caster, row, instance) => this.putCore(caster, row, instance),
    removeCoreCaster: (caster) => this.shadows.removeCaster(caster),
  };

  constructor(
    private readonly shadows: VsmFeedShadows,
    private readonly raster: Pick<VsmRaster, "setBin">,
    device: { createSampler?(d: object): unknown },
    /** The render origin the scene's meshes are placed in this frame (the world origin by default). */
    private readonly renderOrigin: () => RenderOriginFrame = () => WORLD_ORIGIN,
  ) {
    this.origin.follow(renderOrigin());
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
   *
   * `core` is the render core's caster feed while `Graphics.renderCore.casterFeed` is on (ADR 0827, the proof's task
   * P4c; null otherwise). On a frame it says its rows are whole (`CoreCasterFeed.begin`), a mesh of `meshes` that is a
   * source the core's lists fill has its casters from the core's rows (`followCore`) and is not walked here; every
   * other mesh is followed as without it. On any other frame every mesh is followed here. A mesh that changes hands,
   * either way, has its casters removed and made again by the other, so the table dirties where they stood and where
   * they stand: no row of one is left beside the other's, and its pages are drawn again.
   */
  update(meshes: readonly AbstractMesh[], eye?: { readonly x: number; readonly y: number; readonly z: number }, movesDistance = Infinity, clusters: VsmClusteredCasters | null = null, core: CoreCasterFeed | null = null): void {
    const frame = ++this.frame;
    const fed = core !== null && core.begin();
    this.clusters = clusters;
    this.eye[0] = eye ? eye.x : NaN;
    this.eye[1] = eye ? eye.y : NaN;
    this.eye[2] = eye ? eye.z : NaN;
    this.movesDistance = movesDistance;
    this.pageCasters.length = 0;
    this.pageEntries.length = 0;
    const o = this.origin;
    this.rebased = o.follow(this.renderOrigin());
    if (this.rebased) this.rebase(o.dx, o.dy, o.dz);
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh || !mesh.isEnabled() || !mesh.isVisible) continue;
      let e = this.entries.get(mesh);
      if (!e) {
        e = { mesh, geometry: null, materials: null, parts: [], subMeshes: -1, casters: [], rows: [], instances: 0, flag: -1, thin: -1, always: false, settling: NO_ROWS, settlingCount: 0, at: frame, index: this.live.length, clustered: NO_CLUSTERS, box: new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]), page: null, heights: null, fieldVersion: -1, core: null, held: null, coreAsked: null, coreKey: null, uncovered: NEVER, uncoveredGeometry: null, coreEach: 0, partOf: NO_PARTS, coreMask: 0, slack: null };
        this.entries.set(mesh, e);
        this.live.push(e);
      }
      e.at = frame;
      if (!fed || !this.followCore(e, core!)) {
        // A source the core's rows held is let go whole before it is followed here: `follow` alone keeps a holder
        // whose count of instances it finds the same (a batch of one), so the core's casters would stay unwritten.
        if (e.held) this.unhold(e);
        this.follow(e, frame);
      }
      if (e.page) {
        this.pageCasters.push(e.page);
        this.pageEntries.push(e);
      }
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

  /**
   * The render origin moved by (`dx`, `dy`, `dz`) (new − old): every row's world and box, and every entry's box, move
   * by the opposite, as the space did and as the caster table moves its rows (`VsmCasterTable.rebase`). `write` then
   * finds a mesh the rebase moved with the space where its rows are (to f32 rounding, `SAME_PLACE`), so nothing turns
   * mover and no page is drawn again for it.
   */
  private rebase(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.live.length; i++) {
      const e = this.live[i]!;
      for (let c = 0; c < e.rows.length; c++) {
        const row = e.rows[c]!;
        row.world[12]! -= dx; row.world[13]! -= dy; row.world[14]! -= dz;
        row.boxMin[0]! -= dx; row.boxMin[1]! -= dy; row.boxMin[2]! -= dz;
        row.boxMax[0]! -= dx; row.boxMax[1]! -= dy; row.boxMax[2]! -= dz;
      }
      e.box[0]! -= dx; e.box[1]! -= dy; e.box[2]! -= dz;
      e.box[3]! -= dx; e.box[4]! -= dy; e.box[5]! -= dz;
    }
    this.boundsStale = true;
  }

  /** `bounds` as the union of the live casters' boxes. */
  private unionBounds(): void {
    this.boundsStale = false;
    const b = this.bounds;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let i = 0; i < this.live.length; i++) {
      const e = this.live[i]!;
      if ((e.held ? e.held.count === 0 : e.casters.length === 0) || !(e.box[0]! <= e.box[3]!)) continue;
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

  /**
   * `e`'s casters from the render core's caster rows (ADR 0827, the proof's task P4c), on a frame `core` said its rows
   * are whole. True when `e`'s mesh is a source the core's lists fill, the frame's rows have a run that is its
   * instances, and its parts are ones the rows can feed (`coverable`): its casters are then the run's rows, by the
   * core's ids (`CoreCasterFeed.walk`), and nothing here reads its instance buffer. A row gives its matrix, its box
   * and whether it moves and is mirrored; its part gives the bin, the cutout and whether it is hidden, as `put` has
   * them. False: the caller follows the mesh itself.
   *
   * An entry that comes here from `follow`, or whose geometry, materials or holder changed, is made again: its
   * casters are removed, and the walk adds one for every row.
   */
  private followCore(e: Entry, core: CoreCasterFeed): boolean {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    const store = mesh._thinInstanceDataStorage;
    if (e.coreAsked !== core) {
      e.coreAsked = core;
      // Only a batch's source has thin instances and a key: a mesh without them is never asked about.
      e.coreKey = store?.matrixData ? core.keyOf(mesh) : null;
    }
    const key = e.coreKey;
    if (key === null || !store || store.instancesCount <= 0) return false;
    const batch = core.runOf(key, store.instancesCount);
    if (batch < 0) return false;
    const geometry = mesh.geometry ?? null, materials = mesh.material, subMeshes = mesh.subMeshes?.length ?? 0;
    if (e.uncovered === materials && e.uncoveredGeometry === geometry) return false;
    const each = core.submeshesOf(batch);
    let held = e.held;
    const remade = held === null || e.core !== core || !core.holds(held) || e.geometry !== geometry || e.materials !== materials || e.subMeshes !== subMeshes || e.coreEach !== each;
    if (remade) {
      this.release(e);
      e.geometry = geometry;
      e.materials = materials;
      e.subMeshes = subMeshes;
      e.instances = 1;
      e.heights = null;
      this.buildParts(e, mesh, null);
      if (!this.coverable(e, mesh, each)) {
        this.forget(e);
        e.uncovered = materials;
        e.uncoveredGeometry = geometry;
        return false;
      }
      e.uncovered = NEVER;
      e.core = core;
      e.held = held = core.hold();
      e.coreEach = each;
      (e.slack ??= new Float32Array(6)).fill(0);
      e.settling = NO_ROWS;
      e.settlingCount = 0;
      e.always = false;
      e.page = null;
      this.boundsStale = true;
    }
    // Every row is written again when its part's answer may be new: a cutout's texture arrived, or the casters
    // source's listing changed while cluster casters are drawn (a row of an instance that casts through clusters is
    // hidden, `MeshBatches.castsThroughClusters` by its entry, as `put` hides one).
    const clustered = this.clusters ? this.clusters.clusterVersion(mesh) : NO_CLUSTERS;
    const all = remade || clustered !== e.clustered || this.pending(e);
    e.clustered = clustered;
    this.coreEntry = e;
    this.coreGeometry = (geometry as { uniqueId?: number } | null)?.uniqueId ?? 0;
    this.coreMinLevel = sunLevelForTexel(hlodCasterTexel(mesh));
    this.coreLocal = (geometry as BabylonInternals["geometry"])?.extend ?? mesh.getBoundingInfo().boundingBox;
    if (core.walk(held!, batch, e.coreMask, all, this.coreSink)) {
      // Its box: the core's boxes of its run, and as far past them as a row's own box has reached.
      const box = e.box, slack = e.slack!;
      core.boxOf(batch, box);
      for (let k = 0; k < 3; k++) {
        box[k]! -= slack[k]!;
        box[3 + k]! += slack[3 + k]!;
      }
      this.boundsStale = true;
    }
    this.coreEntry = null;
    return true;
  }

  /**
   * Whether the core's rows can feed `e`, built for the core (`buildParts`), whose batch has `each` submeshes an
   * instance: its submeshes are the batch's one for one, or it is one submesh over a mesh of several index groups (one
   * material: its caster is the first group's row); and none of its parts is drawn in a way the rows don't say (a
   * material with its own shadow-depth shader, which the renderer draws into pages by the mesh's instances; a
   * skinned or morphed mesh, whose casters the mesh feature keeps per object). Sets `partOf` and `coreMask`.
   */
  private coverable(e: Entry, mesh: AbstractMesh & BabylonInternals, each: number): boolean {
    const subMeshes = mesh.subMeshes ?? [];
    if (e.parts.length === 0 || each > 31 || (subMeshes.length !== each && subMeshes.length !== 1)) return false;
    if (mesh.skeleton || mesh.morphTargetManager) return false;
    const partOf: number[] = [];
    let mask = 0, p = 0;
    for (let s = 0; s < each; s++) {
      const part = s < subMeshes.length && p < e.parts.length && e.parts[p]!.subMesh === subMeshes[s] ? e.parts[p]! : null;
      if (part && (part.wrapped || part.field || this.skinned(part))) return false;
      partOf.push(part ? p++ : -1);
      if (part) mask |= 1 << s;
    }
    e.partOf = partOf;
    e.coreMask = mask;
    return true;
  }

  /**
   * Row `row` of the core's caster rows, of the source's entry `instance`, into the table's caster `caster`, for the
   * entry being walked (`followCore`).
   */
  private putCore(caster: VsmCasterId, row: number, instance: number): void {
    const e = this.coreEntry!, state = CORE_STATE;
    e.core!.read(row, state);
    const part = e.parts[e.partOf[state.submesh]!]!;
    if (!state.boxed) {
      // It casts with another level's mesh than the one the core boxed: its box is this mesh's through its world.
      const local = this.coreLocal!, low = CORE_LOW, high = CORE_HIGH, slack = e.slack!;
      transformBox(state.world, local.minimum, local.maximum, low, high);
      for (let k = 0; k < 3; k++) {
        if (state.boxMin[k]! - low[k]! > slack[k]!) slack[k] = state.boxMin[k]! - low[k]!;
        if (high[k]! - state.boxMax[k]! > slack[3 + k]!) slack[3 + k] = high[k]! - state.boxMax[k]!;
      }
      state.boxMin.set(low);
      state.boxMax.set(high);
    }
    const bin = this.binOf(e, part, state.moving ? 1 : 0);
    state.bin = bin ? bin.id : -1;
    state.cutout = part.cutout;
    state.mover = state.moving;
    const clusters = this.clusters;
    state.hidden = !bin || (part.cutout && !part.alpha) || (clusters !== null && clusters.castsThroughClusters(e.mesh, instance));
    state.geometry = this.coreGeometry;
    state.material = part.material?.uniqueId ?? 0;
    state.version = part.alpha ? alphaVersion(part.alpha) : 0;
    state.minLevel = this.coreMinLevel;
    this.shadows.setCaster(caster, state);
  }

  /**
   * `e` leaves the core's rows (`followCore`) for `follow`: on a frame the core did not plan whole, or one its run is
   * not this frame's. Its casters there are removed (the table dirties where they stood, so their pages are drawn
   * again), it is built as new, and `follow` makes its casters; the frame it is the core's again, `followCore` finds
   * no holder, removes those and holds the run's rows anew. So one source never has casters of both at once.
   */
  private unhold(e: Entry): void {
    this.forget(e);
    this.boundsStale = true;
  }

  /** `e` with no casters, bins or parts, and nothing `follow` or `followCore` would take as built. */
  private forget(e: Entry): void {
    this.release(e);
    e.geometry = null;
    e.materials = null;
    e.subMeshes = -1;
    e.instances = 0;
    e.box.set(EMPTY_BOX);
  }

  private follow(e: Entry, frame: number): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    mesh.computeWorldMatrix();
    const source = (mesh.sourceMesh ?? mesh) as AbstractMesh & BabylonInternals;
    const geometry = source.geometry ?? null;
    const materials = mesh.material;
    const thinStore = mesh._thinInstanceDataStorage;
    const instances = thinStore && thinStore.instancesCount > 0 && thinStore.matrixData ? thinStore.instancesCount : 1;
    // Made again when what its casters come from changed (geometry, materials, submeshes). A thin instance count that
    // changed alone keeps the rows of the instances still there (`resize`).
    const field = heightfieldCasterOf(mesh), heights = field?.heights ?? null;
    const changed = e.geometry !== geometry || e.materials !== materials || e.subMeshes !== (source.subMeshes?.length ?? 0) || e.heights !== heights;
    const remade = changed || e.instances !== instances;
    if (remade && (changed || !this.resize(e, instances))) {
      this.release(e);
      e.geometry = geometry;
      e.materials = materials;
      e.instances = instances;
      e.subMeshes = source.subMeshes?.length ?? 0;
      e.heights = heights;
      this.build(e, source, field);
    }
    const flag = mesh.getWorldMatrix().updateFlag, thin = thinInstancesVersion(mesh);
    // A heightfield's bins hold the inverse of its world: set again when it moved or the space did.
    if (field && (this.rebased || e.flag !== flag)) this.refield(e);
    const reshaped = !!field && e.fieldVersion !== field.version;
    if (field) e.fieldVersion = field.version;
    // Whether to look at each row's world: its matrices may have changed, its rows are new, or the space moved (a
    // mesh the rebase didn't move with it has then moved in the new space).
    const moved = remade || this.rebased || e.flag !== flag || e.thin !== thin || reshaped;
    e.flag = flag;
    e.thin = thin;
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
      const b = !part.field && vsmBabylonPath(part.wrapped, part.cutout, part.moves, distance, this.movesDistance);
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
    if (moved || turned || reclustered || this.pending(e)) this.write(e, moved, frame, reshaped);
    // Rows still settling step their motion every frame until they are still again; the others hold what they held.
    else if (e.settlingCount > 0) this.settle(e, frame);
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

  /**
   * `pageBoxes` and `pageOwners` from this frame's page casters (grown to the most a frame has had): a caster of many
   * instances gives each instance's box (every part of an instance has the same: its geometry's through its world).
   */
  private packPageBoxes(): void {
    const list = this.pageEntries;
    let count = 0;
    for (let i = 0; i < list.length; i++) count += Math.max(1, list[i]!.instances);
    if (this.pageBoxes.length < count * 6) {
      this.pageBoxes = new Float32Array(count * 6);
      this.pageOwners = new Int32Array(count);
    }
    const boxes = this.pageBoxes, owners = this.pageOwners;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const e = list[i]!, parts = e.parts.length;
      if (e.instances <= 1 || e.rows.length < e.instances * parts) {
        boxes.set(e.box, n * 6);
        owners[n++] = i;
        continue;
      }
      for (let k = 0; k < e.instances; k++) {
        const row = e.rows[k * parts]!;
        if (!row.placed) continue;
        boxes.set(row.boxMin, n * 6);
        boxes.set(row.boxMax, n * 6 + 3);
        owners[n++] = i;
      }
    }
    this.pageBoxCount = n;
  }

  /** Whether a cutout part's texture arrived since (its casters are hidden until it does). */
  private pending(e: Entry): boolean {
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      if (part.cutout && !part.alpha && this.alphaOf(part)) return true;
      if (part.field && !part.fieldReady && heightsView(part.field)) return true;
    }
    return false;
  }

  /** `e`'s heightfield bins set again with where its field is now. */
  private refield(e: Entry): void {
    for (let p = 0; p < e.parts.length; p++) {
      const part = e.parts[p]!;
      if (!part.field) continue;
      for (let pool = 0; pool < 2; pool++) {
        const bin = part.bins[pool], draw = bin ? this.rasterBin(e, part, pool as 0 | 1) : null;
        if (bin && draw) this.raster.setBin(bin.id, draw);
      }
    }
  }

  /** The parts and caster ids of `e` (its rows' boxes and worlds are written by `write`). */
  private build(e: Entry, source: AbstractMesh, field: HeightfieldCaster | null): void {
    this.buildParts(e, source, field);
    const count = e.instances * e.parts.length;
    e.casters = [];
    e.rows = [];
    for (let c = 0; c < count; c++) {
      const id = this.shadows.addCaster();
      if (id === null) break;
      e.casters.push(id);
      e.rows.push(newRow(this.frame));
    }
    e.settling = e.casters.length > 0 ? new Int32Array(e.casters.length) : NO_ROWS;
    e.settlingCount = 0;
  }

  /** The parts of `e`: one for each submesh of `source` that casts. */
  private buildParts(e: Entry, source: AbstractMesh, field: HeightfieldCaster | null): void {
    e.parts = [];
    const subMeshes = source.subMeshes ?? [];
    for (let s = 0; s < subMeshes.length; s++) {
      const subMesh = subMeshes[s]!;
      const material = subMesh.getMaterial() ?? null;
      if (material && !drawTakesPart(e.mesh, material, "castShadows")) continue;
      const cutout = !field && !!material && queueOfDraw(e.mesh, material) === "cutout"; // ADR 0779 §1: the queue decides, as `clusterShadows.ts`
      const wrapped = !!material?.shadowDepthWrapper;
      // A wrapped material's alpha is its graph's (its shadow shader clips by it): no texture for the raw raster to read.
      e.parts.push({ subMesh, material, bins: [null, null], cutout, wrapped, moves: !field && shadowMoves(material), babylon: false, alpha: null, alphaTexture: cutout && !wrapped ? alphaTextureOf(material) : null, field, fieldReady: false });
    }
  }

  /**
   * `e`'s casters for `instances` thin instances where it had another count, its geometry and materials the same: an
   * instance whose world is one a row holds keeps that row's casters (their ids, motion and place in the pools),
   * wherever it now is in the buffer (a batch lists its members in order, so one leaving moves every later one up);
   * the others take the casters of instances that went, as first sights, or new ones, and casters left over go. So a
   * batch of thousands that gains or loses a member dirties that member's pages, not every page under the batch
   * (which, past the dirty capacity, invalidated every map). False when it can't (no rows yet, or the caster table
   * is full): the caller makes them again.
   */
  private resize(e: Entry, instances: number): boolean {
    const parts = e.parts.length, had = e.instances;
    if (parts === 0 || had === 0 || e.casters.length !== had * parts || !e.rows[0]!.placed) return false;
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    const store = mesh._thinInstanceDataStorage;
    const thin = instances > 1 || (store?.instancesCount ?? 0) > 0 ? (store?.matrixData ?? null) : null;
    const world = mesh.getWorldMatrix().m, next = SCRATCH_WORLD;
    // Open addressing over the held instances' worlds (−1: free), twice their number of slots.
    let size = 16;
    while (size < had * 2) size *= 2;
    if (this.slots.length < size) this.slots = new Int32Array(size);
    if (this.matched.length < had + instances) this.matched = new Int32Array(Math.max(had + instances, this.matched.length * 2));
    const slots = this.slots, matched = this.matched, mask = size - 1;
    slots.fill(-1, 0, size);
    for (let i = 0; i < had; i++) {
      let s = hashWorld(e.rows[i * parts]!.world) & mask;
      while (slots[s] !== -1) s = (s + 1) & mask;
      slots[s] = i;
      matched[i] = 0; // whether held instance i is taken
    }
    // `matched[had + j]`: the held instance that new instance j is, or −1.
    for (let j = 0; j < instances; j++) {
      if (thin) multiply(world, thin, j * 16, next);
      else next.set(world);
      let found = -1;
      for (let s = hashWorld(next) & mask; slots[s] !== -1; s = (s + 1) & mask) {
        const i = slots[s]!;
        if (matched[i] === 0 && sameMatrix(e.rows[i * parts]!.world, next)) {
          found = i;
          matched[i] = 1;
          break;
        }
      }
      matched[had + j] = found;
    }
    // The casters more instances need, taken first: a table too full for them leaves `e` as it was.
    const fresh: VsmCasterId[] = [];
    for (let n = (instances - had) * parts; n > 0; n--) {
      const id = this.shadows.addCaster();
      if (id === null) {
        for (let k = 0; k < fresh.length; k++) this.shadows.removeCaster(fresh[k]!);
        return false;
      }
      fresh.push(id);
    }
    const rows: Row[] = [], casters: VsmCasterId[] = [];
    let spare = 0; // the next held instance to look at for one that went
    for (let j = 0; j < instances; j++) {
      let from = matched[had + j]!;
      const kept = from >= 0;
      if (!kept) {
        while (spare < had && matched[spare] !== 0) spare++;
        if (spare < had) matched[(from = spare)] = 1;
      }
      for (let p = 0; p < parts; p++) {
        let row: Row, id: VsmCasterId;
        if (from >= 0) {
          row = e.rows[from * parts + p]!;
          id = e.casters[from * parts + p]!;
          if (!kept) {
            // Another instance now: a first sight where it stands (the table dirties the place it leaves and the new one).
            row.placed = false;
            resetCasterMotion(row.motion, this.frame);
          }
        } else {
          id = fresh.pop()!;
          row = newRow(this.frame);
        }
        rows.push(row);
        casters.push(id);
      }
    }
    for (let i = 0; i < had; i++) {
      if (matched[i] !== 0) continue;
      for (let p = 0; p < parts; p++) this.shadows.removeCaster(e.casters[i * parts + p]!);
    }
    for (let p = 0; p < parts; p++) {
      const bins = e.parts[p]!.bins;
      if (bins[0]) bins[0].users += instances - had;
      if (bins[1]) bins[1].users += instances - had;
    }
    e.rows = rows;
    e.casters = casters;
    e.instances = instances;
    e.settling = casters.length > 0 ? new Int32Array(casters.length) : NO_ROWS;
    e.settlingCount = 0;
    return true;
  }

  /**
   * Writes `e`'s rows: worlds and boxes when its matrices may have changed (`look`), bins and flags always. Each row
   * is a mover by its own motion (ADR 0812): a row moved when its world differs from the one it held (a first sight
   * isn't a move), so a buffer written again for one instance (a caster batch with a swaying member) leaves its still
   * neighbours in the static pool. On a rebase frame a row within `SAME_PLACE` of where the rebase put it hasn't
   * moved: it takes the mesh's matrix in the new space (rounded anew), as the caster table takes it.
   */
  private write(e: Entry, look: boolean, frame: number, reshaped = false): void {
    const mesh = e.mesh as AbstractMesh & BabylonInternals;
    const world = mesh.getWorldMatrix().m;
    const thin = e.instances > 1 || (mesh._thinInstanceDataStorage?.instancesCount ?? 0) > 0 ? mesh._thinInstanceDataStorage!.matrixData : null;
    // ADR 0812: an instance's box is its geometry's through its world. A thin-instanced mesh's own bounds cover every
    // instance (or nothing, for a batch whose bounds Babylon doesn't sync), so they can't box one.
    const extend = thin ? (e.geometry as BabylonInternals["geometry"])?.extend : undefined;
    const local = extend ?? ((mesh.sourceMesh ?? mesh) as AbstractMesh).getBoundingInfo().boundingBox;
    // ADR 0823: a heightfield's patch is its flat grid's footprint over the heights under it, skirt included.
    const field = e.parts[0]?.field ?? null;
    const geometryId = (e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0;
    const minLevel = sunLevelForTexel(hlodCasterTexel(e.mesh));
    if (look) e.box.set(EMPTY_BOX);
    const next = SCRATCH_WORLD, rebased = this.rebased;
    let settling = 0;
    for (let c = 0; c < e.casters.length; c++) {
      const row = e.rows[c]!;
      let rowMoved = false;
      if (look) {
        if (thin) multiply(world, thin, ((c / e.parts.length) | 0) * 16, next);
        else next.set(world);
        if (!row.placed || reshaped || !sameMatrix(row.world, next)) {
          rowMoved = row.placed && !(rebased && !reshaped && samePlace(row.world, next));
          row.placed = true;
          row.world.set(next);
          if (field) {
            const k = (c / e.parts.length) | 0, depth = Math.max(thin ? thin[k * 16 + 5]! : 1, 1e-4);
            field.range(k, FIELD_RANGE);
            FIELD_LOW.x = local.minimum.x; FIELD_LOW.y = FIELD_RANGE[0]! / depth - 1; FIELD_LOW.z = local.minimum.z;
            FIELD_HIGH.x = local.maximum.x; FIELD_HIGH.y = FIELD_RANGE[1]! / depth; FIELD_HIGH.z = local.maximum.z;
            transformBox(row.world, FIELD_LOW, FIELD_HIGH, row.boxMin, row.boxMax);
          } else transformBox(row.world, local.minimum, local.maximum, row.boxMin, row.boxMax);
          row.mirrored = determinant3(row.world) < 0;
          this.boundsStale = true;
        }
        for (let k = 0; k < 3; k++) {
          if (row.boxMin[k]! < e.box[k]!) e.box[k] = row.boxMin[k]!;
          if (row.boxMax[k]! > e.box[3 + k]!) e.box[3 + k] = row.boxMax[k]!;
        }
      }
      const mover = !stepCasterMotion(row.motion, frame, rowMoved, e.always);
      // One that always moves stays a mover whatever its motion: nothing to step until that changes (a write then).
      if (mover && !e.always) e.settling[settling++] = c;
      this.put(e, c, mover, geometryId, minLevel);
    }
    e.settlingCount = settling;
  }

  /**
   * Steps the rows of `e` that are settling after a move, on a frame nothing else about it changed: one that is still
   * now leaves the list and is set again (into the static pool); the rest stay movers, their rows as they are.
   */
  private settle(e: Entry, frame: number): void {
    const list = e.settling;
    let kept = 0, geometryId = -1, minLevel = 0;
    for (let i = 0; i < e.settlingCount; i++) {
      const c = list[i]!;
      if (!stepCasterMotion(e.rows[c]!.motion, frame, false, false)) {
        list[kept++] = c;
        continue;
      }
      if (geometryId < 0) {
        geometryId = (e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0;
        minLevel = sunLevelForTexel(hlodCasterTexel(e.mesh));
      }
      this.put(e, c, false, geometryId, minLevel);
    }
    e.settlingCount = kept;
  }

  /** Caster `c` of `e` as a `mover` or not: its bin and flags, and its row given to the core. */
  private put(e: Entry, c: number, mover: boolean, geometryId: number, minLevel: number): void {
    const parts = e.parts.length, part = e.parts[c % parts]!, row = e.rows[c]!, clusters = this.clusters;
    const bin = this.binOf(e, part, mover ? 1 : 0);
    row.bin = bin ? bin.id : -1;
    row.cutout = part.cutout;
    row.mover = mover;
    // A Babylon-path part's row stays (its box composes its pages) but draws nothing raw: the renderer draws it (T26).
    // One whose instance casts through clusters is drawn by the cluster pairs (T25).
    row.hidden = !bin || part.babylon || (part.cutout && !part.alpha) || (clusters !== null && clusters.castsThroughClusters(e.mesh, (c / parts) | 0));
    row.geometry = geometryId;
    row.material = part.material?.uniqueId ?? 0;
    row.version = part.field ? part.field.version : part.alpha ? alphaVersion(part.alpha) : 0;
    row.minLevel = minLevel;
    this.shadows.setCaster(e.casters[c]!, row as VsmCasterState);
  }

  /** `part`'s bin for `pool` (0 static, 1 composite), made the first time. */
  private binOf(e: Entry, part: Part, pool: 0 | 1): Bin | null {
    const had = part.bins[pool];
    if (had) return had;
    if (part.cutout && !part.alpha && !this.alphaOf(part)) return null;
    const draw = this.rasterBin(e, part, pool);
    if (!draw) return null;
    const sub = part.subMesh;
    const key = `${(e.geometry as { uniqueId?: number } | null)?.uniqueId ?? 0}|${sub.indexStart}|${sub.indexCount}|${pool}|${part.cutout ? (part.material?.uniqueId ?? 0) : ""}|${draw.position.stride}|${draw.position.offset}${part.field ? "|field" : ""}`;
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
    if (part.field) {
      const view = heightsView(part.field);
      if (!view) return null;
      part.fieldReady = true;
      e.mesh.getWorldMatrix().invertToRef(INVERSE);
      const field: VsmHeightfield = { view, size: part.field.size, toField: new Float32Array(INVERSE.m) };
      return { pool: pool === 1 ? "composite" : "static", kind: "heightfield", position, index: { buffer: index.underlyingResource, format: index.is32Bits ? "uint32" : "uint16" }, field };
    }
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
    if (e.held) {
      e.core!.drop(e.held, this.coreSink);
      e.held = null;
      e.core = null;
    }
    for (const id of e.casters) this.shadows.removeCaster(id);
    e.casters = [];
    e.rows = [];
    e.settling = NO_ROWS;
    e.settlingCount = 0;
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

/** A heightfield row's range and local box as it is worked out, and the inverse of its field's world. */
const FIELD_RANGE = new Float32Array(2);
const FIELD_LOW = { x: 0, y: 0, z: 0 };
const FIELD_HIGH = { x: 0, y: 0, z: 0 };
const INVERSE = new Matrix();

/** A heightfield's heights as the raster binds them, once the texture is on the GPU. */
function heightsView(field: HeightfieldCaster): unknown {
  const internal = field.heights?.getInternalTexture();
  const view = (internal?._hardwareTexture as { view?: unknown } | null | undefined)?.view;
  return internal?.isReady && view ? view : null;
}

/** A row's world as computed this frame, before it is compared with the one it held. */
const SCRATCH_WORLD = new Float32Array(16);

/** Whether two 4×4 matrices are the same, value for value. */
function sameMatrix(a: Float32Array, b: Float32Array): boolean {
  for (let k = 0; k < 16; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** How far (m) a row set again on a rebase frame may sit from where the rebase put it and still be the same place (`vsm/casters.ts`'s `SAME_BOX`). */
const SAME_PLACE = 1e-3;

/** Whether world `b` is `a` but for its translation, by at most `SAME_PLACE` (a rebase rounds a place anew). */
function samePlace(a: Float32Array, b: Float32Array): boolean {
  for (let k = 0; k < 16; k++) {
    if (a[k] === b[k]) continue;
    if (k < 12 || k > 14 || !(Math.abs(a[k]! - b[k]!) <= SAME_PLACE)) return false;
  }
  return true;
}

/** A hash of a world matrix's values (equal matrices hash alike; −0 as 0). */
function hashWorld(m: Float32Array): number {
  const f = HASH_FLOATS, w = HASH_WORDS;
  let h = FNV1A_OFFSET;
  for (let k = 0; k < 16; k++) {
    f[0] = m[k]! + 0;
    h = fnv1aWord(h, w[0]!);
  }
  return h >>> 0;
}
const HASH_FLOATS = new Float32Array(1);
const HASH_WORDS = new Uint32Array(HASH_FLOATS.buffer);

/** A caster's row before it is first written. */
function newRow(frame: number): Row {
  return { world: new Float32Array(16), boxMin: new Float32Array(3), boxMax: new Float32Array(3), bin: -1, casts: true, cutout: false, mover: false, mirrored: false, hidden: false, geometry: 0, material: 0, version: 0, minLevel: 0, motion: casterMotion(frame), placed: false };
}

/** An entry's settling list while it has no rows. */
const NO_ROWS = new Int32Array(0);

/** An entry's `partOf` before the core's rows feed it, and its `uncovered` while nothing was found of it. */
const NO_PARTS: number[] = [];
const NEVER = Symbol("never");

/** A row of the core's caster rows as `putCore` reads it and gives it to the caster table. */
interface CoreState extends CoreCasterRow {
  bin: VsmBinId;
  readonly casts: boolean;
  cutout: boolean;
  mover: boolean;
  hidden: boolean;
  geometry: number;
  material: number;
  version: number;
  minLevel: number;
}
const CORE_STATE: CoreState = { world: new Float32Array(16), boxMin: new Float32Array(3), boxMax: new Float32Array(3), submesh: 0, moving: false, mirrored: false, boxed: true, bin: -1, casts: true, cutout: false, mover: false, hidden: false, geometry: 0, material: 0, version: 0, minLevel: 0 };
const CORE_LOW = new Float32Array(3);
const CORE_HIGH = new Float32Array(3);

const WORLD_ORIGIN: RenderOriginFrame = { x: 0, y: 0, z: 0, rebased: false, dx: 0, dy: 0, dz: 0, epoch: 0 };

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
