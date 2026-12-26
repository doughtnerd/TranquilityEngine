/**
 * MeshRenderer drawing for the Babylon backend (ADR 0108, 0130; the Meshes plugin registers it, ADR 0140): one `BabylonFeature` that mirrors the
 * World's MeshRenderers into Babylon meshes, batched for GPU instancing. It takes what it shares with
 * the renderer (the material library, the probe lookup, the reflection counter) as `BabylonMeshHost`.
 *
 * **Levels per view (ADR 0542 §3).** While the World runs the visibility stage (it has an `LODGroup`), the renderer
 * calls `prepareViews` each frame with every view's visibility result, and each view draws exactly the drawables
 * chosen for it: per renderer mesh, the drawable of the level its result gives (none when hidden or LOD-culled),
 * acquired on first use. A level's derived `ModelMesh` is its batch key, so batches split per level; thin batches
 * draw through per-pass sources (`meshBatches.ts`), and so do auto batches outside the editor's picking (ADR 0544:
 * no Babylon object per renderer). The pooling of per-renderer instances below serves the editor. Shadow casters follow the main view's `casterLevels`. A drawable
 * is kept while a view drew it (or, off-screen, would draw it) in the last `POOL_FRAMES` frames, and batches left
 * empty a few seconds more, so a moving camera doesn't make and dispose Babylon meshes on every switch. Without the visibility stage (or before
 * its first frame, or in a thumbnail, which only syncs) every renderer draws LOD0 as it always did.
 *
 * **Crossfades (ADR 0542 §4).** While a view's result fades a renderer (its `fade` value isn't 0), the view draws both
 * levels in fade batches (`DrawKey.fade`): the incoming level with the result's value, the outgoing one with its
 * complement. Fade drawables are kept per view, as each instance carries that view's value, and pooled like levels.
 * A renderer whose material can't fade (or that draws `off`) shows whichever level shows more instead. Renderers in a
 * crossfading group reserve their fade batches ahead of the first fade, so it doesn't make Babylon meshes. The casters
 * pass draws the main view's two fade drawables too, and shadow maps dither them as the view does (`lodFadeShadows.ts`).
 *
 * **Only what changed (ADR 0738).** Each renderer keeps what it was last synced from (`Synced`): the same components,
 * node version, model, materials and probes mean the same drawables, so a sync compares those and goes on. Each view's
 * lists stay in the batches from frame to frame, and `prepareViews` lists a renderer again only when one of its views
 * chose differently for it (`Chosen`). Renderers with a Babylon mesh of their own, fading or tinted are listed every frame.
 *
 * **The scene view's debug tints (ADR 0542 §7, 0543 §6).** In a view of kind `"sceneView"`, the render policy's
 * `sceneVisibility` can draw each renderer in a flat tint batch instead of its own: by its LOD level ("LOD levels"), or,
 * with the validator, what occlusion hid, depth-tested in the validator's colour, so a false occlusion shows. Tint
 * drawables are kept per colour and level and pooled like levels. Game views never see them.
 *
 * **Lightmaps (ADR 0690 §7).** A renderer with `contributeGI` whose scene has a bake for it (`worldLightmaps`) draws
 * each mesh in a lightmapped batch of its atlas (`DrawKey.lightmap`), its drawables carrying their scale-offset; one
 * that moves falls back (the World's lightmaps warn once), which changes its key back.
 *
 * **The lightmap debug views (ADR 0690 §8).** While the host's `lightmapDebug` names one (the scene view's draw mode),
 * each renderer mesh's key takes the material `render/lightmaps/debugView.ts` says it draws as (texel density, its
 * chart, or the baked light alone), so turning a view on or off moves every renderer to other batches once; off, it
 * costs one call per sync. It applies to every view of the editor World (the camera preview inset too).
 */
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import { Graphics } from "../Graphics";
import type { MaterialInstancing } from "../../scene/material";
import { beginMeshLookups, drawnVariant, endMeshLookups, materialSlots, meshesIfLoaded, MODEL_SPACE_SUFFIX, type MaterialSlot, type ModelMesh, type NodePose } from "../../scene/models";
import { CLUSTER_STREAM, type ClusterMesh } from "../../models/clusters/types";
import { MeshRenderer } from "../components";
import type { DrawnMaterial } from "../RenderSurface";
import type { SceneVisibilityTools } from "../renderPolicy";
import { requireVisibilityService, type VisibilityService, visibilityService } from "../visibility/service";
import { outgoingOf } from "../visibility/select";
import { LOD_CULLED, type OcclusionRole, type ViewKey, type VisibilityResult } from "../visibility/types";
import { canFade } from "./lodFade";
import type { CoreBatchFeed } from "./coreBatchFeed";
import { offerBatchFeed, offerListlessFeed, offerMeshFeed } from "./coreFeeds";
import type { CoreMeshRows, EntryRows, RowSource } from "./coreMeshRows";
import type { CoreViewRows, ViewSource } from "./coreViewRows";
import { impostorMaterial } from "./impostorMaterial";
import type { DrawableId } from "../feature/ids";
import type { FeatureView, ViewDrawing } from "../feature/view";
import { drawableOf, DrawableSink, idCascadesOf } from "./drawableIds";
import { PICK_ORDER, type BabylonFeature, type CameraFeatureView, type DrawnDescription, type DrawnNode, type FeatureSyncContext } from "./feature";
import { cameraOfView } from "./featureViews";
import type { BabylonMaterialLibrary, MeshMaterials } from "./materialLibrary";
import { matrixChanged } from "../changeDetection";
import { CASTERS_PASS, MeshBatches, sameDraw, type DrawKey, type Drawable } from "./meshBatches";
import type { ProbeHit } from "./probes";
import { worldLightmaps, type LightmapSlot, type WorldLightmaps } from "../lightmaps/worldLightmaps";
import { canLightmap, releaseLightmapTextures } from "./lightmapPlugin";
import { lightmapDebugLook, worldSurfaceArea, type LightmapDebugSettings } from "../lightmaps/debugView";
import { uvChartStats } from "../lightmaps/packing";
import { LightmapDebugMaterials } from "./lightmapDebug";
import { glassTransmission } from "./glass";
import { ClusterDraws, type ClusterDrawn } from "./clusterDraws";
import { ViewChoices } from "./viewChoices";
import { Refill, type Sink } from "./refill";
import type { ChangeLog } from "../../core/changeLog";
import { clusterDebugCamera } from "./clusterDebugView";
import { queueOfMaterial } from "./queues";
import { giLightsAnyCamera } from "./giMaterial";
import { isBlendedQueue } from "../renderQueue";
import { renderSpace } from "../renderOrigin";
import type { DecalHost } from "../decals";
import { staticBlockRoute } from "../staticBlocks";
import { BabylonStaticBlocks, STATIC_ROW_CAPACITY } from "./staticBlocks";
import { CrowdDraws } from "./crowdDraws";
import { BabylonHlodProxies } from "./hlodProxies";

/** @internal What the mesh feature takes from the renderer. */
export interface BabylonMeshHost {
  /** Babylon scene (right-handed, +Y up). */
  readonly scene: Scene;
  /**
   * Materials and textures (ADR 0127), shared with the renderer; its `editorPicking` option decides
   * whether thin batches draw as instances (ADR 0108, 0129 `drawPolicy`).
   */
  readonly materials: Pick<BabylonMaterialLibrary, "beginSync" | "endSync" | "release" | "meshMaterials" | "probeCopy" | "isGraph" | "fogless" | "instancing" | "slotMaterials" | "material">;
  /** Decal volumes (ADR 0395): streamed cells' static decal projectors draw through it (ADR 0786 T14). Absent: none. */
  readonly decals?: DecalHost;
  /** Reflection probes (ADR 0054): whether any exist, and the one a world position lies in. */
  readonly probes: { readonly any: boolean; /** Grows when `lookup` may answer differently. */ readonly version: number; lookup(x: number, y: number, z: number): ProbeHit | null };
  /** `count` meshes drew with a probe's reflection this frame (the renderer counts them for diagnostics). Optional. */
  reflected?(count: number): void;
  /** The scene view's visibility tools from the render policy (ADR 0543 §6); absent: none. */
  sceneVisibility?(): SceneVisibilityTools;
  /** The scene view's lightmap debug view from the render policy (ADR 0690 §8); absent or null: none. */
  lightmapDebug?(): LightmapDebugSettings | null;
}

/** The diagnostics' occlusion part (ADR 0543 §6): views it ran for this frame, and their totals. */
interface OcclusionTotals {
  views: number;
  occluders: number;
  triangles: number;
  tested: number;
  culled: number;
  ms: number;
}

/** Seconds a level's drawable is kept after the last view drew it (ADR 0542 §3). */
/**
 * Frames a drawable no view drew is kept before it's given back (to its batch, which hands the instance to the next
 * renderer switching into it, `FREE_FRAMES`). Counted in frames, not seconds: a disabled Babylon instance still costs
 * every frame (the scene walks all its meshes), and a fast camera leaves many behind each frame.
 */
export const POOL_FRAMES = 4;
/** Frames between sweeps for pooled drawables to give back. */
const EXPIRE_EVERY = 5;

/** One drawable of a renderer mesh at one level. */
interface LevelDrawable {
  readonly d: Drawable;
  /** When a view (or the casters) last drew it, in the feature's seconds. */
  used: number;
  /** The `prepareViews` frame it was last drawn in. */
  frame: number;
}

/** What renderers of one model and material, with nothing of their own, draw: worked out once a sync. */
interface Look {
  /** The sync it was last worked out in. */
  sync: number;
  /** Grows when something in it changed. */
  version: number;
  sources: readonly ModelMesh[] | null;
  slots: MaterialSlot[];
  material: BabylonMaterial | null;
  /** The library's answer it was worked out from: the same answer again draws the same (CPU pass 3). */
  drawnBy: MeshMaterials | null;
  drawn: BabylonMaterial[];
  fogless: boolean[];
  mode: MaterialInstancing;
  /** A steady renderer drawing it (`BabylonMeshes.steadyLooks`), whose renderer it's worked out again from. */
  rep: MeshEntry | null;
  /** The listing (`BabylonMeshes.listing`) it was put in `steadyLooks` in, and its version then. */
  listed: number;
  steadyVersion: number;
}

/** What a renderer was last synced from: while it holds, its drawables do. */
interface Synced {
  look: Look;
  version: number;
  /** `BabylonMeshes.epoch` then. */
  epoch: number;
  mesh: string;
  material: string;
  entity: number;
  /** The node's `tVersion`. */
  moved: number;
  /** The render space's rebases then (ADR 0786 §3.2): a rebase moves every drawable, as a move does. */
  origin: number;
  layer: number;
  active: boolean;
  castShadows: boolean;
  receiveShadows: boolean;
  /** ADR 0785 §6.3. */
  receiveDecals: boolean;
  contributeGI: boolean;
  sortingOffset: number;
  lightmapped: boolean;
  /** Whether a source's material reflects a probe where it stands (it then looks its probe up again when it moves). */
  probed: boolean;
  /** Whether it had no property overrides then (`look` is shared), or only renderer-wide ones (`look` is its own). */
  plain: boolean;
}

/** What its views chose for a renderer when it was last listed. */
interface Chosen {
  slot: number;
  /** The service's `membership` the slot is from. */
  membership: number;
  occlusion: OcclusionRole;
}

