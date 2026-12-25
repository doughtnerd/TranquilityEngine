/**
 * GPU instancing for MeshRenderers (ADR 0108). Each renderer mesh is a *drawable* in a batch keyed by
 * its geometry, the material it draws and its shadow settings:
 *
 * - `auto` (the default): a Babylon `InstancedMesh` of a hidden source mesh shared by the batch. Babylon
 *   draws a source's visible instances in one call; each instance keeps its own culling, picking and
 *   bounds. A lone renderer is an instance too, so the shader variant (`INSTANCES`) doesn't change when
 *   a second copy appears.
 * - `thin`: a slot in one thin-instance matrix buffer per batch, culled and drawn as one mesh. No
 *   per-renderer Babylon object at all: for many small things that rarely move.
 * - `off`: a mesh of its own (the material needs per-mesh state).
 *
 * Batches are made on first use. A batch whose last drawable goes is disposed at once, or, when the drawable was
 * given back with `retain` (a level no view drew for a while, ADR 0542 §3), kept a few seconds first, so a moving
 * camera doesn't make and dispose Babylon meshes.
 *
 * **Per-pass thin sources (ADR 0542 §3).** With levels applied per view, a thin batch draws through one source mesh
 * per pass: each view, the shadow casters, each cascade of a cascaded shadow map, each probe capture. They share
 * the batch's vertex buffers (`meshOf`, §1), each with its own `Geometry`, index buffer and matrix buffer holding
 * only what that pass draws (`beginPasses`, `add`, `endPasses`; cascades fill on demand through `expandCascade`).
 * The batch's own source then draws nothing (it keeps its slots for when levels stop being applied).
 *
 * **Fade batches (ADR 0542 §4).** A key with `fade` names a batch of its own whose sources compile the crossfade
 * variant (`lodFade.ts`): fading instances draw there, so steady ones never pay for a shader `discard`. Each drawable
 * carries a fade value (`setFade`), as an instanced buffer (auto) or a second thin-instance buffer beside each pass's
 * matrices (thin). `reserve` makes a fade batch ahead of its first fade and keeps it while reserved.
 *
 * **Lightmapped batches (ADR 0690 §7).** A key with a `lightmap` atlas names a batch of its own (the atlas joins the
 * key), whose sources compile the lightmapped variant (`lightmapPlugin.ts`). Each drawable carries its scale-offset into
 * the atlas (`setLightmapST`), as an instanced buffer (auto, and a mesh of its own for `off`, which Babylon then draws
 * as one instance) or a thin-instance buffer beside each pass's matrices (thin).
 *
 * **Mirrored thin instances (ruling R54 of the render core's design).** Babylon turns the front face for a whole mesh,
 * from its own world matrix, never for a thin instance (`mirroredSources.ts`). A thin drawable whose matrix mirrors (a
 * negative determinant) is therefore drawn in a second batch of its key, whose sources Babylon draws with the other front
 * face, as Unreal draws the instances of each sign apart with the culling reversed for the mirrored ones. A drawable whose
 * matrix changes sign moves between the two (`flush`, `endPasses`); a range the render core lists is split by the sign of
 * its instances (`fillCore`). A key with no mirrored instance has no second batch and pays nothing for it.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Sink } from "./refill";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.createInstance
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstance*
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Graphics } from "../Graphics";
import type { MaterialInstancing } from "../../scene/material";
import type { ModelMesh } from "../../scene/models";
import { meshBounds, transformAabb } from "../visibility/bounds";
import { addLodFade, LOD_FADE_ATTRIBUTE, markFadeSource } from "./lodFade";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { LIGHTMAP_ST_ATTRIBUTE, markLightmapSource, setLightmapST } from "./lightmapPlugin";
import { meshOf, modelSubMeshes } from "./modelVertices";
import { CasterScene, type CasterAnswer, type CasterSize } from "../visibility/casterCulling";
import { NO_INSTANCE, type CulledDraw, type SeenDepth } from "../visibility/gpuCulling";
import type { VisibilityView } from "../visibility/types";
import { GpuDraws } from "./gpuDraws";
import { CASCADE_SETTLE_FRAMES, settleAgain } from "../lights/cachedCascade";
import { shadowMoves } from "./movingShadows";
import type { Casters, CascadeExpander, ReachPlane } from "./shadowCulling";
import { setMeshLayer } from "./layerMasks";
import { markThinInstancesChanged } from "./localShadows";
import { setThinInstanceMatrices } from "./thinInstanceMatrices";
import { BOUNDS_TIGHTEN_FRAMES, InstanceBounds } from "./instanceBounds";
import { queueOfMaterial, setSortingOffset } from "./queues";
import { isBlendedQueue } from "../renderQueue";
import { setMeshGeometryFlag } from "./geometryFlags";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../geometryFlags";
import { drawMirrored, mirrors } from "./mirroredSources";
import type { DrawableId } from "../feature/ids";
import { meshOfDrawable } from "./drawableIds";

/** What a drawable is drawn with: the batch it joins. */
export interface DrawKey {
  src: ModelMesh;
  material: BabylonMaterial;
  receiveShadows: boolean;
  /** Thin batches cast shadows as one mesh, so casting is part of their key. */
  castShadows: boolean;
  mode: MaterialInstancing;
  applyFog: boolean;
  /** A fade batch (ADR 0542 §4): its sources draw the crossfade variant. Absent: steady. Not for `off`. */
  fade?: boolean;
  /** The lightmap atlas its meshes sample (ADR 0690 §7); absent or null: not lightmapped. */
  lightmap?: LightmapAtlas | null;
  /** Its node's layer (ADR 0696): its meshes' Babylon layer mask is that bit. Absent: 0, Default. */
  layer?: number;
  /**
   * `MeshRenderer.sortingOffset` (ADR 0779 §5), in metres: Babylon sorts a batch's draws as one, so renderers with
   * another offset draw in another batch. Absent: 0.
   */
  sortingOffset?: number;
  /**
   * `MeshRenderer.receiveDecals` (ADR 0785 §6.3): the decal bit is a mesh's, and an instance draws with its source's, so
   * renderers that refuse decals draw in a batch of their own whose sources carry the bit off. Absent: receives.
   */
  receiveDecals?: boolean;
}

/** One renderer mesh in a batch. */
export interface Drawable {
  readonly mode: MaterialInstancing;
  /** The renderer's own Babylon mesh (its `InstancedMesh`, or a whole mesh for `off`); null in a thin batch. */
  readonly mesh: AbstractMesh | null;
  /** The mesh Babylon draws the batch with (the instances' hidden source, or the thin-instance mesh). */
  readonly source: Mesh;
  readonly key: string;
  /** What it was acquired for: `sameDraw` compares a frame's wanted key with it without building a string. */
  readonly draw: DrawKey;
  /** The world matrix, column-major as Babylon keeps it; written into the batch when it changed. */
  setMatrix(m: Matrix): void;
  setEnabled(on: boolean): void;
  readonly enabled: boolean;
  /** In a fade batch: its fade value (ADR 0542 §4 sign convention); ignored elsewhere. */
  setFade(value: number): void;
  /** In a lightmapped batch: its `[sx, sy, ox, oy]` into the atlas (ADR 0690 §7); ignored elsewhere. */
  setLightmapST(st: ArrayLike<number>): void;
  /** Whether what's in front of it may keep it from being drawn (`MeshRenderer.occlusion`, ADR 0543 §3), where the GPU tests that. */
  setOccludable(on: boolean): void;
}

/** A pass a thin batch draws in (ADR 0542 §3): a view's key, `CASTERS_PASS`, a probe capture's key. */
export type PassKey = string;

/** The pass shadow casters draw in: every shadow map's, before cascades compact it. */
export const CASTERS_PASS: PassKey = "casters";

/** Seconds an empty batch given back with `retain` is kept before it's disposed. */
export const BATCH_RETAIN_SECONDS = 3;
/** Frames a batch keeps an instance given back with `retain` for another renderer to take before disposing it. */
export const FREE_FRAMES = 30;
/** Seconds a pass's source is kept after it last drew. */
const PASS_RETAIN_SECONDS = 3;
/**
 * The same for a shadow cascade's: its still casters are drawn again only every `CASCADE_REFRESH_FRAMES` (ADR 0741), so
 * their sources and their query draw nothing in between, and are kept well past that even at a low frame rate (ADR 0746).
 */
const CASCADE_RETAIN_SECONDS = 30;
/** Seconds between looks for pass sources to dispose. */
const SWEEP_SECONDS = 0.5;
/**
 * The retain times in sweep periods, which is what a pass's, a query's and a view's last use is stamped in (`sweeps`),
 * so each is kept its time and up to one period more. Whole numbers on purpose: the sweep runs too seldom for V8 to
 * optimise it, and there a number with a fraction read from a field is boxed (48 bytes for one `now - used`), which a
 * steady frame may not allocate.
 */
const PASS_RETAIN_SWEEPS = Math.ceil(PASS_RETAIN_SECONDS / SWEEP_SECONDS);
const CASCADE_RETAIN_SWEEPS = Math.ceil(CASCADE_RETAIN_SECONDS / SWEEP_SECONDS);

const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object): number => {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = nextId++));
  return id;
};

/** Whether two keys name the same batch (as `drawKey` would, without allocating). */
export const sameDraw = (a: DrawKey, b: DrawKey): boolean =>
  a.mode === b.mode && a.src.data === b.src.data && a.material === b.material && a.receiveShadows === b.receiveShadows && a.applyFog === b.applyFog && (a.mode !== "thin" || a.castShadows === b.castShadows) && !a.fade === !b.fade && (a.lightmap ?? null) === (b.lightmap ?? null) && (a.layer ?? 0) === (b.layer ?? 0) && (a.sortingOffset ?? 0) === (b.sortingOffset ?? 0) && (a.receiveDecals ?? true) === (b.receiveDecals ?? true);

/** A drawable's batch key. */
export const drawKey = (k: DrawKey): string => `${k.mode}|${idOf(k.src.data)}|${k.material.uniqueId}|${k.receiveShadows ? 1 : 0}|${k.mode === "thin" && k.castShadows ? 1 : 0}|${k.applyFog ? 1 : 0}${k.fade ? "|fade" : ""}${k.lightmap ? `|lm${idOf(k.lightmap)}` : ""}${k.layer ? `|L${k.layer}` : ""}${k.sortingOffset ? `|S${k.sortingOffset}` : ""}${k.receiveDecals === false ? "|nd" : ""}`;

interface InstanceBatch {
  kind: "auto";
  key: string;
  source: Mesh;
  /**
   * Instances given back with `retain`, disabled, for the next `acquire` in this batch to take (the most recent first),
   * each with the frame it was given back in (`freedAt`): a level switch moves an instance from one renderer to
   * another instead of disposing one and making another. Ones unused for `FREE_FRAMES` are disposed by `flush`.
   */
  free: AbstractMesh[];
  freedAt: number[];
  members: number;
  /** `reserve` calls not yet undone: a reserved batch isn't disposed while empty. */
  reserved: number;
  /** When its last drawable went with `retain` (seconds), or -1 while it has drawables. */
  emptySince: number;
}

/**
 * One pass's source mesh of a thin batch. It draws what the feature lists in the pass (`list`) and, while the render
 * core lists the frame (ADR 0827), the batch's range of the core's lists in the pass: one mesh for both, so its
 * material state, draw stamps, replay records and the expander's claim are the same whoever listed its instances.
 */
interface ThinPass extends CorePass {
  gone: boolean;
  stale: boolean;
  readonly batch: ThinBatch;
  readonly key: PassKey;
  readonly source: Mesh;
  /**
   * The entries of the core's range, which come first in the buffers (the feature's own follow from entry `core`);
   * in a pass the GPU culls, where the buffers hold one instance, how many instances the core's range has there.
   */
  core: number;
  /** In a pass the GPU culls: the core's entries as the GPU holds them, once the core filled it; else null. */
  culled: CoreCulled | null;
  /** In a pass the GPU culls: whether the pass's view sees one of the core's entries (`MeshBatches.seeCore`). */
  coreSeen: boolean;
  /** Whether the core's feed asked for it (`MeshBatches.corePass`): its batch is kept while it is. */
  fed: boolean;
  /** The casters' pass: what the expander needs of the core's entries, by entry; null until the core lists one. */
  cast: CoreCasters | null;
  /** Its buffers, or its previous matrices' one, are new since Babylon was last told (`makeRoom`). */
  regrown: boolean;
  rebound: boolean;
  buffer: Float32Array;
  /** Last frame's matrices, once something draws motion vectors (`scene.needsPreviousWorldMatrices`); else null. */
  previous: Float32Array | null;
  /** What `buffer` and the rest hold, an instance each: `ThinDrawable.contents` when it was written. */
  held: Float64Array;
  /** Its fade values, one per instance, in a fade batch (ADR 0542 §4); else null. */
  fades: Float32Array | null;
  /** Its lightmap scale-offsets, four per instance, in a lightmapped batch (ADR 0690 §7); else null. */
  sts: Float32Array | null;
  /** What it draws, by `ThinDrawable.id`: kept from frame to frame, changed by `add` and `leave`. */
  readonly list: ThinDrawable[];
  /** Instances uploaded (the core's and the feature's); in a pass the GPU culls, not 0 while its view sees one. */
  count: number;
  /** When it last drew, in sweeps (`sweeps` then). */
  used: number;
  /** Filled on demand (a cascade), not by `endPasses`. */
  readonly deferred: boolean;
  /** A cascade's: what it was filled from, `ThinBatch.casters` and its version in the cascade's answer. */
  filled: number;
  answered: number;
  /** Culled on the GPU (ADR 0740): it draws what reaches the pass of `list`, and nothing while `seen` is 0. */
  readonly draw: CulledDraw | null;
  /** How many of `list` the pass's view saw when they were listed. */
  seen: number;
  /**
   * The casters' pass: the union box of the instances it draws, the box Babylon's shadow fit reads of its source (the
   * render core proof's ticket 1), kept by the entries `upload` writes; else null.
   */
  readonly bounds: InstanceBounds | null;
  /**
   * A pass the render core's lists fill: the same pass of the batch's mirrored twin, which draws the range's mirrored
   * entries (`MeshBatches.fillCore`), once one was; and whether the last fill split the range so (the buffers then hold
   * the plain entries alone, not the range's places, so the next fill writes every entry).
   */
  twin: ThinPass | null;
  split: boolean;
}

interface ThinBatch {
  kind: "thin";
  /** Its key among the batches: `base`, and for the batch of a key's mirrored instances `MIRRORED_KEY` after it. */
  key: string;
  /** The key of the drawables it draws (`drawKey`), and its twin's key among the batches. */
  base: string;
  twinKey: string;
  /** It draws the mirrored instances of its key (its sources draw with the other front face, `mirroredSources.ts`). */
  mirrored: boolean;
  draw: DrawKey;
  source: Mesh;
  members: number;
  reserved: number;
  emptySince: number;
  /** Enabled slots, packed at the front of `buffer` in this order. */
  slots: ThinDrawable[];
  buffer: Float32Array;
  /** The slots' lightmap scale-offsets, four each in the same order, in a lightmapped batch; else null. */
  sts: Float32Array | null;
  dirty: boolean;
  castShadows: boolean;
  /** Its number among the casters' owners, or -1; and a number that grows when its casters, or anything in one, change. */
  owner: number;
  casters: number;
  /** A number that grows when a caster comes or goes. */
  listed: number;
  /** How many of its casters move (ADR 0741). */
  movers: number;
  /** Its per-pass sources (ADR 0542 §3). */
  passes: Map<PassKey, ThinPass>;
}

