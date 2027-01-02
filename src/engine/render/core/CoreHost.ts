/**
 * The render core's host (ADR 0827, ADR 0829; seam S4 of the proof's plan): the one object through which a renderer
 * drives the core. It owns the frame's calls; the tables' memory is `CoreMemory`'s, the scene's rows are
 * `MeshWriter`'s, the handle supply is `Handles`' and the rings and diagnostics are `Results`' (seam T4 of the stages'
 * plan). Those parts are the host's own: a caller calls the host, which delegates.
 *
 * **One host a page.** The module holds one core, so one renderer has the host: {@link CoreHost.create} rejects with
 * a {@link CoreBusyError} while another host lives, whose `released` promise settles when that host is disposed, so
 * the renderer that was refused asks again then. {@link CoreHost.dispose} drops the core; {@link CoreHost.disposeKeeping}
 * drops it and keeps the place for the owner's next host (task FX17). The module's null-device
 * build (`CoreHostOptions.device`, seam T15) is another instance, with its own core and its own one host.
 *
 * **The core frame** (ADR 0834; `frame/CoreSurface.ts`) adds the calls of seams T11 and T15: the null device's attach,
 * the present surface's attach, size and release, the whole frame (`executeFrame`), the warm-up's request and progress,
 * and the draw log.
 *
 * **A frame** is {@link CoreHost.frame}: each feed of the host's list (`feeds.ts`) prepares, then `frame_begin`, then
 * the feeds write, then `plan`, then the feeds read the lists. The two halves are also public
 * ({@link CoreHost.beginFrame}, {@link CoreHost.plan}) for a caller that writes rows itself.
 *
 * **The write window** (ruling R55) opens at the first row write after a `plan`, which may come before `beginFrame`:
 * the writer asks the host to open it (`frame_open`, once a plan), so a renderer moved while the World is synced is
 * written once, into its row. Rows are still made after `beginFrame`, the call that sizes the tables.
 *
 * **Handles.** A row of a row table (`ROW_TABLE_IDS`: 1 to 5, 14, 19, and revision 11's 21, 23 to 26, 28, 30 and 31) is made with {@link CoreHost.alloc} and given back with {@link CoreHost.free}.
 * `alloc` takes from a pool of handles a table, filled again in `beginFrame` (`table_alloc_batch`), so a frame's
 * creates cost no call into the module; past the pool it asks the core for one (`table_try_alloc`), and when the
 * table is full it returns 0 (the core counts the refusal: `diagnostics().createRefused`) and warns once.
 * `beginFrame` reserves each row table for the objects the caller says it holds or will make, the pool, and the rows
 * freed in the last two frames, which the core has not returned to its supply yet (ruling R41); it grows by half as
 * much again at least, and never shrinks. What it asked the core for is in {@link CoreHost.sent}.
 *
 * **The logs** hold as many rows as the largest of the drawable, light and LOD group tables, so none of those
 * overflows (R40) at four bytes a row.
 *
 * **The rings.** The error ring is read after every call that can put an error in it, and each kind of error is
 * warned of once. The results ring is the feeds' to read ({@link CoreHost.readResults}); the host acknowledges its
 * records at the next `beginFrame`.
 *
 * **How long a view or a list holds.** Until the next call on the core's may-grow list (`frame_begin` is one,
 * refused or not; so are `alloc` past the pool, `importSeamTexture`, `executeSeam` and `executeGroup`, `reserve` outside the write window,
 * `textureSlot` on a texture's first use and `releaseTextureSlot`) or the next growth of the memory. Take it again
 * after any of those; don't keep it across frames.
 *
 * **The stages' surface** (seam T4 of the stages' plan): the methods waves 2 and 3 call are here as signatures whose
 * parts throw "not built until B<n>" until that task fills its own file, and call nothing of the module before:
 * `reserve` (B15, `Handles.ts`), `frameStats` (B11, `Results.ts`), `requestView`, `planViews`, `plannedViews` (B16,
 * `ViewRequests.ts`), `textureSlot`, `useTextureSlot`, `releaseTextureSlot` (B20, `ImportSlots.ts`) and
 * {@link CoreHost.drawables} (B2, `DrawableWriter.ts`). Two calls each frame already reach those parts and do nothing
 * until filled: the import slots' release before `frame_begin` (with their high-water mark in `Capacities.import_slots`,
 * 0 until then) and their reset after a device attach.
 *
 * **Wave 4's surface** (the seam's refresh before wave 4, T4r), the same way: {@link CoreHost.transforms} (B12,
 * `Transforms.ts`) and {@link CoreHost.palettes} (B8, `Palettes.ts`), which are also the drawable writer's two parts
 * and, until filled, do for the writer what the proof does (the matrix as given; no palette, `Capacities.palette_joints`
 * 0); {@link CoreHost.queries} (B10, `Queries.ts`); and {@link CoreHost.executeGroup} (C2), which is built: the core's
 * body is the stub until C2. `Capacities.lod_groups` and `palette_joints` are written with the rest, 0 unless a caller
 * reserves them.
 *
 * **The light and LOD group tables** (14 and 19; the seam T13 before wave 5) are row tables like 1 to 5: `alloc`,
 * `allocRun`, `free`, `reserve`, their logs (`MeshWriter.markWritten`) and their stale counts work for them, and their
 * capacities (`FrameCapacities.lights`, `lodGroups`) are written at `frame_begin`. Each costs nothing until something
 * reserves or allocates from it (`Handles.ts`, "Tables asked for on demand"): a game without lights or LOD groups
 * sends the frame it always sent.
 *
 * **Layout revision 11's row tables** (21 skin instances, 23 static blocks, 24 cluster models, 25 cluster pages, 26
 * crowd archetypes, 28 terrains, 30 terrain details, 31 lightmaps) are tables on demand the same way, their capacities
 * in the `FrameCapacities` fields of their `Capacities` names; their rows are marked written with
 * `MeshWriter.markWritten`. The revision's lists (22, 27, 29) have no handles and are not row tables here.
 *
 * **A stage a feed asks for** ({@link CoreHost.requestStages}): the revision 7 frame flags `LOD_SELECT`, `OCCLUSION`,
 * `LIGHTS` and `LOCAL_CASTERS` are set in the frame's `FrameSettings.flags` when a feed asked for them since the last
 * `beginFrame`, and only while `extraction` is on. Nothing else sets them.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import {
  CAPACITIES,
  CASTER,
  CORE_CONFIG,
  FRAME_FLAGS,
  FRAME_SETTINGS,
  INSTANCE,
  MOVED,
  PASS_RANGE,
  PLAN_FLAGS,
  PLAN_SUMMARY,
  STATUS_NOT_INITIALISED,
  STATUS_OK,
  TABLE_CLUSTER_MODEL,
  TABLE_CLUSTER_PAGE,
  TABLE_CROWD_ARCHETYPE,
  TABLE_DECAL,
  TABLE_FIELD_INSTANCE,
  TABLE_FOG_VOLUME,
  TABLE_DRAWABLE,
  TABLE_LIGHT,
  TABLE_LIGHTMAP,
  TABLE_LOD_GROUP,
  TABLE_PROBE,
  TABLE_SKIN_INSTANCE,
  TABLE_STATIC_BLOCK,
  TABLE_TERRAIN,
  TABLE_TERRAIN_DETAIL,
  WIRE_HEADER,
  type TableViews,
  TIER_FLAGS,
} from "./abi";
import { CoreMemory, ROW_TABLE_IDS, type CoreBuild, type CoreCalls, type CoreDevice, type CoreTable, type RowTableId } from "./CoreMemory";
import { coreReport, PLAN_STAGES, type CoreReport } from "./coreReport";
import { clearEnvironment, writeEnvironment, type EnvironmentInputs } from "./environment/environmentInputs";
import { clearFog, writeFog, type FogInputs } from "./fog/fogInputs";
import type { CoreFeed, CorePart } from "./feeds";
import { FrameRecords } from "./frameRecords";
import type { MutableFrameStats } from "../frameStats";
import { DrawableWriter } from "./DrawableWriter";
import { renderCoreSwitches } from "./flags";
import { Handles } from "./Handles";
import { ImportSlots } from "./ImportSlots";
import { loadKernelTexts } from "./kernelTexts";
import { MeshWriter } from "./MeshWriter";
import { Palettes } from "./Palettes";
import { Queries } from "./Queries";
import { Results, type CoreDiagnostics } from "./Results";
import type { RingVisitor } from "./rings";
import { Transforms } from "./Transforms";
import { ViewRequests, type PlannedViews, type ViewRequest } from "./ViewRequests";

export type { CoreDiagnostics } from "./Results";
export type { CoreDevice } from "./CoreMemory";

/**
 * What a frame may hold (`Capacities`, `proof-layouts.md` 2.8). For the row tables (`drawables` to `materials`) the
 * number is the **objects** the writers hold or will make this frame; the host adds the rows it needs beside them.
 * For the rest it is rows: `views × visSlots` view inputs, `ranges` pass ranges, `casters` caster rows and moved
 * entries, `instances` instance-stream entries. A capacity never goes down: the host keeps the largest it was given.
 */
export interface FrameCapacities {
  drawables: number;
  batches: number;
  meshes: number;
  submeshes: number;
  materials: number;
  views: number;
  passes: number;
  cascades: number;
  visSlots: number;
  instances: number;
  ranges: number;
  casters: number;
  arenaBytes: number;
  logRows: number;
  /**
   * The light table (14, layout revision 6) and the LOD group table (19, revision 7): row tables, asked for on demand
   * (`Handles.ts`). Once something reserved or allocated from the table, the number is its **objects**, as for
   * `drawables`; until then no handle supply counts it and it reaches the core as rows, as the layout names it. Either
   * way the table holds at least the largest number a frame gave. Absent or 0, and nothing reserved or allocated: the
   * table has no row.
   */
  lights?: number;
  lodGroups?: number;
  /** The probe table (15, layout revision 6), on demand with the same meaning. */
  probes?: number;
  /**
   * Layout revision 11's row tables, asked for on demand as `lights` and `lodGroups` are, with the same meaning: skin
   * instances (21), static blocks (23), cluster models (24), cluster pages (25), crowd archetypes (26), terrains (28),
   * terrain details (30) and lightmaps (31). Absent or 0, and nothing reserved or allocated: the table has no row.
   */
  skinInstances?: number;
  staticBlocks?: number;
  clusterModels?: number;
  clusterPages?: number;
  crowdArchetypes?: number;
  terrains?: number;
  terrainDetails?: number;
  lightmaps?: number;
  /** Layout revision 15's row tables, the decals (32) and the distance field's instances (33), on demand with the same meaning. */
  decals?: number;
  fieldInstances?: number;
  /** Layout revision 6's fog volumes (16), on demand with the same meaning. */
  fogVolumes?: number;
  /**
   * Layout revision 11's lists, written whole each frame from row 0 (no handles): the rows the morph weight list (22),
   * the crowd agent list (27) and the terrain patch list (29) may hold, kept at the largest asked as the other lists
   * are. Absent or 0: the list has no row. The rows written this frame are `FrameInputs.morphWeightCount`,
   * `crowdAgentCount` and `terrainPatchCount`.
   */
  morphWeights?: number;
  crowdAgents?: number;
  terrainPatches?: number;
  /**
   * Layout revision 7: joints the skin palette arena holds (task B8, beside what `palettes` lays out), kept at the
   * largest asked as the lists are; absent or 0 unless a caller reserves them.
   */
  paletteJoints?: number;
}