interface MeshEntry {
  /** The renderer it mirrors (the map's key, here so a frame walks the entries without Map entry arrays). */
  readonly renderer: MeshRenderer;
  synced: Synced | null;
  /** Null: to be listed again. */
  chosen: Chosen | null;
  /** The record `chosen` points at once listed, kept so listing a renderer allocates nothing. */
  readonly choice: Chosen;
  /** Its place in `BabylonMeshes.entries`. */
  index: number;
  /** The sync it was last checked in. */
  checked: number;
  /** The `prepareViews` frame (or, without levels per view, the sync) its drawables were last gone through: those drawn then still are. */
  at: number;
  /** Whether what's in front of it may hide it, when last listed. */
  occludable: boolean;
  /** Its `occlusion` when last listed: the render core's rows are written again when it changes (layout revision 7's role). */
  occlusion: OcclusionRole;
  /** Whether it was drawn, and cast shadows, when last synced. */
  active: boolean;
  casts: boolean;
  /** The probe copies it draws, with what each is a copy of. */
  reflecting: { copy: PBRMaterial; base: PBRMaterial; hit: ProbeHit }[];
  /**
   * The renderer's own Babylon meshes drawn now (instances, or whole meshes with instancing off; none in a thin
   * batch): LOD0's, or with levels per view those the first view draws.
   */
  readonly meshes: AbstractMesh[];
  /** The drawables `meshes` and the materials report come from, refilled in place. */
  readonly shown: Refill<Drawable>;
  /** Per model mesh, its drawables by level (ADR 0108, 0542). */
  levels: (LevelDrawable | undefined)[][];
  /** Per view key, per model mesh, its fade drawables by level (ADR 0542 §4). */
  fades: Map<string, (LevelDrawable | undefined)[][]>;
  /** Its scene-view tint drawables (`"i:level:colour"` → drawable), for the debug tints. */
  tints: Map<string, LevelDrawable>;
  /** The fade batches it reserved (every level of every model mesh), while its group crossfades. */
  reserved: DrawKey[];
  /** Per model mesh, the batch it wants at LOD0 (a copy; a level's swaps in the level's mesh). */
  keys: DrawKey[];
  sources: readonly ModelMesh[] | null;
  material: BabylonMaterial | null;
  /** Its meshes' material slots (ADR 0089). */
  slotList: MaterialSlot[];
  /** The world matrix its meshes were last frozen with (null: freeze next sync). */
  matrix: Float32Array | null;
  /** Per model mesh, the lightmap it samples (ADR 0690 §7), or null. */
  lightmaps: (LightmapSlot | null)[];
  /** Per model mesh, its world-space area for the texel density view (ADR 0690 §8), dropped when it moves; null: none yet. */
  areas: number[] | null;
  /** Its own look while it has renderer-wide property overrides only (its own copy draws), made on first need. */
  ownLook: Look | null;
  /** Per model mesh, its cluster instance (ADR 0781 §5): what game camera views draw instead of its levels; null: classic. */
  clusters: (ClusterDrawn | null)[];
  /** Its rows in the render core (ADR 0827), which `CoreMeshRows` keeps here; null with no core. */
  core: EntryRows | null;
}

/** A look not worked out yet. */
function newLook(): Look {
  return { sync: -1, version: 0, sources: null, slots: [], material: null, drawnBy: null, drawn: [], fogless: [], mode: "auto", rep: null, listed: -1, steadyVersion: -1 };
}

/** Each model mesh's UV2-space area (the texel density view's), worked out once. */
const uvAreas = new WeakMap<ModelMesh, number>();
function uvAreaOf(src: ModelMesh): number {
  let a = uvAreas.get(src);
  if (a === undefined) uvAreas.set(src, (a = src.data.uvs2 ? uvChartStats(src.data.uvs2, src.data.indices).uvArea : 0));
  return a;
}

const tmpMatrix = new Matrix();
/** No lightmap: a cluster instance's scale-offset. */
const NO_LIGHTMAP_ST: readonly number[] = [1, 1, 0, 0];
/** The materials of a cluster mesh's surfaces, and what else picks its bins, refilled per renderer mesh (ADR 0781). */
const clusterMaterials: BabylonMaterial[] = [];
const clusterLook = { receiveShadows: true, applyFog: true, layer: 0, lightmap: null as LightmapSlot["atlas"] | null };
/** A node-space part's model-space path, by the part's (ADR 0118): looked up, not concatenated, at each renderer sync. */
const modelSpacePaths = new Map<string, string>();
function modelSpacePath(part: string): string {
  let path = modelSpacePaths.get(part);
  if (path === undefined) modelSpacePaths.set(part, (path = part + MODEL_SPACE_SUFFIX));
  return path;
}

/**
 * Whether a surface's material can draw from a cluster bin (ADR 0781 §1, "What qualifies"; §5): the cluster variant is
 * PBR's, and only the opaque and cutout queues draw from bins (blended surfaces sort per mesh).
 */
function clusterMaterial(m: BabylonMaterial | null | undefined): m is BabylonMaterial {
  if (!(m instanceof PBRBaseMaterial)) return false;
  const queue = queueOfMaterial(m);
  return queue === "opaque" || queue === "cutout";
}
/** A renderer mesh's fade and tint drawables when it has none (most, always). */
const NO_FADES: LevelDrawable[] = [];
/** The batch a renderer mesh wants this frame, refilled per mesh (ADR 0108). */
const wantedKey: DrawKey = { src: null as unknown as ModelMesh, material: null as unknown as BabylonMaterial, receiveShadows: true, castShadows: true, mode: "auto", applyFog: true, lightmap: null, layer: 0, sortingOffset: 0, receiveDecals: true };

/** A Babylon material in the engine's material terms (diagnostics, ADR 0128). */
function drawnMaterial(m: BabylonMaterial): DrawnMaterial {
  if (m instanceof PBRMaterial) return { unlit: m.unlit, clearcoat: m.clearCoat.isEnabled ? m.clearCoat.intensity : 0, transmission: glassTransmission(m) };
  const lit = m as { unlit?: boolean; disableLighting?: boolean };
  return { unlit: !!(lit.unlit ?? lit.disableLighting), clearcoat: 0, transmission: 0 };
}

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Puts `v` at `list[i]`; whether it differed (lists of values compared in place, frame to frame, without a new list). */
function keepAt(list: unknown[], i: number, v: unknown): boolean {
  if (list.length > i && list[i] === v) return false;
  list[i] = v;
  return true;
}

/** `Chosen.slot` of a renderer that draws in no view, whatever they choose. */
const NOWHERE = -2;
/**
 * `Chosen.slot` of a renderer the render core lists (ADR 0827, task P5): all its meshes thin, none with a cluster
 * instance. While its record stands, a frame the core lists has nothing to do for it.
 */
const IN_CORE = -3;

/** Whether some view has a visibility result. */
function anyResult(views: readonly FeatureView[]): boolean {
  for (let k = 0; k < views.length; k++) if (views[k]!.result) return true;
  return false;
}

/** Whether every batch a renderer's meshes want is thin (its drawables have no Babylon mesh of their own). */
function allThin(keys: readonly DrawKey[]): boolean {
  for (let i = 0; i < keys.length; i++) if (keys[i]!.mode !== "thin") return false;
  return true;
}

/**
 * The level a renderer's model mesh draws for a group level: min(level, its last), 0 without levels (ADR 0542 §2). From
 * its model's impostor level on (ADR 0770 §4), the impostor (its index: one past the mesh's levels) for the first mesh
 * that carries it, nothing (-1) for the others: one card draws the whole model. `shaded` false (shadow casters, debug
 * tints) keeps the last mesh level instead.
 */
function meshLevel(sources: readonly ModelMesh[], i: number, level: number, shaded = true): number {
  const lods = sources[i].lods;
  const n = lods?.levels.length ?? 1;
  const impostor = shaded ? lods?.impostor : undefined;
  if (impostor && level >= impostor.level) return sources.findIndex((s) => s.lods?.impostor === impostor) === i ? n : -1;
  return level < n ? level : n - 1;
}

/** Whether a renderer mesh's batch can crossfade: an instanced batch (auto or thin) of a material the fade plugin takes (ADR 0542 §4). */
function fadeable(key: DrawKey | undefined): boolean {
  return !!key && key.mode !== "off" && canFade(key.material);
}

/** Every drawable a renderer entry holds: its levels' and its fade drawables in every view (`describe`'s search). */
function* allDrawables(e: MeshEntry): Iterable<LevelDrawable> {
  for (const part of e.levels) for (const ld of part) if (ld) yield ld;
  for (const perView of e.fades.values()) for (const part of perView) for (const ld of part ?? []) if (ld) yield ld;
  yield* e.tints.values();
}

/**
 * Calls `each(ld, arg)` for every drawable a renderer entry holds, as `allDrawables` lists them, without a generator,
 * iterator or closure: per-frame paths (`prepareViews`, a moved renderer) run it for many renderers (CPU pass 3 W2-A).
 */
function eachDrawable<A>(e: MeshEntry, each: (ld: LevelDrawable, arg: A) => void, arg: A): void {
  const levels = e.levels;
  for (let i = 0; i < levels.length; i++) {
    const part = levels[i]!;
    for (let l = 0; l < part.length; l++) {
      const ld = part[l];
      if (ld) each(ld, arg);
    }
  }
  if (e.fades.size) {
    walk.each = each as (ld: LevelDrawable, arg: unknown) => void;
    walk.arg = arg;
    e.fades.forEach(eachFade);
  }
  if (e.tints.size) {
    walk.each = each as (ld: LevelDrawable, arg: unknown) => void;
    walk.arg = arg;
    e.tints.forEach(eachTint);
  }
}

/** What `eachDrawable`'s Map callbacks (made once) call. */
const walk = { each: null as unknown as (ld: LevelDrawable, arg: unknown) => void, arg: null as unknown };
function eachFade(perView: (LevelDrawable | undefined)[][]): void {
  for (let i = 0; i < perView.length; i++) {
    const part = perView[i];
    if (part) for (let l = 0; l < part.length; l++) {
      const ld = part[l];
      if (ld) walk.each(ld, walk.arg);
    }
  }
}
function eachTint(ld: LevelDrawable): void {
  walk.each(ld, walk.arg);
}
/** Out of every pass, occludable as its renderer now is (`prepareViews`). */
function leaveAll(ld: LevelDrawable, to: { batches: MeshBatches; occludable: boolean }): void {
  to.batches.leave(ld.d);
  ld.d.setOccludable(to.occludable);
}
/** Enabled while its renderer is and a pass drew it this frame (`sweep`). */
function enableIfDrawn(ld: LevelDrawable, now: { on: boolean; frame: number }): void {
  ld.d.setEnabled(now.on && ld.frame === now.frame);
}
/** Whether view `v` draws clusters (ADR 0781 §7, wave 5): a camera's or render texture's, a probe capture's, a debug view's. */
function drawsClusters(v: FeatureView, debugCamera: Camera | null): boolean {
  const kind = v.visibility.kind;
  const camera = cameraOfView(v.view);
  if (camera) return kind === "camera" || kind === "texture" || camera === debugCamera;
  return kind === "probe";
}

/** `e.meshes` refilled in place from `e.shown` (no new storage while the count holds). */
function showMeshes(e: MeshEntry): void {
  const shown = e.shown.end(), meshes = e.meshes;
  let n = 0;
  for (let i = 0; i < shown.length; i++) {
    const m = shown[i]!.mesh;
    if (m) meshes[n++] = m;
  }
  if (meshes.length !== n) meshes.length = n;
}
/** `e.chosen` now: its kept record, filled. */
function choose(e: MeshEntry, slot: number, membership: number, occlusion: OcclusionRole): Chosen {
  const c = e.choice;
  c.slot = slot;
  c.membership = membership;
  c.occlusion = occlusion;
  return c;
}
/** At a renderer's new matrix (one that moved). */
function placeAt(ld: LevelDrawable, m: Matrix): void {
  ld.d.setMatrix(m);
}

/** The tint for a group level: its colour, the last one past the list (ADR 0542 §7). */
function levelTint(colors: readonly number[], level: number): number {
  return colors.length ? colors[Math.min(level, colors.length - 1)] : 0xffffff;
}