/**
 * A batch's pass source as the render core's feed holds it (ADR 0827, the proof's task P5; `coreBatchFeed.ts`): the
 * same source the feature's own lists fill (`MeshBatches.add`), so a pass has one mesh for a batch whoever listed its
 * instances. The core's range is a block of the core's instance streams at the front of the source's buffers, and
 * what the feature lists itself (static blocks) follows it. Whoever fills it keeps the object: `gone` says the source
 * was disposed (ask `MeshBatches.corePass` for another), `stale` that the range is to be given again whatever the
 * core says of it (the source is new to the feed, or the passes started or stopped carrying last frame's matrices).
 */
export interface CorePass {
  readonly gone: boolean;
  readonly stale: boolean;
}

/**
 * The casters the render core lists in a batch's casters pass (ADR 0827): what a `ThinDrawable` keeps of a caster the
 * feature lists itself, in columns by the entry's place in the pass's buffers, so the expander treats both alike
 * (which cascade or face a caster reaches, whether it stands still, where still ones changed, whether it casts
 * through clusters). Worked out again only when the core says the range changed (`MeshBatches.fillCore`), by drawable
 * row; a frame whose range did not change reads none of it unless a caster is still settling.
 */
interface CoreCasters {
  n: number;
  /** By entry: its drawable row, and its number among the shadow casters (`CasterScene`). */
  row: Uint32Array;
  slot: Int32Array;
  /** The frame it last moved in (-1: it has not), and the frames it has to stand still to count as still. */
  movedAt: Int32Array;
  settle: Int32Array;
  /** `CAST_STILL` or `CAST_MOVING` once looked at (`MeshBatches.settle`), and `CAST_CLUSTERED`. */
  state: Uint8Array;
  /** Its number among the GPU's instances once a cascade the GPU culls draws the batch (`onGpu`), else -1. */
  gpu: Int32Array;
  /** World boxes, six numbers each: where it is, and where it stood when it was last found still. */
  box: Float32Array;
  stood: Float32Array;
  onGpu: boolean;
  /** How many of them move. */
  movers: number;
}

const CAST_STILL = 1, CAST_MOVING = 2, CAST_CLUSTERED = 4, CAST_HOW = CAST_STILL | CAST_MOVING;

function coreCasters(room: number): CoreCasters {
  return { n: 0, row: new Uint32Array(room), slot: new Int32Array(room), movedAt: new Int32Array(room), settle: new Int32Array(room), state: new Uint8Array(room), gpu: new Int32Array(room), box: new Float32Array(room * 6), stood: new Float32Array(room * 6), onGpu: false, movers: 0 };
}

/** Whether a cascade drawing `which` casters (leaving out those drawn through clusters when `clustered`) draws a core caster in `state`. */
function wantedState(state: number, clustered: boolean, which: Casters): boolean {
  return !(clustered && (state & CAST_CLUSTERED) !== 0) && (which === "all" || (state & CAST_HOW) === (which === "still" ? CAST_STILL : CAST_MOVING));
}

function sameRun(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, n: number): boolean {
  for (let i = 0; i < n; i++) if (a[ao + i] !== b[bo + i]) return false;
  return true;
}

/**
 * Whether every one of the `count` entries from `first` of a range the core says changed stands where it stood in
 * last frame's range (`CoreStreams.from` its own place, written or not): none came, and, with as many entries as
 * that range had, none went. One step a run of kept entries.
 */
function placesKept(streams: CoreStreams, first: number, count: number): boolean {
  const { from, run, fresh, written } = streams, mask = ~written;
  for (let k = 0; k < count; ) {
    const f = from[first + k]!;
    if (f === fresh || (f & mask) !== k) return false;
    k = (f & written) !== 0 ? k + 1 : run[first + k]!;
  }
  return true;
}

/**
 * The render core's instance streams as `MeshBatches.fillCore` reads them (ADR 0827): an entry is 16 floats of
 * `world` and `previous`, one of `fade` (a fade batch's only), four of `st` (a lightmapped batch's only) and its
 * drawable's row in `rows`; `flags` is the drawable table's flags by row, where `occludable` is the bit of a drawable
 * that may be hidden by what is in front of it. For the entries of a range the core says changed, `from` and `run`
 * say which hold the values they had in last frame's range (layout revision 4): `from` is the entry's place there,
 * with the bit `written` set when its values may be others, or `fresh` for an instance that range did not have; `run`
 * is, for an entry that holds its values, where the run of such entries with places one after another ends (counted
 * from the range's first entry). Views of the core's memory: taken again after any call that may grow it.
 */
export interface CoreStreams {
  world: Float32Array;
  previous: Float32Array;
  fade: Float32Array;
  st: Float32Array;
  rows: Uint32Array;
  flags: Uint16Array;
  occludable: number;
  from: Uint32Array;
  run: Uint32Array;
  fresh: number;
  written: number;
}

/**
 * The entries of the render core's instance streams its batching wrote this frame (ADR 0827, task B7; the core's
 * `batch_written`, B6b's runs), by stream: runs as `[first, count]` pairs of entries of the streams, ascending, `n` of
 * them. `matrices` are `world`'s and `previous`'s (written together), `fade` and `st` the other two streams'. Every
 * entry written is in a run (moves included); a run may take in a few entries that were not, which hold what they held.
 * Read once a frame by the core's feed, which owns the arrays.
 */
export interface CoreWritten {
  readonly matrices: Uint32Array;
  matrixRuns: number;
  readonly fade: Uint32Array;
  fadeRuns: number;
  readonly st: Uint32Array;
  stRuns: number;
}