/**
 * What {@link CoreHost.executeGroup} returned. One object, filled again by every call; `done` is a view of the core's
 * memory and holds as the lists do, until the next call on the may-grow list.
 */
export interface GroupResult {
  /** The core's status: `STATUS_OK`, `STATUS_PARTIAL`, `STATUS_NOT_READY`; any other (before C2, `STATUS_NOT_IMPLEMENTED`, or `STATUS_NO_DEVICE` without a device): nothing was drawn. */
  status: number;
  /** The masks block's `done` bit set: bit `i`, the group's `i`-th pass row in row order, which the core encoded. */
  done: Uint32Array;
  /** Milliseconds the call took on this thread, as the host times it (ruling R63). */
  ms: number;
}

/** What a frame is (`FrameSettings`, `proof-layouts.md` 2.8), but its flags: the host sets those from the switches. */
export interface FrameInputs extends EnvironmentInputs, FogInputs {
  /**
   * The frame's number: one more than the frame's before, in frames the core is given one after another. The kinds plan
   * once a number, and what is kept from a frame is of the frame before only if its number is the one before.
   */
  frame: number;
  /** Seconds since the last frame. */
  dt: number;
  /** Seconds: the game's clock (`Time.time`: scaled by the time scale, still while the game is paused). The shaders' time. */
  time: number;
  /**
   * Seconds: the clock the core's crossfades advance by (`FrameSettings.fade_time`, layout revision 14; K68), which
   * nothing else reads. Real time, so a fade takes its seconds in a paused game and at any time scale
   * ({@link FrameClock.fade}). It starts at 0 and only grows. Unset, negative or not a number: {@link time} as it
   * stands once the feeds have prepared (a caller that gave no fade clock: Babylon's hybrid frame, whose feed writes
   * its own into `time`).
   */
  fadeTime?: number;
  /**
   * Rows of the view, pass and cascade-view tables written this frame, from row 0. A feed that writes rows takes the
   * count as its first row and adds its own, so feeds that run later write after it.
   */
  viewCount: number;
  passCount: number;
  cascadeCount: number;
  /** The frame's render origin in world space, which the writers have already subtracted: x, y, z. */
  readonly renderOrigin: Float64Array;
  /** How many frames a moved caster stays "moving". */
  settleFrames: number;
  /** Have the core read every live row as written this frame (`FRAME_FLAGS.FULL_RESYNC`). */
  fullResync: boolean;
  /**
   * The tier's fields the LOD stage reads with `LOD_SELECT` (layout revision 7; task B23's `LodWriter.frame` sets them
   * in a feed's `prepare`): the LOD bias (0 is read as 1), the first level, the shadow distance in metres, and bits of
   * `TIER_FLAGS`. Unset, 0. The host clears them before each frame's `prepare`.
   */
  lodBias?: number;
  /** The share of the canvas' size each way its cameras are drawn at, over 0 to 1 (default 1): the anti-aliasing makes the picture the canvas' size again. */
  drScaleMax?: number;
  /** What every material's textures are read by past their level, added to what a view takes for being drawn smaller (default 0). */
  textureMipBias?: number;
  lodFirstLevel?: number;
  shadowDistance?: number;
  tierFlags?: number;
  /**
   * The tier's shadow values (layout revision 10; the light rows' `prepare` sets them, `core/frame/lightRows.ts`): the
   * shadow map size as a power of two (0: no shadows), the cascades, the most cascaded lights, the split blend, the
   * cascade blend share and the small-caster threshold. Unset, 0 (the core reads 0.8 and 0.1 for a lambda and a blend
   * of 0). `shadowQuality` is one of `SHADOW_QUALITY_*`, the tier's `shadows`: 0, off, and the plan writes no
   * shadow row whatever the others hold. The host clears them before each frame's `prepare`.
   */
  shadowQuality?: number;
  shadowMapLog2?: number;
  shadowCascades?: number;
  cascadedLights?: number;
  cascadeLambda?: number;
  cascadeBlend?: number;
  shadowCasterThreshold?: number;
  /**
   * The tier's fields the occlusion stage reads with `OCCLUSION` (layout revision 7; task B25's `occlusionTier` sets
   * them in a feed's `prepare`): the occlusion buffer's size setting, the occluder triangle budget, and how many views
   * occlude. Unset, 0. The host clears them before each frame's `prepare`.
   */
  occlusionBuffer?: number;
  occluderBudget?: number;
  occlusionViews?: number;
  /**
   * Rows of layout revision 11's lists written this frame, from row 0: the morph weights (table 22), the crowd agents
   * (27) and the terrain patches (29), each within its capacity (`FrameCapacities.morphWeights`, `crowdAgents`,
   * `terrainPatches`). A feed that writes rows takes the count as its first row and adds its own, as for the views.
   * Unset, 0. The host clears them before each frame's `prepare`.
   */
  morphWeightCount?: number;
  crowdAgentCount?: number;
  terrainPatchCount?: number;
  /**
   * The terrain details' wind this frame (task D17a part 2; `FrameSettings.detail_wind` and `detail_pulse`): its
   * direction x and z (a unit vector in the ground plane), its strength and its turbulence, and the gusts a second.
   * Set by the details' writer in its `prepare` (`frame/terrainDetails.ts`). Unset, 0: still air. The host clears them
   * before each frame's `prepare`.
   */
  detailWind?: ArrayLike<number> | undefined;
  detailPulse?: number;
  /**
   * The side of the light atlas's square of cookies in texels (layout revision 15; task D9b): the tier's `cookieAtlas`
   * while a light has a cookie, set by the light rows' `prepare`. Unset, 0: no cookie. The host clears it before each
   * frame's `prepare`.
   */
  cookieAtlasSize?: number;
  /**
   * What the many lights run at (layout revision 15; task D8c2): one of `MANY_LIGHTS_*`, set with
   * `TIER_FLAGS.MANY_LIGHTS` by their writer's `prepare` (`frame/manyLightRows.ts`). Unset, 0: off. The host clears it
   * before each frame's `prepare`.
   */
  manyLights?: number;
  /**
   * The frame's records (`frameRecords.ts`): the sky, the clouds, a view's ambient occlusion, the virtual shadow maps,
   * global illumination, the light atlases' rows. A feature's writer adds its own in its `prepare`; one that is not there
   * is off. The host's own settings always have it, empty before each frame's `prepare`. Unset: none.
   */
  readonly records?: FrameRecords;
}

/** What `frame` is told of the frame: the rest of `FrameInputs` is the feeds'. */
export interface FrameClock {
  /**
   * The frame's number (`FrameInputs.frame`). A surface that draws a World with the core counts its own frames, and does
   * not give `Time.frameCount`: that stands still in a World drawn and not stepped.
   */
  readonly frame: number;
  readonly dt: number;
  /** The game's clock, in seconds (`Time.time`). */
  readonly time: number;
  /**
   * The fade clock, in seconds: what an LOD crossfade the core selects advances by (K68). A surface that draws a
   * World with the core counts it itself, once a frame drawn (the World's real time, a 60th of a second for a frame it
   * did not move in), as `frame/CoreSurface.ts` (which says why not the visibility service's) and `worker/WorkerSurface.ts` do. It
   * starts at 0 and only grows. Unset (or negative): the settings' `time` as the feeds leave it
   * (`FrameInputs.fadeTime`).
   */
  readonly fade?: number;
  /** The frame's render origin in world space: x, y, z. */
  readonly origin: ArrayLike<number>;
  /**
   * The frame's clear colour (`FrameSettings.clear_color`: r, g, b in sRGB, 0 to 1): the project's background, which a
   * camera with no background of its own is cleared to. Unset, black.
   */
  readonly clearColor?: ArrayLike<number>;
}

/** What `plan` returned (`PlanSummary`). One object, filled again by every `plan`. */
export interface PlanResult {
  frame: number;
  /** `frame_begin` was refused: the frame was skipped, no stage ran and the lists are empty (R35). */
  refused: boolean;
  /** The plan read every live row as written. */
  fullResync: boolean;
  viewCount: number;
  passCount: number;
  rangeCount: number;
  instanceCount: number;
  casterCount: number;
  movedCount: number;
  /**
   * The frame's draws and their triangles (every instance counted). The plan's count of the lists' draws; on the core
   * frame, after `executeFrame`, the device draws every pass of the frame issued (task S1), read again from the summary
   * then.
   */
  drawCalls: number;
  triangles: number;
  /** Microseconds of each stage of the plan, in `PLAN_STAGES`' order (`coreReport.ts`): log, bounds, cull, lists, streams, casters, then the six after. */
  readonly stageUs: Uint32Array;
  /** Microseconds of the cascade planner, in none of the stages. */
  passUs: number;
}

/**
 * One of the core's lists after `plan`: its first `count` rows are this frame's, in `columns` (one typed array a
 * column). It holds until the next call on the core's may-grow list (the next `beginFrame` at the latest) or the
 * next growth of the memory; the object is the host's and is filled again by the next call.
 */
export interface CoreList<T extends CoreTable> {
  count: number;
  columns: TableViews<T>;
}

/**
 * Why {@link CoreHost.create} refused: another host has the page's one core. `released` settles when that host is
 * disposed: the one refused asks again then.
 */
export class CoreBusyError extends Error {
  constructor(readonly released: Promise<void>) {
    super("The render core is already in use: its module holds one core, so one renderer a page has it. It is free again when that renderer's host is disposed.");
    this.name = "CoreBusyError";
  }
}

/** The `FrameCapacities` field of each row table, by id: the `Capacities` field of the same name. */
const ROW_FIELDS: Readonly<Record<RowTableId, RowField>> = {
  1: "drawables",
  2: "batches",
  3: "meshes",
  4: "submeshes",
  5: "materials",
  [TABLE_LIGHT]: "lights",
  [TABLE_PROBE]: "probes",
  [TABLE_LOD_GROUP]: "lodGroups",
  [TABLE_SKIN_INSTANCE]: "skinInstances",
  [TABLE_STATIC_BLOCK]: "staticBlocks",
  [TABLE_CLUSTER_MODEL]: "clusterModels",
  [TABLE_CLUSTER_PAGE]: "clusterPages",
  [TABLE_CROWD_ARCHETYPE]: "crowdArchetypes",
  [TABLE_TERRAIN]: "terrains",
  [TABLE_TERRAIN_DETAIL]: "terrainDetails",
  [TABLE_LIGHTMAP]: "lightmaps",
  [TABLE_DECAL]: "decals",
  [TABLE_FIELD_INSTANCE]: "fieldInstances",
  [TABLE_FOG_VOLUME]: "fogVolumes",
};
/** The row tables' `FrameCapacities` fields. */
type RowField = "drawables" | "batches" | "meshes" | "submeshes" | "materials" | "lights" | "probes" | "lodGroups" | "skinInstances" | "staticBlocks" | "clusterModels" | "clusterPages" | "crowdArchetypes" | "terrains" | "terrainDetails" | "lightmaps" | "decals" | "fieldInstances" | "fogVolumes";
/** The length of an array by row table id. */
const BY_ID = ROW_TABLE_IDS[ROW_TABLE_IDS.length - 1] + 1;
/**
 * The frame flags a feed may ask for ({@link CoreHost.requestStages}): the stages of layout revision 7, and revision
 * 11's GPU instance cull (task F25), which only a core frame is given ({@link CORE_FRAME_STAGES}).
 */