/** @internal Draws every MeshRenderer, batched for GPU instancing (ADR 0108), with levels chosen per view (ADR 0542). */
export class BabylonMeshes implements BabylonFeature {
  private readonly meshRenderers = new Map<MeshRenderer, MeshEntry>();
  /** The same entries in a list (`MeshEntry.index`), walked by index each frame: no Map iterator. */
  private readonly entries: MeshEntry[] = [];
  /** What `leaveAll` is handed while `prepareViews` lists a renderer again. */
  private readonly leaving: { batches: MeshBatches; occludable: boolean };
  /** What `enableIfDrawn` is handed by `sweep`. */
  private readonly sweeping = { on: true, frame: 0 };
  /** MeshRenderer meshes batched for GPU instancing (ADR 0108). */
  private readonly batches: MeshBatches;
  private world: World | null = null;
  /** The feature's clock in seconds: the World's real time, or a 60th of a second per sync where it stands still. */
  private now = 0;
  private lastRealtime = -1;
  /** The sync `expire` last swept at. */
  private expiredAt = -Infinity;
  /** Syncs so far. */
  private syncs = 0;
  /**
   * Levels per view: while the World runs the visibility stage, from its first sync and through frames that draw no
   * view (ADR 0816 §2: how a renderer batches is its own, never whether a camera drew last frame).
   */
  private perView = false;
  /** What each view drew at the last `prepareViews`, and the casters. */
  private readonly viewLists: Refill<AbstractMesh>[] = [];
  private readonly casterMeshes = new Refill<AbstractMesh>();
  /** The first view's visibility statistics at the last `prepareViews` (the `lod` diagnostics). */
  /** The main view's level statistics, counted when asked (`diagnostics`), from the service that selected it. */
  private stats: { service: VisibilityService; key: ViewKey } | null = null;
  private readonly statsRecord: { service: VisibilityService | null; key: ViewKey | null } = { service: null, key: null };
  /** The kept record pointing at `key`'s statistics (no record a frame, W2-A). */
  private statsOf(service: VisibilityService, key: ViewKey): { service: VisibilityService; key: ViewKey } {
    const r = this.statsRecord;
    r.service = service;
    r.key = key;
    return r as { service: VisibilityService; key: ViewKey };
  }
  /** The occlusion totals over this frame's views at the last `prepareViews`, or null when no view ran it. */
  private occlusion: OcclusionTotals | null = null;
  private readonly occlusionTotals: OcclusionTotals = { views: 0, occluders: 0, triangles: 0, tested: 0, culled: 0, ms: 0 };
  /** The debug tints' materials by colour (0xRRGGBB, and whether flat). */
  private readonly tintMaterials = new Map<string, StandardMaterial>();
  private readonly drawing: ViewDrawing;
  /** The casters, named by id as the `casters` hook names them (ADR 0827 A2), kept for every frame. */
  private readonly casterIds = new DrawableSink();
  /** The lightmap asset generation the atlas textures were last released for. */
  private lightmapGeneration = -1;
  /** This sync's lightmap debug view (ADR 0690 §8), or null, and its materials (made the first time one is on). */
  private lightmapDebug: LightmapDebugSettings | null = null;
  /**
   * Whether the gather lights the cameras (`giLightsAnyCamera`): opaque materials then draw without probe copies, which
   * would only split their batches (one copy per material, probe and blend; the gather's radiance replaces the probe's).
   */
  private giLit = false;
  private debugMaterials: LightmapDebugMaterials | null = null;
  /** Looks by material, then model. */
  private readonly looks = new Map<string, Map<string, Look>>();
  /**
   * Steady renderers (ADR 0785's push model, Unreal's `MarkRenderStateDirty`): a renderer synced from a shared look, with
   * no probe copies, lightmap or slot list, whose sync reads nothing of its own that can change unreported. A quiet sync
   * (`syncReported`) skips one unless it reported a change (`MeshRenderer._changes`), its node moved or changed layer.
   * Per entry (`MeshEntry.index`): its node (-1: not steady), the node's `tVersion` and layer then.
   */
  private steadyNode = new Int32Array(0);
  private steadyMoved = new Uint32Array(0);
  private steadyLayer = new Uint8Array(0);
  /** The shared looks steady renderers draw, each worked out again once a quiet sync (a material or model changing). */
  private readonly steadyLooks = new Refill<Look>();
  /**
   * The probe copies steady renderers draw (ADR 0796): plain copies only (a blended copy is a renderer near a probe's
   * face, kept steady never), each following its base once a quiet sync, as `unchanged` would for each renderer.
   * Listed as renderers become steady, once a listing (`copyListed`).
   */
  private readonly steadyCopies = new Refill<MeshEntry["reflecting"][number]>();
  private readonly copyListed = new WeakMap<BabylonMaterial, number>();
  /** Probe reflections over every entry's `reflecting`: what `reflected` is told each sync. */
  private reflectingTotal = 0;
  /** Grows with every sync of every renderer, which lists `steadyLooks` anew. */
  private listing = 0;
  /** Where this feature is in `MeshRenderer._changes`, and the World's structure and render origin it last synced at. */
  private changesRead = -1;
  private structureSeen = -1;
  private originSeen = -1;
  /** Grows when something every renderer's sync reads changed; `shared` is what it was. */
  private epoch = 0;
  private readonly shared: unknown[] = [];
  /** The sync each probe copy last followed its base in. */
  private readonly followed = new WeakMap<BabylonMaterial, number>();
  /** What the views' lists were made for, as values to compare. */
  private readonly listedFor: unknown[] = [];
  /** Which slots the views chose differently for since last frame, and the membership their numbers are from. */
  private readonly choices = new ViewChoices();
  private choicesMembership = -1;
  /** This frame's view results and their outgoing levels (`prepareViews`), kept from frame to frame. */
  private readonly results: (VisibilityResult | null)[] = [];
  private readonly fadeFrom: (Uint8Array | null)[] = [];
  /** The `prepareViews` frame the drawables it touches are marked with. */
  private listFrame = -1;
  /** The cluster draws (ADR 0781 §5), on WebGPU; and whether each view of the last `prepareViews` draws clusters. */
  private readonly clusters: ClusterDraws | null;
  private readonly clusterViews: boolean[] = [];
  /** Each view's camera at the last `prepareViews` (crowds draw in the main view's alone). */
  private readonly viewCameras: (Camera | null)[] = [];
  /** Streamed cells' static rows (ADR 0786 §1.6, T14) in the same batches and cluster table, and their views' passes. */
  private readonly statics: BabylonStaticBlocks;
  /** ADR 0786 T19: the World's crowds (`crowdFramesOf`), drawn in the main view; null where the engine can't (WebGL2). */
  private readonly crowds: CrowdDraws | null;
  /** ADR 0786 T22: the World's decoded HLOD proxies (`hlodProxiesOf`), drawn as static meshes and casters. */
  private readonly hlod: BabylonHlodProxies;
  /**
   * ADR 0827: the renderers' rows and the frame's views in the render core, while its code is loaded (a host was made
   * for the scene, `coreFeeds.ts`); null otherwise, which is always with `Graphics.renderCore` off.
   */
  private coreRows: CoreMeshRows | null = null;
  private coreViews: CoreViewRows | null = null;
  private readonly dropCoreFeed: () => void;
  /**
   * ADR 0827, the proof's task P5: the feed that draws the thin renderers from the core's lists while
   * `Graphics.renderCore.extraction` is on (`coreBatchFeed.ts`), once its code is loaded; and whether the last
   * `prepareViews` took the frame's lists from it (`listInCore`), so the thin renderers were not listed here. The
   * feed is offered for the scene the first time views are listed with the switch on (`dropCoreLists` takes it
   * back): with the switch off nothing is offered.
   */
  private coreLists: CoreBatchFeed | null = null;
  private coreListed = false;
  private dropCoreLists: (() => void) | null = null;
  /**
   * Gap G7: while `Graphics.renderCore.extraction` is on in a World with no visibility service (no LOD group), the
   * feed that says so in place of the batch feed, which such a World never offers (`offerListlessFeed`); null otherwise.
   */
  private dropListless: (() => void) | null = null;
  /** The frame as the core is told of it (`CoreHost.frame`), filled again each frame. */
  private readonly coreClock = { frame: 0, dt: 0, time: 0, origin: new Float64Array(3) };

  constructor(private readonly host: BabylonMeshHost) {
    this.dropCoreFeed = offerMeshFeed(host.scene, this.coreSource(), (rows, views) => {
      this.coreRows = rows;
      this.coreViews = views;
    });
    this.batches = new MeshBatches(host.scene);
    this.leaving = { batches: this.batches, occludable: true };
    this.clusters = ClusterDraws.create(host.scene, () => {}); // renderers move to it at the sync after it's ready
    this.crowds = CrowdDraws.create(host.scene, host.materials);
    this.hlod = new BabylonHlodProxies(host.scene, host.materials);
    this.statics = new BabylonStaticBlocks({ batches: this.batches, clusters: this.clusters, materials: host.materials, decals: host.decals ?? null, capacity: STATIC_ROW_CAPACITY });
    const listed = new DrawableSink(); // a view's meshes, named by id as the hook names them (ADR 0827 A2)
    this.drawing = {
      owns: (d) => this.batches.owns(d) || !!this.clusters?.owns(d) || !!this.crowds?.owns(d),
      meshes: (i, ids) => {
        const out = listed.into(ids);
        const list = this.viewLists[i]?.items;
        if (list) for (let k = 0; k < list.length; k++) out.push(list[k]!);
        if (this.clusterViews[i]) this.clusters!.carriersInto(out);
        this.crowds?.carriersInto(this.viewCameras[i] ?? null, out); // ADR 0786 T19: the main view only
      },
      cascades: idCascadesOf(this.batches),
    };
  }

  /** ADR 0827: what the render core's rows ask of this feature (`coreMeshRows.ts`, `coreViewRows.ts`). */
  private coreSource(): RowSource & ViewSource {
    const service = (): VisibilityService | null => (this.world ? visibilityService(this.world) : null);
    return {
      each: (visit) => {
        const entries = this.entries;
        for (let i = 0; i < entries.length; i++) visit(entries[i]!);
      },
      level: meshLevel,
      levelKey: (key, src, level) => this.levelKey(key, src, level),
      slotOf: (e) => service()?.slotOf(e.renderer as MeshRenderer) ?? -1,
      // Task B23: the row of the renderer's LOD group in the core (the view rows keep the groups' rows).
      lodGroup: (e) => {
        const index = service()?.lodGroupIndexOf(e.renderer as MeshRenderer) ?? -1;
        return index < 0 ? 0 : (this.coreViews?.lodGroupRow(index) ?? -1);
      },
      lod: () => service(),
      membership: () => service()?.membership ?? -1,
      worldMatrix: (entity) => this.world!.worldMatrix64(entity), // a renderer has rows only once a sync gave a World
      culledOnGpu: (pass) => this.batches.culledOnGpu(pass),
      slots: () => service()?.slots ?? 0,
      fadeLevels: (result) => service()?.fadeLevels(result) ?? null,
      main: () => service()?.main ?? null,
    };
  }

  /** Every MeshRenderer, then the script Material instances no renderer drew any more (ADR 0107). */
  sync(world: World, ctx?: FeatureSyncContext): void {
    this.world = world;
    // Advance the clock: by the World's real time, or a 60th of a second where it doesn't advance (an edit-mode World).
    // Here rather than in a method: Node 22 left such a method marked for optimisation but never
    // compiled, and the interpreter boxed its doubles every frame.
    const real = world.time.realtimeSinceStartup;
    const delta = this.lastRealtime >= 0 ? real - this.lastRealtime : 0;
    this.lastRealtime = real;
    this.now += delta > 0 ? delta : 1 / 60;
    this.batches.setTime(this.now);
    this.perView = !!visibilityService(world);
    this.syncs++;
    this.batches.setPassMode(this.perView);
    if ((Graphics.renderCore.extraction && !this.perView) !== (this.dropListless !== null)) this.listless();
    if (!this.perView) {
      this.stats = null;
      this.occlusion = null;
      this.clusters?.setDrawing(false);
    }
    this.lightmapDebug = this.host.lightmapDebug?.() ?? null;
    const lightmaps = worldLightmaps(world);
    lightmaps.beginFrame();
    if (lightmaps.generation !== this.lightmapGeneration) {
      // A bake was written: the atlases read before it go (their batches go as renderers take the new ones).
      this.lightmapGeneration = lightmaps.generation;
      releaseLightmapTextures(this.host.scene, lightmaps.generation);
    }
    // What every renderer's sync reads, compared in place (no list a frame).
    const shared = this.shared;
    let changed = keepAt(shared, 0, world);
    changed = keepAt(shared, 1, this.perView) || changed;
    changed = keepAt(shared, 2, this.lightmapDebug) || changed;
    changed = keepAt(shared, 3, lightmaps.generation) || changed;
    changed = keepAt(shared, 4, this.host.probes.any) || changed;
    changed = keepAt(shared, 5, this.host.probes.version) || changed;
    changed = keepAt(shared, 6, this.clusters?.ready ?? false) || changed;
    this.giLit = giLightsAnyCamera(this.host.scene);
    changed = keepAt(shared, 7, this.giLit) || changed;
    if (changed) this.epoch++;
    // A quiet sync looks only at what changed: nothing every renderer reads, no renderer added, removed, turned on or off
    // or moved in the tree, no rebase, and every change since the last sync still in the log.
    const renderers = world._componentsOfType(MeshRenderer);
    const log = MeshRenderer._changes;
    const end = log.end;
    const origin = renderSpace(world).frame.epoch;
    const quiet = !changed && log.readable(this.changesRead) && world.structureVersion === this.structureSeen && origin === this.originSeen && renderers.length === this.entries.length;
    this.structureSeen = world.structureVersion;
    this.originSeen = origin;
    this.host.materials.beginSync();
    beginMeshLookups();
    try {
      if (!quiet || !this.syncReported(world, lightmaps, log, end)) this.syncEvery(world, renderers, lightmaps);
    } finally {
      endMeshLookups();
    }
    if (this.reflectingTotal) this.host.reflected?.(this.reflectingTotal);
    this.changesRead = end;
    this.host.materials.endSync();
    this.syncStatics(world);
    this.crowds?.sync(world, ctx?.viewCamera ?? null);
    this.hlod.sync(world);
    this.expire();
    this.batches.flush();
  }