/** The first of the `n` runs (`[first, count]` pairs) that ends past entry `e`; `n` when none does. */
function runAt(runs: Uint32Array, n: number, e: number): number {
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (runs[mid * 2]! + runs[mid * 2 + 1]! > e) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** `n` items of `width` floats from item `from` of `src` into item `to` of `dst`: no view made for a short run. */
function copyItems(dst: Float32Array, to: number, src: Float32Array, from: number, n: number, width: number): void {
  if (n > 4) {
    dst.set(src.subarray(from * width, (from + n) * width), to * width);
    return;
  }
  const a = to * width, b = from * width, m = n * width;
  for (let i = 0; i < m; i++) dst[a + i] = src[b + i]!;
}

/**
 * In a pass the GPU culls, the core's entries as the GPU holds them (ADR 0827, the proof's task P5d): by entry of the
 * range, its number among the GPU's instances (`slots`) and its place among the draw's items (`items`). An instance
 * keeps both while the core says it stays, so a frame rewrites only the instances that are new or changed, and a run
 * of kept ones moves here as a block. The draw's first `room` items are the core's (`holes` are those that draw
 * nothing, to be reused); what the feature lists in the pass itself follows them.
 */
interface CoreCulled {
  slots: Int32Array;
  items: Int32Array;
  /** What the next fill writes into, then swaps with the two above. */
  nextSlots: Int32Array;
  nextItems: Int32Array;
  readonly holes: number[];
  room: number;
}

const coreCulled = (): CoreCulled => ({ slots: new Int32Array(16), items: new Int32Array(16), nextSlots: new Int32Array(16), nextItems: new Int32Array(16), holes: [], room: 0 });

/** The core's part of a culled draw's items for `count` entries: room to come and go without moving the feature's. */
const roomFor = (count: number): number => (count === 0 ? 0 : count + Math.max(8, count >> 3));

/** How many casters a thin batch's casters pass lists, the core's and the feature's. */
function castersListed(b: ThinBatch): number {
  const p = b.passes.get(CASTERS_PASS);
  return p ? p.core + p.list.length : 0;
}

/** Numbers the contents of thin drawables: no two drawables, nor one before and after a change, share one. */
let contentsMade = 0;
let drawablesMade = 0;

/** Whether a cascade drawing `which` casters (leaving out those drawn through clusters when `clustered`) draws `d`. */
function wanted(d: ThinDrawable, clustered: boolean, which: Casters): boolean {
  return !(clustered && d.clustered) && (which === "all" || d.casting === which);
}

/** Each cascade's pass key (`MeshBatches.begin`), made once: list, layer, which, clustered. */
const cascadePasses: string[] = [];
const WHICH: readonly Casters[] = ["all", "still", "moving"];
function cascadePass(list: number, layer: number, which: Casters, clustered: boolean): PassKey {
  const at = ((list * 64 + layer) * WHICH.length + WHICH.indexOf(which)) * 2 + (clustered ? 1 : 0);
  return (cascadePasses[at] ??= `cascade:${list}:${layer}:${which}${clustered ? ":clusters" : ""}`);
}

/** Where `id` is, or would go, in a pass's list. */
function placeOf(list: readonly ThinDrawable[], id: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.id < id) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class ThinDrawable implements Drawable {
  readonly mode = "thin" as const;
  readonly mesh = null;
  /** Passes list drawables in this order, so blended instances don't swap places as others come and go. */
  readonly id = ++drawablesMade;
  /** The passes that list it. */
  readonly passes: ThinPass[] = [];
  /** For each of `passes`, whether its view saw it. */
  readonly seen: boolean[] = [];
  /** Its number among the GPU's instances once a pass culled there lists it, else -1. */
  instance = -1;
  index = -1;
  /** Its number among the shadow casters (ADR 0739) while `CASTERS_PASS` lists it, else -1. */
  caster = -1;
  /** Names its matrix, fade and lightmap scale-offset: a new number each time one changes. */
  contents = ++contentsMade;
  /** Its matrix before it last moved, and the frame that was (`MeshBatches.frame`): motion vectors read them. */
  readonly before = new Float32Array(16);
  movedAt = -1;
  /** Whether it was a caster standing still, or a moving one, when last looked at (`MeshBatches.settle`), and where. */
  casting: "still" | "moving" | null = null;
  stoodAt: Float32Array | null = null;
  /** Frames it has to stand still to count as still. */
  settle = CASCADE_SETTLE_FRAMES;
  /** Its instance casts through clusters into the sun's cascades (ADR 0781 §7): cascades that draw them leave it out. */
  clustered = false;
  private placed = false;
  readonly matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** Its world AABB, for per-cascade compaction. */
  readonly box = new Float32Array(6);
  /** Its fade value in a fade batch (written into each pass's fade buffer). */
  fade = 0;
  /** Its lightmap scale-offset in a lightmapped batch. */
  readonly st = new Float32Array([1, 1, 0, 0]);
  occludable = true;
  constructor(
    readonly key: string,
    readonly draw: DrawKey,
    /** The batch of its key whose handedness its matrix has (`MeshBatches.move` changes it). */
    public batch: ThinBatch,
    private readonly owner: { readonly frame: number; readonly touched: Set<ThinPass>; readonly rewritten: Set<ThinDrawable>; readonly stirred: Set<ThinDrawable>; readonly flipped: Set<ThinDrawable>; readonly casters: CasterScene },
  ) {
    transformAabb(meshBounds(draw.src), this.matrix, 0, this.box);
  }
  get source(): Mesh {
    return this.batch.source;
  }
  get enabled(): boolean {
    return this.index >= 0;
  }
  setFade(value: number): void {
    if (value === this.fade) return;
    this.fade = value;
    this.changed();
  }
  setOccludable(on: boolean): void {
    if (on === this.occludable) return;
    this.occludable = on;
    if (this.instance >= 0) this.owner.rewritten.add(this);
  }
  setLightmapST(st: ArrayLike<number>): void {
    for (let i = 0; i < 4; i++) this.st[i] = st[i]!;
    this.changed();
    const b = this.batch;
    if (this.index >= 0 && b.sts) {
      b.sts.set(this.st, this.index * 4);
      b.dirty = true;
    }
  }
  setMatrix(m: Matrix): void {
    // Where it starts isn't a move; nor does a second one in a frame change where it was last frame.
    if (this.placed && this.movedAt !== this.owner.frame) {
      this.before.set(this.matrix);
      this.movedAt = this.owner.frame;
    }
    this.placed = true;
    this.changed();
    m.copyToArray(this.matrix);
    // Mirrored now and not before, or the other way: it goes to the batch of its handedness before the next upload.
    if (mirrors(this.matrix) !== this.batch.mirrored) this.owner.flipped.add(this);
    transformAabb(meshBounds(this.draw.src), this.matrix, 0, this.box);
    if (this.caster >= 0) {
      this.owner.casters.setBox(this.caster, this.box);
      this.owner.stirred.add(this);
    }
    if (this.index >= 0) {
      this.batch.buffer.set(this.matrix, this.index * 16);
      this.batch.dirty = true;
    }
  }
  private changed(): void {
    this.contents = ++contentsMade;
    // On the GPU an instance is written once, whatever draws it.
    if (this.instance >= 0) this.owner.rewritten.add(this);
    for (const p of this.passes) if (!p.draw) this.owner.touched.add(p);
  }
  /** Into the shadow casters, or out of them. */
  cast(on: boolean): void {
    if (on === this.caster >= 0) return;
    const { casters } = this.owner, b = this.batch;
    this.owner.stirred.add(this);
    b.listed++;
    if (on) {
      if (b.owner < 0) b.owner = casters.addOwner();
      this.caster = casters.add(b.owner, this.box);
    } else {
      casters.remove(this.caster);
      this.caster = -1;
    }
  }
  /** Out of every pass that lists it. */
  leave(): void {
    this.cast(false);
    for (let i = 0; i < this.passes.length; i++) {
      const p = this.passes[i]!;
      p.list.splice(placeOf(p.list, this.id), 1);
      if (this.seen[i]) p.seen--;
      this.owner.touched.add(p);
    }
    this.passes.length = this.seen.length = 0;
  }
  setEnabled(on: boolean): void {
    const b = this.batch;
    if (!on) this.leave();
    if (on === this.index >= 0) return;
    if (on) {
      if ((b.slots.length + 1) * 16 > b.buffer.length) {
        const grown = new Float32Array(Math.max(16 * 16, b.buffer.length * 2));
        grown.set(b.buffer);
        b.buffer = grown;
        setThinInstanceMatrices(b.source, b.buffer);
        if (b.sts) {
          const sts = new Float32Array(grown.length / 4);
          sts.set(b.sts);
          b.sts = sts;
          b.source.thinInstanceSetBuffer(LIGHTMAP_ST_ATTRIBUTE, sts, 4, false);
        }
      }
      this.index = b.slots.length;
      b.slots.push(this);
      b.buffer.set(this.matrix, this.index * 16);
      b.sts?.set(this.st, this.index * 4);
    } else {
      // Swap-remove: the last slot moves into this one.
      const last = b.slots.pop()!;
      if (last !== this) {
        last.index = this.index;
        b.slots[this.index] = last;
        b.buffer.set(last.matrix, this.index * 16);
        b.sts?.set(last.st, this.index * 4);
      }
      this.index = -1;
    }
    b.dirty = true;
  }
}

class MeshDrawable implements Drawable {
  private on = true;
  constructor(
    readonly mode: "auto" | "off",
    readonly key: string,
    readonly draw: DrawKey,
    readonly mesh: AbstractMesh,
    readonly source: Mesh,
    private readonly matrix = new Matrix(),
  ) {
    if (draw.fade && mode === "auto") mesh.instancedBuffers[LOD_FADE_ATTRIBUTE] = 0;
    if (draw.lightmap) setLightmapST(mesh, NO_SCALE_OFFSET); // a value until the renderer sets its own
  }
  get enabled(): boolean {
    return this.on;
  }
  setFade(value: number): void {
    if (this.draw.fade && this.mode === "auto") this.mesh.instancedBuffers[LOD_FADE_ATTRIBUTE] = value;
  }
  setOccludable(): void {} // the visibility service leaves out what is hidden
  setLightmapST(st: ArrayLike<number>): void {
    if (this.draw.lightmap) setLightmapST(this.mesh, st);
  }
  setMatrix(m: Matrix): void {
    // Babylon keeps the matrix it's given: each drawable keeps one, refilled when the node moves.
    this.matrix.copyFrom(m);
    this.mesh.freezeWorldMatrix(this.matrix);
  }
  setEnabled(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.mesh.setEnabled(on);
  }
}

/** A view the GPU culls for: its number there, what it was last set to, and when it was last drawn. */
interface CullView {
  readonly index: number;
  planes: number[];
  used: number;
  /** Whether it's tested against depth, which changes each frame. */
  depth?: boolean;
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Changed places told apart until they are asked for; past that, the box that is everywhere. */
const MOST_CHANGES = 256;
const EVERYWHERE = [-1e30, -1e30, -1e30, 1e30, 1e30, 1e30] as const;

const IDENTITY = Matrix.Identity();
/** After a key: the key among the batches of the batch drawing its mirrored instances. */
const MIRRORED_KEY = "|mirrored";
/** Where `add` puts a mesh drawable's mesh when a thin drawable is listed again (`move`): nothing is put there. */
const NO_MESHES: AbstractMesh[] = [];
const NO_PLACES = new Uint32Array(0);
/** The scale-offset a lightmapped drawable starts with: UV2 as it is. */
const NO_SCALE_OFFSET = [1, 1, 0, 0] as const;

export class MeshBatches implements CascadeExpander {
  private readonly batches = new Map<string, InstanceBatch | ThinBatch>();
  /** Every Babylon mesh made here (sources, instances, `off` meshes, pass sources): what per-view lists place themselves. */
  private readonly made = new WeakSet<AbstractMesh>();
  /** Each pass source's batch, and each casters pass source's (for `expandCascade`). */
  private readonly passOwner = new WeakMap<AbstractMesh, ThinBatch>();
  private readonly casterOwner = new WeakMap<AbstractMesh, ThinBatch>();
  private now = 0;
  /** The clock of every `used`: the frame's time in whole sweep periods (`SWEEP_SECONDS`), set with it. */
  private sweeps = 0;
  /** Frames so far (`setTime` starts one). */
  frame = 0;
  /** `flush` calls so far: what free instances' ages count in. */
  private frames = 0;
  /** The boxes of everything `CASTERS_PASS` lists, for `begin` (ADR 0739). */
  readonly casters = new CasterScene(() => {
    for (const b of this.batches.values()) if (b.kind === "thin") b.casters++;
  });
  /** Each cascade's number among the casters' queries, by its pass, when it last drew, and its view on the GPU. */
  private readonly queries = new Map<PassKey, { readonly query: number; used: number; view: CullView | null }>();
  /** Culling on the GPU (ADR 0740): asked for with the first pass; `culls` once it's ready. */
  private gpu: GpuDraws | null | undefined;
  private culls = false;
  /** The camera views culled there, by pass. */
  private readonly cullViews = new Map<PassKey, CullView>();
  /** Instances whose values changed since they were written to the GPU, and those that moved last frame. */
  readonly rewritten = new Set<ThinDrawable>();
  private settling: ThinDrawable[] = [];
  /** Casters that came, went or moved, until they stand still (ADR 0741); those that move; and where still ones changed. */
  readonly stirred = new Set<ThinDrawable>();
  private readonly movers = new Set<ThinDrawable>();
  private changed: number[] = [];
  /** Grows when every pass was dropped: what they listed is to be listed again. */
  generation = 0;
  /** What `expand` fills now (`begin`). */
  private readonly planes: number[] = [];
  private readonly items: number[] = [];
  private cascade: { pass: PassKey; layer: number; which: Casters; answer: CasterAnswer; clustered: boolean; sun: boolean } | null = null;
  /** The planes and caster size a cascade's GPU view culls by (`begin`), refilled each time. */
  private readonly seenBy: number[] = [];
  /** Mesh drawables' meshes whose instances cast through clusters (`add`'s `clustered`), left out of cascades that draw them. */
  private readonly clusteredMeshes = new WeakSet<AbstractMesh>();
  private sweptAt = -Infinity;
  private passMode = false;
  /** Passes whose list, or something in it, changed since they were last uploaded. */
  readonly touched = new Set<ThinPass>();
  /** Passes that drew something moving: the frame after, last frame's matrices catch up. */
  private readonly moving = new Set<ThinPass>();
  /** Whether passes carry last frame's matrices. */
  private velocity = false;
  /** The sources that draw something, by pass; null: to be found again. */
  private drawing: Map<PassKey, AbstractMesh[]> | null = null;
  /** Whether the core's passes carry last frame's matrices (`beginCore`). */
  private coreVelocity = false;
  /** One instance of the core's on its way to the GPU's instances (`fillCulled`, `castersToGpu`). */
  private readonly coreWorld = new Float32Array(16);
  private readonly corePrevious = new Float32Array(16);
  private readonly coreSt = new Float32Array(4);
  private readonly coreBox = new Float32Array(6);
  /** The casters' passes with casters the core lists; those with one that may still be settling; those with movers. */
  private readonly coreCasting = new Set<ThinPass>();
  private readonly coreStirred = new Set<ThinPass>();
  private readonly coreMovers = new Set<ThinPass>();
  /** `castCore`'s: the columns it fills, swapped with the pass's; and, by drawable row, a caster's entry before plus one. */
  private castSpare = coreCasters(16);
  private rowAt = new Int32Array(0);
  /** Casters' passes whose box may reach past their instances (`InstanceBounds.looseSince`), built again by `tighten`. */
  private readonly loose: ThinPass[] = [];
  /** A cascade's choice among the core's casters (`pick`): their entries. */
  private readonly picks: number[] = [];
  /**
   * By drawable row, the frame its instance last cast through clusters (`castThroughClusters`); how many did in this
   * frame and in the one before; and two numbers that differ while the core's casters have not been told (`settle`).
   */
  private clusterCastAt = new Int32Array(0);
  private clusterCasts = 0;
  private clusterCastsWere = 0;
  private clusterCastsFrame = -1;
  private clustersChanged = 0;
  private clustersRead = 0;
  /** Thin drawables whose matrix changed sign since they were put in their batch (`ThinDrawable.setMatrix`). */
  readonly flipped = new Set<ThinDrawable>();
  /** A core range split by the sign of its instances (`fillSplit`): its plain and its mirrored entries, gathered. */
  private plainEntries: CoreStreams | null = null;
  /**
   * Task B7: while `fillPlain` writes a range by the streams' written runs, the span of the source's entries written in
   * each stream, `[lo, hi)` by pair: the matrices, the fades, the rectangles; `upload` hands each to Babylon on its
   * own. Null otherwise (one span for every stream).
   */
  private coreSpans: Int32Array | null = null;
  private readonly spans = new Int32Array(6);
  private mirroredEntries: CoreStreams | null = null;

  constructor(private readonly scene: Scene) {}

  /** A frame starts, at `now` seconds (the feature's frame clock): retention is measured against it. */
  setTime(now: number): void {
    this.frame++;
    this.now = now;
    this.sweeps = Math.floor(now / SWEEP_SECONDS);
  }

  /**
   * Whether thin batches draw through per-pass sources (levels applied per view, ADR 0542 §3). Turning it off
   * disposes every pass source, so the batches' own sources draw again for every view and shadow map.
   */
  setPassMode(on: boolean): void {
    if (on !== this.passMode) this.changePassMode(on);
  }

  private changePassMode(on: boolean): void {
    this.passMode = on;
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      b.dirty = true;
      if (!on) this.disposePasses(b);
    }
    if (on && this.gpu === undefined) {
      this.gpu = GpuDraws.create(this.scene, () => {
        this.culls = true;
        for (const b of this.batches.values()) if (b.kind === "thin") this.disposePasses(b);
        this.generation++;
      });
    }
  }

  /**
   * The views the passes of this frame draw (before they are listed): the GPU culls what cameras draw (ADR 0740), except
   * a scene view, whose tools choose what it shows. Returns the one whose instances are tested against depth there.
   */
  setViews(views: readonly { readonly camera: Camera | null; readonly visibility: VisibilityView }[]): PassKey | null {
    const { gpu } = this;
    if (!gpu || !this.culls) return null;
    let tested: PassKey | null = null;
    for (const { camera, visibility: v } of views) {
      if (!camera || v.kind === "sceneView") continue; // no camera: a probe's capture, drawn once
      let view = this.cullViews.get(v.key);
      if (!view) this.cullViews.set(v.key, (view = { index: gpu.culling.addView(), planes: [], used: 0 }));
      view.used = this.sweeps;
      let seen: SeenDepth | null = null;
      if (tested === null && v.occlusion && v.projection === "perspective" && Graphics.tier.occlusionBuffer !== "off") {
        tested = v.key;
        seen = gpu.see(camera, v);
      }
      if (!seen && !view.depth && sameNumbers(view.planes, v.planes)) continue;
      view.depth = !!seen;
      view.planes = [...v.planes];
      gpu.culling.setView(view.index, v.planes, null, seen);
    }
    return tested;
  }

  /**
   * Whether the GPU culls pass `key`'s instances (`setViews` named its view): such a pass lists the instances its view
   * doesn't see too (`add`). The render core's view feed says so in the pass's row (ADR 0827).
   */
  culledOnGpu(key: PassKey): boolean {
    return this.culls && this.cullViews.has(key);
  }

  /** Whether a drawable is a Babylon mesh made here (drawables, batch and pass sources): `ViewDrawing.owns`, ADR 0827 A2. */
  owns(d: DrawableId): boolean {
    const mesh = meshOfDrawable(d);
    return mesh !== null && this.made.has(mesh);
  }

  /** The batch key of a mesh made here for a batch (its source, or a pass source), or null. */
  keyOf(mesh: AbstractMesh): string | null {
    const pass = this.passOwner.get(mesh);
    if (pass) return pass.key;
    for (const b of this.batches.values()) if (b.source === mesh) return b.key;
    return null;
  }

  /**
   * A drawable for one renderer mesh in the batch `key` describes (made on first use). Starts enabled, at `matrix`
   * (the identity when not given).
   */
  acquire(k: DrawKey, name: string, matrix?: Matrix): Drawable {
    const key = drawKey(k);
    if (k.mode === "off") {
      const mesh = this.makeSource({ ...k, fade: false }, `mesh:${name}`);
      // Drawn alone, it reads its scale-offset from its own instanced buffer value.
      if (k.lightmap) markLightmapSource(mesh, k.lightmap);
      const d = new MeshDrawable("off", key, { ...k, fade: false }, mesh, mesh);
      if (matrix) d.setMatrix(matrix);
      return d;
    }
    // A thin drawable starts in the batch of its matrix's handedness.
    const batch = this.batchFor(k, key, k.mode === "thin" && matrix !== undefined && mirrors(matrix.m));
    batch.members++;
    batch.emptySince = -1;
    if (batch.kind === "thin") {
      const d = new ThinDrawable(key, { ...k }, batch, this);
      if (matrix) d.setMatrix(matrix);
      d.setEnabled(true);
      return d;
    }
    const reused = batch.kind === "auto" ? batch.free.pop() : undefined;
    let instance: AbstractMesh;
    if (reused) {
      (batch as InstanceBatch).freedAt.pop();
      reused.name = `mesh:${name}`;
      reused.setEnabled(true);
      instance = reused;
    } else {
      instance = batch.source.createInstance(`mesh:${name}`);
      this.made.add(instance);
    }
    setMeshLayer(instance, k.layer ?? 0); // ADR 0696: each instance is culled by its own mask
    const d = new MeshDrawable("auto", key, { ...k }, instance, batch.source);
    // A taken instance still stands where its last renderer did.
    if (matrix || reused) d.setMatrix(matrix ?? IDENTITY);
    return d;
  }

  /**
   * Make the batch `k` names now, before anything draws in it, and keep it while reserved (ADR 0542 §3: fade batches
   * exist before a first fade, so it doesn't make Babylon meshes). Undo with `unreserve`; `off` keys have no batch.
   */
  reserve(k: DrawKey): void {
    if (k.mode === "off") return;
    const b = this.batchFor(k, drawKey(k));
    b.reserved++;
    b.emptySince = -1;
  }

  /** Undo one `reserve` of `k`: an empty batch is then kept `BATCH_RETAIN_SECONDS` before it goes. */
  unreserve(k: DrawKey): void {
    const b = k.mode === "off" ? undefined : this.batches.get(drawKey(k));
    if (!b || b.reserved <= 0) return;
    if (--b.reserved === 0 && b.members === 0) b.emptySince = this.now;
  }

  /** The batch for `key` (of a thin key's mirrored instances with `mirrored`), made empty on first use. */
  private batchFor(k: DrawKey, base: string, mirrored = false): InstanceBatch | ThinBatch {
    const key = mirrored ? base + MIRRORED_KEY : base;
    let batch = this.batches.get(key);
    if (!batch) {
      const source = this.makeSource(k, `batch:${k.src.name}`, mirrored);
      if (k.mode === "thin") {
        source.freezeWorldMatrix(IDENTITY.clone());
        source.alwaysSelectAsActiveMesh = false;
        const buffer = new Float32Array(16 * 16);
        setThinInstanceMatrices(source, buffer);
        const sts = k.lightmap ? new Float32Array(16 * 4) : null;
        if (sts) markLightmapSource(source, k.lightmap!, sts);
        source.thinInstanceCount = 0;
        source.setEnabled(false);
        batch = { kind: "thin", key, base, twinKey: mirrored ? base : base + MIRRORED_KEY, mirrored, draw: { ...k }, source, members: 0, reserved: 0, emptySince: -1, slots: [], buffer, sts, dirty: true, castShadows: k.castShadows, owner: -1, casters: 0, listed: 0, movers: 0, passes: new Map() };
      } else {
        source.isVisible = false; // only its instances draw
        source.isPickable = false;
        if (k.fade) markFadeSource(source);
        if (k.lightmap) markLightmapSource(source, k.lightmap);
        batch = { kind: "auto", key, source, free: [], freedAt: [], members: 0, reserved: 0, emptySince: -1 };
      }
      this.batches.set(key, batch);
    }
    return batch;
  }

  /**
   * Give a drawable back. Its batch goes with its last drawable: at once, or with `retain` after
   * `BATCH_RETAIN_SECONDS` (checked by `flush`), unless a drawable joins it again first.
   */
  release(d: Drawable, retain = false): void {
    if (d.mode === "off") {
      d.source.dispose();
      return;
    }
    const batch = d instanceof ThinDrawable ? d.batch : this.batches.get(d.key);
    if (d instanceof ThinDrawable) {
      this.flipped.delete(d);
      d.setEnabled(false);
      if (d.instance >= 0) this.gpu?.culling.removeInstance(d.instance);
      d.instance = -1;
      this.rewritten.delete(d);
    } else if (d.mesh) {
      if (retain && batch?.kind === "auto" && !d.mesh.isDisposed()) {
        // Kept for the batch's next drawable (a level switch elsewhere), disabled meanwhile.
        d.setEnabled(false);
        batch.free.push(d.mesh);
        batch.freedAt.push(this.frames);
      } else d.mesh.dispose();
    }
    if (!batch) return;
    if (--batch.members > 0) return;
    if (retain || batch.reserved > 0) {
      batch.emptySince = this.now;
      return;
    }
    this.disposeBatch(batch);
  }

  /** After syncing: dispose batches empty past their time, upload changed thin-instance buffers and refresh their bounds. */
  flush(): void {
    this.frames++;
    if (this.flipped.size) this.reflip();
    for (const b of this.batches.values()) {
      if (b.kind !== "auto" || !b.free.length) continue;
      // The oldest are at the front.
      let n = 0;
      while (n < b.free.length && this.frames - b.freedAt[n] > FREE_FRAMES) b.free[n++].dispose();
      if (n) {
        b.free.splice(0, n);
        b.freedAt.splice(0, n);
      }
    }
    for (const b of this.batches.values()) {
      // (a Map's iteration goes on past the entry `disposeBatch` deletes)
      if (b.members === 0 && b.reserved === 0 && b.emptySince >= 0 && this.now - b.emptySince > BATCH_RETAIN_SECONDS) this.disposeBatch(b);
    }
    for (const b of this.batches.values()) {
      if (b.kind !== "thin" || !b.dirty) continue;
      b.dirty = false;
      const n = b.slots.length;
      // With per-pass sources the batch's own draws nothing; its slots are kept for when they stop.
      // A fade batch draws only through its pass sources, which carry the fade values.
      b.source.setEnabled(n > 0 && !this.passMode && !b.draw.fade);
      b.source.thinInstanceCount = n;
      if (n === 0 || this.passMode) continue; // `setPassMode` has it uploaded when it draws again
      b.source.thinInstanceBufferUpdated("matrix");
      markThinInstancesChanged(b.source); // ADR 0702: point and spot shadow maps that draw it draw again
      if (b.sts) b.source.thinInstanceBufferUpdated(LIGHTMAP_ST_ATTRIBUTE);
      b.source.thinInstanceRefreshBoundingInfo(false);
    }
  }

  /** Thin batches whose meshes cast shadows (the casters list takes their meshes), without per-pass sources. */
  *thinCasters(): Iterable<Mesh> {
    for (const b of this.batches.values()) if (b.kind === "thin" && b.castShadows && !b.draw.fade && b.slots.length) yield b.source;
  }

  // --- Mirrored thin instances (ruling R54) ------------------------------------------------------------------------

  /** Each drawable whose matrix changed sign goes to the batch of its key with that handedness. */
  private reflip(): void {
    this.flipped.forEach(this.reflipOne);
    this.flipped.clear();
  }

  private readonly reflipOne = (d: ThinDrawable): void => {
    const from = d.batch;
    if (mirrors(d.matrix) === from.mirrored) return; // (and back again before it was moved)
    this.move(d, this.batchFor(d.draw, from.base, !from.mirrored) as ThinBatch);
  };

  /**
   * `d` leaves its batch for `to`, its twin: out of its slot, its passes and the casters there, into the same ones of
   * `to`, seen as it was. Its caster settles again in `to` (where it stood still in its old batch is a change there). A
   * batch it leaves empty is kept `BATCH_RETAIN_SECONDS`, so an instance that flips back and forth makes no meshes.
   */
  private move(d: ThinDrawable, to: ThinBatch): void {
    const from = d.batch, on = d.enabled;
    const passes = d.passes.map((p) => p.key), seen = d.seen.slice();
    if (d.casting === "moving") {
      from.movers--;
      this.movers.delete(d);
    } else if (d.casting === "still") this.noteChange(d.stoodAt!);
    d.casting = null;
    d.setEnabled(false);
    if (--from.members === 0 && from.reserved === 0) from.emptySince = this.now;
    d.batch = to;
    to.members++;
    to.emptySince = -1;
    if (!on) return;
    d.setEnabled(true);
    for (let i = 0; i < passes.length; i++) {
      // Made first: a pass the GPU culls lists an instance its view does not see too.
      this.pass(to, passes[i]!, false);
      this.add(d, passes[i]!, NO_MESHES, seen[i]!, d.clustered);
    }
  }

  // --- Per-pass thin sources (ADR 0542 §3) ----------------------------------------------------------------------

  /** Empty every pass: each draws nothing until `add` puts drawables in it. A pass not emptied draws on what it lists. */
  beginPasses(): void {
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      for (const p of b.passes.values()) {
        if (p.deferred) continue;
        for (const d of p.list) {
          d.passes.length = d.seen.length = 0;
          d.cast(false);
        }
        p.seen = 0;
        p.list.length = 0;
        this.touched.add(p);
      }
    }
  }

  /**
   * Draw `d` in pass `pass`: a thin drawable goes into its batch's source for the pass, a mesh drawable's own mesh
   * into `meshes` (what the caller lists for the pass). With `seen` false the view doesn't see it now: a pass the GPU
   * culls lists it all the same, so that nothing is uploaded when the camera turns to it. In `CASTERS_PASS`, `clustered`
   * says its renderer mesh casts through clusters into the sun's cascades (ADR 0781 §7): cascades that draw them leave it
   * out (`begin`), every other shadow map draws it.
   */
  add(d: Drawable, pass: PassKey, meshes: Sink<AbstractMesh>, seen = true, clustered = false): void {
    if (!seen && !(d instanceof ThinDrawable && d.batch.passes.get(pass)?.draw)) return;
    if (!(d instanceof ThinDrawable)) {
      if (!d.mesh) return;
      meshes.push(d.mesh);
      if (pass !== CASTERS_PASS) return;
      if (clustered) this.clusteredMeshes.add(d.mesh);
      else this.clusteredMeshes.delete(d.mesh);
      return;
    }
    if (pass === CASTERS_PASS && !d.batch.castShadows) return;
    if (pass === CASTERS_PASS && d.clustered !== clustered) {
      d.clustered = clustered;
      // Cascades list their casters again; kept ones redraw where it stands, which the cluster draws note.
      d.batch.listed++;
      d.batch.casters++;
    }
    const p = this.pass(d.batch, pass, false);
    if (d.passes.includes(p)) return;
    p.list.splice(placeOf(p.list, d.id), 0, d);
    d.passes.push(p);
    d.seen.push(seen);
    if (seen) p.seen++;
    if (p.draw) this.onGpu(d);
    if (pass === CASTERS_PASS) d.cast(true);
    this.touched.add(p);
  }

  /** Take `d` out of every pass. */
  leave(d: Drawable): void {
    if (d instanceof ThinDrawable) d.leave();
  }

  /** Upload the instances of every pass that changed; sources of passes that drew nothing for a while are disposed. */
  endPasses(): void {
    if (this.flipped.size) this.reflip(); // (a matrix set since `flush`)
    const { touched, moving } = this;
    const velocity = this.scene.needsPreviousWorldMatrices;
    if (velocity !== this.velocity) {
      this.velocity = velocity;
      for (const b of this.batches.values()) if (b.kind === "thin") for (const p of b.passes.values()) if (!p.deferred) touched.add(p);
    }
    // `forEach` with callbacks made once, not `for…of`: a function run once a frame can stay in a tier that doesn't
    // remove the Set's iterator, which then costs an allocation a loop a frame (the steady-frame allocation test).
    if (moving.size) {
      moving.forEach(this.touch);
      moving.clear();
    }
    this.writeInstances();
    if (touched.size) {
      touched.forEach(this.uploadPass);
      touched.clear();
    }
    if (this.loose.length) this.tighten();
    this.settle();
    if (this.now - this.sweptAt < SWEEP_SECONDS) return;
    this.sweptAt = this.now;
    // `forEach` with callbacks made once: the sweep runs twice a second, too seldom for V8 to optimise away a `for…of`
    // iterator, and over every batch (deleting while `forEach` walks a Map is defined: the entry isn't visited again).
    this.batches.forEach(this.sweepBatch);
    this.queries.forEach(this.sweepQuery);
    this.cullViews.forEach(this.sweepCullView);
  }

  private readonly sweepBatch = (b: InstanceBatch | ThinBatch): void => {
    if (b.kind !== "thin") return;
    b.passes.forEach(this.sweepPass);
  };

  private readonly sweepPass = (p: ThinPass, key: PassKey, passes: Map<PassKey, ThinPass>): void => {
    // A cascade's source is filled while its shadow map draws (`expand`), which marks it used.
    // (A core range whose entries all mirror draws through its twin: the source the core's feed holds is kept with it.)
    if ((!p.deferred && (p.count > 0 || (p.twin !== null && !p.twin.gone && p.twin.count > 0))) || this.sweeps - p.used <= (p.deferred ? CASCADE_RETAIN_SWEEPS : PASS_RETAIN_SWEEPS)) return;
    this.disposePass(p);
    passes.delete(key);
  };

  private readonly sweepQuery = (q: { readonly used: number; readonly view: CullView | null }, key: PassKey, queries: Map<PassKey, unknown>): void => {
    if (this.sweeps - q.used <= CASCADE_RETAIN_SWEEPS) return;
    if (q.view) this.gpu?.culling.removeView(q.view.index);
    queries.delete(key);
  };

  private readonly sweepCullView = (v: CullView, key: PassKey, views: Map<PassKey, CullView>): void => {
    if (this.sweeps - v.used <= PASS_RETAIN_SWEEPS || this.anyPass(key)) return;
    this.gpu?.culling.removeView(v.index);
    views.delete(key);
  };

  private readonly touch = (p: ThinPass): void => {
    this.touched.add(p);
  };

  private readonly uploadPass = (p: ThinPass): void => {
    const drew = p.count > 0;
    if (this.upload(p, p.list)) this.moving.add(p);
    const casters = this.casterOwner.get(p.source);
    if (casters) casters.casters++;
    if (drew !== p.count > 0) {
      this.drawing = null;
      p.used = this.sweeps;
    }
  };

  /** Whether some thin batch has a source for `pass`. */
  private anyPass(pass: PassKey): boolean {
    for (const b of this.batches.values()) if (b.kind === "thin" && b.passes.has(pass)) return true;
    return false;
  }

  /** Sort the casters that stirred into still and moving ones, and note where still ones aren't as they were. */
  private settle(): void {
    this.settleCore();
    if (!this.stirred.size) return;
    for (const d of this.stirred) {
      const restless = d.movedAt >= 0 && this.frame - d.movedAt < d.settle;
      // A fade batch's casters change their dither every frame (ADR 0542 §4): cached cascades draw them as movers.
      const casting = d.caster < 0 ? null : restless || d.draw.fade || shadowMoves(d.draw.material) ? "moving" : "still";
      if (d.caster < 0 || !restless) this.stirred.delete(d);
      const was = d.casting;
      if (was === casting && (casting !== "still" || sameNumbers(d.stoodAt!, d.box))) continue;
      if (was === "still") {
        this.noteChange(d.stoodAt!);
        if (casting === "moving") d.settle = settleAgain(d.settle);
      }
      if (casting === "still") {
        (d.stoodAt ??= new Float32Array(6)).set(d.box);
        this.noteChange(d.box);
      }
      if (was === casting) continue;
      d.casting = casting;
      const b = d.batch;
      b.listed++;
      b.casters++;
      if (was === "moving") {
        b.movers--;
        this.movers.delete(d);
      } else if (casting === "moving") {
        b.movers++;
        this.movers.add(d);
      }
    }
  }

  private noteChange(box: ArrayLike<number>, at = 0): void {
    if (this.changed[0] === EVERYWHERE[0]) return;
    if (this.changed.length >= MOST_CHANGES * 6) this.changed = [...EVERYWHERE];
    else for (let i = 0; i < 6; i++) this.changed.push(box[at + i]!);
  }

  /**
   * The same for the casters the core lists (`CoreCasters`): the passes whose range changed, or with a caster that may
   * still be settling, are read entry by entry; and every one, once, when the set of instances that cast through
   * clusters changed. A frame in which neither happened reads nothing.
   */
  private settleCore(): void {
    if (this.clusterCastsFrame !== this.frame) {
      // No instance was said to cast through clusters in this frame.
      this.clusterCastsFrame = this.frame;
      this.clusterCastsWere = this.clusterCasts;
      this.clusterCasts = 0;
    }
    if (this.clusterCasts !== this.clusterCastsWere) this.clustersChanged++; // some stopped (one that starts counts itself)
    if (this.clustersChanged !== this.clustersRead) {
      this.clustersRead = this.clustersChanged;
      this.coreCasting.forEach(this.readClusters);
    }
    if (this.coreStirred.size) this.coreStirred.forEach(this.settlePass);
  }

  private readonly readClusters = (p: ThinPass): void => {
    const c = p.cast!, at = this.clusterCastAt, frame = this.frame, { row, state } = c;
    let changed = false;
    for (let j = 0; j < c.n; j++) {
      const r = row[j]!, on = r < at.length && at[r] === frame ? CAST_CLUSTERED : 0;
      if ((state[j]! & CAST_CLUSTERED) === on) continue;
      state[j] = (state[j]! & ~CAST_CLUSTERED) | on;
      changed = true;
    }
    if (!changed) return;
    // Cascades list their casters again; kept ones redraw where they stand, which the cluster draws note.
    p.batch.listed++;
    p.batch.casters++;
  };

  private readonly settlePass = (p: ThinPass): void => {
    const c = p.cast!, b = p.batch, frame = this.frame;
    const { movedAt, settle, state, box, stood } = c;
    // A fade batch's casters change their dither every frame (ADR 0542 §4): cached cascades draw them as movers.
    const always = !!b.draw.fade || shadowMoves(b.draw.material);
    let restless = false, changed = false;
    for (let j = 0; j < c.n; j++) {
      const stirring = movedAt[j]! >= 0 && frame - movedAt[j]! < settle[j]!;
      if (stirring) restless = true;
      const was = state[j]! & CAST_HOW, casting = stirring || always ? CAST_MOVING : CAST_STILL;
      if (was === casting && (casting !== CAST_STILL || sameRun(stood, j * 6, box, j * 6, 6))) continue;
      if (was === CAST_STILL) {
        this.noteChange(stood, j * 6);
        if (casting === CAST_MOVING) settle[j] = settleAgain(settle[j]!);
      }
      if (casting === CAST_STILL) {
        for (let a = 0; a < 6; a++) stood[j * 6 + a] = box[j * 6 + a]!;
        this.noteChange(box, j * 6);
      }
      if (was === casting) continue;
      state[j] = (state[j]! & ~CAST_HOW) | casting;
      changed = true;
      const by = was === CAST_MOVING ? -1 : casting === CAST_MOVING ? 1 : 0;
      c.movers += by;
      b.movers += by;
    }
    if (changed) {
      b.listed++;
      b.casters++;
    }
    if (!restless) this.coreStirred.delete(p);
    if (c.movers > 0) this.coreMovers.add(p);
    else this.coreMovers.delete(p);
  };

  /**
   * The mesh feature's, in a frame the core lists: the instance of drawable row `row` casts through clusters into the
   * sun's cascades in this frame (ADR 0781 §7), so cascades that draw cluster casters leave its classic caster out
   * (`expand`, as `add`'s `clustered` says of a caster the feature lists). Said again every frame it does: a row that
   * is not named in a frame does not.
   */
  castThroughClusters(row: number): void {
    const frame = this.frame;
    if (this.clusterCastsFrame !== frame) {
      this.clusterCastsFrame = frame;
      this.clusterCastsWere = this.clusterCasts;
      this.clusterCasts = 0;
    }
    if (row >= this.clusterCastAt.length) {
      const grown = new Int32Array(Math.max(256, this.clusterCastAt.length * 2, row + 1)).fill(-2);
      grown.set(this.clusterCastAt);
      this.clusterCastAt = grown;
    }
    const at = this.clusterCastAt;
    if (at[row] === frame) return;
    if (at[row] !== frame - 1) this.clustersChanged++; // it starts
    at[row] = frame;
    this.clusterCasts++;
  }

  claims(mesh: AbstractMesh): boolean {
    return this.casterOwner.has(mesh);
  }

  /** Task P7b: the thin batches the render core draws into the sun's cascades while `claimCascades` holds them. */
  private readonly coreClaimed = new Set<ThinBatch>();
  /** The cascade layers (bit `n`: layer `n`) the render core leaves to Babylon's task this frame (`claimCascades`). */
  private coreLeaves = 0;

  /**
   * Task P7b (ruling R49): the thin batches whose casters the render core draws into the sun's cascades in this frame,
   * around Babylon's shadow task. `claim` is asked of every thin batch that casts, with its key, how many casters its
   * casters pass lists and its draw, and says whether the core draws them all; while they are held, `expand` gives a
   * held batch nothing to draw in any cascade (its moving casters' boxes are still noted by `begin`, so where they stood
   * is taken away the frame after, as when Babylon draws them), but in the cascades of `leave` (bit `n`: layer `n`;
   * ruling R59), which Babylon's task draws whole this frame: there a held batch's casters are given as if not held.
   * Null lets go of every batch: Babylon draws them all again. Returns how many batches are held.
   */
  claimCascades(claim: ((key: string, listed: number, draw: DrawKey) => boolean) | null, leave = 0): number {
    const held = this.coreClaimed;
    held.clear();
    this.coreLeaves = claim ? leave : 0;
    if (!claim) return 0;
    let claimed = 0;
    for (const b of this.batches.values()) {
      if (b.kind !== "thin" || !b.castShadows) continue;
      // A key's mirrored instances are a batch of their own here, but the core lists them with the others: the two are
      // asked for once, under the key, with both counts, and held together.
      const twin = this.batches.get(b.twinKey) as ThinBatch | undefined;
      if (twin && b.mirrored) continue;
      const listed = castersListed(b) + (twin ? castersListed(twin) : 0);
      if (listed === 0 || !claim(b.base, listed, b.draw)) continue;
      claimed++;
      held.add(b);
      if (twin) held.add(twin);
    }
    return claimed;
  }

  changes(out: Sink<number>): void {
    for (const n of this.changed) out.push(n);
    this.changed.length = 0;
  }

  /** `CascadeExpander`: where the moving casters stand (ADR 0821 gap 23). `forEach` with a callback made once, as `endPasses`. */
  movingBoxes(out: Sink<number>): void {
    if (!this.movers.size && !this.coreMovers.size) return;
    this.movingOut = out;
    this.movers.forEach(this.pushMover);
    this.coreMovers.forEach(this.pushCoreMovers);
    this.movingOut = null;
  }

  private movingOut: Sink<number> | null = null;
  private readonly pushMover = (d: ThinDrawable): void => {
    const out = this.movingOut!, box = d.box;
    for (let i = 0; i < 6; i++) out.push(box[i]!);
  };
  private readonly pushCoreMovers = (p: ThinPass): void => {
    const out = this.movingOut!, c = p.cast!, { state, box } = c;
    for (let j = 0; j < c.n; j++) if ((state[j]! & CAST_HOW) === CAST_MOVING) for (let i = 0; i < 6; i++) out.push(box[j * 6 + i]!);
  };

  /** `CascadeExpander`: a casters source's listing count (bumped when an instance starts or stops casting through clusters). */
  clusterVersion(mesh: AbstractMesh): number {
    const b = this.casterOwner.get(mesh);
    if (b) return b.listed;
    return this.clusteredMeshes.has(mesh) ? 1 : 0;
  }

  /**
   * `CascadeExpander`: the casters source's instance `instance` is the core's entry of that number, or past the
   * core's the drawable listed there (`upload` keeps list order).
   */
  castsThroughClusters(mesh: AbstractMesh, instance: number): boolean {
    const b = this.casterOwner.get(mesh);
    if (!b) return this.clusteredMeshes.has(mesh);
    const p = b.passes.get(CASTERS_PASS);
    if (!p) return false;
    if (instance < p.core) return (p.cast!.state[instance]! & CAST_CLUSTERED) !== 0;
    return p.list[instance - p.core]?.clustered ?? false;
  }

  /** Append the source meshes that draw something in `pass` (after `endPasses`). */
  passMeshes(pass: PassKey, out: Sink<AbstractMesh>): void {
    if (!this.drawing) {
      this.drawing = new Map();
      for (const b of this.batches.values()) {
        if (b.kind !== "thin") continue;
        for (const [key, p] of b.passes) {
          if (p.deferred || p.count === 0) continue;
          const list = this.drawing.get(key);
          if (list) list.push(p.source);
          else this.drawing.set(key, [p.source]);
        }
      }
    }
    const list = this.drawing.get(pass);
    if (list) for (let i = 0; i < list.length; i++) out.push(list[i]!);
  }

  /**
   * `CascadeExpander`: find, for every batch at once, the casters whose world AABB reaches cascade `layer` of caster list
   * `list` (`planes`) and is big enough for `size` (ADR 0710, 0739).
   */
  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered = false): void {
    this.open(list, layer, which, planes, size, boxes, clustered, true);
  }

  /** `CascadeExpander`: a point or spot light's face, listed here and kept (ADR 0821 gap 23). */
  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void {
    this.open(list, layer, which, planes, null, null, clustered, false);
  }

  /** `onGpu`: the GPU may cull the list every frame (a cascade's); otherwise each batch's list is found here and kept. */
  private open(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean, onGpu: boolean): void {
    // Its own source while it leaves out casters drawn through clusters (ADR 0781 §7): they start and stop doing so rarely.
    const pass = cascadePass(list, layer, which, clustered);
    let q = this.queries.get(pass);
    if (!q) {
      const taken = new Set([...this.queries.values()].map((o) => o.query));
      let query = 0;
      while (taken.has(query)) query++;
      this.queries.set(pass, (q = { query, used: 0, view: null }));
    }
    q.used = this.sweeps;
    this.planes.length = 0;
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i]!;
      this.planes.push(p.normal.x, p.normal.y, p.normal.z, p.d);
    }
    const answer = this.casters.cull(q.query, this.planes, size);
    const c = (this.cascade ??= { pass, layer, which, answer, clustered, sun: onGpu });
    c.sun = onGpu; // a sun's cascade (`begin`), not a local light's face (`beginReach`)
    c.pass = pass;
    c.layer = layer;
    c.which = which;
    c.answer = answer;
    c.clustered = clustered;
    if (which === "moving") {
      if (boxes) {
        for (const d of this.movers) if (answer.inside[d.caster] && !(clustered && d.clustered)) boxes.push(...d.box);
        for (const p of this.coreMovers) {
          const c = p.cast!, { state, slot, box } = c;
          for (let j = 0; j < c.n; j++) if (answer.inside[slot[j]!] && wantedState(state[j]!, clustered, "moving")) for (let a = 0; a < 6; a++) boxes.push(box[j * 6 + a]!);
        }
      }
      return; // few: drawn as the CPU finds them
    }
    if (!onGpu || !this.gpu || !this.culls) return;
    let seenBy = this.planes;
    if (size) {
      seenBy = this.seenBy;
      seenBy.length = 0;
      for (let i = 0; i < this.planes.length; i++) seenBy.push(this.planes[i]!);
      seenBy.push(size.x, size.y, size.z, size.threshold);
    }
    if (!q.view) q.view = { index: this.gpu.culling.addView(), planes: [], used: 0 };
    else if (sameNumbers(q.view.planes, seenBy)) return;
    q.view.planes = [...seenBy];
    this.gpu.culling.setView(q.view.index, this.planes, size, null);
  }

  /**
   * A thin batch's casters source becomes its source for the cascade `begin` named, holding only the casters that reach
   * it; nothing when none does. One whose casters are as they were, and the same ones reach the cascade, draws what it holds.
   * When the cascade draws cluster casters, those whose instances cast through them are left out (ADR 0781 §7), and a mesh
   * drawable's mesh that does is taken, with nothing in its place.
   */
  expand(mesh: AbstractMesh, out: AbstractMesh[]): boolean {
    if (!this.cascade) return false;
    const { pass, which, answer, clustered } = this.cascade;
    const b = this.casterOwner.get(mesh);
    if (!b) return clustered && this.clusteredMeshes.has(mesh);
    // The render core draws it (`claimCascades`), but in a layer it leaves to Babylon (ruling R59). Only the sun's
    // cascades: the core draws no local light's face, so a held batch's casters are Babylon's there.
    if (this.cascade.sun && this.coreClaimed.size && this.coreClaimed.has(b) && ((this.coreLeaves >>> this.cascade.layer) & 1) === 0) return true;
    if (which === "moving" && b.movers === 0) return true;
    if (!answer.counts[b.owner] && !b.passes.has(pass)) return true; // nothing to draw: no source made for it
    const p = this.pass(b, pass, true);
    // The batch's casters: those the feature listed, and those the core did (ADR 0827), which come first.
    const from = b.passes.get(CASTERS_PASS);
    const c = from?.cast ?? null;
    if (p.draw) {
      if (p.filled !== b.listed) {
        p.filled = b.listed;
        const casters = (from?.list ?? []).filter((d) => wanted(d, clustered, which));
        for (const d of casters) this.onGpu(d);
        this.writeInstances();
        const { items } = this;
        items.length = 0;
        if (c && c.n > 0) {
          this.castersToGpu(from!, c);
          for (let j = 0; j < c.n; j++) if (wantedState(c.state[j]!, clustered, which)) items.push(c.gpu[j]!);
        }
        for (const d of casters) items.push(d.instance);
        if (this.gpu!.culling.setItems(p.draw, items)) this.gpu!.bind(p.source, p.draw);
        p.count = items.length; // what the GPU may draw (all of them may cast through clusters)
      }
      p.used = this.sweeps;
      if (answer.counts[b.owner] && p.count > 0) out.push(p.source);
      return true;
    }
    const answered = answer.versions[b.owner] ?? 0;
    if (p.filled !== b.casters || p.answered !== answered) {
      p.filled = b.casters;
      p.answered = answered;
      p.list.length = 0;
      for (const d of from?.list ?? []) if (answer.inside[d.caster] && wanted(d, clustered, which)) p.list.push(d);
      const picked = c !== null && (c.n > 0 || p.core > 0);
      if (picked) this.pick(p, from!, c!, answer.inside, clustered, which);
      this.upload(p, p.list, 0, picked ? p.core : 0);
    }
    p.used = this.sweeps;
    if (p.count > 0) out.push(p.source);
    return true;
  }

  dispose(): void {
    for (const b of this.batches.values()) {
      if (b.kind === "thin") this.disposePasses(b);
      b.source.dispose();
    }
    this.batches.clear();
    this.casters.dispose();
    this.gpu?.dispose();
  }

  private pass(b: ThinBatch, key: PassKey, deferred: boolean): ThinPass {
    let p = b.passes.get(key);
    if (p) return p;
    p = this.makePass(b, key, deferred);
    b.passes.set(key, p);
    this.passOwner.set(p.source, b);
    if (key === CASTERS_PASS) this.casterOwner.set(p.source, b);
    return p;
  }

  /** A source of `b` for pass `key`, drawing nothing yet. */
  private makePass(b: ThinBatch, key: PassKey, deferred: boolean): ThinPass {
    const source = this.makeSource(b.draw, `batch:${b.draw.src.name}:${key}`, b.mirrored);
    source.freezeWorldMatrix(IDENTITY.clone());
    // Its instances are chosen for the pass already (frustum, level, cascade): no culling of the whole.
    source.alwaysSelectAsActiveMesh = true;
    // Only the cascade's own list has it, so nothing reads its bounds: Babylon needn't read every vertex back for them (ADR 0746).
    // The casters' source has the box of what it draws from the engine (`bounds`), which Babylon's own refresh, on a
    // buffer's grow and over every slot it has room for, would only overwrite.
    const bounds = key === CASTERS_PASS && !deferred ? new InstanceBounds(meshBounds(b.draw.src)) : null;
    source.doNotSyncBoundingInfo = deferred || bounds !== null;
    source.isPickable = false;
    let buffer = new Float32Array(16 * 16);
    setThinInstanceMatrices(source, buffer);
    // A fade batch's pass sources draw the crossfade variant, each instance's value beside its matrix.
    const fades = b.draw.fade ? new Float32Array(16) : null;
    if (fades) markFadeSource(source, fades);
    // A lightmapped batch's pass sources read each instance's scale-offset beside its matrix.
    const sts = b.draw.lightmap ? new Float32Array(16 * 4) : null;
    if (sts) markLightmapSource(source, b.draw.lightmap!, sts);
    source.thinInstanceCount = 0;
    source.setEnabled(false);
    const view = this.culls && !isBlendedQueue(queueOfMaterial(b.draw.material)) ? (deferred ? this.queries.get(key)?.view : this.cullViews.get(key)) : undefined;
    let draw: CulledDraw | null = null;
    if (view) {
      // Babylon draws it as one instance, whose values are then the GPU's.
      buffer = new Float32Array(16);
      setThinInstanceMatrices(source, buffer);
      source.thinInstanceSetBuffer("previousMatrix", new Float32Array(16), 16, false);
      source.thinInstanceCount = 1;
      draw = this.gpu!.culling.addDraw(view.index, source.subMeshes.map((s) => ({ start: s.indexStart, count: s.indexCount })));
      this.gpu!.bind(source, draw);
      source.setEnabled(deferred);
    }
    return { gone: false, stale: true, batch: b, key, source, core: 0, culled: null, coreSeen: false, fed: false, cast: null, regrown: false, rebound: false, buffer, previous: null, held: new Float64Array(16), fades, sts, list: [], count: 0, used: this.sweeps, deferred, filled: -1, answered: -1, draw, seen: 0, bounds, twin: null, split: false };
  }

  // --- Pass sources the render core's lists fill (ADR 0827, the proof's task P5) ---------------------------------------

  /**
   * Before a frame's core passes are filled: when the scene started or stopped drawing motion vectors
   * (`scene.needsPreviousWorldMatrices`), every core pass is to be filled again, with or without last frame's matrices.
   */
  beginCore(): void {
    const velocity = this.scene.needsPreviousWorldMatrices;
    if (velocity === this.coreVelocity) return;
    this.coreVelocity = velocity;
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      for (const p of b.passes.values()) if (p.fed) p.stale = true;
    }
  }

  /**
   * The source of draw `k` (a thin batch's) in pass `key` for the core's lists to fill: the pass's one source, which
   * the feature's own lists fill too, made on first use with the batch, which is kept while the source is. In a pass
   * the GPU culls (`culledOnGpu`) it is culled there.
   */
  corePass(k: DrawKey, key: PassKey): CorePass {
    const b = this.batchFor(k, drawKey(k)) as ThinBatch;
    const p = this.pass(b, key, false);
    if (!p.fed) {
      p.fed = p.stale = true;
      b.reserved++;
      b.emptySince = -1;
    }
    return p;
  }

  /**
   * Has `fed` draw the `count` entries from entry `first` of the core's streams, in their order, before what the
   * feature lists in the pass itself: block copies into the source's buffers (grown by doubling, never shrunk), which
   * Babylon uploads. With `kept` (the source holds last frame's range of the same pass and batch, which the core's
   * `from` and `run` are counted against), only the entries that are not where they were with the values they had
   * are written, and Babylon uploads the span of them (`fillPlain`). In a pass the GPU culls, the entries go to the
   * GPU's instance table instead, each with its world box (the table holds an instance as one record): with `kept`,
   * only the entries new or changed are written (`fillCulled`). In the casters' pass the expander's columns are
   * worked out again for the range (`castCore`), so shadow maps take the source's instances by cascade and by face as
   * they take a caster's the feature listed; with `kept`, a run of kept entries carries its columns as a block.
   *
   * With `written` too (task B7: the source holds last frame's range, which started at the same entry `first` of the
   * streams), a pass Babylon draws whole takes, of each entry to be written, only the streams the core wrote it in
   * (`CoreWritten`'s runs), and Babylon uploads each stream's span of them on its own: an instance whose crossfade alone
   * changed uploads its fade, not its matrices.
   */
  fillCore(fed: CorePass, streams: CoreStreams, first: number, count: number, kept = false, written: CoreWritten | null = null): void {
    const p = fed as ThinPass;
    if (p.gone) return;
    p.stale = false;
    if (count === 0) {
      this.emptyCore(fed);
      return;
    }
    // The core's ranges carry no handedness (ruling R54): one with mirrored entries draws those through the pass's source
    // of the batch's mirrored twin. A range with none, as last time, pays one look at each entry written.
    if (p.split || this.anyMirrored(streams, first, count, kept)) this.fillSplit(p, streams, first, count);
    else this.fillOne(p, streams, first, count, kept, kept ? written : null);
  }

  private fillOne(p: ThinPass, streams: CoreStreams, first: number, count: number, kept: boolean, written: CoreWritten | null = null): void {
    if (p.draw) this.fillCulled(p, streams, first, count, kept);
    else this.fillPlain(p, streams, first, count, kept, written);
  }

  /**
   * Whether an entry of the range mirrors. With `kept` (and last time's range had none mirrored), only the entries that
   * may hold other values than they did are looked at: one a run of kept entries.
   */
  private anyMirrored(streams: CoreStreams, first: number, count: number, kept: boolean): boolean {
    const world = streams.world;
    if (!kept) {
      for (let e = first; e < first + count; e++) if (mirrors(world, e * 16)) return true;
      return false;
    }
    const { from, run, fresh, written } = streams;
    for (let k = 0; k < count; ) {
      const e = first + k, f = from[e]!;
      if (f !== fresh && (f & written) === 0) {
        k = run[e]!;
        continue;
      }
      if (mirrors(world, e * 16)) return true;
      k++;
    }
    return false;
  }

  /**
   * A range with mirrored entries, or one after such a range: its plain entries fill `p` and its mirrored ones the same
   * pass of the twin batch, each gathered in the range's order and written whole (the buffers no longer hold the range's
   * places, which the core's `from` and `run` count by). Once none mirrors, `p` takes the range whole again.
   */
  private fillSplit(p: ThinPass, streams: CoreStreams, first: number, count: number): void {
    const world = streams.world;
    let mirrored = 0;
    for (let e = first; e < first + count; e++) if (mirrors(world, e * 16)) mirrored++;
    if (mirrored === 0) {
      p.split = false;
      if (p.twin && !p.twin.gone) this.emptyOwn(p.twin);
      this.fillOne(p, streams, first, count, false);
      return;
    }
    p.split = true;
    const plain = count - mirrored;
    const twin = this.twinOf(p);
    twin.stale = false;
    this.fillOne(twin, this.gather((this.mirroredEntries = this.entries(this.mirroredEntries, streams, mirrored)), streams, first, count, true), 0, mirrored, false);
    if (plain === 0) this.emptyOwn(p);
    else this.fillOne(p, this.gather((this.plainEntries = this.entries(this.plainEntries, streams, plain)), streams, first, count, false), 0, plain, false);
  }

  /** `into`, or larger streams, with room for `n` entries and the drawable table's columns of `streams`. */
  private entries(into: CoreStreams | null, streams: CoreStreams, n: number): CoreStreams {
    if (!into || into.rows.length < n) {
      let room = into ? into.rows.length : 16;
      while (room < n) room *= 2;
      into = { world: new Float32Array(room * 16), previous: new Float32Array(room * 16), fade: new Float32Array(room), st: new Float32Array(room * 4), rows: new Uint32Array(room), flags: streams.flags, occludable: 0, from: NO_PLACES, run: NO_PLACES, fresh: 0, written: 0 };
    }
    into.flags = streams.flags;
    into.occludable = streams.occludable;
    into.fresh = streams.fresh;
    into.written = streams.written;
    return into;
  }

  /** The entries of the range whose handedness is `mirrored`, in its order, into the front of `into`. */
  private gather(into: CoreStreams, streams: CoreStreams, first: number, count: number, mirrored: boolean): CoreStreams {
    const { world, previous, fade, st, rows } = streams;
    let k = 0;
    for (let e = first; e < first + count; e++) {
      if (mirrors(world, e * 16) !== mirrored) continue;
      for (let a = 0; a < 16; a++) {
        into.world[k * 16 + a] = world[e * 16 + a]!;
        into.previous[k * 16 + a] = previous[e * 16 + a]!;
      }
      into.fade[k] = fade.length > e ? fade[e]! : 0;
      if (st.length >= (e + 1) * 4) for (let a = 0; a < 4; a++) into.st[k * 4 + a] = st[e * 4 + a]!;
      into.rows[k++] = rows[e]!;
    }
    return into;
  }

  /** The same pass of `p`'s batch's mirrored twin, made on first use, kept with its batch while it is. */
  private twinOf(p: ThinPass): ThinPass {
    if (p.twin && !p.twin.gone) return p.twin;
    const b = p.batch, twin = this.batchFor(b.draw, b.base, !b.mirrored) as ThinBatch;
    const t = this.pass(twin, p.key, false);
    if (!t.fed) {
      t.fed = true;
      twin.reserved++;
      twin.emptySince = -1;
    }
    return (p.twin = t);
  }

  /**
   * Has `fed` draw none of the core's entries: its range is gone from the core's lists, or the frame is the feature's
   * own to list. What the feature listed in the pass itself draws on.
   */
  emptyCore(fed: CorePass): void {
    const p = fed as ThinPass;
    if (p.gone) return;
    p.split = false;
    if (p.twin && !p.twin.gone) this.emptyOwn(p.twin);
    this.emptyOwn(p);
  }

  /** `emptyCore` of one source. */
  private emptyOwn(p: ThinPass): void {
    if (p.gone || p.core === 0) return;
    if (p.cast) this.dropCasters(p, p.cast);
    if (p.draw) this.dropCulled(p);
    p.core = 0;
    if (p.draw) {
      p.coreSeen = false;
      this.setItems(p, p.list);
      this.showCulled(p);
      return;
    }
    p.held.fill(0); // the feature's own entries move to the front
    markThinInstancesChanged(p.source); // ADR 0702
    this.uploadPass(p);
  }

  /**
   * In a pass the GPU culls: whether the pass's view sees one of the entries `fed` has of the core's. While it sees
   * none the source draws nothing, as the source of a pass whose listed drawables the view sees none of (`upload`),
   * and its instances stay with the GPU, so nothing is uploaded when the camera turns to them. Nothing elsewhere.
   */
  seeCore(fed: CorePass, seen: boolean): void {
    const p = fed as ThinPass;
    if (p.twin && !p.twin.gone) this.seeOwn(p.twin, seen); // (the range's mirrored entries)
    this.seeOwn(p, seen);
  }

  private seeOwn(p: ThinPass, seen: boolean): void {
    if (p.gone || !p.draw || p.coreSeen === seen) return;
    p.coreSeen = seen;
    this.showCulled(p);
  }

  /** A pass the GPU culls draws while its view sees something of it, the core's or the feature's. */
  private showCulled(p: ThinPass): void {
    const n = p.seen + (p.coreSeen && p.core > 0 ? 1 : 0);
    if (p.count > 0 !== n > 0) {
      p.source.setEnabled(n > 0);
      this.drawing = null;
      p.used = this.sweeps;
    }
    p.count = n;
  }

  /**
   * A pass Babylon draws whole: the `count` entries from `first` into the front of the source's buffers. With `kept`,
   * an entry that holds its values where it stood last frame (`from` its own place, not `written`) is left as the
   * buffers hold it, and every other one is copied (a run of kept entries that moved is one block); Babylon uploads
   * the span from the first entry copied to the last (`upload`). So a frame in which one instance moved uploads that
   * instance's values, not the range's.
   */
  private fillPlain(p: ThinPass, streams: CoreStreams, first: number, count: number, kept: boolean, written: CoreWritten | null = null): void {
    // Before the buffers change: it finds the casters that moved by what the buffers hold.
    if (p.key === CASTERS_PASS) this.castCore(p, streams, first, count, kept);
    this.makeRoom(p, count + p.list.length);
    if (count !== p.core && p.list.length) p.held.fill(0); // the feature's own entries follow the core's
    p.core = count;
    let lo = 0, hi = count;
    const spans = kept && written !== null ? this.spans : null;
    if (!kept) this.copyCore(p, streams, first, 0, count);
    else {
      const { from, run, fresh } = streams, bit = streams.written, mask = ~bit;
      lo = count;
      hi = 0;
      if (spans) for (let i = 0; i < 6; i += 2) (spans[i] = count), (spans[i + 1] = 0);
      for (let k = 0; k < count; ) {
        const e = first + k, f = from[e]!;
        const one = f === fresh || (f & bit) !== 0;
        const end = one ? k + 1 : run[e]!;
        // (a run of kept entries where they stood: nothing to copy)
        if (one || (f & mask) !== k) {
          if (spans) this.copyWritten(p, streams, written!, spans, e, k, end - k);
          else {
            this.copyCore(p, streams, e, k, end - k);
            if (k < lo) lo = k;
            hi = end;
          }
        }
        k = end;
      }
      if (spans) {
        lo = spans[0]!;
        hi = spans[1]!;
      }
    }
    const drew = p.count > 0;
    this.coreSpans = spans;
    let moving: boolean;
    try {
      moving = this.upload(p, p.list, lo, hi);
    } finally {
      this.coreSpans = null;
    }
    if (moving) this.moving.add(p);
    if (!drew) {
      this.drawing = null;
      p.used = this.sweeps;
    }
    const c = p.cast;
    if (!c?.onGpu) return;
    // The GPU's records of the core's casters: those whose values may differ (a kept one's record holds its values).
    if (!kept) for (let j = 0; j < c.n; j++) this.casterToGpu(p, c, j);
    else {
      const { from, fresh, written } = streams;
      for (let j = 0; j < c.n; j++) {
        const f = from[first + j]!;
        if (f === fresh || (f & written) !== 0) this.casterToGpu(p, c, j);
      }
    }
  }

  /**
   * Of entries `e..e + n` of the core's streams, into entries `k..k + n` of `p`'s buffers, those the core wrote this
   * frame, stream by stream (`written`'s runs): the rest hold what they held, which is what the streams hold there, as
   * the range starts where it did. `spans` take in what each stream had written (pairs: matrices, fades, rectangles).
   */
  private copyWritten(p: ThinPass, streams: CoreStreams, written: CoreWritten, spans: Int32Array, e: number, k: number, n: number): void {
    const end = e + n;
    const { buffer, previous, fades, sts } = p;
    const m = written.matrices, mn = written.matrixRuns;
    for (let i = runAt(m, mn, e); i < mn; i++) {
      const a = Math.max(m[i * 2]!, e), b = Math.min(m[i * 2]! + m[i * 2 + 1]!, end);
      if (a >= end) break;
      const to = k + a - e;
      copyItems(buffer, to, streams.world, a, b - a, 16);
      if (previous) copyItems(previous, to, streams.previous, a, b - a, 16);
      if (to < spans[0]!) spans[0] = to;
      if (to + b - a > spans[1]!) spans[1] = to + b - a;
    }
    if (fades) {
      const f = written.fade, fn = written.fadeRuns;
      for (let i = runAt(f, fn, e); i < fn; i++) {
        const a = Math.max(f[i * 2]!, e), b = Math.min(f[i * 2]! + f[i * 2 + 1]!, end);
        if (a >= end) break;
        const to = k + a - e;
        copyItems(fades, to, streams.fade, a, b - a, 1);
        if (to < spans[2]!) spans[2] = to;
        if (to + b - a > spans[3]!) spans[3] = to + b - a;
      }
    }
    if (sts) {
      const t = written.st, tn = written.stRuns;
      for (let i = runAt(t, tn, e); i < tn; i++) {
        const a = Math.max(t[i * 2]!, e), b = Math.min(t[i * 2]! + t[i * 2 + 1]!, end);
        if (a >= end) break;
        const to = k + a - e;
        copyItems(sts, to, streams.st, a, b - a, 4);
        if (to < spans[4]!) spans[4] = to;
        if (to + b - a > spans[5]!) spans[5] = to + b - a;
      }
    }
  }

  /** Entries `e..e + n` of the core's streams into entries `k..k + n` of `p`'s buffers. */
  private copyCore(p: ThinPass, streams: CoreStreams, e: number, k: number, n: number): void {
    const { buffer, previous, fades, sts } = p;
    if (n === 1) {
      const from = e * 16, to = k * 16;
      for (let a = 0; a < 16; a++) buffer[to + a] = streams.world[from + a]!;
      if (previous) for (let a = 0; a < 16; a++) previous[to + a] = streams.previous[from + a]!;
      if (fades) fades[k] = streams.fade[e]!;
      if (sts) for (let a = 0; a < 4; a++) sts[k * 4 + a] = streams.st[e * 4 + a]!;
      return;
    }
    buffer.set(streams.world.subarray(e * 16, (e + n) * 16), k * 16);
    if (previous) previous.set(streams.previous.subarray(e * 16, (e + n) * 16), k * 16);
    if (fades) fades.set(streams.fade.subarray(e, e + n), k);
    if (sts) sts.set(streams.st.subarray(e * 4, (e + n) * 4), k * 4);
  }

  /**
   * The expander's columns for the casters' range the core just listed (`CoreCasters`), from the range before by
   * drawable row: a caster that stays keeps its number among the casters, its state and where it stood; one whose
   * matrix is not the one the buffers hold has moved; one that comes is added, and one that went removed, as
   * `ThinDrawable.cast` does for a caster the feature lists. One step an entry, in a frame whose range changed only.
   *
   * With `kept` (the source holds last frame's range, which the core's `from` and `run` are counted against), the
   * entries are matched by the core's places, not by drawable row: an entry that holds its values neither moved nor
   * changed, so a run of them carries its columns as a block and its matrices are not compared; and a range whose
   * entries all stand where they stood (none came or went) is worked out in place, its written entries alone.
   */
  private castCore(p: ThinPass, streams: CoreStreams, first: number, count: number, kept: boolean): void {
    const b = p.batch;
    let own = (p.cast ??= coreCasters(Math.max(16, count)));
    if (b.owner < 0) b.owner = this.casters.addOwner();
    let listed = false;
    if (kept && count === own.n && placesKept(streams, first, count)) this.castWritten(p, own, streams, first, count);
    else {
      const old = own;
      let next = this.castSpare;
      if (next.row.length < count) {
        let room = next.row.length;
        while (room < count) room *= 2;
        next = coreCasters(room);
      }
      listed = kept ? this.castKept(p, old, next, streams, first, count) : this.castByRow(p, old, next, streams, first, count);
      // The spare stays the widest, so ranges of two sizes do not make one each a frame: the columns just made become
      // the pass's, and its old ones the spare, when those are as wide; else they are copied into the pass's own.
      if (old.row.length >= next.row.length) {
        next.onGpu = old.onGpu;
        p.cast = own = next;
        this.castSpare = old;
      } else {
        this.castSpare = next;
        if (old.row.length < count) {
          own = p.cast = coreCasters(next.row.length);
          own.onGpu = old.onGpu;
        }
        own.row.set(next.row.subarray(0, count));
        own.slot.set(next.slot.subarray(0, count));
        own.movedAt.set(next.movedAt.subarray(0, count));
        own.settle.set(next.settle.subarray(0, count));
        own.state.set(next.state.subarray(0, count));
        own.gpu.set(next.gpu.subarray(0, count));
        own.box.set(next.box.subarray(0, count * 6));
        own.stood.set(next.stood.subarray(0, count * 6));
      }
      own.n = count;
    }
    let movers = 0;
    for (let j = 0; j < count; j++) if ((own.state[j]! & CAST_HOW) === CAST_MOVING) movers++;
    own.movers = movers;
    if (listed) {
      b.listed++;
      // The instances that cast through clusters are named after the core's lists are taken (`castThroughClusters`).
      this.clustersChanged++;
    }
    b.casters++;
    this.coreCasting.add(p);
    this.coreStirred.add(p);
  }

  /** `castCore` by drawable row: last frame's entry of each row found through `rowAt`. True when a caster came or went. */
  private castByRow(p: ThinPass, old: CoreCasters, next: CoreCasters, streams: CoreStreams, first: number, count: number): boolean {
    const rows = streams.rows;
    if (this.rowAt.length < streams.flags.length) this.rowAt = new Int32Array(streams.flags.length);
    const at = this.rowAt;
    for (let i = 0; i < old.n; i++) at[old.row[i]!] = i + 1;
    let listed = false;
    for (let j = 0; j < count; j++) {
      const e = first + j, row = rows[e]!, i = at[row]! - 1;
      if (i >= 0) {
        at[row] = 0;
        this.castStays(p, old, i, next, j, streams, e, true);
      } else {
        listed = true;
        this.castComes(p, old, next, j, streams, e);
      }
    }
    // Those that went.
    for (let i = 0; i < old.n; i++) {
      const row = old.row[i]!;
      if (at[row] === 0) continue;
      at[row] = 0;
      listed = true;
      this.castGoes(p, old, i);
    }
    return listed;
  }

  /** `castCore` by the core's places (`from`, `run`): see there. True when a caster came or went. */
  private castKept(p: ThinPass, old: CoreCasters, next: CoreCasters, streams: CoreStreams, first: number, count: number): boolean {
    const { from, run, fresh, written } = streams, mask = ~written;
    let listed = false, was = 0;
    for (let k = 0; k < count; ) {
      const e = first + k, f = from[e]!;
      if (f === fresh) {
        listed = true;
        this.castComes(p, old, next, k++, streams, e);
        continue;
      }
      const i = f & mask;
      for (; was < i; was++) {
        listed = true;
        this.castGoes(p, old, was);
      }
      if ((f & written) !== 0) {
        this.castStays(p, old, i, next, k++, streams, e, true);
        was = i + 1;
        continue;
      }
      // a run of kept entries: their columns as they are
      const end = run[e]!, n = end - k;
      next.row.set(old.row.subarray(i, i + n), k);
      next.slot.set(old.slot.subarray(i, i + n), k);
      next.movedAt.set(old.movedAt.subarray(i, i + n), k);
      next.settle.set(old.settle.subarray(i, i + n), k);
      next.state.set(old.state.subarray(i, i + n), k);
      next.gpu.set(old.gpu.subarray(i, i + n), k);
      next.box.set(old.box.subarray(i * 6, (i + n) * 6), k * 6);
      next.stood.set(old.stood.subarray(i * 6, (i + n) * 6), k * 6);
      was = i + n;
      k = end;
    }
    for (; was < old.n; was++) {
      listed = true;
      this.castGoes(p, old, was);
    }
    return listed;
  }

  /** `castCore` in place, when every entry stands where it stood: the written entries alone are looked at. */
  private castWritten(p: ThinPass, c: CoreCasters, streams: CoreStreams, first: number, count: number): void {
    const { from, run, written } = streams;
    for (let k = 0; k < count; ) {
      const e = first + k;
      if ((from[e]! & written) === 0) {
        k = run[e]!;
        continue;
      }
      this.castStays(p, c, k, c, k, streams, e, false);
      k++;
    }
  }

  /**
   * Entry `i` of last frame's columns `old` is entry `j` of `next` (the core's entry `e`): it keeps its number among
   * the casters, its state and where it stood; when its matrix is not the one the buffers hold it moved, and its box
   * is worked out again. `copy` false: `next` is `old` and `j` is `i`, nothing to carry.
   */
  private castStays(p: ThinPass, old: CoreCasters, i: number, next: CoreCasters, j: number, streams: CoreStreams, e: number, copy: boolean): void {
    const world = streams.world;
    next.row[j] = streams.rows[e]!;
    if (copy) {
      next.slot[j] = old.slot[i]!;
      next.movedAt[j] = old.movedAt[i]!;
      next.settle[j] = old.settle[i]!;
      next.state[j] = old.state[i]!;
      next.gpu[j] = old.gpu[i]!;
      for (let a = 0; a < 6; a++) next.stood[j * 6 + a] = old.stood[i * 6 + a]!;
    }
    if (sameRun(world, e * 16, p.buffer, i * 16, 16)) {
      if (copy) for (let a = 0; a < 6; a++) next.box[j * 6 + a] = old.box[i * 6 + a]!;
      return;
    }
    next.movedAt[j] = this.frame;
    const box = this.coreBox;
    transformAabb(meshBounds(p.batch.draw.src), world, e * 16, box);
    for (let a = 0; a < 6; a++) next.box[j * 6 + a] = box[a]!;
    this.casters.setBox(next.slot[j]!, box);
  }

  /** The core's entry `e`, a caster last frame's range did not have, is entry `j` of `next`. */
  private castComes(p: ThinPass, old: CoreCasters, next: CoreCasters, j: number, streams: CoreStreams, e: number): void {
    const { world, previous } = streams, culling = this.gpu?.culling;
    next.row[j] = streams.rows[e]!;
    // One that comes moving (the row's matrix is not last frame's) settles as a mover does.
    next.movedAt[j] = sameRun(world, e * 16, previous, e * 16, 16) ? -1 : this.frame;
    next.settle[j] = CASCADE_SETTLE_FRAMES;
    next.state[j] = 0;
    next.gpu[j] = old.onGpu && culling ? culling.addInstance() : -1;
    const box = this.coreBox;
    transformAabb(meshBounds(p.batch.draw.src), world, e * 16, box);
    for (let a = 0; a < 6; a++) next.box[j * 6 + a] = box[a]!;
    next.slot[j] = this.casters.add(p.batch.owner, box);
  }

  /** Entry `i` of last frame's columns `old` is a caster that went. */
  private castGoes(p: ThinPass, old: CoreCasters, i: number): void {
    this.casters.remove(old.slot[i]!);
    if (old.gpu[i]! >= 0) this.gpu?.culling.removeInstance(old.gpu[i]!);
    const how = old.state[i]! & CAST_HOW;
    if (how === CAST_STILL) this.noteChange(old.stood, i * 6);
    else if (how === CAST_MOVING) p.batch.movers--;
  }

  /** The casters' pass lists none of the core's: they leave the casters as `ThinDrawable.cast` has one leave. */
  private dropCasters(p: ThinPass, c: CoreCasters): void {
    const b = p.batch;
    for (let j = 0; j < c.n; j++) {
      this.casters.remove(c.slot[j]!);
      if (c.gpu[j]! >= 0) this.gpu?.culling.removeInstance(c.gpu[j]!);
      if ((c.state[j]! & CAST_HOW) === CAST_STILL) this.noteChange(c.stood, j * 6);
    }
    b.movers -= c.movers;
    if (c.n > 0) {
      b.listed++;
      b.casters++;
    }
    c.n = c.movers = 0;
    c.onGpu = false;
    this.coreCasting.delete(p);
    this.coreStirred.delete(p);
    this.coreMovers.delete(p);
  }

  /** Has the core's casters of `p` among the GPU's instances: a cascade the GPU culls draws the batch (`expand`). */
  private castersToGpu(p: ThinPass, c: CoreCasters): void {
    if (c.onGpu) return;
    c.onGpu = true;
    const culling = this.gpu!.culling;
    for (let j = 0; j < c.n; j++) {
      c.gpu[j] = culling.addInstance();
      this.casterToGpu(p, c, j);
    }
  }

  /** Writes the core's caster `j` of `p` to the GPU's instances, from the pass's buffers. */
  private casterToGpu(p: ThinPass, c: CoreCasters, j: number): void {
    const w = this.coreWorld, before = this.corePrevious, so = this.coreSt, box = this.coreBox;
    const from = p.previous ?? p.buffer;
    for (let a = 0; a < 16; a++) {
      w[a] = p.buffer[j * 16 + a]!;
      before[a] = from[j * 16 + a]!;
    }
    if (p.sts) for (let a = 0; a < 4; a++) so[a] = p.sts[j * 4 + a]!;
    else so.set(NO_SCALE_OFFSET);
    for (let a = 0; a < 6; a++) box[a] = c.box[j * 6 + a]!;
    this.gpu!.culling.setInstance(c.gpu[j]!, w, before, so, p.fades ? p.fades[j]! : 0, box, false);
  }

  /**
   * A cascade's, or a face's, source `p` takes the core's casters of `from` (the batch's casters pass) that reach it
   * (`inside`, by a caster's number) and that it draws, at the front of its buffers; `upload` puts the feature's after.
   */
  private pick(p: ThinPass, from: ThinPass, c: CoreCasters, inside: ArrayLike<number>, clustered: boolean, which: Casters): void {
    const picks = this.picks;
    let k = 0;
    for (let j = 0; j < c.n; j++) if (inside[c.slot[j]!] && wantedState(c.state[j]!, clustered, which)) picks[k++] = j;
    this.makeRoom(p, k + p.list.length);
    if (k !== p.core) p.held.fill(0);
    p.core = k;
    const { buffer, previous, fades, sts } = p;
    const world = from.buffer, before = from.previous ?? from.buffer;
    for (let i = 0; i < k; i++) {
      const j = picks[i]!;
      for (let a = 0; a < 16; a++) buffer[i * 16 + a] = world[j * 16 + a]!;
      if (previous) for (let a = 0; a < 16; a++) previous[i * 16 + a] = before[j * 16 + a]!;
      if (fades) fades[i] = from.fades![j]!;
      if (sts) for (let a = 0; a < 4; a++) sts[i * 4 + a] = from.sts![j * 4 + a]!;
    }
  }

  /**
   * A pass the GPU culls draws the `count` entries from `first`: each has one record among the GPU's instances, which
   * it keeps while the core says it stays (`CoreCulled`). With `kept`, the entries are taken against last frame's
   * range by the core's `from` and `run`: an entry new to the range gets a record and an item, one whose values
   * changed has its record written again, a run of kept ones keeps its records and items (two block copies here, its
   * records not read), and one that left frees both. So a frame writes the records of what changed, and the GPU's
   * table uploads those. Without `kept` (the range is new to the source, or the source missed a frame) every entry is
   * written, into the records the source had.
   */
  private fillCulled(p: ThinPass, streams: CoreStreams, first: number, count: number, kept: boolean): void {
    const c = (p.culled ??= coreCulled());
    const culling = this.gpu!.culling, draw = p.draw!, had = p.core;
    if (c.nextSlots.length < count) {
      let size = c.nextSlots.length;
      while (size < count) size *= 2;
      c.nextSlots = new Int32Array(size);
      c.nextItems = new Int32Array(size);
    }
    const { slots, items, nextSlots, nextItems, holes } = c;
    if (!kept) {
      // Every entry written, into the records the source had (more made, or the rest freed); the items laid out anew.
      for (let k = 0; k < count; k++) {
        const slot = k < had ? slots[k]! : culling.addInstance();
        nextSlots[k] = slot;
        this.writeCulled(p, streams, first + k, slot);
      }
      for (let k = count; k < had; k++) culling.removeInstance(slots[k]!);
      this.swapCulled(c);
      p.core = count;
      this.setItems(p, p.list);
      this.showCulled(p);
      return;
    }
    const { from, run, fresh, written } = streams;
    const mask = ~written;
    let k = 0, was = 0, full = false;
    while (k < count) {
      const e = first + k, f = from[e]!;
      if (f === fresh) {
        const slot = culling.addInstance();
        this.writeCulled(p, streams, e, slot);
        nextSlots[k] = slot;
        const item = holes.length ? holes.pop()! : -1;
        if (item < 0) full = true;
        else culling.setItem(draw, item, slot);
        nextItems[k++] = item;
        continue;
      }
      const j = f & mask;
      if (j > was) this.leaveCulled(c, draw, was, j);
      if ((f & written) !== 0) {
        nextSlots[k] = slots[j]!;
        nextItems[k] = items[j]!;
        this.writeCulled(p, streams, e, slots[j]!);
        was = j + 1;
        k++;
        continue;
      }
      // a run of kept entries: their records and items as they are
      const end = run[e]!, n = end - k;
      nextSlots.set(slots.subarray(j, j + n), k);
      nextItems.set(items.subarray(j, j + n), k);
      was = j + n;
      k = end;
    }
    if (had > was) this.leaveCulled(c, draw, was, had);
    this.swapCulled(c);
    p.core = count;
    // An entry that found no free item: the core's items laid out anew, with room to spare.
    if (full) this.setItems(p, p.list);
    this.showCulled(p);
  }

  /** The core's entries `from..to` of last frame's range left a culled pass: their records and items are free. */
  private leaveCulled(c: CoreCulled, draw: CulledDraw, from: number, to: number): void {
    const culling = this.gpu!.culling;
    for (let j = from; j < to; j++) {
      culling.removeInstance(c.slots[j]!);
      const item = c.items[j]!;
      if (item < 0) continue;
      culling.setItem(draw, item, NO_INSTANCE);
      c.holes.push(item);
    }
  }

  /** Every core entry of a culled pass left it: its records are free (its items are laid out again by the caller). */
  private dropCulled(p: ThinPass): void {
    const c = p.culled;
    if (!c) return;
    const culling = this.gpu!.culling;
    for (let k = 0; k < p.core; k++) culling.removeInstance(c.slots[k]!);
  }

  /** The next slots and items become the pass's, the old ones the next fill's to write into. */
  private swapCulled(c: CoreCulled): void {
    const { slots, items } = c;
    c.slots = c.nextSlots;
    c.items = c.nextItems;
    c.nextSlots = slots;
    c.nextItems = items;
  }

  /** Entry `e` of the core's streams into the GPU's record `slot`: its matrices, scale-offset, fade, world box and occlusion. */
  private writeCulled(p: ThinPass, streams: CoreStreams, e: number, slot: number): void {
    const draw = p.batch.draw, { world, previous, fade, st, rows, flags, occludable } = streams;
    const w = this.coreWorld, before = this.corePrevious, so = this.coreSt, box = this.coreBox, at = e * 16;
    for (let c = 0; c < 16; c++) {
      w[c] = world[at + c]!;
      before[c] = previous[at + c]!;
    }
    if (draw.lightmap) for (let c = 0; c < 4; c++) so[c] = st[e * 4 + c]!;
    else so.set(NO_SCALE_OFFSET);
    // The arithmetic the feature's own drawables use (`ThinDrawable.setMatrix`), so the GPU culls by the same box.
    transformAabb(meshBounds(draw.src), w, 0, box);
    this.gpu!.culling.setInstance(slot, w, before, so, draw.fade ? fade[e]! : 0, box, (flags[rows[e]!]! & occludable) !== 0);
  }

  /**
   * Has a pass's buffers hold `total` instances: grown by doubling, never shrunk, what they held kept (the core's
   * entries stay where they are; the feature's are written again); and has it carry last frame's matrices, or not, as
   * the scene asks now. `upload` tells Babylon of the new arrays.
   */
  private makeRoom(p: ThinPass, total: number): void {
    if (total * 16 > p.buffer.length) {
      let size = p.buffer.length;
      while (size < total * 16) size *= 2;
      const kept = Math.min(p.core, p.buffer.length / 16);
      const buffer = new Float32Array(size);
      buffer.set(p.buffer.subarray(0, kept * 16));
      p.buffer = buffer;
      p.held = new Float64Array(size / 16);
      if (p.fades) {
        const fades = new Float32Array(size / 16);
        fades.set(p.fades.subarray(0, kept));
        p.fades = fades;
      }
      if (p.sts) {
        const sts = new Float32Array(size / 4);
        sts.set(p.sts.subarray(0, kept * 4));
        p.sts = sts;
      }
      if (p.previous) {
        const previous = new Float32Array(size);
        previous.set(p.previous.subarray(0, kept * 16));
        p.previous = previous;
        p.rebound = true;
      }
      p.regrown = true;
    }
    const velocity = this.scene.needsPreviousWorldMatrices;
    if (velocity === !!p.previous) return;
    p.previous = velocity ? new Float32Array(p.buffer.length) : null;
    // The core's entries stand where they are until their range is given again (`beginCore` asks for it).
    p.previous?.set(p.buffer.subarray(0, p.core * 16));
    p.held.fill(0);
    p.rebound = true;
  }

  /**
   * Have a pass's buffers hold `list`, after the core's entries: what they hold already stays, so nothing is uploaded
   * for a pass that draws the same. The core's entries `lo..hi` were written again (`fillPlain`, `pick`): Babylon is
   * told of them whatever `list` holds. Babylon uploads the span of the entries written (the core's and `list`'s),
   * not the buffers whole. Returns whether something in `list` moved this frame.
   */
  private upload(p: ThinPass, list: readonly ThinDrawable[], lo = 0, hi = 0): boolean {
    if (p.draw) {
      this.setItems(p, list);
      this.showCulled(p);
      return false;
    }
    const core = p.core, n = list.length, total = core + n;
    if (total === 0) {
      if (p.count !== 0) {
        p.count = 0;
        p.source.thinInstanceCount = 0;
        p.source.setEnabled(false);
        p.bounds?.clear();
      }
      return false;
    }
    this.makeRoom(p, total);
    const regrown = p.regrown, newPrevious = p.rebound;
    p.regrown = p.rebound = false;
    const { buffer, previous, held, fades, sts } = p;
    let listed = false, moved = false;
    // The span of the feature's entries written (for the casters' box).
    let first = total, last = 0;
    for (let i = 0; i < n; i++) {
      const d = list[i]!, at = core + i;
      const moving = previous !== null && d.movedAt === this.frame;
      if (moving) moved = true;
      // The frame after a move writes it again: last frame's matrix is this one's then.
      const contents = moving ? -d.contents : d.contents;
      if (held[i] === contents) continue;
      held[i] = contents;
      listed = true;
      if (at < first) first = at;
      last = at + 1;
      buffer.set(d.matrix, at * 16);
      previous?.set(moving ? d.before : d.matrix, at * 16);
      if (fades) fades[at] = d.fade;
      sts?.set(d.st, at * 4);
    }
    if (!listed && !this.coreWrote(lo, hi) && !regrown && !newPrevious && p.count === total) return moved;
    if (regrown) {
      setThinInstanceMatrices(p.source, buffer);
      if (fades) p.source.thinInstanceSetBuffer(LOD_FADE_ATTRIBUTE, fades, 1, false);
      if (sts) p.source.thinInstanceSetBuffer(LIGHTMAP_ST_ATTRIBUTE, sts, 4, false);
    }
    // Given the previous matrices, Babylon doesn't copy this frame's over them before the GPU has drawn with them.
    if (newPrevious || regrown) p.source.thinInstanceSetBuffer("previousMatrix", previous, 16, false);
    p.source.thinInstanceCount = total;
    if (p.bounds) this.bound(p, p.bounds, total, lo, hi, first, last);
    markThinInstancesChanged(p.source); // ADR 0702
    // What the feature lists is uploaded whole when an entry of it was written (as with the switch off); the core's
    // entries alone, as the span of them written. (Entries past the span are on the GPU as the buffers hold them:
    // every entry written since the buffers were given to Babylon was uploaded, by a span or whole.)
    if (!regrown && (listed || newPrevious || !this.uploadSpan(p, lo, hi))) {
      p.source.thinInstanceBufferUpdated("matrix");
      if (previous && !newPrevious) p.source.thinInstanceBufferUpdated("previousMatrix");
      if (fades) p.source.thinInstanceBufferUpdated(LOD_FADE_ATTRIBUTE);
      if (sts) p.source.thinInstanceBufferUpdated(LIGHTMAP_ST_ATTRIBUTE);
    }
    if (p.count === 0) p.source.setEnabled(true);
    p.count = total;
    return moved;
  }

  /**
   * Has Babylon upload entries `lo..hi` of `p`'s buffers, each stream's span on its own (nothing for an empty span).
   * False, with nothing uploaded, when a buffer cannot be written in part (the caller uploads them whole).
   */
  private uploadSpan(p: ThinPass, lo: number, hi: number): boolean {
    if (!this.coreWrote(lo, hi)) return true;
    const source = p.source, { buffer, previous, fades, sts } = p;
    const matrices = source.getVertexBuffer("world0")?.getWrapperBuffer(), before = previous ? source.getVertexBuffer("previousWorld0")?.getWrapperBuffer() : null;
    const fade = fades ? source.getVertexBuffer(LOD_FADE_ATTRIBUTE)?.getWrapperBuffer() : null, st = sts ? source.getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE)?.getWrapperBuffer() : null;
    if (!matrices?.isUpdatable() || (previous && !before?.isUpdatable()) || (fades && !fade?.isUpdatable()) || (sts && !st?.isUpdatable())) return false;
    const s = this.coreSpans;
    if (s !== null) {
      // task B7: each stream's span of the core's entries written, on its own (`lo..hi` is the matrices')
      if (hi > lo) {
        matrices.updateDirectly(buffer.subarray(lo * 16, hi * 16), lo * 16, hi - lo);
        if (previous) before!.updateDirectly(previous.subarray(lo * 16, hi * 16), lo * 16, hi - lo);
      }
      if (fades && s[3]! > s[2]!) fade!.updateDirectly(fades.subarray(s[2]!, s[3]!), s[2]!, s[3]! - s[2]!);
      if (sts && s[5]! > s[4]!) st!.updateDirectly(sts.subarray(s[4]! * 4, s[5]! * 4), s[4]! * 4, s[5]! - s[4]!);
      return true;
    }
    const n = hi - lo;
    matrices.updateDirectly(buffer.subarray(lo * 16, hi * 16), lo * 16, n);
    if (previous) before!.updateDirectly(previous.subarray(lo * 16, hi * 16), lo * 16, n);
    if (fades) fade!.updateDirectly(fades.subarray(lo, hi), lo, n);
    if (sts) st!.updateDirectly(sts.subarray(lo * 4, hi * 4), lo * 4, n);
    return true;
  }

  /** Whether the core's entries `lo..hi` were written, or, while `fillPlain` writes by stream, any stream's span. */
  private coreWrote(lo: number, hi: number): boolean {
    const s = this.coreSpans;
    return hi > lo || (s !== null && (s[3]! > s[2]! || s[5]! > s[4]!));
  }

  /**
   * The casters' box after `upload` wrote the core's entries `lo..hi` and the feature's `first..last` of `total`
   * (render core proof ticket 1): built again whole when instances went or every one was written; else it takes in
   * the entries written and those new since, each once, and is noted loose when one was written over another (its
   * old place may lie at the box's edge), to be built again whole `BOUNDS_TIGHTEN_FRAMES` later (`tighten`). Babylon's
   * shadow fit reads it from the source's bounding info, written when it changed.
   */
  private bound(p: ThinPass, bounds: InstanceBounds, total: number, lo: number, hi: number, first: number, last: number): void {
    const { buffer, core } = p, was = bounds.count;
    const whole = (core === 0 || (lo === 0 && hi >= core)) && (total === core || (first <= core && last >= total));
    if (total < was || whole) {
      bounds.rebuild(buffer, total);
      bounds.applyTo(p.source);
      return;
    }
    if (bounds.looseSince < 0 && ((lo < hi && lo < was) || (first < last && first < was))) {
      bounds.looseSince = this.frame;
      // (it may still be listed, if built again whole since it was last loose)
      if (!this.loose.includes(p)) this.loose.push(p);
    }
    let grew = false;
    if (lo < Math.min(hi, was)) grew = bounds.take(buffer, lo, Math.min(hi, was));
    if (first < Math.min(last, was)) grew = bounds.take(buffer, first, Math.min(last, was)) || grew;
    if (was < total) grew = bounds.take(buffer, was, total) || grew;
    bounds.count = total;
    if (grew) bounds.applyTo(p.source);
  }

  /** The casters' boxes loose for `BOUNDS_TIGHTEN_FRAMES`: built again whole over what their sources draw. */
  private tighten(): void {
    const { loose } = this;
    for (let i = loose.length - 1; i >= 0; i--) {
      const p = loose[i]!, bounds = p.bounds!;
      if (!p.gone && bounds.looseSince >= 0) {
        if (this.frame - bounds.looseSince < BOUNDS_TIGHTEN_FRAMES) continue;
        bounds.rebuild(p.buffer, bounds.count);
        bounds.applyTo(p.source);
      }
      loose[i] = loose[loose.length - 1]!;
      loose.pop();
    }
  }

  /** Has `d` among the GPU's instances. */
  private onGpu(d: ThinDrawable): void {
    if (d.instance >= 0) return;
    d.instance = this.gpu!.culling.addInstance();
    this.rewritten.add(d);
  }

  /** Write the instances that changed to the GPU, and those that moved last frame, which stand still if they didn't again. */
  private writeInstances(): void {
    const { rewritten, settling } = this;
    if (!rewritten.size && !settling.length) return;
    for (const d of settling) if (d.movedAt !== this.frame && d.instance >= 0) rewritten.add(d);
    if (settling.length) this.settling = [];
    for (const d of rewritten) {
      const moving = d.movedAt === this.frame;
      if (moving) this.settling.push(d);
      this.gpu!.culling.setInstance(d.instance, d.matrix, moving ? d.before : d.matrix, d.st, d.fade, d.box, d.occludable);
    }
    rewritten.clear();
  }

  private setItems(p: ThinPass, list: readonly ThinDrawable[]): void {
    const { items } = this;
    items.length = 0;
    // The core's entries first, as in a pass's buffers, laid out anew with room to come and go (`CoreCulled`).
    const c = p.culled;
    if (c) {
      const core = p.core, room = roomFor(core);
      c.room = room;
      c.holes.length = 0;
      for (let k = room - 1; k >= core; k--) c.holes.push(k);
      for (let k = 0; k < core; k++) {
        items.push(c.slots[k]!);
        c.items[k] = k;
      }
      for (let k = core; k < room; k++) items.push(NO_INSTANCE);
    }
    for (const d of list) items.push(d.instance);
    if (this.gpu!.culling.setItems(p.draw!, items)) this.gpu!.bind(p.source, p.draw!);
  }

  private disposePass(p: ThinPass): void {
    const casters = this.casterOwner.has(p.source);
    // Whoever fills it from the core's lists sees it gone, and asks for another.
    p.gone = true;
    // The range's mirrored entries go with it: whoever fills it gives the range again, to its next source.
    if (p.twin && !p.twin.gone) this.emptyOwn(p.twin);
    p.twin = null;
    if (p.cast) this.dropCasters(p, p.cast);
    if (p.draw && this.gpu) this.dropCulled(p);
    p.core = 0;
    if (p.fed) {
      p.fed = false;
      const b = p.batch;
      if (--b.reserved === 0 && b.members === 0) b.emptySince = this.now;
    }
    if (!p.deferred) {
      for (const d of p.list) {
        const i = d.passes.indexOf(p);
        d.passes.splice(i, 1);
        d.seen.splice(i, 1);
        if (casters) d.cast(false);
      }
    }
    this.touched.delete(p);
    this.moving.delete(p);
    this.drawing = null;
    if (p.draw) this.gpu?.release(p.source);
    p.source.dispose();
  }

  private disposePasses(b: ThinBatch): void {
    for (const p of b.passes.values()) this.disposePass(p);
    b.passes.clear();
  }

  private disposeBatch(b: InstanceBatch | ThinBatch): void {
    if (b.kind === "thin") {
      this.disposePasses(b);
      if (b.owner >= 0) this.casters.removeOwner(b.owner);
    }
    b.source.dispose();
    this.batches.delete(b.key);
  }

  private makeSource(k: DrawKey, name: string, mirrored = false): Mesh {
    const mesh = meshOf(this.scene, name, k.src);
    if (mirrored) drawMirrored(mesh); // a mirrored batch's: Babylon draws it with the other front face
    // The first fade batch drawing a material gives it the crossfade plugin (ADR 0542 §4).
    if (k.fade) addLodFade(k.material);
    mesh.material = k.material;
    if (k.material instanceof MultiMaterial) modelSubMeshes(k.src, mesh);
    mesh.receiveShadows = k.receiveShadows;
    mesh.applyFog = k.applyFog;
    setMeshLayer(mesh, k.layer ?? 0); // ADR 0696: the batch's layer
    setSortingOffset(mesh, k.sortingOffset ?? 0); // ADR 0779 §5: the batch's sorting offset
    if (k.receiveDecals === false) setMeshGeometryFlag(mesh, GEOMETRY_FLAG_RECEIVES_DECALS, false); // ADR 0785 §6.3: its instances draw with it
    this.made.add(mesh);
    return mesh;
  }
}