const STAGE_FLAGS = FRAME_FLAGS.LOD_SELECT | FRAME_FLAGS.OCCLUSION | FRAME_FLAGS.LIGHTS | FRAME_FLAGS.LOCAL_CASTERS | FRAME_FLAGS.GPU_CULLING;
/** The stages the core reads on its own frame only: a hybrid frame is never sent them, asked or not. */
const CORE_FRAME_STAGES = FRAME_FLAGS.GPU_CULLING;
const LIST_FIELDS = ["views", "passes", "cascades", "visSlots", "instances", "ranges", "casters", "arenaBytes"] as const;
/** Layout revision 11's lists (tables 22, 27, 29): the `FrameCapacities` field of each, and the `FrameInputs` field of its rows this frame. */
const LATER_LISTS = [["morphWeights", "morphWeightCount"], ["crowdAgents", "crowdAgentCount"], ["terrainPatches", "terrainPatchCount"]] as const;
const PARTS: readonly CorePart[] = ["extraction", "casterFeed", "cascades"];

/** What a part's task is called in the proof's plan, and what happens while its feed is not built. */
const TASK: Record<CorePart, string> = { extraction: "P5", casterFeed: "P4c", cascades: "P7b" };
const WHAT: Record<CorePart, string> = {
  extraction: "the core plans the frame's lists and nothing draws from them",
  casterFeed: "the virtual shadow maps keep their own caster table",
  cascades: "the renderer draws the cascades itself",
};

/**
 * A build's one place for a host, kept for the owner of a host that went ({@link CoreHost.disposeKeeping}) until it has
 * made the next with it (`CoreHostOptions.place`) or gives it back.
 */
export interface KeptPlace {
  /** Gives the place back: whoever waits for it (`CoreBusyError.released`) is told. Nothing once a host was made with it. */
  release(): void;
}

/** A build's place: its host (a build's module holds one core) or whom it is kept for, and what settles when it is free. */
interface Place {
  current: CoreHost | null;
  kept: KeptPlace | null;
  released: Promise<void> | null;
  release: (() => void) | null;
}

const EMPTY_PLACE = (): Place => ({ current: null, kept: null, released: null, release: null });
const places: Record<CoreBuild, Place> = { gpu: EMPTY_PLACE(), null: EMPTY_PLACE(), page: EMPTY_PLACE() };

/** `place` is free: whoever waits for it is told. */
function free(place: Place): void {
  place.current = place.kept = place.released = null;
  const done = place.release;
  place.release = null;
  done?.();
}

/**
 * A host found dead as another is asked for: its owner starts it again, which keeps the place (`CoreHostOptions.died`),
 * or it holds nothing any more, and its place is given back whether or not its owner has noticed.
 */
function reclaim(place: Place): void {
  const host = place.current;
  if (!host?.dead) return;
  if (host.died) host.died();
  else host.dispose();
}

/**
 * How often, and how many times, a device attach that has not answered is looked at ({@link CoreHost.attachDevice}): a
 * quarter of a second, and ten seconds in all. What the module awaits in an attach is only its own device handed back to
 * it (`render-wgpu/src/web.rs`: the owner requested the device before, and pipelines are made after), so an attach that
 * works answers within a few of the page's tasks; ten seconds is what the page gives a silent worker (`worker/pacing.ts`'
 * `HANG_MS`), and half of what it gives one to start (`WorkerSurface.ts`), so a worker says why before it is given up.
 * The looks are counted, not the time: a page that was blocked, throttled or asleep waits for longer, never shorter.
 */
const ATTACH_LOOK_MS = 250, ATTACH_LOOKS = 40;
/** `mesh_commit`'s answer of a mesh a device refused for good (`render-wasm`'s `MESH_REFUSED_FOR_GOOD`). */
const REFUSED_FOR_GOOD = 2;
/** `mesh_commit`'s answers of a mesh whose memory the device has yet to vouch for, and had not (`MESH_WAITS`, `MESH_LOST`). */
const MESH_WAITS = 3, MESH_LOST = 4;

/**
 * What became of a mesh's last bytes in the core that draws, in {@link CoreHost.meshAnswer}'s words, as the page host of a
 * World drawn in a worker is told it; and `"sent"`: they are on their way there.
 */
export type MeshWord = "sent" | "waits" | "taken" | "lost" | "refused";

/** How a host is made ({@link CoreHost.create}). */
export interface CoreHostOptions {
  /**
   * The module's build, as a backend (`CoreMemory.ts`'s {@link CoreDevice}): `"gpu"` (the default) attaches a
   * `GPUDevice` ({@link CoreHost.attachDevice}); `"null"` the recording device ({@link CoreHost.attachNullDevice}), for
   * unit tests and headless runs. Each build has its own core, so a host of each may live at once.
   */
  readonly device?: CoreBuild;
  /**
   * The host serves the core frame (ADR 0834, `Graphics.renderCore.frame`; `frame/CoreSurface.ts`), which draws the
   * whole frame itself, rather than Babylon's: the three hybrid switches (`extraction`, `casterFeed`, `cascades`) are
   * then ignored, as ADR 0834 decision 6 has it: no frame flag is set from them and no missing feed of theirs is said.
   * The core frame's own flag (layout revision 8, task C16) is set here once declared. Default false.
   */
  readonly wholeFrame?: boolean;
  /**
   * Task W1: the host's frames end with the worker's packet in place of `plan` (`packet_pack` into the frame arena;
   * `render_core::scene::packet`): the page's core of a core frame drawn in a worker (`worker/pageFrame.ts`), whose
   * worker plans. A frame's summary then holds its number and whether it was refused, nothing planned; no feed
   * applies; {@link CoreHost.packetLength} says how long the packet is. Default false.
   */
  readonly packets?: boolean;
  /**
   * Task FX17: the owner starts its core again when the module's instance dies. Called when another host is asked for
   * while this one is dead and its owner has not noticed yet; the owner then takes it up as it does when it notices
   * ({@link CoreHost.disposeKeeping}). Without it a dead host's place goes to whoever asks.
   */
  readonly died?: () => void;
  /**
   * Task FX23: takes each line the host would warn of for an error of the core's (`Results.readErrors`), in place of the
   * console: a core in a worker hands them to its page, which knows its materials by name.
   */
  readonly warn?: (text: string) => void;
  /**
   * Task FX25 (Q13, Q20; Q34), the page host of a World drawn in a worker: what became of mesh `mesh`'s last bytes in
   * the core that draws, which {@link CoreHost.meshCommit} and {@link CoreHost.meshAnswer} then answer with in place of
   * this module, which has no device.
   */
  readonly meshTaken?: (mesh: number) => MeshWord;
  /** Task FX17: the place kept for this owner when its last host went ({@link CoreHost.disposeKeeping}); spent by a host made with it. */
  readonly place?: KeptPlace;
}

/** See the file's header. */
export class CoreHost {
  /**
   * Loads the module if nothing has yet, and makes the core. `feeds` is the list the host runs every frame, in
   * order, as it then is: it is not copied, so a feed may join or leave between frames. The feeds in it by now are
   * asked to load their own code first (`CoreFeed.load`), so they run from the host's first frame. Rejects when a
   * feed's load does, with a {@link CoreBusyError} while another host lives, when the module does not match this
   * engine's layout, and when the core refuses to start. `options.device` chooses the module's build.
   */
  static async create(feeds: readonly CoreFeed[], options: CoreHostOptions = {}): Promise<CoreHost> {
    const device = options.device ?? "gpu";
    const place = places[device];
    const keptForAnother = (): boolean => place.kept !== null && place.kept !== options.place;
    // Before the module is asked for: a build whose instance is dead gets its next one here, which is the owner's to ask
    // for while it starts again.
    reclaim(place);
    if (place.current?.dead || keptForAnother()) throw new CoreBusyError(place.released!);
    // The module and the feeds' code load side by side; once loaded, each is a settled promise, so a host made again
    // waits for no task.
    const loads: Promise<void>[] = [];
    for (let i = 0; i < feeds.length; i++) {
      const load = feeds[i]!.load?.();
      if (load) loads.push(load);
    }
    for (let retried = false; ; retried = true) {
      const [memory] = await Promise.all([CoreMemory.load(device), ...loads]);
      reclaim(place);
      if (place.current || keptForAnother()) throw new CoreBusyError(place.released!);
      let status: number;
      try {
        status = startCore(memory);
      } catch (err) {
        // The instance was broken before this host: a callback threw in it after the last one went, which nothing saw
        // (task FX17). It is known to be dead now, and the build's next instance is asked for, once.
        if (!memory.dead || retried) throw err;
        continue;
      }
      if (status !== STATUS_OK) throw new Error(`The render core did not start: core_init returned status ${status}.`);
      place.kept = null; // spent: whoever waits goes on waiting, for this host's end
      place.released ??= new Promise((done) => (place.release = done));
      return (place.current = new CoreHost(feeds, memory, device, options.wholeFrame === true, options.packets === true, options.died ?? null, options.meshTaken ?? null, options.warn));
    }
  }

  /** The scene's rows: tables 1 to 5. */
  readonly meshes: MeshWriter;
  /**
   * Task B2: a mesh renderer's drawable row as column writes (`DrawableWriter.ts`), made with {@link transforms} and
   * {@link palettes} as its two parts.
   */
  readonly drawables: DrawableWriter;
  /**
   * Task B12: the drawables' transform columns from the ECS, origin-relative `f32` (`Transforms.ts`); the writer's
   * transform part. What the writer calls of it does what the proof does until B12; its own methods throw until then.
   */
  readonly transforms: Transforms;
  /**
   * Task B8: the skin palette arena (`Palettes.ts`, `Capacities.palette_joints`, `skin_palette_ptr`); the writer's
   * palette part. What the writer calls of it writes nothing until B8, and its `joints` (which `beginFrame` writes in
   * the capacities) is 0; its own methods throw until then.
   */
  readonly palettes: Palettes;
  /** Task B10: the live queries, ray, bounds, rect and `castRaysDown` (`Queries.ts`). They throw until B10 fills them. */
  readonly queries: Queries;
  /** The capacities `frame` hands the feeds: zero at the start of each frame. */
  readonly capacities: FrameCapacities = noCapacities();
  /** The settings `frame` hands the feeds. */
  /** The frame's clear colour as `frame` was told it (`FrameClock.clearColor`); black before the first. */
  private readonly clearColor = new Float32Array(3);
  readonly settings: FrameInputs = { frame: 0, dt: 0, time: 0, fadeTime: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false, records: new FrameRecords() };
  /**
   * What the last `beginFrame` asked the core for, which is what the tables hold from then on (a refused frame
   * aside): the **rows** of each row table (the objects asked, the pool, the rows the core has yet to take back, and
   * row 0), and each list's capacity as asked, which is the largest any frame gave. A feed that places rows by a
   * capacity reads it here: view `v`'s inputs start at row `v × sent.visSlots`.
   */
  readonly sent: Readonly<FrameCapacities> = noCapacities();
  /**
   * Devices the core was given ({@link attachDevice} and {@link attachNullDevice} that answered OK): 1 after the first,
   * one more with each replacement of a lost device. The core forgets everything of the device before at each, and keeps
   * no mesh or texture bytes (`api-and-models.md` §5.4), so a writer that handed it bytes compares this with the count
   * it last sent them under and, when it moved, hands them over again (task F7: `frame/worldRows.ts`' meshes,
   * `frame/materialTextures.ts`' levels).
   */
  get deviceAttaches(): number {
    return this.attaches;
  }