  /**
   * ADR 0786 T14: the World's streamed static blocks draw here (the first renderer of a World to sync takes them): placed
   * again after a rebase, refused ones offered again. Its own method, so `sync` stays small enough to inline its callees.
   */
  private syncStatics(world: World): void {
    const route = staticBlockRoute(world);
    if (!route.attached) route.attach(this.statics);
    if (route.attached !== this.statics) return;
    this.statics.frame(world);
    route.frame();
  }

  /**
   * ADR 0542 §3: each view's drawables from its visibility result, the casters from `casters`' `casterLevels`. Null
   * (every view lists the scene's meshes, LOD0 as always) when the World runs no visibility stage.
   */
  prepareViews(views: readonly FeatureView[], casters: VisibilityResult | null): ViewDrawing | null {
    const service = this.world ? visibilityService(this.world) : null;
    if (!service || !anyResult(views)) return null;
    const frame = this.syncs;
    this.listFrame = frame;
    this.perView = true;
    this.batches.setPassMode(true);
    const lists = this.viewLists;
    lists.length = views.length;
    for (let k = 0; k < views.length; k++) (lists[k] ??= new Refill()).begin();
    const casterMeshes = this.casterMeshes;
    casterMeshes.begin();
    // ADR 0781 §7, wave 5: game cameras', render textures' and probe captures' views draw clusters (a capture has no
    // camera: its view is found by key while it draws, `clusterCapture`); previews and the scene view don't yet.
    const clusters = this.clusters;
    const clusterViews = this.clusterViews;
    clusterViews.length = views.length;
    const viewCameras = this.viewCameras;
    viewCameras.length = views.length;
    for (let k = 0; k < views.length; k++) viewCameras[k] = cameraOfView(views[k]!.view);
    let anyClusters = false;
    const pixelError = 1 / Math.max(Graphics.tier.lodBias, 1e-3); // a finer tier refines further
    const debugCamera = clusters ? clusterDebugCamera(this.host.scene) : null; // the editor's cluster draw modes (0781 §5)
    for (let k = 0; k < views.length; k++) {
      const v = views[k]!;
      clusterViews[k] = !!clusters && drawsClusters(v, debugCamera) && clusters.useView(cameraOfView(v.view), v.visibility, pixelError);
      anyClusters ||= clusterViews[k]!;
    }
    // Each view's result, and its outgoing levels during fades (ADR 0542 §4), in lists kept from frame to frame.
    const results = this.results;
    const fadeFrom = this.fadeFrom;
    results.length = fadeFrom.length = views.length;
    for (let k = 0; k < views.length; k++) {
      const result = views[k]!.result;
      results[k] = result;
      fadeFrom[k] = result ? service.fadeLevels(result) : null;
    }
    // The casters' outgoing levels during the main view's fades (ADR 0542 §4: shadows fade with it).
    const casterFrom = casters ? service.fadeLevels(casters) : null;
    // The scene view's debug tints (ADR 0542 §7, 0543 §6): only views of kind "sceneView" use them.
    const tools = this.host.sceneVisibility?.() ?? null;
    const tinting = tools && (tools.debug !== "none" || tools.validator) ? views.map((v) => v.visibility.kind === "sceneView") : null;
    // The occlusion debug view tints the renderers whose triangles went into the buffer it shows.
    const occluding = tools?.debug === "occlusion" ? new Set(service.occlusionDebug()?.occluders ?? []) : null;
    // Lists made for other views, or tinted, start empty.
    service.setDepthTested(this.batches.setViews(views as readonly CameraFeatureView[])); // the backend's view records (`viewVisibility.ts`)
    // ADR 0827, the proof's task P5: with `Graphics.renderCore.extraction` on, the core lists the thin renderers'
    // instances for this frame (`listInCore`), and the loop below lists none of them. A frame it cannot list whole is
    // listed here as ever. Going from one to the other, every pass is emptied and listed again.
    const core = Graphics.renderCore.extraction ? this.listInCore(views, casters, clusterViews, tinting) : this.coreListed && this.leaveCore();
    if (core !== this.coreListed) {
      this.coreListed = core;
      this.listedFor.length = 0;
    }
    // What the views' lists were made for, compared in place.
    const listedFor = this.listedFor;
    let other = keepAt(listedFor, 0, this.epoch);
    other = keepAt(listedFor, 1, Graphics.tier) || other;
    other = keepAt(listedFor, 2, this.batches.generation) || other;
    other = keepAt(listedFor, 3, views.length) || other;
    for (let k = 0; k < views.length; k++) other = keepAt(listedFor, 4 + k, views[k]!.visibility.key) || other;
    other = keepAt(listedFor, 4 + views.length, this.statics.version) || other; // ADR 0786 T14: static blocks shown or hidden
    // Whether each view draws clusters: it turns on when the cluster culling has compiled, which nothing else reports,
    // and a renderer's clusters replace its classic meshes in that view's list.
    for (let k = 0; k < views.length; k++) other = keepAt(listedFor, 5 + views.length + k, clusterViews[k]) || other;
    if (tinting) listedFor.length = 0; // tinted lists are made again next frame
    const kept = !tinting && !other;
    if (!kept) this.batches.beginPasses();
    const membership = service.membership;
    // Slots numbered anew: what they chose last frame was another renderer's. (Nothing asks in a frame the core
    // lists: a renderer the loop below still lists has no kept choice.)
    if (!core) {
      this.choices.update(results, casters, membership !== this.choicesMembership);
      this.choicesMembership = membership;
    }
    const entries = this.entries;
    for (let ei = 0; ei < entries.length; ei++) {
      const e = entries[ei]!;
      const r = e.renderer;
      const was = e.chosen;
      if (core) {
        // Kept from the last frame the core listed (the sync drops the record of a renderer whose draws changed).
        if (was !== null && was.slot === IN_CORE && was.occlusion === r.occlusion) continue;
        if (allThin(e.keys)) {
          this.besideCore(e, views, clusterViews, fadeFrom, casters, frame);
          continue;
        }
      }
      if (kept && was) {
        if (was.slot !== NOWHERE && was.membership !== membership) {
          was.slot = service.slotOf(r);
          was.membership = membership;
        }
        if (was.occlusion === r.occlusion && (was.slot === NOWHERE || this.choices.same(was.slot))) continue;
      }
      e.chosen = null;
      e.at = frame;
      // ADR 0827: the render core's rows say whether it may be hidden, and its role; nothing else reports that change.
      if (r.occlusion !== e.occlusion) {
        this.coreRows?.changed(e, false);
        e.occlusion = r.occlusion;
      }
      e.occludable = r.occlusion !== "none";
      this.leaving.occludable = e.occludable;
      eachDrawable(e, leaveAll, this.leaving);
      e.shown.begin();
      const n = e.sources?.length ?? 0;
      const clusters = e.clusters;
      if (!n || !r.isActiveAndEnabled) {
        for (let i = 0; i < clusters.length; i++) {
          clusters[i]?.setHidden(true);
          clusters[i]?.setCasts(false);
        }
        this.sweep(r, e, frame);
        e.chosen = choose(e, NOWHERE, membership, r.occlusion);
        continue;
      }
      const slot = service.slotOf(r);
      this.reserveFades(e, slot >= 0 && service.crossfades(r));
      for (let k = 0; k < views.length; k++) {
        const result = views[k].result;
        const pass = views[k].visibility.key;
        let level = 0, from = LOD_CULLED, f = 0;
        const tint = tinting?.[k] ? tools : null;
        if (result && slot >= 0 && slot < result.levels.length) {
          // Validator (ADR 0543 §6): what occlusion hid (2) draws anyway, in its colour.
          if (tint?.validator && result.hidden[slot] === 2 && result.levels[slot] !== LOD_CULLED) {
            this.drawTinted(r, e, result.levels[slot], tint.colors.occluded, true, pass, lists[k], k === 0, frame);
            continue;
          }
          if (result.hidden[slot]) {
            // Off this view: its drawable at its level, if it has one, stays enabled (unlisted) and pooled, as without
            // levels per view, so turning the camera doesn't toggle and remake Babylon instances.
            const kept = result.levels[slot];
            if (kept !== LOD_CULLED) for (let i = 0; i < n; i++) {
              const ld = e.levels[i]?.[meshLevel(e.sources!, i, kept)];
              if (ld) this.batches.add(this.touch(ld), pass, lists[k], false);
            }
            continue;
          }
          level = result.levels[slot];
          f = result.fade[slot];
          const outgoing = fadeFrom[k];
          if (f !== 0 && outgoing && slot < outgoing.length) from = outgoing[slot];
          else f = 0;
        }
        if (f === 0 && level === LOD_CULLED) continue;
        if (tint?.debug === "lodLevels" && level !== LOD_CULLED) {
          // LOD levels (ADR 0542 §7): its (incoming) level whole, in that level's tint.
          this.drawTinted(r, e, level, levelTint(tint.colors.levels, level), false, pass, lists[k], k === 0, frame);
          continue;
        }
        if (tint?.debug === "occlusion" && occluding?.has(slot) && level !== LOD_CULLED) {
          // Occlusion (ADR 0543 §6): an occluder of the run the debug view shows, in the occluder tint.
          this.drawTinted(r, e, level, tint.colors.occluder, false, pass, lists[k], k === 0, frame);
          continue;
        }
        const list = lists[k];
        for (let i = 0; i < n; i++) {
          const src = e.sources![i];
          const cluster = clusterViews[k] ? e.clusters[i] : null;
          if (cluster) {
            // ADR 0781 §5: its clusters draw instead of its levels (continuous detail, no crossfade); its impostor doesn't.
            const shown = level !== LOD_CULLED ? level : from;
            const at = shown === LOD_CULLED ? -1 : meshLevel(e.sources!, i, shown);
            if (at >= 0 && at < (src.lods?.levels.length ?? 1)) {
              cluster.drawnAt = frame;
              continue;
            }
          }
          if (f === 0) {
            const d = this.use(r, e, i, level);
            if (!d) continue;
            this.batches.add(d, pass, list);
            if (k === 0) e.shown.push(d);
            continue;
          }
          // Fading: each level this mesh draws for the incoming and the outgoing group level (-1: none).
          const into = level === LOD_CULLED ? -1 : meshLevel(e.sources!, i, level);
          const out = from === LOD_CULLED ? -1 : meshLevel(e.sources!, i, from);
          if (into === out || !fadeable(e.keys[i])) {
            // The same mesh both ways draws whole; a mesh that can't fade shows the level showing more.
            const shown = into === out ? into : outgoingOf(f) < 0.5 ? out : into;
            if (shown >= 0) this.show(e, this.touch(this.levelDrawable(r, e, i, shown)), pass, list, k === 0);
            continue;
          }
          if (into >= 0) {
            const d = this.touch(this.fadeDrawable(r, e, i, into, pass));
            d.setFade(f);
            this.show(e, d, pass, list, k === 0);
          }
          if (out >= 0) {
            const d = this.touch(this.fadeDrawable(r, e, i, out, pass));
            d.setFade(outgoingOf(f));
            this.show(e, d, pass, list, k === 0);
          }
        }
      }
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i];
        c?.setHidden(c.drawnAt !== frame);
      }
      // Casters: the main view's caster levels (LOD-culled groups cast at their coarsest level within the tier's
      // shadow distance; hidden ones still cast); a renderer without a slot casts LOD0, as its views draw it.
      let casterLevel = r.castShadows ? 0 : LOD_CULLED;
      if (casters && slot >= 0 && slot < casters.casterLevels.length) casterLevel = casters.casterLevels[slot];
      // ADR 0781 §7: an instance a view draws through clusters casts through them into the sun's cascades too, culled per
      // cascade (`clusterShadows.ts`); the cluster draws settle it for the kept cascades (ADR 0741). Its classic caster
      // stays in the casters pass, marked: point, spot and plain directional maps draw it, cascades that draw cluster
      // casters leave it out (the expander). One kept off screen (hidden in the camera views) casts classic only.
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i];
        c?.setCasts(casterLevel !== LOD_CULLED && c.drawnAt === frame);
      }
      // An impostor casts as its model's last mesh level (ADR 0770 §5): a card turned to the light would cast a flat shape.
      // During the main view's crossfade the casters draw both levels with its fade values, dithered in the shadow map as
      // on screen (`lodFadeShadows.ts`), so the shadow doesn't pop at the midpoint. Unreal's dithered LOD transition runs
      // in its shadow depth passes the same way (docs, ideas only). Godot has no dither here: its depth and shadow passes
      // discard a fading instance below `opaque_prepass_threshold` (`scene_forward_clustered.glsl:1430-1436`, master
      // 2026-12-16, MIT), so its shadow switches at a threshold.
      const casterFade = casterLevel !== LOD_CULLED && casterFrom && slot >= 0 && slot < casters!.fade.length ? casters!.fade[slot] : 0;
      const casterIn = casterFade !== 0 ? casters!.levels[slot] : LOD_CULLED, casterOut = casterFade !== 0 ? casterFrom![slot] : LOD_CULLED;
      if (casterLevel !== LOD_CULLED) for (let i = 0; i < n; i++) {
        const clustered = !!e.clusters[i]?.state.casts; // left out of cascades that draw cluster casters
        if (casterIn !== LOD_CULLED && casterOut !== LOD_CULLED && fadeable(e.keys[i])) {
          const into = meshLevel(e.sources!, i, casterIn, false), out = meshLevel(e.sources!, i, casterOut, false);
          if (into !== out) {
            // The main view's own fade drawables: one instance each, the same value in both passes.
            const pass = casters!.view.key;
            const din = this.touch(this.fadeDrawable(r, e, i, into, pass));
            din.setFade(casterFade);
            this.batches.add(din, CASTERS_PASS, casterMeshes, true, clustered);
            const dout = this.touch(this.fadeDrawable(r, e, i, out, pass));
            dout.setFade(outgoingOf(casterFade));
            this.batches.add(dout, CASTERS_PASS, casterMeshes, true, clustered);
            continue;
          }
        }
        this.batches.add(this.use(r, e, i, casterLevel, false)!, CASTERS_PASS, casterMeshes, true, clustered);
      }
      this.sweep(r, e, frame);
      if (!tinting && slot >= 0 && allThin(e.keys)) e.chosen = choose(e, slot, membership, r.occlusion);
    }
    if (!kept) {
      // ADR 0786 T14: shown static rows in every view's pass and the casters'.
      this.statics.listInPasses(views, clusterViews, lists, casterMeshes);
    }
    this.batches.endPasses();
    clusters?.setDrawing(anyClusters);
    if (anyClusters) clusters!.encode();
    for (let k = 0; k < views.length; k++) this.batches.passMeshes(views[k]!.visibility.key, lists[k]!);
    this.batches.passMeshes(CASTERS_PASS, casterMeshes);
    for (let k = 0; k < views.length; k++) lists[k]!.end();
    casterMeshes.end();
    const first = views[0]?.visibility.key;
    this.stats = first !== undefined ? this.statsOf(service, first) : null;
    // Occlusion over every view that ran it this frame (ADR 0543 §6).
    let occ: OcclusionTotals | null = null;
    for (let k = 0; k < views.length; k++) {
      const v = views[k]!;
      const o = v.result ? service.occlusionStats(v.visibility.key) : null;
      if (!o) continue;
      if (!occ) {
        // The kept record (`diagnostics` copies it): a frame that ran occlusion makes nothing.
        occ = this.occlusionTotals;
        occ.views = occ.occluders = occ.triangles = occ.tested = occ.culled = occ.ms = 0;
      }
      occ.views++;
      occ.occluders += o.occluders;
      occ.triangles += o.triangles;
      occ.tested += o.tested;
      occ.culled += o.culled;
      occ.ms += o.ms;
    }
    this.occlusion = occ;
    // ADR 0827: the render core's frame takes the same views, casters and passes (`listInCore` gave them already
    // where this frame's core frame has run).
    if (!core) this.coreViews?.record(views as readonly CameraFeatureView[], casters, clusterViews, tinting); // the backend's view records
    return this.drawing;
  }

  /**
   * ADR 0827, the proof's task P5: has the render core list this frame's thin renderers. The core's frame runs here,
   * from the views `prepareViews` is listing (the renderer, which runs it after the views are listed, leaves this one
   * alone: `coreFrameTaken`), and the batch feed fills the batches' core sources from its lists. True when it did:
   * `prepareViews` then lists no thin renderer. False when the frame is this feature's to list whole: the feed's code
   * or the core's host is not there yet, the core refused the frame or cut a list short, a renderer's rows are not
   * written, or a view is tinted (a tinted view has no pass in the core).
   */
  private listInCore(views: readonly FeatureView[], casters: VisibilityResult | null, clusterViews: readonly boolean[], tinting: readonly boolean[] | null): boolean {
    if (this.dropCoreLists === null) this.offerCoreLists();
    const feed = this.coreLists, viewRows = this.coreViews, world = this.world;
    if (feed === null || viewRows === null || world === null) return false;
    viewRows.record(views as readonly CameraFeatureView[], casters, clusterViews, tinting); // the backend's view records (`viewVisibility.ts`)
    const clock = this.coreClock, time = world.time, origin = renderSpace(world).frame;
    clock.frame = time.frameCount;
    clock.dt = time.deltaTime;
    clock.time = time.time;
    clock.origin[0] = origin.x;
    clock.origin[1] = origin.y;
    clock.origin[2] = origin.z;
    // Every view's pass and the casters': a frame with a tinted view keeps the core's rows current and is listed here.
    return feed.frame(clock, tinting ? 0 : views.length + 1);
  }

  /**
   * Offers the batch feed for this feature's scene, the first time views are listed with the switch on: before the
   * renderer makes the core's host (it does after a frame's views are listed), so the host has the feed load its code
   * with the rest; a host made earlier has it load itself. A method of its own: a function that makes a closure
   * allocates for it each time it runs, and `listInCore` runs every frame.
   */
  private offerCoreLists(): void {
    this.dropCoreLists = offerBatchFeed(this.host.scene, this.batches, (loaded) => {
      this.coreLists = loaded;
    });
  }

  /**
   * Gap G7: offers the feed that says this World lists nothing in the core (extraction on, no visibility service), or
   * takes it back (a LOD group came, or the switch went off). Its own method: `sync` stays small.
   */
  private listless(): void {
    const wanted = Graphics.renderCore.extraction && !this.perView;
    if (wanted && this.dropListless === null) this.dropListless = offerListlessFeed(this.host.scene);
    else if (!wanted && this.dropListless !== null) {
      this.dropListless();
      this.dropListless = null;
    }
  }

  /** The switch went off after frames the core listed: its sources draw nothing, and this feature lists again. */
  private leaveCore(): boolean {
    this.coreLists?.rest();
    return false;
  }

  /**
   * What `prepareViews` still does for a renderer whose meshes the core lists this frame (all of them thin: a
   * renderer's meshes share one instancing mode). It lists nothing and keeps no choice, so a frame this feature lists
   * again lists it whole. Two things the core has no rows for stay here: whether the renderer may be hidden by what
   * is in front of it, which only this loop notices a change of (its rows are written again), and its cluster
   * instances, which a view that draws clusters shows in place of its levels and which cast through clusters while
   * one does (ADR 0781 §5, §7), decided as `prepareViews` decides them.
   */
  private besideCore(e: MeshEntry, views: readonly FeatureView[], clusterViews: readonly boolean[], fadeFrom: readonly (Uint8Array | null)[], casters: VisibilityResult | null, frame: number): void {
    const r = e.renderer;
    e.chosen = null;
    if (e.shown.count) {
      e.shown.begin();
      e.shown.end();
    }
    if (r.occlusion !== e.occlusion) {
      this.coreRows?.changed(e, false);
      e.occlusion = r.occlusion;
    }
    e.occludable = r.occlusion !== "none";
    const clusters = e.clusters;
    let any = false;
    for (let i = 0; i < clusters.length; i++) if (clusters[i]) any = true;
    if (!any) {
      e.chosen = choose(e, IN_CORE, -1, r.occlusion); // nothing more for it while the core lists it
      return;
    }
    const sources = e.sources;
    const n = sources?.length ?? 0;
    if (!n || !r.isActiveAndEnabled) {
      for (let i = 0; i < clusters.length; i++) {
        clusters[i]?.setHidden(true);
        clusters[i]?.setCasts(false);
      }
      return;
    }
    // The slot its rows were written with: the one the core lists it by this frame.
    const slot = e.core ? e.core.slot : -1;
    for (let k = 0; k < views.length; k++) {
      if (!clusterViews[k]) continue;
      const result = views[k]!.result;
      let level = 0, from = LOD_CULLED;
      if (result && slot >= 0 && slot < result.levels.length) {
        if (result.hidden[slot]) continue;
        level = result.levels[slot]!;
        const outgoing = fadeFrom[k];
        if (result.fade[slot] !== 0 && outgoing && slot < outgoing.length) from = outgoing[slot]!;
      }
      const shown = level !== LOD_CULLED ? level : from;
      if (shown === LOD_CULLED) continue;
      for (let i = 0; i < n; i++) {
        const cluster = clusters[i];
        if (!cluster) continue;
        const at = meshLevel(sources!, i, shown);
        if (at >= 0 && at < (sources![i]!.lods?.levels.length ?? 1)) cluster.drawnAt = frame;
      }
    }
    let casterLevel = r.castShadows ? 0 : LOD_CULLED;
    if (casters && slot >= 0 && slot < casters.casterLevels.length) casterLevel = casters.casterLevels[slot]!;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      if (!c) continue;
      c.setHidden(c.drawnAt !== frame);
      const casts = casterLevel !== LOD_CULLED && c.drawnAt === frame;
      c.setCasts(casts);
      // Its classic caster, which the core lists by its row, is left out of cascades that draw cluster casters, as
      // `add`'s `clustered` has one this feature lists left out.
      const handle = casts && e.core ? e.core.handles[i] : 0;
      if (handle) this.coreLists?.castsThroughClusters(handle);
    }
  }

  /** A drawable a view (or the casters) draws this frame: marked used now. */
  private touch(ld: LevelDrawable): Drawable {
    ld.used = this.now;
    ld.frame = this.listFrame;
    return ld.d;
  }

  /** A renderer mesh's drawable for group level `level` (none: -1 from `meshLevel`), marked used now. */
  private use(r: MeshRenderer, e: MeshEntry, i: number, level: number, shaded = true): Drawable | null {
    const at = meshLevel(e.sources!, i, level, shaded);
    return at < 0 ? null : this.touch(this.levelDrawable(r, e, i, at));
  }

  /** Lists `d` in a view's pass; the first view's drawables are what the renderer shows (`e.shown`). */
  private show(e: MeshEntry, d: Drawable, pass: string, list: Sink<AbstractMesh>, first: boolean): void {
    this.batches.add(d, pass, list);
    if (first) e.shown.push(d);
  }

  /** Draw every model mesh of a renderer at group level `level` in tint `color` (flat for the validator) in one pass. */
  private drawTinted(r: MeshRenderer, e: MeshEntry, level: number, color: number, flat: boolean, pass: string, list: Sink<AbstractMesh>, first: boolean, frame: number): void {
    const n = e.sources!.length;
    for (let i = 0; i < n; i++) {
      const ld = this.tintDrawable(r, e, i, meshLevel(e.sources!, i, level, false), color, flat);
      ld.used = this.now;
      ld.frame = frame;
      this.batches.add(ld.d, pass, list);
      if (first) e.shown.push(ld.d);
    }
  }

  /** A renderer mesh's tint drawable at `level` (of its model mesh) in `color`, acquired on first use at its matrix. */
  private tintDrawable(r: MeshRenderer, e: MeshEntry, i: number, level: number, color: number, flat: boolean): LevelDrawable {
    const id = `${i}:${level}:${color}:${flat ? 1 : 0}`;
    let ld = e.tints.get(id);
    if (ld) return ld;
    const src = e.sources![i];
    const key: DrawKey = { ...e.keys[i], material: this.tintMaterial(color, flat), applyFog: false, lightmap: null };
    if (level > 0) key.src = src.lods!.levels[level].mesh;
    if (e.matrix) Matrix.FromArrayToRef(e.matrix as unknown as number[], 0, tmpMatrix);
    const d = this.batches.acquire(key, `${r.node.name}:${src.name}:lod${level}:tint`, e.matrix ? tmpMatrix : undefined);
    e.tints.set(id, (ld = { d, used: this.now, frame: -1 }));
    return ld;
  }

  /** The debug tints' material in `color`: lit (the LOD levels, shapes stay readable), or flat and unlit (the validator). */
  private tintMaterial(color: number, flat: boolean): StandardMaterial {
    const id = `${color}:${flat ? 1 : 0}`;
    let m = this.tintMaterials.get(id);
    if (m) return m;
    const c = new Color3(((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255);
    m = new StandardMaterial(`myco-tint-${color.toString(16).padStart(6, "0")}${flat ? "-flat" : ""}`, this.host.scene);
    m.diffuseColor = c;
    m.specularColor = Color3.Black();
    m.emissiveColor = flat ? c : c.scale(0.25);
    m.disableLighting = flat;
    this.tintMaterials.set(id, m);
    return m;
  }

  /**
   * After a renderer's passes: every drawable a pass drew (or kept) this frame stays enabled (a cull task drops disabled
   * meshes); the rest of its pool is disabled, so nothing that draws the scene's meshes as a whole draws them.
   */
  private sweep(r: MeshRenderer, e: MeshEntry, frame: number): void {
    this.sweeping.on = r.isActiveAndEnabled;
    this.sweeping.frame = frame;
    eachDrawable(e, enableIfDrawn, this.sweeping);
    showMeshes(e);
  }

  release(c: Component): void {
    if (!(c instanceof MeshRenderer)) return;
    const e = this.meshRenderers.get(c);
    if (e) {
      this.coreRows?.released(e);
      this.releaseAll(e);
      this.meshRenderers.delete(c);
      this.reflectingTotal -= e.reflecting.length;
      // Swap-remove from the list: the last entry takes its place.
      const last = this.entries.pop()!;
      if (last !== e) {
        const from = last.index;
        last.index = e.index;
        this.entries[e.index] = last;
        if (from < this.steadyNode.length) {
          this.steadyNode[e.index] = this.steadyNode[from]!;
          this.steadyMoved[e.index] = this.steadyMoved[from]!;
          this.steadyLayer[e.index] = this.steadyLayer[from]!;
        }
      }
    }
    this.host.materials.release(c);
  }

  dispose(): void {
    const world = this.world;
    this.dropCoreLists?.();
    this.dropListless?.();
    this.dropListless = null;
    this.dropCoreFeed();
    this.statics.dispose();
    if (world && staticBlockRoute(world).attached === this.statics) staticBlockRoute(world).attach(null);
    this.batches.dispose();
    this.clusters?.dispose();
    this.crowds?.dispose();
    this.hlod.dispose();
    this.meshRenderers.clear();
    this.entries.length = 0;
    this.reflectingTotal = 0;
    for (const m of this.tintMaterials.values()) m.dispose();
    this.tintMaterials.clear();
    this.debugMaterials?.dispose();
    this.debugMaterials = null;
  }

  /**
   * ADR 0276: appends the meshes that cast shadows: enabled renderers' with castShadows, and thin batches' sources;
   * with levels per view, the casters `prepareViews` chose (ADR 0542 §3).
   */
  casters(ids: Sink<DrawableId>): void {
    const out = this.casterIds.into(ids); // named by id as the hook names them (ADR 0827 A2)
    this.crowds?.castersInto(out); // ADR 0786 T25: the crowds' caster twins
    this.hlod.castersInto(out); // T22: the drawn HLOD proxies
    if (this.perView) {
      const list = this.casterMeshes.items;
      for (let i = 0; i < list.length; i++) out.push(list[i]!);
      return;
    }
    const entries = this.entries;
    for (let k = 0; k < entries.length; k++) {
      const e = entries[k]!, r = e.renderer;
      if (r.castShadows && r.isActiveAndEnabled) for (let i = 0; i < e.meshes.length; i++) out.push(e.meshes[i]!);
    }
    for (const m of this.batches.thinCasters()) out.push(m);
  }

  /** ADR 0276: whether every renderer's model has loaded (the material library's own loading is the renderer's to check). */
  loaded(): boolean {
    for (let k = 0; k < this.entries.length; k++) if (this.entries[k]!.sources === null) return false;
    return true;
  }

  /**
   * ADR 0154, 0542 §3, 0543 §6: the main view's level statistics while levels are applied per view, and occlusion's
   * totals over the views it ran for this frame (`views`: how many); else nothing.
   */
  diagnostics(): unknown {
    const s = this.stats && this.stats.service.stats(this.stats.key);
    if (!s) return undefined;
    return { lod: { groups: s.groups, perLevel: [...s.perLevel], culled: s.lodCulled, fading: s.fading }, ...(this.occlusion ? { occlusion: { ...this.occlusion } } : {}) };
  }

  /** The renderer that owns a drawn mesh or batch source (`describe`, for the variant report), or null. */
  private ownerOf(drawn: unknown): MeshRenderer | null {
    const batch = this.batches.keyOf(drawn as AbstractMesh);
    for (const [r, e] of this.meshRenderers) {
      if (e.meshes.includes(drawn as AbstractMesh)) return r;
      for (const ld of allDrawables(e)) if (ld.d.source === drawn || ld.d.mesh === drawn || ld.d.key === batch) return r;
    }
    return null;
  }

  /**
   * ADR 0154: a drawn mesh's node, for the variant report, and the warm item that draws what its MeshRenderer draws
   * (ADR 0616 §3: content a script built from inline data is in no warm set until play records it).
   */
  describe(drawn: object): DrawnDescription | null {
    const owner = this.ownerOf(drawn);
    if (!owner) return null;
    const slots = owner.materials.map((m) => m || "");
    const mesh = {
      mesh: owner.mesh,
      material: owner.material,
      ...(slots.some(Boolean) ? { materials: slots } : {}),
      castShadows: owner.castShadows,
      receiveShadows: owner.receiveShadows,
      blended: false, // the report sets it from the material drawn
      ...(this.world ? worldLightmaps(this.world).warmFieldsOf(owner) : {}), // ADR 0690 §7
    };
    return { node: owner.node, what: `"${owner.node.name}"`, warm: { mesh } };
  }

  /**
   * ADR 0276: each renderer drawn now (an enabled drawable): its own meshes (none in a thin batch, which
   * draws instances of a shared source), depth-tested, with its drawn materials (the diagnostics, ADR 0128).
   * With levels per view, what the first view drew (the editor's scene view, the game's main camera).
   */
  *drawn(): Iterable<DrawnNode> {
    for (const [component, e] of this.meshRenderers) {
      const shown = e.shown.items.filter((d) => d.enabled);
      if (!shown.length) continue;
      yield { component, shape: { kind: "meshes", drawables: e.meshes.map(drawableOf) }, order: PICK_ORDER.depthTested, materials: shown.map((d) => drawnMaterial(d.draw.material)) };
    }
  }

  /**
   * Give back the drawables no view drew for `POOL_FRAMES` frames; their batches are kept a little longer. A disabled Babylon
   * instance still costs every frame (the scene walks all its meshes), so the pool stays short.
   * Swept a few times a second, not every frame: a level is given back up to `EXPIRE_EVERY` seconds late.
   */
  private expire(): void {
    if (this.syncs - this.expiredAt < EXPIRE_EVERY) return;
    this.expiredAt = this.syncs;
    const entries = this.entries;
    for (let k = 0; k < entries.length; k++) {
      const e = entries[k]!;
      for (let i = 0; i < e.levels.length; i++) {
        const part = e.levels[i]!;
        // Level 0 too: with levels per view a renderer drawn at a coarser level (or not at all) gives its LOD0 back.
        // Without levels per view every sync draws (and so keeps) it.
        for (let level = 0; level < part.length; level++) {
          const ld = part[level];
          if (!ld || !this.expired(e, ld)) continue;
          this.batches.release(ld.d, true);
          part[level] = undefined;
        }
      }
      // Fade drawables of every level, per view (a view gone takes its fade drawables with it).
      if (e.fades.size) for (const [view, perView] of e.fades) {
        let any = false;
        for (const part of perView) {
          for (let level = 0; level < (part?.length ?? 0); level++) {
            const ld = part![level];
            if (!ld) continue;
            if (!this.expired(e, ld)) {
              any = true;
              continue;
            }
            this.batches.release(ld.d, true);
            part![level] = undefined;
          }
        }
        if (!any) e.fades.delete(view);
      }
      // Tint drawables (the scene view's debug tints) too.
      if (e.tints.size) for (const [id, ld] of e.tints) {
        if (!this.expired(e, ld)) continue;
        this.batches.release(ld.d, true);
        e.tints.delete(id);
      }
    }
  }

  /** Whether a pooled drawable has gone undrawn for `POOL_FRAMES` frames. */
  private expired(e: MeshEntry, ld: LevelDrawable): boolean {
    return ld.frame !== e.at && this.syncs - ld.frame > POOL_FRAMES;
  }

  /** What renderers drawing `r`'s model and material, with nothing of their own, draw. */
  private lookOf(r: MeshRenderer): Look {
    let byModel = this.looks.get(r.material);
    if (!byModel) this.looks.set(r.material, (byModel = new Map()));
    let look = byModel.get(r.mesh);
    if (!look) byModel.set(r.mesh, (look = newLook()));
    return this.lookNow(look, r);
  }

  /** `look` (`r`'s, from `lookOf`) as of this sync, worked out again once a sync. */
  private lookNow(look: Look, r: MeshRenderer): Look {
    if (look.sync === this.syncs) return look;
    look.sync = this.syncs;
    const { materials } = this.host;
    const sources = meshesIfLoaded(r.mesh);
    const list = sources ?? [];
    let same = sources === look.sources || (!!sources && !!look.sources && sameList(sources, look.sources));
    if (!same) look.slots = materialSlots(list);
    const drawnBy = materials.meshMaterials(r, look.slots);
    const mode = this.instancingFor(r);
    same &&= drawnBy.material === look.material && mode === look.mode;
    look.sources = sources;
    look.material = drawnBy.material;
    look.mode = mode;
    // The library kept its answer from sync to sync (nothing it read changed): each model mesh draws what it drew.
    if (same && drawnBy === look.drawnBy && look.drawn.length === list.length) return look;
    look.drawnBy = drawnBy;
    look.drawn.length = look.fogless.length = list.length;
    for (let i = 0; i < list.length; i++) {
      const m = drawnBy.of(list[i]!);
      const fogless = materials.fogless(m);
      if (look.drawn[i] !== m || look.fogless[i] !== fogless) same = false;
      look.drawn[i] = m;
      look.fogless[i] = fogless;
    }
    if (!same) look.version++;
    return look;
  }

  /** Whether `r` still is what `entry` was synced from; one that only moved takes its new place. */
  private unchanged(world: World, r: MeshRenderer, e: MeshEntry, lightmaps: WorldLightmaps): boolean {
    const s = e.synced;
    if (!s || s.epoch !== this.epoch || r.mesh !== s.mesh || r.material !== s.material || r.variant || r.castShadows !== s.castShadows || r.receiveShadows !== s.receiveShadows || r.receiveDecals !== s.receiveDecals || r.contributeGI !== s.contributeGI || r.sortingOffset !== s.sortingOffset || r.isActiveAndEnabled !== s.active || world.layers[s.entity] !== s.layer || !r._plainSlots || r._plainMaterials !== s.plain) return false;
    // Same model and material as synced from, so the same look (looks are kept for good): no lookups to find it.
    const look = this.lookNow(s.look, r);
    if (look.version !== s.version) return false;
    const version = world.tVersion[s.entity];
    const space = renderSpace(world);
    if (version !== s.moved || space.frame.epoch !== s.origin) {
      if (s.lightmapped || (this.host.probes.any && s.probed)) return false;
      s.moved = version;
      s.origin = space.frame.epoch;
      if (s.active && matrixChanged(e, space.matrix(world, s.entity), s.entity * 16)) {
        e.areas = null;
        Matrix.FromArrayToRef(e.matrix as unknown as number[], 0, tmpMatrix);
        eachDrawable(e, placeAt, tmpMatrix);
        for (let i = 0; i < e.clusters.length; i++) e.clusters[i]?.setMatrix(e.matrix!, 0);
        if (this.coreRows !== null) this.coreRows.moved(e); // ADR 0827
      }
    }
    if (s.lightmapped) lightmaps.keep();
    const reflecting = e.reflecting;
    for (let i = 0; i < reflecting.length; i++) {
      const { copy, base, hit } = reflecting[i]!;
      // A copy follows its base's values, once a sync for all that draw it.
      if (this.followed.get(copy) === this.syncs) continue;
      this.followed.set(copy, this.syncs);
      if (this.host.materials.probeCopy(base, hit) !== copy) return false;
    }
    return true;
  }

  /** Reserve a renderer's fade batches while its group crossfades (and its levels can fade), and give them back after. */
  private reserveFades(e: MeshEntry, crossfades: boolean): void {
    if (crossfades && !e.reserved.length) {
      (e.sources ?? []).forEach((src, i) => {
        const levels = src.lods?.levels.length ?? 1;
        if (levels < 2 || !fadeable(e.keys[i])) return;
        for (let level = 0; level < levels; level++) {
          const key: DrawKey = { ...e.keys[i], fade: true };
          if (level > 0) key.src = src.lods!.levels[level].mesh;
          this.batches.reserve(key);
          e.reserved.push(key);
        }
      });
    } else if (!crossfades && e.reserved.length) this.unreserveFades(e);
  }

  private unreserveFades(e: MeshEntry): void {
    for (const key of e.reserved) this.batches.unreserve(key);
    e.reserved = [];
  }

  /** Give back a model mesh's fade drawables in every view. */
  private releaseFades(e: MeshEntry, i: number): void {
    for (const perView of e.fades.values()) {
      for (const ld of perView[i] ?? []) if (ld) this.batches.release(ld.d, true);
      perView[i] = [];
    }
  }

  /** Give back a model mesh's tint drawables (-1: every model mesh's). */
  private releaseTints(e: MeshEntry, i: number): void {
    for (const [id, ld] of e.tints) {
      if (i >= 0 && !id.startsWith(`${i}:`)) continue;
      this.batches.release(ld.d, true);
      e.tints.delete(id);
    }
  }

  private releaseAll(e: MeshEntry): void {
    for (const part of e.levels) for (const ld of part) if (ld) this.batches.release(ld.d);
    for (const perView of e.fades.values()) for (const part of perView) for (const ld of part ?? []) if (ld) this.batches.release(ld.d);
    e.fades.clear();
    this.releaseTints(e, -1);
    this.unreserveFades(e);
    for (const c of e.clusters) c?.release();
    e.clusters = [];
    e.levels = [];
    e.keys = [];
    e.shown.begin();
    e.shown.end();
    e.meshes.length = 0;
  }

  /**
   * `key` (a renderer mesh's LOD0 batch) for `level` of its model mesh `src`: the level's mesh, or at one past its last
   * the model's impostor (ADR 0770 §5), its card in the impostor's material, unlightmapped.
   */
  private levelKey(key: DrawKey, src: ModelMesh, level: number): DrawKey {
    const lods = src.lods;
    if (lods?.impostor && level >= lods.levels.length) {
      key.src = lods.impostor.card;
      key.material = impostorMaterial(this.host.scene, lods.impostor);
      key.lightmap = null;
    } else if (level > 0) key.src = lods!.levels[level].mesh;
    return key;
  }

  /** A renderer mesh's drawable at `level` (of its model mesh), acquired on first use at its matrix. */
  private levelDrawable(r: MeshRenderer, e: MeshEntry, i: number, level: number): LevelDrawable {
    const part = (e.levels[i] ??= []);
    let ld = part[level];
    if (ld) return ld;
    const src = e.sources![i];
    const key = this.levelKey({ ...e.keys[i] }, src, level);
    if (e.matrix) Matrix.FromArrayToRef(e.matrix as unknown as number[], 0, tmpMatrix);
    const d = this.batches.acquire(key, level > 0 ? `${r.node.name}:${src.name}:lod${level}` : `${r.node.name}:${src.name}`, e.matrix ? tmpMatrix : undefined);
    d.setOccludable(e.occludable);
    if (key.lightmap) d.setLightmapST(e.lightmaps[i]!.scaleOffset); // LOD levels share LOD0's UV2 (ADR 0690 §2)
    part[level] = ld = { d, used: this.now, frame: -1 };
    return ld;
  }

  /** A renderer mesh's fade drawable at `level` (of its model mesh) for view `view`, acquired on first use at its matrix. */
  private fadeDrawable(r: MeshRenderer, e: MeshEntry, i: number, level: number, view: string): LevelDrawable {
    let perView = e.fades.get(view);
    if (!perView) e.fades.set(view, (perView = []));
    const part = (perView[i] ??= []);
    let ld = part[level];
    if (ld) return ld;
    const src = e.sources![i];
    const key = this.levelKey({ ...e.keys[i], fade: true }, src, level);
    if (e.matrix) Matrix.FromArrayToRef(e.matrix as unknown as number[], 0, tmpMatrix);
    const d = this.batches.acquire(key, `${r.node.name}:${src.name}:lod${level}:fade`, e.matrix ? tmpMatrix : undefined);
    d.setOccludable(e.occludable);
    if (key.lightmap) d.setLightmapST(e.lightmaps[i]!.scaleOffset);
    part[level] = ld = { d, used: this.now, frame: -1 };
    return ld;
  }

  /** Every renderer synced (those this sync already checked aside), and the steady ones' looks listed anew. */
  private syncEvery(world: World, renderers: readonly MeshRenderer[], lightmaps: WorldLightmaps): void {
    this.listing++;
    this.steadyLooks.begin();
    this.steadyCopies.begin();
    for (let i = 0; i < renderers.length; i++) {
      const r = renderers[i]!;
      const entry = this.meshRenderers.get(r);
      if (entry?.checked === this.syncs) {
        this.noteSteady(entry);
        continue;
      }
      this.noteSteady(entry && this.unchanged(world, r, entry, lightmaps) ? entry : this.resync(world, r, entry, lightmaps));
    }
    this.steadyLooks.end();
    this.steadyCopies.end();
    // Every renderer drawing a listed look was just synced from its version.
    const looks = this.steadyLooks.items;
    for (let i = 0; i < looks.length; i++) looks[i]!.steadyVersion = looks[i]!.version;
  }

  /**
   * A quiet sync: the renderers that reported a change, those not steady, those whose node moved or changed layer; then
   * the steady renderers' looks worked out again. False when a look changed, or lost the renderer it's worked out from:
   * every renderer is then synced (`syncEvery`), as the renderers drawing it may now draw something else.
   */
  private syncReported(world: World, lightmaps: WorldLightmaps, log: ChangeLog<MeshRenderer>, end: number): boolean {
    for (let p = this.changesRead; p < end; p++) {
      const entry = this.meshRenderers.get(log.at(p));
      if (entry && entry.checked !== this.syncs) this.check(world, entry, lightmaps);
    }
    const entries = this.entries;
    const tVersion = world.tVersion;
    const layers = world.layers;
    const nodes = this.steadyNode;
    const moved = this.steadyMoved;
    const layer = this.steadyLayer;
    for (let k = 0; k < entries.length; k++) {
      const node = nodes[k]!;
      if (node >= 0 && tVersion[node] === moved[k] && layers[node] === layer[k]) continue;
      const entry = entries[k]!;
      if (entry.checked !== this.syncs) this.check(world, entry, lightmaps);
    }
    const looks = this.steadyLooks.items;
    for (let i = 0; i < looks.length; i++) {
      const look = looks[i]!;
      const rep = look.rep;
      if (!rep || entries[rep.index] !== rep || rep.synced?.look !== look) return false;
      if (this.lookNow(look, rep.renderer).version !== look.steadyVersion) return false;
    }
    // The steady renderers' probe copies follow their bases (and stay drawn), once each a sync.
    const copies = this.steadyCopies.items;
    for (let i = 0; i < copies.length; i++) {
      const { copy, base, hit } = copies[i]!;
      if (this.followed.get(copy) === this.syncs) continue;
      this.followed.set(copy, this.syncs);
      if (this.host.materials.probeCopy(base, hit) !== copy) return false;
    }
    return true;
  }

  /** `entry` synced again if anything it was synced from changed. */
  private check(world: World, entry: MeshEntry, lightmaps: WorldLightmaps): void {
    const r = entry.renderer;
    if (!this.unchanged(world, r, entry, lightmaps)) this.resync(world, r, entry, lightmaps);
    this.noteSteady(entry);
  }

  /** Whether a quiet sync may skip `e` while nothing reports it (`steadyNode`), and its look listed if so. */
  private noteSteady(e: MeshEntry): void {
    e.checked = this.syncs;
    const k = e.index;
    if (k >= this.steadyNode.length) this.growSteady(k + 1);
    const s = e.synced;
    if (!s || !s.plain || s.lightmapped || e.renderer.materials.length || !this.steadyReflections(e)) {
      this.steadyNode[k] = -1;
      return;
    }
    const node = s.entity;
    this.steadyNode[k] = node;
    this.steadyMoved[k] = s.moved;
    this.steadyLayer[k] = s.layer;
    const look = s.look;
    if (look.listed === this.listing) return;
    look.listed = this.listing;
    look.rep = e;
    look.steadyVersion = s.version;
    this.steadyLooks.push(look);
  }

  /**
   * Whether `e`'s probe reflections let it be steady (ADR 0796, Unreal's cached reflection capture per primitive): none,
   * or plain copies only, each then listed in `steadyCopies` to follow its base each quiet sync.
   */
  private steadyReflections(e: MeshEntry): boolean {
    const reflecting = e.reflecting;
    for (let i = 0; i < reflecting.length; i++) if (reflecting[i]!.hit.blend) return false;
    for (let i = 0; i < reflecting.length; i++) {
      const r = reflecting[i]!;
      if (this.copyListed.get(r.copy) === this.listing) continue;
      this.copyListed.set(r.copy, this.listing);
      this.steadyCopies.push(r);
    }
    return true;
  }

  private growSteady(n: number): void {
    const size = Math.max(n, this.steadyNode.length * 2, 256);
    const nodes = new Int32Array(size).fill(-1);
    nodes.set(this.steadyNode);
    const moved = new Uint32Array(size);
    moved.set(this.steadyMoved);
    const layer = new Uint8Array(size);
    layer.set(this.steadyLayer);
    this.steadyNode = nodes;
    this.steadyMoved = moved;
    this.steadyLayer = layer;
  }

  /** Work out what `r` draws anew. Apart from `unchanged`'s callers, whose every call would pay for this one's closures. */
  private resync(world: World, r: MeshRenderer, known: MeshEntry | undefined, lightmaps: WorldLightmaps): MeshEntry {
    const { materials, probes } = this.host;
    let entry = known;
    if (!entry) {
      entry = { renderer: r, synced: null, chosen: null, choice: { slot: NOWHERE, membership: -1, occlusion: r.occlusion }, index: this.entries.length, checked: -1, at: -1, occludable: true, occlusion: "auto", active: false, casts: false, reflecting: [], meshes: [], shown: new Refill(), levels: [], fades: new Map(), tints: new Map(), reserved: [], keys: [], sources: null, material: null, slotList: [], matrix: null, lightmaps: [], areas: null, clusters: [], ownLook: null, core: null };
      this.meshRenderers.set(r, entry);
      this.entries.push(entry);
    }
    entry.synced = null;
    this.reflectingTotal -= entry.reflecting.length;
    entry.reflecting.length = 0;
    const sources = meshesIfLoaded(r.mesh); // null while the model loads
    const same = entry.sources !== null && sources !== null && entry.sources.length === sources.length && entry.sources.every((m, i) => m === sources[i]);
    const slots = same ? entry.slotList : sources ? materialSlots(sources) : [];
    const variant = sources?.length ? drawnVariant(r.mesh, r.variant) : undefined; // ADR 0118
    // Material slots, script Materials and overrides (ADR 0089, 0107, 0049), resolved by the library.
    const drawnBy = materials.meshMaterials(r, slots, variant);
    const material = drawnBy.material;
    if (!same) {
      this.releaseAll(entry);
      entry.sources = sources;
      entry.slotList = slots;
      entry.matrix = null;
      entry.areas = null;
    }
    entry.material = material;
    const visible = r.isActiveAndEnabled;
    const e = r.node.entity;
    const world16 = renderSpace(world).matrix(world, e);
    // Refill the drawables' matrices only when the node moved: freezing recomputes their bounds.
    const moved = visible && (sources?.length ?? 0) > 0 && matrixChanged(entry, world16, e * 16);
    if (moved) entry.areas = null;
    const debug = this.lightmapDebug;
    const mode = this.instancingFor(r);
    // Its baked lightmap (ADR 0690 §7): null when it has none, or moved since it got one.
    const lightmap = sources?.length ? lightmaps.slotsOf(r) : null;
    let changed = !same;
    let probed = false;
    (sources ?? []).forEach((src, i) => {
      // One material, or a multi-material shared by every renderer with the same slot materials, so they batch (ADR 0108).
      const base = drawnBy.of(src);
      // A reflection probe (ADR 0054) for built-in materials; graph materials keep the scene's environment.
      // Under the gather an opaque material reflects its radiance instead (a blended one still reflects the probe).
      const reflects = !debug && base instanceof PBRMaterial && !materials.isGraph(base) && !(this.giLit && !isBlendedQueue(queueOfMaterial(base)));
      if (reflects) probed = true;
      const probe = reflects && visible && probes.any ? probes.lookup(world16[e * 16 + 12], world16[e * 16 + 13], world16[e * 16 + 14]) : null;
      const drawn = probe ? materials.probeCopy(base as PBRMaterial, probe) : base;
      if (probe) {
        entry!.reflecting.push({ copy: drawn as PBRMaterial, base: base as PBRMaterial, hit: probe });
        this.reflectingTotal++;
      }
      // The batch it draws in (ADR 0108): same geometry, material and shadow settings draw instanced.
      const key = wantedKey;
      key.src = src;
      key.material = drawn;
      key.receiveShadows = r.receiveShadows;
      key.castShadows = r.castShadows;
      key.mode = mode;
      key.applyFog = !materials.fogless(base);
      key.layer = r.node.layer; // ADR 0696: another layer is another batch
      key.sortingOffset = Number.isFinite(r.sortingOffset) ? r.sortingOffset : 0; // ADR 0779 §5: so is another sorting offset
      // ADR 0785 §6.3: the decal bit is a mesh's (an instance draws with its source's), so renderers that refuse decals
      // draw in batches of their own, never as instances of a mesh shared with receivers; they still instance together.
      key.receiveDecals = r.receiveDecals;
      const slot = lightmap?.slot(i) ?? null;
      key.lightmap = slot && canLightmap(drawn) ? slot.atlas : null;
      entry!.lightmaps[i] = key.lightmap ? slot : null;
      if (debug) this.debugKey(debug, r, entry!, i, src, slot, world16, e * 16);
      this.syncCluster(r, entry!, i, src, key, moved);
      const had = entry!.keys[i];
      if (!had || !sameDraw(had, key)) {
        // Another batch: every level's drawable goes, and comes back on first use in it.
        for (const ld of entry!.levels[i] ?? []) if (ld) this.batches.release(ld.d);
        entry!.levels[i] = [];
        this.releaseFades(entry!, i);
        this.releaseTints(entry!, i);
        this.unreserveFades(entry!); // reserved again for the new batches by the next `prepareViews`
        entry!.keys[i] = { ...key };
        changed = true;
      }
      const part = entry!.levels[i]!;
      const fades: LevelDrawable[] = entry!.fades.size || entry!.tints.size ? [] : NO_FADES;
      for (const perView of entry!.fades.values()) for (const ld of perView[i] ?? []) if (ld) fades.push(ld);
      // Tint drawables move and switch off with the rest (keyed "i:…").
      if (entry!.tints.size) for (const [id, ld] of entry!.tints) if (id.startsWith(`${i}:`)) fades.push(ld);
      if (moved && entry!.matrix) {
        Matrix.FromArrayToRef(entry!.matrix as unknown as number[], 0, tmpMatrix);
        for (const ld of part) ld?.d.setMatrix(tmpMatrix);
        for (const ld of fades) ld.d.setMatrix(tmpMatrix);
      }
      if (this.perView) {
        // Views enable what they draw (`prepareViews`); a renderer turned off draws in none.
        if (!visible) {
          for (const ld of part) ld?.d.setEnabled(false);
          for (const ld of fades) ld.d.setEnabled(false);
        }
        return;
      }
      // Without levels per view nothing fades: fade drawables wait, disabled, to be given back.
      for (const ld of fades) ld.d.setEnabled(false);
      // LOD0 for every view, as without levels; any other level's drawable waits, disabled, to be given back.
      const ld0 = this.levelDrawable(r, entry!, i, 0);
      ld0.used = this.now;
      ld0.frame = this.syncs;
      ld0.d.setEnabled(visible);
      for (let level = 1; level < part.length; level++) part[level]?.d.setEnabled(false);
    });
    const shown = entry.shown.items;
    if (!this.perView && (changed || shown.length !== (sources?.length ?? 0) || shown.some((d, i) => entry!.levels[i]?.[0]?.d !== d))) {
      entry.shown.begin();
      for (let i = 0; i < entry.levels.length; i++) entry.shown.push(entry.levels[i]![0]!.d);
      showMeshes(entry);
    }
    if (!this.perView) entry.at = this.syncs;
    if (changed || entry.active !== visible || entry.casts !== r.castShadows) entry.chosen = null;
    entry.active = visible;
    entry.casts = r.castShadows;
    if (this.coreRows !== null) this.coreRows.changed(entry, moved); // ADR 0827: its rows in the render core follow
    if (!sources || debug || variant || r.variant || !r._plainSlots) return entry;
    // ADR 0049: renderer-wide overrides change the renderer's own copy in place, so it keeps its own look (W2-A).
    const plain = r._plainMaterials;
    const look = plain ? this.lookOf(r) : this.lookNow((entry.ownLook ??= newLook()), r);
    entry.synced = { plain, look, version: look.version, epoch: this.epoch, mesh: r.mesh, material: r.material, entity: e, moved: world.tVersion[e], origin: renderSpace(world).frame.epoch, layer: r.node.layer, active: visible, castShadows: r.castShadows, receiveShadows: r.receiveShadows, receiveDecals: r.receiveDecals, contributeGI: r.contributeGI, sortingOffset: r.sortingOffset, lightmapped: !!lightmap, probed };
    return entry;
  }

  /**
   * ADR 0781 §5: a renderer mesh's cluster instance, while its model mesh has a cluster mesh (a node-space part's is its
   * model-space part's, drawn through the node's pose) and every surface's material can draw from a bin; else none, and
   * it draws classic everywhere. A lightmapped one needs the lightmap UVs in its clusters (built with `attributes`).
   */
  private syncCluster(r: MeshRenderer, e: MeshEntry, i: number, src: ModelMesh, key: DrawKey, moved: boolean): void {
    const had = e.clusters[i] ?? null;
    const clusters = this.clusters;
    let mesh: ClusterMesh | null = null;
    let pose: NodePose | null = null;
    // A renderer refusing decals (ADR 0785 §6.3) draws classic: a cluster bin's draw carries no per-renderer decal bit.
    // Clusters draw only with levels per view: without the visibility stage, a renderer that would draw them asks for it
    // below and draws classic until it runs (next frame), so a scene needs no `LODGroup` for its clusters.
    if (clusters?.ready && !this.lightmapDebug && r.receiveDecals) {
      mesh = src.lods?.clusters?.mesh ?? null;
      if (!mesh && r.mesh.includes("#") && !r.mesh.endsWith(MODEL_SPACE_SUFFIX)) {
        // A node-space part (ADR 0118): its cluster mesh is the model-space part's.
        const twin = meshesIfLoaded(modelSpacePath(r.mesh))?.[i];
        if (twin?.pose && twin.lods?.clusters) {
          mesh = twin.lods.clusters.mesh;
          pose = twin.pose;
        }
      }
    }
    clusterMaterials.length = 0;
    if (mesh) {
      const m = key.material;
      for (let s = 0; s < mesh.surfaces; s++) {
        const surface = m instanceof MultiMaterial ? m.subMaterials[s] : m;
        if (!clusterMaterial(surface)) {
          mesh = null;
          break;
        }
        clusterMaterials.push(surface);
      }
    }
    if (mesh && key.lightmap && (mesh.streams & CLUSTER_STREAM.LIGHTMAP_UV) === 0) mesh = null;
    if (mesh && !this.perView) {
      if (this.world) requireVisibilityService(this.world);
      mesh = null;
    }
    const look = clusterLook;
    look.receiveShadows = key.receiveShadows;
    look.applyFog = key.applyFog;
    look.layer = key.layer ?? 0;
    look.lightmap = key.lightmap ?? null;
    let c = had;
    if (c && (!mesh || !c.matches(mesh, clusterMaterials, look, pose))) {
      c.release();
      c = null;
    }
    if (!c && mesh) c = clusters!.acquire(mesh, clusterMaterials.slice(), { ...look }, pose);
    e.clusters[i] = c;
    if (!c) return;
    if (e.matrix && (moved || !c.placed)) c.setMatrix(e.matrix, 0);
    c.setScaleOffset(key.lightmap ? e.lightmaps[i]!.scaleOffset : NO_LIGHTMAP_ST);
    c.setOccludable(r.occlusion !== "none");
  }

  /**
   * The lightmap debug view's material for a renderer mesh (ADR 0690 §8), into `wantedKey`: lightmapped only for the
   * baked lighting view (the lightmap is what it shows), never fogged.
   */
  private debugKey(debug: LightmapDebugSettings, r: MeshRenderer, entry: MeshEntry, i: number, src: ModelMesh, slot: LightmapSlot | null, world16: ArrayLike<number>, o: number): void {
    let surfaceArea = 0;
    if (debug.mode === "density" && r.contributeGI && src.data.uvs2) {
      const areas = (entry.areas ??= []);
      surfaceArea = areas[i] ??= worldSurfaceArea(src.data.positions, src.data.indices, world16, o);
    }
    const look = lightmapDebugLook(debug, {
      contributeGI: r.contributeGI,
      lightmapScale: r.lightmapScale,
      hasUV2: !!src.data.uvs2,
      surfaceArea,
      uvArea: debug.mode === "density" ? uvAreaOf(src) : 0,
      placement: slot ? { atlas: slot.atlas.index, width: slot.atlas.width, height: slot.atlas.height, scaleOffset: slot.scaleOffset } : null,
      chart: `${r.node.entity}:${i}`,
    });
    const key = wantedKey;
    key.material = (this.debugMaterials ??= new LightmapDebugMaterials(this.host.scene)).of(look);
    key.applyFog = false;
    key.lightmap = look.kind === "baked" ? slot!.atlas : null;
    entry.lightmaps[i] = key.lightmap ? slot : null;
  }

  /**
   * How a renderer's meshes batch (ADR 0108): its slot 0 material asset's `instancing`; auto draws thin while levels
   * are applied per view, outside the editor's picking (ADR 0544).
   */
  private instancingFor(r: MeshRenderer): MaterialInstancing {
    return this.host.materials.instancing(r.materials[0] || r.material, this.perView);
  }
}