  /**
   * Task W11, the page host of a World drawn in a worker: the core that draws this host's rows is on another device (a
   * device replaced in the worker, or a worker started again), so {@link deviceAttaches} moves as for an attach here and
   * the writers hand their bytes over again.
   */
  deviceReplacedElsewhere(): void {
    if (!this.disposed) this.attached();
  }

  /**
   * Calls `heard` after each device the core is given from here on, once {@link deviceAttaches} has moved: for what
   * holds things of the device and has no step of the frame to compare that count in (the host's passes,
   * `frame/hostPasses.ts`, which make their buffers and declare their passes again). The row writers compare the
   * count in their own step instead. Returns what stops it. A listener's throw is said on the console and the others
   * still hear.
   */
  onDeviceAttached(heard: () => void): () => void {
    this.attachHeard.push(heard);
    return () => {
      const at = this.attachHeard.indexOf(heard);
      if (at >= 0) this.attachHeard.splice(at, 1);
    };
  }

  /** A device was given to the core (or to the worker's): the count moves, then the listeners hear. */
  private attached(): void {
    this.attaches++;
    const heard = this.attachHeard;
    for (let i = 0; i < heard.length; i++) {
      try {
        heard[i]!();
      } catch (err) {
        console.error("[myco] The render core's device was replaced, and something that makes its part again threw:", err);
      }
    }
  }

  private readonly attachHeard: (() => void)[] = [];
  private attaches = 0;
  /** The limits of the `GPUDevice` the core was last given ({@link deviceLimit}); null: none known. */
  private limits: Readonly<Record<string, unknown>> | null = null;
  private disposed = false;
  private refused = false;
  /** The write window was opened since the last `plan` (ruling R55): by `frame_open`, or by a `frame_begin` that returned Ok. */
  private opened = false;
  /** The parts whose missing feed was already said. */
  private readonly partsSaid = new Set<CorePart>();
  /** The row tables' handle supply. */
  private readonly handles: Handles;
  /** The rings and the diagnostics record. */
  private readonly results: Results;
  /** The frame's view requests and the views planned from them (task B16). */
  private readonly views: ViewRequests;
  /** The texture import slots (task B20). */
  private readonly slots: ImportSlots;
  /** The largest capacity asked so far of each of `LIST_FIELDS`, and of the logs. */
  private readonly asked = new Uint32Array(LIST_FIELDS.length);
  private logRows = 0;
  /** By row table id: the largest number a frame gave in its `FrameCapacities` field. */
  private readonly largest = new Float64Array(BY_ID);
  private askedPaletteJoints = 0;
  /** The largest capacity asked so far of each of `LATER_LISTS`. */
  private readonly askedLater = new Uint32Array(LATER_LISTS.length);
  /** The stages feeds asked for since the last `beginFrame` ({@link requestStages}): bits of `STAGE_FLAGS`. */
  private stages = 0;
  /** What {@link executeGroup} returns, filled again by each call. */
  private readonly group: GroupResult = { status: 0, done: new Uint32Array(0), ms: 0 };
  /**
   * By row table id: the objects the loaders said they are about to make since the last `frame_begin` that returned Ok
   * ({@link reserve}), all of which the table must have room for beside what is held; and whether the reserve waits for
   * the next `beginFrame` because the write window was open when it was asked.
   */
  private readonly reserving = new Float64Array(BY_ID);
  private readonly reserveWaits = new Uint8Array(BY_ID);

  private readonly summary: PlanResult = { frame: 0, refused: false, fullResync: false, viewCount: 0, passCount: 0, rangeCount: 0, instanceCount: 0, casterCount: 0, movedCount: 0, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(PLAN_STAGES.length), passUs: 0 };
  private readonly ranges: CoreList<typeof PASS_RANGE>;
  private readonly instances: CoreList<typeof INSTANCE>;
  private readonly casters: CoreList<typeof CASTER>;
  private readonly moved: CoreList<typeof MOVED>;

  private constructor(
    /** The feeds this host runs, in order: the list it was made with, as it now is. */
    readonly feeds: readonly CoreFeed[],
    /** The module and the tables' views. */
    readonly memory: CoreMemory,
    /** The module's build this host's core runs on: which attach gives it a device. */
    readonly device: CoreBuild,
    /** The host serves the core frame and ignores the hybrid switches (`CoreHostOptions.wholeFrame`). */
    private readonly wholeFrame: boolean,
    /**
     * The host's frames end with the worker's packet (`CoreHostOptions.packets`): its module is the page's, which
     * plans nothing, so what only a planning module takes (occluder declarations) is not sent to it.
     */
    readonly packets: boolean,
    /** What tells the owner of this host's death when another host finds it (`CoreHostOptions.died`); null: nobody asked. */
    readonly died: (() => void) | null,
    /** Whether the core that draws this host's rows took a mesh (`CoreHostOptions.meshTaken`); null: this one draws them. */
    private readonly meshTaken: ((mesh: number) => MeshWord) | null,
    warn: ((text: string) => void) | undefined,
  ) {
    this.warn = warn ?? console.warn;
    this.meshes = new MeshWriter(memory, this.open);
    this.handles = new Handles(memory);
    this.results = new Results(memory, warn);
    this.views = new ViewRequests(memory);
    this.slots = new ImportSlots(memory);
    this.transforms = new Transforms(memory, this.meshes);
    this.palettes = new Palettes(memory, this.meshes);
    this.queries = new Queries(memory);
    this.drawables = new DrawableWriter(memory, this.meshes, this.handles, { transforms: this.transforms, palettes: this.palettes });
    this.ranges = { count: 0, columns: memory.views(PASS_RANGE) };
    this.instances = { count: 0, columns: memory.views(INSTANCE) };
    this.casters = { count: 0, columns: memory.views(CASTER) };
    this.moved = { count: 0, columns: memory.views(MOVED) };
  }

  /**
   * One frame of the core: the feeds prepare, `frame_begin`, the feeds write, `plan`, the feeds read. A part whose
   * switch is on and has no feed says once that it is not built. Returns the plan's summary.
   *
   * **A feed that throws.** The frame is taken as one the core refused: no feed applies it (one that already did is
   * told by the summary, `refused`, which its caller reads), so the renderer draws it whole without the core, and the
   * next frame tries again. What threw is said once a feed, never swallowed. A throw while the feeds write still
   * closes the write window with `plan`, as a refused `frame_begin` does, so the next frame starts from a planned one.
   *
   * **A core call that throws or traps** (task FX13) is not a feed's throw: the instance is dead ({@link dead}), and
   * what came out of the module is thrown on to the caller, from this and from every other method that asks the module.
   */
  frame(clock: FrameClock): PlanResult {
    const c = this.capacities, s = this.settings;
    this.packed = 0;
    c.drawables = c.batches = c.meshes = c.submeshes = c.materials = 0;
    c.views = c.passes = c.cascades = c.visSlots = c.instances = c.ranges = c.casters = c.arenaBytes = c.logRows = 0;
    c.lights = c.probes = c.lodGroups = c.paletteJoints = 0;
    c.morphWeights = c.crowdAgents = c.terrainPatches = 0;
    s.morphWeightCount = s.crowdAgentCount = s.terrainPatchCount = 0;
    s.detailWind = undefined;
    s.detailPulse = 0;
    s.cookieAtlasSize = s.manyLights = 0;
    s.records!.clear();
    clearEnvironment(s);
    clearFog(s);
    c.skinInstances = c.staticBlocks = c.clusterModels = c.clusterPages = c.crowdArchetypes = c.terrains = c.terrainDetails = c.lightmaps = c.decals = c.fieldInstances = c.fogVolumes = 0;
    s.frame = clock.frame;
    s.dt = clock.dt;
    s.time = clock.time;
    // The fade clock, or -1 for none given: `time` as the feeds leave it, read when the settings are written. Two
    // stores and no value chosen between two (`a ? b : c`, `??`): a fraction that meets another at a join is a heap
    // number a frame in the middle tier's code (`CoreMemory.allocation.test.ts` found it so).
    s.fadeTime = -1;
    const fade = clock.fade!;
    if (fade >= 0) s.fadeTime = fade;
    s.viewCount = s.passCount = s.cascadeCount = s.settleFrames = 0;
    s.fullResync = false;
    s.lodBias = s.lodFirstLevel = s.shadowDistance = s.tierFlags = 0;
    s.drScaleMax = 1;
    s.textureMipBias = 0;
    s.occlusionBuffer = s.occluderBudget = s.occlusionViews = 0;
    s.shadowQuality = s.shadowMapLog2 = s.shadowCascades = s.cascadedLights = s.cascadeLambda = s.cascadeBlend = s.shadowCasterThreshold = 0;
    for (let i = 0; i < 3; i++) s.renderOrigin[i] = clock.origin[i]!;
    for (let i = 0; i < 3; i++) this.clearColor[i] = clock.clearColor?.[i] ?? 0;
    const feeds = this.feeds;
    let i = 0;
    try {
      for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.prepare(this, c, s);
    } catch (err) {
      this.feedThrew(feeds[i]!, "prepare", err);
      // Stages are asked for one frame: this one never began, and its requests go with it.
      this.stages = 0;
      this.summary.refused = true;
      return this.summary;
    }
    if (!this.wholeFrame) for (let p = 0; p < PARTS.length; p++) if (renderCoreSwitches[PARTS[p]!] && !has(feeds, PARTS[p]!)) this.notBuilt(PARTS[p]!);
    let threw = false;
    if (this.beginFrame(c, s)) {
      try {
        for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.write(this);
      } catch (err) {
        this.feedThrew(feeds[i]!, "write", err);
        threw = true;
      }
    }
    const summary = this.packets ? this.pack() : this.plan();
    if (threw) summary.refused = true;
    else if (!summary.refused && !this.packets) {
      try {
        for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.apply(this, summary);
      } catch (err) {
        this.feedThrew(feeds[i]!, "apply", err);
        summary.refused = true;
      }
    }
    return summary;
  }

  /** The feeds whose throw was already said ({@link frame}). */
  private readonly feedsSaid = new Set<CoreFeed>();

  /** Says once for `feed` that it threw `err` in `step`, and that the frame is drawn without the core. */
  private feedThrew(feed: CoreFeed, step: string, err: unknown): void {
    // A throw out of a dead instance is not the feed's (task FX13): the frame cannot go on, and the host's owner, which
    // catches this, says the death once and makes another host.
    if (this.memory.dead) throw err;
    if (this.feedsSaid.has(feed)) return;
    this.feedsSaid.add(feed);
    const what = feed.part === null ? "feed of the scene's rows" : `${feed.part} feed`;
    console.error(`[myco] the render core's ${what} threw in its ${step} step: the frame is drawn without the core, which tries again the next frame. Said once for this feed:`, err);
  }

  /**
   * `frame_begin`: reserves the tables for `capacities` and starts the frame `settings` describes. Rows are made from
   * here until `plan`; rows that exist may have been written since the last `plan` (the write window), and what was
   * written is kept. False when the core refused the frame, for its memory (R35) or for any other reason (the
   * error ring says which, and it is warned of): the frame is skipped, nothing was touched, and no row should be
   * written until a later `beginFrame` returns true. Either way the tables may have moved: views taken before this
   * call are not the tables' any more.
   */
  beginFrame(capacities: FrameCapacities, settings: FrameInputs): boolean {
    const memory = this.memory;
    // What the feeds read of the last frame's results is done with.
    this.results.acknowledge();
    // The frame's render origin, before the frame's first transform write: a move of it rewrites, once, every row whose
    // matrix came in world space (task B7; ADR 0786's rebase), a hidden renderer's too.
    this.transforms.setOrigin(settings.renderOrigin);
    // A new frame's requests; the import slots no row named for a whole frame are released (task B20; a call on the
    // may-grow list, before any view of this frame is taken).
    this.views.reset();
    this.slots.beforeFrame();
    // The reserves asked while the write window was open (task B15) are made here, the one place inside the window where
    // a table may move: `frame_begin` below moves every table itself (what the window wrote moves with them, R55), and
    // the writers' views are bound again after it. No writer holds a view between this reserve and that bind.
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      if (this.reserveWaits[t] === 0) continue;
      this.reserveWaits[t] = 0;
      this.handles.reserve(t, this.reserving[t]!);
    }

    const at = memory.call.args_ptr() >>> 0;
    // `FrameSettings` holds f64 fields: it starts on an 8-byte boundary.
    const settingsAt = at + Math.ceil(CAPACITIES.stride / 8) * 8;
    memory.u32.fill(0, at >>> 2, (settingsAt + FRAME_SETTINGS.stride + 3) >>> 2);
    const data = memory.data;
    const sent = this.sent as FrameCapacities;
    writeHeader(data, at, CAPACITIES);
    const fields = CAPACITIES.fields;
    // The logs hold as many rows as the largest of the drawable, light and LOD group tables (the last two have none
    // until asked for), so none of them overflows (R40).
    let logNeed = 0;
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      const field = ROW_FIELDS[t];
      const given = capacities[field] ?? 0;
      if (given > this.largest[t]!) this.largest[t] = given;
      // At least the largest a frame gave: for the proof's tables, always fewer than the supply counts; for a table on
      // demand nobody asked for yet, the rows as the layout names them (the supply counts none).
      const rows = Math.max(this.handles.rowsFor(t, given), this.largest[t]!);
      if ((t === TABLE_DRAWABLE || t === TABLE_LIGHT || t === TABLE_LOD_GROUP) && rows > logNeed) logNeed = rows;
      data.setUint32(at + fields[field].offset, rows, true);
      sent[field] = rows;
    }
    for (let i = 0; i < LIST_FIELDS.length; i++) {
      const name = LIST_FIELDS[i]!;
      if (capacities[name] > this.asked[i]!) this.asked[i] = capacities[name];
      data.setUint32(at + fields[name].offset, this.asked[i]!, true);
      sent[name] = this.asked[i]!;
    }
    this.logRows = Math.max(this.logRows, capacities.logRows, logNeed);
    data.setUint32(at + fields.logRows.offset, this.logRows, true);
    sent.logRows = this.logRows;
    // Revision 6: the import slots' high-water mark (0 until task B20 hands slots out: the backend's default).
    data.setUint32(at + fields.importSlots.offset, this.slots.highWater, true);
    // Revision 7: the palette arena's joints, 0 unless a caller reserves them.
    this.askedPaletteJoints = Math.max(this.askedPaletteJoints, capacities.paletteJoints ?? 0, this.palettes.joints);
    data.setUint32(at + fields.paletteJoints.offset, this.askedPaletteJoints, true);
    sent.paletteJoints = this.askedPaletteJoints;

    writeHeader(data, settingsAt, FRAME_SETTINGS);
    const f = FRAME_SETTINGS.fields;
    // Revision 11: the lists written whole each frame (22, 27, 29), their capacities kept at the largest asked and
    // their rows this frame; 0 unless a feed sets them.
    for (let i = 0; i < LATER_LISTS.length; i++) {
      const [capacity, count] = LATER_LISTS[i]!;
      const asked = capacities[capacity] ?? 0;
      if (asked > this.askedLater[i]!) this.askedLater[i] = asked;
      data.setUint32(at + fields[capacity].offset, this.askedLater[i]!, true);
      sent[capacity] = this.askedLater[i]!;
      data.setUint32(settingsAt + f[count].offset, settings[count] ?? 0, true);
    }
    let flags = settings.fullResync ? FRAME_FLAGS.FULL_RESYNC : 0;
    // The core frame ignores the hybrid switches (ADR 0834 decision 6): its own flag comes with layout revision 8 (C16).
    const hybrid = !this.wholeFrame;
    if (hybrid && renderCoreSwitches.extraction) flags |= FRAME_FLAGS.EXTRACTION;
    // (the whole frame's virtual shadow maps draw what the casters stage lists: `passes/virtual_shadows/casters.rs`)
    if (hybrid ? renderCoreSwitches.casterFeed : ((settings.tierFlags ?? 0) & TIER_FLAGS.VIRTUAL_SHADOWS) !== 0) flags |= FRAME_FLAGS.CASTER_FEED;
    if (hybrid && renderCoreSwitches.cascades) flags |= FRAME_FLAGS.CASCADES;
    if (this.wholeFrame) flags |= FRAME_FLAGS.CORE_FRAME;
    // The stages the feeds asked for since the last beginFrame: theirs to read while extraction is on (ADR 0829).
    if (this.wholeFrame) flags |= this.stages;
    else if (renderCoreSwitches.extraction) flags |= this.stages & ~CORE_FRAME_STAGES;
    this.stages = 0;
    data.setUint32(settingsAt + f.frame.offset, settings.frame, true);
    data.setUint32(settingsAt + f.flags.offset, flags, true);
    data.setFloat32(settingsAt + f.dt.offset, settings.dt, true);
    data.setUint16(settingsAt + f.viewCount.offset, settings.viewCount, true);
    data.setUint16(settingsAt + f.passCount.offset, settings.passCount, true);
    data.setUint16(settingsAt + f.cascadeCount.offset, settings.cascadeCount, true);
    data.setFloat64(settingsAt + f.time.offset, settings.time, true);
    // the crossfades' clock (layout revision 14): the caller's, or `time` as it is now (Babylon's hybrid feed puts the
    // visibility service's clock there in its `prepare`, `babylon/coreViewRows.ts`, which was the only clock the core had)
    // (a write in each arm, not one of a chosen value: see `frame`)
    const fade = settings.fadeTime!;
    if (fade >= 0) data.setFloat64(settingsAt + f.fadeTime.offset, fade, true);
    else data.setFloat64(settingsAt + f.fadeTime.offset, settings.time, true);
    for (let i = 0; i < 3; i++) data.setFloat64(settingsAt + f.renderOrigin.offset + i * 8, settings.renderOrigin[i]!, true);
    data.setUint16(settingsAt + f.settleFrames.offset, settings.settleFrames, true);
    for (let i = 0; i < 3; i++) data.setFloat32(settingsAt + f.clearColor.offset + i * 4, this.clearColor[i]!, true);
    data.setFloat64(settingsAt + f.lodBias.offset, settings.lodBias ?? 0, true);
    data.setFloat32(settingsAt + f.drScaleMax.offset, settings.drScaleMax ?? 1, true);
    data.setFloat32(settingsAt + f.textureMipBias.offset, settings.textureMipBias ?? 0, true);
    data.setFloat64(settingsAt + f.shadowDistance.offset, settings.shadowDistance ?? 0, true);
    data.setUint8(settingsAt + f.lodFirstLevel.offset, settings.lodFirstLevel ?? 0);
    data.setUint16(settingsAt + f.tierFlags.offset, settings.tierFlags ?? 0, true);
    data.setUint8(settingsAt + f.occlusionBuffer.offset, settings.occlusionBuffer ?? 0);
    data.setUint32(settingsAt + f.occluderBudget.offset, settings.occluderBudget ?? 0, true);
    data.setUint8(settingsAt + f.occlusionViews.offset, settings.occlusionViews ?? 0);
    data.setUint8(settingsAt + f.shadowQuality.offset, settings.shadowQuality ?? 0);
    data.setUint8(settingsAt + f.shadowMapLog2.offset, settings.shadowMapLog2 ?? 0);
    data.setUint8(settingsAt + f.shadowCascades.offset, settings.shadowCascades ?? 0);
    data.setUint8(settingsAt + f.cascadedLights.offset, settings.cascadedLights ?? 0);
    data.setFloat32(settingsAt + f.cascadeLambda.offset, settings.cascadeLambda ?? 0, true);
    data.setFloat32(settingsAt + f.cascadeBlend.offset, settings.cascadeBlend ?? 0, true);
    data.setFloat32(settingsAt + f.shadowCasterThreshold.offset, settings.shadowCasterThreshold ?? 0, true);
    const wind = settings.detailWind;
    for (let i = 0; i < 4; i++) data.setFloat32(settingsAt + f.detailWind.offset + i * 4, wind?.[i] ?? 0, true);
    data.setFloat32(settingsAt + f.detailPulse.offset, settings.detailPulse ?? 0, true);
    data.setUint32(settingsAt + f.cookieAtlasSize.offset, settings.cookieAtlasSize ?? 0, true);
    data.setUint8(settingsAt + f.manyLights.offset, settings.manyLights ?? 0);

    writeEnvironment(data, settingsAt, settings);
    writeFog(data, settingsAt, settings);

    // Revision 15: the records behind the settings, which the core reads where these end.
    const records = settings.records;
    if (records !== undefined && records.length !== 0) {
      data.setUint32(settingsAt + f.frameRecordBytes.offset, records.length, true);
      records.copyTo(data, settingsAt + FRAME_SETTINGS.stride);
    }

    // Every status but Ok is a frame the core skipped, not only a refusal of memory.
    this.refused = memory.call.frame_begin(at, settingsAt) !== STATUS_OK;
    // What was freed two frames ago is back in the core's supply by now (R41); the pools are filled again.
    if (!this.refused) this.handles.begun(at);
    // The objects reserved for are this frame's to make: the next loader's reserve counts from what is held then.
    if (!this.refused) this.reserving.fill(0);
    // Palettes written while the arena did not hold their run yet are copied in now (B8).
    this.palettes.flush();
    this.results.readErrors();
    // A frame_begin that returned Ok opened the window if nothing had (R55). After a refused one the window is open
    // only if the host opened it: if not, the writer opens it at its next write.
    if (!this.refused) this.opened = true;
    if (this.opened) this.meshes.bind();
    else this.meshes.close();
    return !this.refused;
  }

  /**
   * Opens the write window (ruling R55): `frame_open`, once a plan, which returns the rows the last `plan` freed and
   * copies `world` to `prev_world` for the rows it read, then binds the writers' views. The writer calls it before its
   * first write after a `plan`, which may come before `beginFrame`: a renderer the engine moves while the World is
   * synced is written once, into its row. `frame_open` cannot grow memory, so views taken before it stay good; but a
   * call on the may-grow list since the last frame (`execute`, `executeSeam`, ...) may have moved the tables, which
   * is why the writers are bound here, and why every write compares the memory's epoch with its views' (a may-grow
   * call inside the window is noticed by the next write).
   */
  private readonly open = (): void => {
    if (this.opened) return;
    this.opened = true;
    this.memory.call.frame_open();
    this.meshes.bind();
  };

  /**
   * `plan`: the core applies the frees, reads the logs and runs its stages. Returns the summary, which the next
   * `plan` overwrites. The lists ({@link batchRanges} and the others) are this frame's from here.
   */
  plan(): PlanResult {
    const memory = this.memory;
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      const stale = this.meshes.takeStale(t);
      if (stale) memory.call.table_stale(t, stale);
    }
    const at = memory.call.plan() >>> 0;
    this.summaryAt = at;
    // The window closes: the next write opens it again (R55).
    this.opened = false;
    this.meshes.close();
    memory.sync();
    const data = memory.data;
    const f = PLAN_SUMMARY.fields;
    const out = this.summary;
    const flags = data.getUint32(at + f.flags.offset, true);
    out.frame = data.getUint32(at + f.frame.offset, true);
    out.refused = (flags & PLAN_FLAGS.MEMORY_REFUSED) !== 0;
    out.fullResync = (flags & PLAN_FLAGS.FULL_RESYNC_DONE) !== 0;
    out.viewCount = data.getUint32(at + f.viewCount.offset, true);
    out.passCount = data.getUint32(at + f.passCount.offset, true);
    out.rangeCount = data.getUint32(at + f.rangeCount.offset, true);
    out.instanceCount = data.getUint32(at + f.instanceCount.offset, true);
    out.casterCount = data.getUint32(at + f.casterCount.offset, true);
    out.movedCount = data.getUint32(at + f.movedCount.offset, true);
    out.drawCalls = data.getUint32(at + f.drawCalls.offset, true);
    out.triangles = data.getUint32(at + f.triangles.offset, true);
    const first = f.stageUs.lanes;
    for (let i = 0; i < first; i++) out.stageUs[i] = data.getUint32(at + f.stageUs.offset + i * 4, true);
    for (let i = 0; i < f.stageUsMore.lanes; i++) out.stageUs[first + i] = data.getUint32(at + f.stageUsMore.offset + i * 4, true);
    out.passUs = data.getUint32(at + f.passUs.offset, true);
    this.readErrors();
    return out;
  }

  /**
   * Task W1: the length in bytes of the last frame's worker packet, at `memory.call.arena_ptr()` (`CoreHostOptions.packets`).
   * 0 when that frame made none: refused, or the packet did not fit the arena (`sent.arenaBytes`; a feed asks for more
   * room in `prepare`, and for a full resync, since the frame's rows were read). It holds until the next call on the
   * may-grow list.
   */
  get packetLength(): number {
    return this.packed;
  }

  private packed = 0;

  /**
   * Task W1: `packet_pack` in place of {@link plan} (`CoreHostOptions.packets`): the scene's own stage reads the frees
   * and the logs into the worker's packet, in the frame arena, and no other stage runs. Closes the write window as
   * `plan` does. The summary holds the frame's number and whether it was refused, every count 0.
   */
  private pack(): PlanResult {
    const memory = this.memory;
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      const stale = this.meshes.takeStale(t);
      if (stale) memory.call.table_stale(t, stale);
    }
    const at = this.refused ? 0 : memory.call.arena_ptr() >>> 0;
    this.packed = at === 0 ? 0 : memory.call.packet_pack(at, this.sent.arenaBytes) >>> 0;
    this.opened = false;
    this.meshes.close();
    memory.sync();
    const out = this.summary;
    out.frame = this.settings.frame;
    out.refused = this.refused;
    out.fullResync = false;
    out.viewCount = out.passCount = out.rangeCount = out.instanceCount = out.casterCount = out.movedCount = out.drawCalls = out.triangles = 0;
    out.stageUs.fill(0);
    out.passUs = 0;
    this.readErrors();
    return out;
  }

  /**
   * Has the core run `stages` this frame: bits of `FRAME_FLAGS` among `LOD_SELECT`, `OCCLUSION`, `LIGHTS` and
   * `LOCAL_CASTERS` (any other bit is ignored; `LOCAL_CASTERS` is read with `LIGHTS`, so a feed that wants the local
   * caster lists asks for both), and `GPU_CULLING` (task F25: the core culls the instances of the batches the GPU culls
   * against the depth of the frame before, in the views whose pass is not `SEEN_ONLY`), which is set on a core frame
   * only. They are set in the `FrameSettings.flags` of the next {@link beginFrame}, only while
   * `Graphics.renderCore.extraction` is on or the frame is the core's, and are asked for that one frame: a feed asks
   * again each frame it wants them, in its `prepare` (a request after `beginFrame` is the next frame's). Several
   * feeds' requests add up.
   * Allocates nothing and calls nothing of the module.
   */
  requestStages(stages: number): void {
    this.stages |= stages & STAGE_FLAGS;
  }

  /**
   * A new row of `table`: its handle, or 0 when the table is full (the core counts it, and it is warned of once; the
   * next `beginFrame` reserves more when its capacities say more objects are wanted). The row is not live in the core
   * until it is first written. Past the pool this is a call on the may-grow list: views taken before it may be stale.
   * Every row table but 1 to 5 (lights, LOD groups, revision 11's) has no row until asked for: reserve it ({@link reserve}) before the first alloc,
   * which otherwise answers 0 and has the next `beginFrame` reserve the table.
   */
  alloc(table: RowTableId): number {
    return this.handles.alloc(table);
  }

  /**
   * `count` new rows of `table` one after another (a mesh's submeshes, a multi-material's materials): the handles,
   * in row order, in an array that is the host's and is overwritten by the next call; empty when the table has no
   * such run left.
   */
  allocRun(table: RowTableId, count: number): readonly number[] {
    return this.handles.allocRun(table, count);
  }

  /** Gives a row back. The core frees it at the next `plan` and reuses it from the `frame_begin` after that (R41). */
  free(table: RowTableId, handle: number): void {
    this.handles.free(table, handle);
  }

  /** How many rows of `table` {@link alloc} can surely give before the next `frame_begin` (`Handles.room`). */
  room(table: RowTableId): number {
    return this.handles.room(table);
  }

  /**
   * Task B15: reserves `table` for `objects` more objects (`scene_reserve`), for a loader about to make a scene's
   * objects before the frame that creates them. Reserves since the last `frame_begin` add up: the table has room for
   * all of them beside the rows held, as several loaders between two frames want. A call on the may-grow list.
   *
   * **Not inside the write window.** The window opens at the first write after a `plan` and may stay open past the
   * frame (a renderer destroyed at the frame's end gives its row back after the plan), so a loader that finishes then
   * (a scene load at the frame's end, a model's parse, a streamed cell) asks inside it. Such a reserve is not made now:
   * it waits for the next {@link beginFrame}, which makes it before `frame_begin`, ahead of the frame that creates the
   * objects; true then means it was taken (a refusal is in the error ring once made). Otherwise true when the core
   * reserved them.
   */
  reserve(table: RowTableId, objects: number): boolean {
    if (!(objects > 0)) return true;
    this.reserving[table] += Math.floor(objects);
    if (this.opened) {
      this.reserveWaits[table] = 1;
      return true;
    }
    return this.handles.reserve(table, this.reserving[table]!);
  }

  /**
   * The views of a table as they now are, to write the frame's rows of the tables the feeds own (views, passes,
   * cascade views, view inputs) in `write`. They hold until the next call on the may-grow list.
   */
  table<T extends CoreTable>(table: T): TableViews<T> {
    this.memory.sync();
    return this.memory.views(table);
  }

  /**
   * Task P5: this frame's pass ranges, sorted by pass and then by batch row; a range's entries are in
   * {@link instanceStreams}. Like every list, it holds until the next call on the may-grow list.
   */
  batchRanges(): CoreList<typeof PASS_RANGE> {
    return this.list(this.ranges, PASS_RANGE, this.summary.rangeCount);
  }

  /** Task P5: this frame's instance streams, every range back to back. */
  instanceStreams(): CoreList<typeof INSTANCE> {
    return this.list(this.instances, INSTANCE, this.summary.instanceCount);
  }

  /** Task P4c: this frame's caster rows, one a casting instance and submesh. */
  casterRows(): CoreList<typeof CASTER> {
    return this.list(this.casters, CASTER, this.summary.casterCount);
  }

  /** Task P4c: the indices of the caster rows that moved this frame. */
  movedCasters(): CoreList<typeof MOVED> {
    return this.list(this.moved, MOVED, this.summary.movedCount);
  }

  /**
   * The results ring's records the core produced and the host has not acknowledged, oldest first: pass times,
   * pipelines done, frames done, counters (`rings.ts` says what `visit` is given). Returns how many there are. For a
   * feed's `apply`; several feeds may read the same records, since the host acknowledges them only at the next
   * `beginFrame`. `diagnostics().resultsLost` counts the records the ring dropped to make room.
   */
  readResults(visit: RingVisitor): number {
    return this.results.read(visit);
  }

  /**
   * Task B11: fills the frame statistics the core measures into `out` (the renderer's `FrameStats`) from the results
   * ring and the last `plan`'s summary. After `plan`. Throws until B11 fills `Results.frameStats`.
   */
  frameStats(out: MutableFrameStats): void {
    this.results.frameStats(out, this.summary);
  }

  /**
   * Task B16: adds a camera that may draw this frame (`ViewRequest`, copied: the caller keeps and refills its object).
   * Its index in request order, or -1 when the frame holds no more. After `beginFrame`, before {@link planViews}.
   */
  requestView(request: ViewRequest): number {
    return this.views.add(request);
  }

  /**
   * Task B16: the core plans this frame's requests into view rows from row 0, in draw order (`plan_views`, A0: views
   * taken before stay good). The count of rows written, or -1 when refused.
   */
  planViews(): number {
    return this.views.plan();
  }

  /**
   * Task B16: the view rows the last {@link planViews} wrote. The object is the host's; its columns hold until the next
   * call on the may-grow list.
   */
  plannedViews(): PlannedViews {
    return this.views.planned();
  }

  /**
   * Task B20: the import slot that holds `texture` (a `GPUTexture` on the shared device, by identity), imported now if
   * none does (a call on the may-grow list); counts as a use this frame. 0 when refused or every slot is held. Slot 0
   * is never handed out (it is "none" in a material's `alpha_slot`). Throws until B20 fills `ImportSlots.acquire`.
   */
  textureSlot(texture: unknown, desc = 0): number {
    return this.slots.acquire(texture, desc);
  }

  /**
   * Task B20: a row names `slot` this frame, which keeps it past the next `beginFrame` (a slot no row named for a whole
   * frame is released there). Throws until B20 fills `ImportSlots.use`.
   */
  useTextureSlot(slot: number): void {
    this.slots.use(slot);
  }

  /**
   * Task B20: ends the core's hold on `slot`'s texture now (`seam_texture_release`, a call on the may-grow list) and
   * frees the slot; the core's status. Between frames or after the last seam. Throws until B20 fills
   * `ImportSlots.release`.
   */
  releaseTextureSlot(slot: number): number {
    return this.slots.release(slot);
  }

  /**
   * Task P7b: gives the core the renderer's `GPUDevice` and its queue (`device_attach_web`; the renderer presents, so
   * the core gets no canvas). Resolves to the core's status code (0: attached). Asked again after the device is lost
   * and replaced: the core forgets everything of the device before (its geometry, its imported textures, its
   * pipelines), which the caller hands over again. A call on the may-grow list, when it resolves.
   *
   * **It always ends** (task FX17). The module attaches in later microtasks, where a panic or a browser call that throws
   * leaves the promise it returned unsettled for good. While it is out, one timer looks at the module's panic block, and
   * gives the instance up after {@link ATTACH_LOOKS} looks: either way the instance is {@link dead} and this rejects with
   * its death. On a host disposed meanwhile it resolves at once (`STATUS_NOT_INITIALISED`), and the instance, which may
   * be another host's by then, is left alone.
   */
  async attachDevice(device: unknown, queue: unknown): Promise<number> {
    const status = (await this.untilAttached(this.memory.call.device_attach_web(device, queue, undefined))) >>> 0;
    if (!this.disposed) {
      // The core forgot its imports with the device before: so do the import slots (task B20).
      this.slots.forget();
      this.readErrors();
      if (status === STATUS_OK) {
        this.limits = (device as { limits?: Readonly<Record<string, unknown>> } | null)?.limits ?? null;
        this.attached();
      }
    }
    return status;
  }

  /** `attach`'s answer, or why none comes ({@link attachDevice}, "It always ends"). */
  private untilAttached(attach: Promise<number>): Promise<number> {
    return new Promise((resolve, reject) => {
      const memory = this.memory;
      let looks = 0;
      const end = (): void => {
        clearInterval(timer);
        this.attaching.delete(dropped);
      };
      const dropped = (): void => {
        end();
        resolve(STATUS_NOT_INITIALISED);
      };
      const timer = setInterval(() => {
        if (!memory.panicked()) {
          if (++looks < ATTACH_LOOKS) return;
          memory.giveUp(`its attach to the GPU device did not end within ${(ATTACH_LOOK_MS * ATTACH_LOOKS) / 1000} s`);
        }
        end();
        reject(memory.death);
      }, ATTACH_LOOK_MS);
      this.attaching.add(dropped);
      attach.then(
        (status) => {
          end();
          resolve(status);
        },
        (err: unknown) => {
          end();
          reject(err);
        },
      );
    });
  }

  /** What ends the wait of each device attach that has not answered yet, at the host's disposal. */
  private readonly attaching = new Set<() => void>();

  /**
   * A limit of the `GPUDevice` the core draws on ({@link attachDevice}), by its WebGPU name (such as
   * `"maxStorageBufferBindingSize"`); 0 when there is none to say: the null device, a core that draws in a worker (its
   * device is there), a device that does not list the limit. For what sizes a thing of the core's by its device (the
   * cluster pool's limit, `frame/clusterRows.ts`). Read when {@link deviceAttaches} moved, not each frame.
   */
  deviceLimit(name: string): number {
    const value = this.limits?.[name];
    return typeof value === "number" && value > 0 ? value : 0;
  }

  /**
   * Task P7b: room for mesh row `mesh`'s vertex and index bytes in vertex layout `layout` (`mesh_alloc`). Returns the
   * address the bytes go at in the core's memory (the indices from the next 4-byte boundary), or 0 when refused. A
   * call on the may-grow list: take the memory's buffer after it.
   */
  meshAlloc(mesh: number, vertexBytes: number, indexBytes: number, layout: number): number {
    return this.memory.call.mesh_alloc(mesh, vertexBytes, indexBytes, layout) >>> 0;
  }

  /**
   * Task P7b: mesh row `mesh`'s bytes to the device, and their room given back (`mesh_commit`). False when the device
   * refused them (said once by the core on the error ring): the core keeps the bytes, so another try is this call
   * alone, with no {@link meshAlloc}; unless {@link meshRefusedForGood} says it let them go. **On the page host of a
   * World drawn in a worker** the module has no device and answers nothing: the answer is the worker's core's
   * (`CoreHostOptions.meshTaken`), so it is false until a `framed` says that core took them, one or two frames later at
   * the soonest; the same call asks again. The worker says and retries a refusal itself. **After another device**
   * ({@link deviceAttaches} moved) the bytes of every mesh are handed over again, a refused one's too.
   */
  meshCommit(mesh: number): boolean {
    const answer = this.memory.call.mesh_commit(mesh) as number | undefined; // (the page-side module's answers nothing)
    this.refusedForGood = answer === REFUSED_FOR_GOOD;
    this.waits = answer === MESH_WAITS;
    this.readErrors();
    if (this.meshTaken !== null) {
      // (lost before the page heard it was taken: taken here, and the next question says what became of it)
      const word = this.meshTaken(mesh);
      this.waits = word === "waits" || word === "lost";
      return this.waits || word === "taken";
    }
    return answer !== 0 && !this.refusedForGood && answer !== MESH_LOST;
  }

  /**
   * Whether the last {@link meshCommit}, which answered true, is still to hear from the device that it had the memory
   * (a browser says so a frame or more after it took the bytes, task Q34): {@link meshAnswer} asks what became of it.
   */
  get meshWaits(): boolean {
    return this.waits;
  }
  private waits = false;

  /**
   * Task Q34: what became of mesh row `mesh`, taken by a {@link meshCommit} that {@link meshWaits}; asked once a frame
   * while it is `"waits"`. `"taken"`: the device has it. `"lost"`: it had no memory for it, and the bytes are gone; the
   * core said so by the mesh's name, draws it no more, and is given them again ({@link meshAlloc}): it keeps those until
   * the device has them. `"refused"`: refused as a {@link meshCommit} that answers false. On the page host of a World
   * drawn in a worker it is the worker's core's answer, as of its last `framed`.
   */
  meshAnswer(mesh: number): "waits" | "taken" | "lost" | "refused" {
    if (this.meshTaken !== null) {
      const word = this.meshTaken(mesh);
      return word === "sent" ? "waits" : word;
    }
    const answer = this.memory.call.mesh_commit(mesh) as number | undefined;
    this.refusedForGood = answer === REFUSED_FOR_GOOD;
    this.readErrors();
    return answer === MESH_WAITS ? "waits" : answer === MESH_LOST ? "lost" : answer === 0 || this.refusedForGood ? "refused" : "taken";
  }

  /**
   * Whether the last {@link meshCommit} was refused because no device of this kind can ever hold the mesh (a size past
   * its limit), not for want of room now: the core keeps no byte of it, and each later commit answers the same, until
   * the mesh is allocated again.
   */
  get meshRefusedForGood(): boolean {
    return this.refusedForGood;
  }
  private refusedForGood = false;

  /**
   * Task D24: mesh row `mesh`'s geometry given back (`mesh_free`): its buffers on the device into the core's arena (or,
   * not committed yet, the room {@link meshAlloc} made) and the copy the queries kept of it. Called for a mesh row the
   * host is about to free, between frames, as {@link meshCommit}. True when the core held anything for that handle;
   * false too on a build of the module without the export (the worker's page-side module of before task D24, whose
   * worker frees its own through the memory's tap).
   */
  meshFree(mesh: number): boolean {
    const free = (this.memory.call as Partial<CoreCalls>).mesh_free;
    if (free === undefined) return false;
    const held = free(mesh >>> 0) >>> 0 === 1;
    this.readErrors();
    return held;
  }

  /** The core's memory as it is now: what `meshAlloc`'s address is in. */
  buffer(): ArrayBufferLike {
    return this.memory.memory.buffer;
  }

  /**
   * Task P7b: makes texture slot `slot` hold `texture`, a `GPUTexture` the renderer made on the device it shares
   * with the core (`seam_texture_import`). Returns the core's status code (0: done). A call on the may-grow list.
   */
  importSeamTexture(slot: number, texture: unknown): number {
    const status = this.memory.call.seam_texture_import(slot, texture, 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task P7b: the core draws its passes of seam `seam` (`execute_seam`), but those of the cascade layers in the mask
   * `leave` (bit `n`: layer `n`; ruling R59), which the host draws whole this frame. Returns the core's status code
   * (0: done). A call on the may-grow list.
   */
  executeSeam(seam: number, leave = 0): number {
    const status = this.memory.call.execute_seam(seam, leave >>> 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task C2 (layout revision 7; `api-and-models.md` sections 4.5 and 5.2, rulings R59 to R63): the core encodes every
   * pass row of the frame whose `group` column is `group` (`GROUP_DEPTH`) into one command buffer and submits it
   * (`execute_group`, class A2: a call on the may-grow list), but the rows whose bit is set in `leave`. After `plan`, at
   * the one task placed before the first shadow task, through `runSeam` (the flush rule).
   *
   * `leave` is a bit set over the group's pass rows in row order (bit `i % 32` of word `i / 32`: row `i`), set by chain
   * (a bit on one row of a chain leaves the chain; the core enforces it). The host copies it into the masks block's
   * `leave` half and zeroes the words past it; words past the half (more rows than `Capacities.passes`) are not read.
   * The result's `done` names the rows the core encoded; every row not done is the renderer's to draw whole, clear on,
   * after the hand-over. `ms` is the call's own time (R63). A GPU-side failure never comes back through here (R62).
   *
   * Until C2 the core's body answers `STATUS_NOT_IMPLEMENTED` (`STATUS_NO_DEVICE` with no device attached) and
   * encodes nothing, so `done` stays clear.
   */
  executeGroup(group: number, leave: ArrayLike<number>): GroupResult {
    const memory = this.memory;
    memory.sync();
    const block = memory.seamLeave;
    const n = Math.min(leave.length, block.length);
    for (let i = 0; i < n; i++) block[i] = leave[i]! >>> 0;
    for (let i = n; i < block.length; i++) block[i] = 0;
    const t0 = performance.now();
    const status = memory.call.execute_group(group >>> 0) >>> 0;
    const out = this.group;
    out.ms = performance.now() - t0;
    this.readErrors();
    // Re-acquire: the call may have grown the memory (the wrapper looked at the block's address again).
    memory.sync();
    out.status = status;
    out.done = memory.seamDone;
    return out;
  }

  // --- The core frame (ADR 0834; seams T11, T12, T15). Each returns what the export returns, and reads the error ring
  // after a call that can put an error in it. Every one on the may-grow list says so: views taken before are stale.

  /**
   * Seam T15: gives the core the null build's recording device (`device_attach_null`), replacing any device it had.
   * The core's status: `STATUS_OK` on a host made with `device: "null"`; `STATUS_NOT_IMPLEMENTED` on the browser's
   * build, which has no null device. The core forgets everything of the device before, as {@link attachDevice} does.
   * A call on the may-grow list.
   */
  attachNullDevice(): number {
    const status = this.memory.call.device_attach_null() >>> 0;
    this.slots.forget();
    this.readErrors();
    if (status === STATUS_OK) {
      this.limits = null;
      this.attached();
    }
    return status;
  }

  /**
   * Task D23: makes a present surface on `canvas` (an `HTMLCanvasElement` or an `OffscreenCanvas`) for the attached
   * device (`present_surface_attach`) and returns its handle, 0 when refused (no device, not a canvas, a canvas with a
   * context of another kind; and always until D23). It draws nothing until {@link presentConfigure} has sized it. Made
   * again after a device is replaced: the core's surfaces go with their device. A call on the may-grow list.
   */
  presentAttach(canvas: unknown): number {
    const handle = this.memory.call.present_surface_attach(canvas) >>> 0;
    this.readErrors();
    return handle;
  }

  /**
   * Task D23: sizes present surface `surface` to `width` × `height` drawing-buffer pixels in the device's preferred
   * format (`present_surface_configure`), after the attach and at every resize, between frames. The core's status
   * (`STATUS_NOT_IMPLEMENTED` until D23). A call on the may-grow list.
   */
  presentConfigure(surface: number, width: number, height: number): number {
    const status = this.memory.call.present_surface_configure(surface >>> 0, width >>> 0, height >>> 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task D23: destroys present surface `surface` and ends its handle (`present_surface_release`); the canvas stays the
   * caller's. The core's status (`STATUS_NOT_IMPLEMENTED` until D23). A call on the may-grow list.
   */
  presentRelease(surface: number): number {
    const status = this.memory.call.present_surface_release(surface >>> 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task C6 (seam T11): the core draws the whole frame on the attached device (`execute_frame`: the graph, then its
   * passes), finishing on present surface `surface` ({@link presentAttach}'s handle; 0 draws the frame's targets and
   * presents nothing), and ends the device's frame. After {@link plan} (or {@link frame}). The core's status:
   * `STATUS_NOT_INITIALISED`, `STATUS_NO_DEVICE` before an attach or after a loss, else the passes' (until C6,
   * `STATUS_NOT_IMPLEMENTED`). A call on the may-grow list.
   */
  executeFrame(surface: number): number {
    const memory = this.memory;
    const status = memory.call.execute_frame(surface >>> 0) >>> 0;
    // Task S1: the core wrote the draws its passes issued into the summary `plan` returned; the plan's summary object
    // takes them (a frame `execute_frame` did not run leaves the plan's counts there).
    const at = this.summaryAt;
    if (at !== 0) {
      memory.sync();
      const data = memory.data, f = PLAN_SUMMARY.fields, out = this.summary;
      out.drawCalls = data.getUint32(at + f.drawCalls.offset, true);
      out.triangles = data.getUint32(at + f.triangles.offset, true);
    }
    this.readErrors();
    // A pass of this frame may have asked for a kernel module's text (`kernelTexts.ts`).
    loadKernelTexts(memory, this.warn);
    return status;
  }

  /** Where a line about the core's kernel texts goes (`CoreHostOptions.warn`, else the console). */
  private readonly warn: (text: string) => void;

  /** Where the last {@link plan}'s summary is in the core's memory (0 before the first): `executeFrame` reads its draws there again. */
  private summaryAt = 0;

  /**
   * Task C4b: asks the pipeline manager for the `count` pipeline keys at `keysPtr` in the core's memory (each a
   * little-endian `u32`, `render_core::pipeline::keys`' form: the pass in the high byte), each made once however often
   * asked, in the frames that follow (`warm_request`). The caller writes the keys there (the arguments area,
   * `memory.call.args_ptr()`, holds 1024 of them). The core's status (`STATUS_MEMORY_REFUSED`: no room until the next
   * `frame_begin`; `STATUS_NOT_IMPLEMENTED` until C4b). A call on the may-grow list.
   */
  warmRequest(keysPtr: number, count: number): number {
    const status = this.memory.call.warm_request(keysPtr >>> 0, count >>> 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task C4b: the warm-up's progress as four `u32` at `outPtr` in the core's memory (`warm_progress`): keys asked for,
   * ready, failed, and 1 when drained (every key ready or failed and a frame drew that compiled nothing). The core's
   * status (`STATUS_NOT_IMPLEMENTED`, nothing written, until C4b). Not on the may-grow list.
   */
  warmProgress(outPtr: number): number {
    return this.memory.call.warm_progress(outPtr >>> 0) >>> 0;
  }

  /**
   * Task F10: copies the null device's draw records since the last call, oldest first, into at most `capacity` records
   * at `outPtr` in the core's memory (`draw_log`; each record the layout C16 declares), and returns how many it wrote:
   * 0 on the browser's build, without a core, and until F10. Allocates nothing; not on the may-grow list.
   */
  drawLog(outPtr: number, capacity: number): number {
    return this.memory.call.draw_log(outPtr >>> 0, capacity >>> 0) >>> 0;
  }

  /** The core's counters, as of now. The object is the host's and is filled again by the next call. */
  diagnostics(): CoreDiagnostics {
    return this.results.diagnostics();
  }

  /** The last frame's counters and its plan's times, for a surface's diagnostics: made anew by each call, so not a frame's to make. */
  report(): CoreReport {
    return coreReport(this.diagnostics(), this.summary.stageUs, this.summary.passUs);
  }

  /**
   * The core's module instance threw or trapped (task FX13; `CoreMemory.ts`, "An instance that threw or trapped is
   * dead"), in a call or, looked up here in the module's panic block, outside one: every call of this host that reaches
   * the module throws from then on, and the host's owner lets it go ({@link dispose}, which then asks the module
   * nothing) and makes another, on the build's next instance. One read of the memory: asked once a frame.
   */
  get dead(): boolean {
    return this.memory.panicked();
  }

  /**
   * Drops the core and tells the feeds. Every handle and view taken from this host is dead. **The place is always given
   * back** (or kept for this owner: {@link disposeKeeping}), so the next host can be made: a feed whose `detach` throws
   * is said and the others still hear, and a core whose instance is dead (or dies in this call) is not asked to drop
   * anything: its memory goes with the instance.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const memory = this.memory;
    try {
      const feeds = this.feeds;
      for (let i = 0; i < feeds.length; i++) {
        try {
          feeds[i]!.detach(this);
        } catch (err) {
          // On a dead instance a detach that asks the module anything throws its death: nothing to say twice.
          if (!memory.dead) console.error("[myco] a feed of the render core threw as the core's host was disposed; the others are still told:", err);
        }
      }
      if (!memory.dead) memory.call.core_dispose();
    } catch (err) {
      if (!memory.dead) throw err;
    } finally {
      for (const dropped of [...this.attaching]) dropped();
      const place = places[this.device];
      if (place.current === this) {
        if (this.keeping) {
          place.current = null;
          place.kept = this.keeping;
        } else free(place);
      }
    }
  }

  /** The place this host's owner keeps, while {@link disposeKeeping} disposes of it. */
  private keeping: KeptPlace | null = null;

  /**
   * Task FX17: {@link dispose}, with the build's place kept for this host's owner, who makes the next one (a core that
   * died, or whose device was lost as it was started) after waiting for a device: whoever waits for the place
   * (`CoreBusyError.released`) goes on waiting, and a host asked for meanwhile without the answer (`CoreHostOptions.place`)
   * is refused as while this one lived. The owner gives it back when it makes no other. Null when this host had no place
   * any more.
   */
  disposeKeeping(): KeptPlace | null {
    const place = places[this.device];
    if (this.disposed || place.current !== this) {
      this.dispose();
      return null;
    }
    const kept: KeptPlace = {
      release: () => {
        if (place.kept === kept) free(place);
      },
    };
    this.keeping = kept;
    this.dispose();
    return kept;
  }

  private list<T extends CoreTable>(out: CoreList<T>, table: T, count: number): CoreList<T> {
    this.memory.sync();
    out.columns = this.memory.views(table);
    out.count = this.refused ? 0 : count;
    return out;
  }

  /** The World this host drew was let go: what is warned of once is again for the next (`Results.forgetErrors`; V5). */
  forgetErrors(): void {
    this.results.forgetErrors();
  }

  /** Reads the error ring to its head (`Results.readErrors`): each kind of error is warned of once a World. */
  private readErrors(): void {
    this.results.readErrors();
  }

  /** Says once that `part`'s switch is on and its feed is not built. */
  private notBuilt(part: CorePart): void {
    if (this.partsSaid.has(part)) return;
    this.partsSaid.add(part);
    console.warn(`[myco] Graphics.renderCore.${part} is on and its feed is not built (task ${TASK[part]}): ${WHAT[part]}.`);
  }
}

/** `core_init` with every field of its record 0 (the defaults); its status. */
function startCore(memory: CoreMemory): number {
  const config = memory.call.args_ptr() >>> 0;
  memory.sync();
  memory.u32.fill(0, config >>> 2, (config + CORE_CONFIG.stride + 3) >>> 2);
  writeHeader(memory.data, config, CORE_CONFIG);
  return memory.call.core_init(config, CORE_CONFIG.stride);
}

function noCapacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, lights: 0, probes: 0, lodGroups: 0, paletteJoints: 0,
    morphWeights: 0, crowdAgents: 0, terrainPatches: 0,
    skinInstances: 0, staticBlocks: 0, clusterModels: 0, clusterPages: 0, crowdArchetypes: 0, terrains: 0, terrainDetails: 0, lightmaps: 0, decals: 0, fieldInstances: 0, fogVolumes: 0 };
}

function writeHeader(data: DataView, at: number, record: { readonly opcode: number; readonly version: number }): void {
  data.setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  data.setUint16(at + WIRE_HEADER.version, record.version, true);
}

/** Whether a feed runs this frame: its part's switch is on, or it has no part. */
function runs(feed: CoreFeed): boolean {
  return feed.part === null || renderCoreSwitches[feed.part];
}

function has(feeds: readonly CoreFeed[], part: CorePart): boolean {
  for (let i = 0; i < feeds.length; i++) if (feeds[i]!.part === part) return true;
  return false;
}
