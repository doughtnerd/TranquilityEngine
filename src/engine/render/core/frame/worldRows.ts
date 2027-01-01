/**
 * @internal The World's rows on the core frame's path (ADR 0834; task F3, `docs/design/0827-render-core/core-frame.md`
 * §5.4): the row writer that gives the core a World's mesh renderers, their meshes (with the bytes, `meshBytes.ts`),
 * its cameras (`viewRows.ts`) and its LOD groups (`lodRows.ts`), and reads back the visibility answer
 * (`visibilityAnswer.ts`). Without Babylon: from the engine's components and the core's own writers only. Registered
 * in `hooks.ts` as `worldRows`.
 *
 * **Rows a renderer has.** A `MeshRenderer` whose mesh is loaded has one drawable row a model mesh (`drawableRows`),
 * made with its node as owner and placed with its node's world matrix (`Transforms.writeWorld`, doubles, the core
 * rebases them). Its flags: `LIVE`; `VISIBLE` while active and enabled; `OCCLUDABLE` unless its occlusion is "none";
 * `CAST_SHADOW` and `RECEIVE_SHADOW` as it says. Its layers: its node's layer's bit. No visibility slot
 * (`NO_VIS_SLOT`): the core frame draws nothing by the visibility service (`visibilityAnswer.ts` says when that still
 * selects), so a row with no LOD group draws its level 0, which is how a World with no LOD group is listed (gap G7).
 * Its LOD group: `lodRows.ts`'s row for the group it belongs to.
 * These are the `Synced` logic of `render/babylon/meshes.ts` and the row logic of `render/babylon/coreMeshRows.ts`,
 * ported as calls into the core's `DrawableWriter`.
 *
 * **Shared rows.** A model mesh (and each of its generated levels) has one mesh row and a run of submesh rows (one a
 * geometry group, `submeshRows`), whoever draws it; its bytes go to the core once (position, normal, UV: the normals
 * rule is `meshBytes.ts`'s). A model mesh's material slots, as a renderer resolves them (its `materials[i]`, else its
 * `material`, for slot `i` of `materialSlots`), are a run of material rows, one a surface of the mesh, shared by the
 * renderers that resolve the same. A batch row is a mesh row, a material run and the renderer's shadow switches; a
 * drawable names a batch a LOD level (`meshes.ts`'s `meshLevel`: the mesh's level `min(level, last)`, the mesh itself
 * without levels) and, while it casts, the same as its caster batches. A row is freed with its last user.
 *
 * **Impostors** (ADR 0770; task D14 part 2). From its model's impostor level on (`ModelImpostor.level`, one past the
 * model's last mesh level) the first of a renderer's model meshes that carries the impostor names the impostor's
 * batch, and the model's other meshes name none: one card draws the whole model (`meshes.ts`' `meshLevel`). The
 * batch is the impostor's card (a mesh row as any other) drawn with the impostor's material row (`impostorRows.ts`),
 * flagged `IMPOSTOR` so the core's impostor kind draws it, instanced, **its own fading twin** (`FADE`, and
 * `Batch.fade_batch` itself): its draws always carry the view's dither, which its coverage reads, and a row that
 * crossfades to or from the card is listed in the same batch with its fade. It is unlightmapped, casts nothing and
 * is **never `GPU_CULLED`**: the cull's kind draws what it culls with the mesh's own template, which would show the
 * card as the flat square it is (as for a skinned batch, R150). **Its casters** are the model's last mesh level's,
 * for every mesh of the model, at the impostor's levels too (a card turned to the light would cast a flat shape; the
 * caster's batch does not change when the view's level becomes the impostor, so a kept shadow layer stays true).
 * Until the impostor is drawable (its atlases whole on the core's device, `ImpostorRows.materialOf`) the last mesh
 * level stands in at those levels, as it does for a model with no impostor; the renderers that carry one are
 * resolved again when that changes.
 *
 * **Before a first fade** (`fadeTwins.ts`): a batch that can fade, or is a card, is handed over as it is first resolved,
 * so the pipelines of its crossfade twin are made before a level change draws with them.
 *
 * **Materials.** Each material row's kind, flags and cutoff are what the material writer (`materialRows.ts`, C15)
 * resolves for its surface and path (`MaterialRuns.rowState`: the material asset's surface where a path overrides the
 * model's, the model surface's own otherwise), and a batch is blended (no `GPU_CULLED`) when a row of its run is (a
 * batch of a mesh with a skin or morph targets has no `GPU_CULLED` either, task D14: `culledFlags`); no
 * alpha texture; version 1. Those answers are part of a run's key: when the material writer's `version` moves (a
 * material file loaded or changed), every renderer resolves again, and a material now of another kind is a new run
 * (and new batches) while the old one goes with its last user. The material writer fills the surface columns
 * (`writeMaterialSurface`) of the same rows (`runMade`, `runFreed`).
 *
 * **A frame.** `sync` notes what changed: the renderers again when the World's structure moved (a component added,
 * removed, enabled or disabled, a node destroyed or moved in the tree), those `MeshRenderer._changes` logged since its
 * cursor, those whose model has other meshes since a model loaded or a project file changed. `prepare` resolves what
 * the changed renderers draw and counts the rows they need; `write` makes the rows that are missing, writes the changed
 * renderers' rows, a moved node's matrix and a changed layer, then the views; `apply` reads the visibility answer's
 * main view. A steady frame reads each renderer's `tVersion` and layer, writes nothing and allocates nothing.
 *
 * **Occlusion** (task O1; Babylon's frame: `coreMeshRows.ts` and `coreViewRows.ts`' `askOcclusion`). One core frame
 * `Occluders` writer for the World, shared with its HLOD proxies' rows (`hlodRows.ts`): what each renderer occludes with
 * (`rendererOccluder`: its meshes' occluder geometries, their box, whether its material is opaque) is declared as it is
 * resolved, and its rows carry its occlusion role, its first row the occluder's id once the core holds it. While the
 * quality tier occludes and a camera asks (`ViewRows.occludes`), the core is asked for the `OCCLUSION` stage with the
 * tier's fields; the core then leaves out of a view's lists what its occlusion hides (`render_core::occlusion`, which
 * on a core frame takes a row with no visibility slot as drawn where the batch stage lists it), and a group's answer
 * reads "occluded" (`visibilityAnswer.ts`).
 *
 * **A replaced device** (task F7). The core keeps no mesh bytes, and on another device every mesh is uncommitted
 * (`render-core`'s `passes/geometry.rs`): the rows stay, their geometry does not. `write` compares the core's device
 * (`CoreHost.deviceAttaches`, which moves once the replacement is attached) with the one the bytes were sent to, and
 * when it moved hands every mesh row's bytes over again, once each, before the frame's rows are written; a mesh not
 * sent yet is sent once as before.
 *
 * **Clusters** (task D8b″; Babylon's frame: `meshes.ts`' `syncCluster`). A model mesh with a cluster mesh
 * (`ModelLods.clusters`) is held as the core's cluster model and page rows (`clusterRows.ts`). The mesh row of a
 * renderer's level 0 names the model (`Mesh.cluster_model`) as soon as both rows are made: the core then asks for the
 * pipelines of the bins the row will draw in while it still draws plain (task FX35, the register's K57). The row is
 * flagged `CLUSTERED` once the model's records and its coarsest pages are in the core and what the core asked for since
 * the row named the model is made (`ClusterRows.drawn`, with the row's `ClusterRows.linked`); until then, and whenever
 * the core refuses them, the row draws its plain mesh and levels. The views' passes are flagged `CLUSTERS` while the World holds a cluster mesh
 * (`viewRows.ts`) and `Graphics.clusters` is on (the public switch, read every frame): a pass without the flag draws
 * every row's plain mesh. A material with vertex code moves nothing where its mesh draws by clusters (ruling R132: the
 * kind writes its own position after the code), which is said once by the material's name (`tellClusters`: asked a
 * frame of each material run drawn by clusters, not of each renderer). The views' error threshold is the tier's
 * `clusterPixelError` over its `lodBias`, handed to the core with the tier's `clusterMemory` (`ClusterRows.write`).
 * A mesh with a place in its scene's bake draws by its clusters like another: its bins are its atlas's, its instance has
 * its rectangle, and its pages have its second UV set.
 * What draws plain on purpose: a renderer that refuses decals (a bin's draw has no bit a renderer), a mesh with a
 * surface whose material is not opaque or cutout (a bin is one of those), a renderer in an `LODGroup` (the cluster plan
 * does not read a group's level yet), a node-space part (its cluster mesh is its model-space twin's,
 * drawn through a pose the instance has no column for yet), a static block's rows and an HLOD proxy's.
 *
 * **Lightmaps** (task D5a). A mesh with a place in its scene's bake (`WorldLightmaps.slotsOf`, as Babylon's mesh
 * feature asks) draws from batches of its own, one a lightmap atlas (`LIGHTMAP`, the atlas's row: `lightmapRows.ts`),
 * and its row carries its rectangle. Resolved again when a bake is read, and when its node moves off its place.
 *
 * **Release.** A destroyed renderer's rows go at once (`release`); a World let go gives every row back
 * (`releaseWorld`), and the next World starts clean. The surface's host going (`dispose`) frees nothing: its rows went
 * with it.
 */
import type { Component } from "../../../core/Component";
import type { World } from "../../../core/World";
import { submeshRows } from "../../../scene/modelRows";
import type { ClusterMesh } from "../../../models/clusters/types";
import { Assets } from "../../../scene/Assets";
import type { ModelImpostor } from "../../../scene/lod/types";
import { beginMeshLookups, DEFAULT_SLOT, endMeshLookups, materialSlots, meshesIfLoaded, modelLoadVersion, type ModelMesh, type SurfaceInfo } from "../../../scene/models";
import { MeshRenderer } from "../../meshRenderer";
import { meshBounds } from "../../visibility/bounds";
import {
  BATCH,
  BATCH_FLAGS,
  DRAWABLE,
  DRAWABLE_FLAGS,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  MESH,
  MESH_FLAGS,
  MESH_INDEX_FORMAT_U32,
  MESH_STREAMS,
  OCCLUSION_ROLE_AUTO,
  OCCLUSION_ROLE_NONE,
  OCCLUSION_ROLE_OCCLUDEE,
  OCCLUSION_ROLE_OCCLUDER,
  SUBMESH,
} from "../abi";
import { Graphics } from "../../Graphics";
import { drawnOccluder, namesGraph } from "../../visibility/occlusion/occluders";
import { modelMaterialMap } from "../../materialResolution";
import { Occluders, occlusionTier } from "../Occluders";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT, type OtherTable } from "../MeshWriter";
import { fieldRowsOf, type FieldRows } from "./distanceFieldRows";
import { materialRunsOf, type MaterialRowState } from "./materialRows";
import { shaderRegistry } from "./shaderRegistry";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { CLUSTER_SURFACES, ClusterRows } from "./clusterRows";
import { worldLightmaps, type LightmapAtlas, type RendererLightmap } from "../../lightmaps/worldLightmaps";
import { LightmapRows, type LightmapRow } from "./lightmapRows";
import { listRoom } from "./listRoom";
import { sameMeshes } from "./meshLists";
import { LodRows } from "./lodRows";
import { fillMesh, meshLayoutWord, meshStreams, meshVertexBytes, vertexLayout, type MeshDeform } from "./meshBytes";
import { HlodRows } from "./hlodRows";
import { ImpostorRows } from "./impostorRows";
import { FadeTwins } from "./fadeTwins";
import { CrowdRows } from "./crowdRows";
import { slotSource, type SlotSource, type StaticBatch, type StaticPaths, type StaticShared } from "./heldDraws";
import { StaticBlockRows } from "./staticBlockRows";
import { skinRows, type SkinRows } from "./skinDrawer";
import { hlodProxiesOf } from "../../hlod/proxies";
import { staticBlockRoute } from "../../staticBlocks";
import { ViewRows } from "./viewRows";
import { VisibilityAnswer } from "./visibilityAnswer";

/** A model mesh's rows: its mesh row, its submesh rows, and whether its bytes reached the core. */
interface MeshRow {
  readonly src: ModelMesh;
  handle: number;
  submeshes: readonly number[];
  /** Its bytes are in the core's room for them, not on the device yet: a device that refused them is offered them again. */
  staged: boolean;
  sent: boolean;
  /** The device had no memory for it once (task Q34): it counts as sent again only when the device says it has it. */
  short: boolean;
  users: number;
}

/** Task D8b″: what a renderer draws by clusters. */
interface ClusterUse {
  /** One a model mesh: its cluster mesh, held in `ClusterRows`; null for one that draws plain. */
  readonly meshes: readonly (ClusterMesh | null)[];
  /** One a model mesh: 1 while its row is flagged `CLUSTERED`. */
  readonly flagged: Uint8Array;
  /** One a model mesh: the wait its row began when its mesh row named the model (`ClusterRows.linked`); 0: not yet. */
  readonly since: Uint32Array;
}

/** A run of material rows: a model mesh's surfaces as a renderer resolves them. */
interface MaterialRun {
  readonly key: string;
  readonly surfaces: readonly SurfaceInfo[];
  /** One path a surface (`""`: the surface's own), kept for the material writer. */
  readonly paths: readonly string[];
  /** One row state a surface, as the material writer resolved it when the run was keyed (part of the key). */
  readonly states: readonly MaterialRowState[];
  readonly transparent: boolean;
  /**
   * One a surface: its row is drawn opaque, whatever made it so (a file, a script Material, an override), so it hides
   * what is behind it (part of the key: a graph named directly never does, `namesGraph`). `opaque`: they all do.
   */
  readonly hides: readonly boolean[];
  readonly opaque: boolean;
  /**
   * Task D8b″: four words a surface, its row's words of code (shader, features low and high, shading model) as they
   * were when the run, drawn by clusters, was last asked about its vertex code (`tellClusters`).
   */
  readonly code: Uint32Array;
  /**
   * The renderers' rows that draw by clusters with this run, its place in the list of such runs (-1: not in it), and
   * the mesh (`MeshRenderer.mesh`) of the first of them, for the name `tellClusters` says a surface's own material by.
   */
  clustered: number;
  clusteredAt: number;
  clusteredMesh: string;
  /** By lightmap atlas (null: none): the renderers' rows that may draw by clusters with this run, flagged or not yet (`binRun`). */
  readonly binned: Map<LightmapAtlas | null, number>;
  handles: readonly number[];
  users: number;
  /**
   * Task D14: the impostor whose material row this run is (`impostorRows.ts` makes, writes and frees the row; the
   * material writer knows nothing of it); null for a model mesh's surfaces.
   */
  readonly impostor: ModelImpostor | null;
}

/** A batch: a mesh row drawn with a material run, under a renderer's switches. */
interface BatchRow {
  readonly key: string;
  readonly mesh: MeshRow;
  readonly run: MaterialRun;
  readonly flags: number;
  /**
   * Its crossfade twin (task D24, R109): the same draw with `BATCH_FLAGS.FADE`, whose instances carry their fade and
   * dither by it (`Batch.fade_batch`); null for a batch whose drawables never fade. Held by this batch.
   */
  readonly twin: BatchRow | null;
  /** Its lightmap atlas's row (`Batch.lightmap`), held by this batch; null for a batch that is not lightmapped. */
  readonly lightmap: LightmapRow | null;
  handle: number;
  users: number;
}

/** The submeshes one copy of each of a renderer's rows draws at most: by the level of each that has the most. */
function partsOf(levels: readonly (readonly (BatchRow | null)[])[]): number {
  let parts = 0;
  for (let i = 0; i < levels.length; i++) {
    const row = levels[i]!;
    let most = 0;
    for (let k = 0; k < row.length; k++) if (row[k]) most = Math.max(most, submeshRows(row[k]!.mesh.src));
    parts += most;
  }
  return parts;
}

/** One renderer's rows. */
interface Entry {
  readonly renderer: MeshRenderer;
  readonly entity: number;
  /**
   * The model meshes it draws (null: not loaded), and per model mesh its batch a level (null: nothing at that level,
   * where another mesh's impostor card draws the model) and its material run.
   */
  sources: readonly ModelMesh[] | null;
  levels: (BatchRow | null)[][];
  runs: MaterialRun[];
  /**
   * Task D14. Per model mesh, the last level whose own batch its casters are of: the levels past it cast as that one
   * (the last level before a drawn impostor's; the last level of all without one). And the impostors its model
   * meshes carry, each held once (`ImpostorRows.hold`).
   */
  tops: number[];
  impostors: readonly ModelImpostor[];
  /** Where its model meshes sample their lightmaps; null when none does. */
  lightmap: RendererLightmap | null;
  /** Its drawable rows, one a model mesh (0: not made yet). */
  handles: number[];
  /** Its drawable rows' sort ids. */
  sortIds: number[];
  /** What its rows were last written with: the node's `tVersion`, its layer, its flags, its LOD group's row (-2: never). */
  tv: number;
  layer: number;
  flags: number;
  group: number;
  /** The occlusion role (`OCCLUSION_ROLE_*`) its rows were last written with; -1: none yet (task O1). */
  role: number;
  /** Its rows are written up to what it draws. */
  settled: boolean;
  /** Its group crossfades (`LodRows.crossfades`) as it was last resolved: its batches have twins, its rows `FADE`. */
  fades: boolean;
  /** What its rows take of `WorldRows.parts`. */
  parts: number;
  /** In the pending list. */
  queued: boolean;
  /** The rescan that last saw it (-2: not yet, -1: dropped). */
  seen: number;
}

const NO_RUN: readonly number[] = [];
/** The runs and the batches of a renderer that draws nothing by clusters from now on (`useClusters`). */
const NO_RUNS: readonly MaterialRun[] = [];
const NO_LEVELS: readonly (readonly (BatchRow | null)[])[] = [];
/** The impostors of a renderer whose model has none. */
const NO_IMPOSTORS: readonly ModelImpostor[] = [];
/** An impostor's material run: its one row, as `impostorRows.ts` writes it (opaque, drawn from both sides). */
const IMPOSTOR_SURFACES: readonly SurfaceInfo[] = [DEFAULT_SLOT];
const IMPOSTOR_PATHS: readonly string[] = [""];
const IMPOSTOR_STATES: readonly MaterialRowState[] = [{ kind: MATERIAL_SURFACE_OPAQUE, flags: MATERIAL_FLAGS.DOUBLE_SIDED, alphaCutoff: 0 }];
/** (A card hides nothing behind it: its coverage is its atlas's.) */
const IMPOSTOR_HIDES: readonly boolean[] = [false];

/** Whether a renderer's rows are in the global distance field. */
const inField = (r: MeshRenderer): boolean => r.isActiveAndEnabled && r.distanceField;

/** See the file's header. */
export const worldRows: RowWriterFactory = (context) => new WorldRows(context);

class WorldRows implements RowWriter {
  private readonly host: CoreHost;
  private readonly lod: LodRows;
  private readonly views: ViewRows;
  private readonly answer: VisibilityAnswer;
  /** The World's streamed static blocks (`staticBlockRows.ts`), drawn from the same shared rows. */
  private readonly statics: StaticBlockRows;
  /** The World's decoded HLOD proxies (`hlodRows.ts`), drawn from the same shared rows. */
  private readonly proxies: HlodRows;
  /** The skinning drawer's rows (`skinDrawer.ts`, task D14): the plugin's skinned drawables, drawn from the same shared rows. */
  private readonly skins: SkinRows;
  /** The atlases the World's batches draw with, and the bake generation the renderers were last resolved under. */
  private readonly lightmaps: LightmapRows;
  private baked = -1;
  /** Task D14: the impostors' material rows (`impostorRows.ts`), and its `version` when the renderers that carry one were last resolved. */
  private readonly impostors: ImpostorRows;
  private impostorVersion = 0;
  /** What has the pipelines of the batches' crossfades made before they fade (`fadeTwins.ts`). */
  private readonly twins: FadeTwins;
  /** The World's crowds (`crowdRows.ts`). */
  private readonly crowds: CrowdRows;
  private world: World | null = null;

  private readonly entries: Entry[] = [];
  private readonly byRenderer = new Map<MeshRenderer, Entry>();
  private readonly pending: Entry[] = [];
  private readonly meshes = new Map<ModelMesh, MeshRow>();
  private readonly runs = new Map<string, MaterialRun>();
  private readonly batches = new Map<string, BatchRow>();
  /** Rows waiting to be made (or, for a mesh, its bytes to be handed over), and the batches waiting to be written. */
  private readonly newMeshes: MeshRow[] = [];
  /** The meshes sent whose memory the device has yet to vouch for ({@link hearMeshes}). */
  private readonly unheard: MeshRow[] = [];
  private readonly newRuns: MaterialRun[] = [];
  private readonly newBatches: BatchRow[] = [];
  /** Live counts: drawable rows wanted, submesh and material rows held. */
  private held = 0;
  /**
   * What one list of a pass may hold beside a copy of every drawable row (`listRoom.ts`), kept as the rows change: the
   * renderers' rows that can crossfade (those of an entry whose `fades` is set: a list holds such a row twice while
   * it fades), and the draws a list makes of its ranges (the sum over the batches of their mesh's submesh rows).
   */
  private fading = 0;
  /** The submeshes of the renderers' rows, a row that can crossfade twice: theirs in `ListRoom.casters`. */
  private parts = 0;
  private batchDraws = 0;
  private submeshesHeld = 0;
  private materialsHeld = 0;
  private sortIds = 0;
  /** Where `sync` last read the World. */
  private structure = -1;
  private cursor = -1;
  private loads = -1;
  /** `Assets._version` when the models were last asked for. */
  private files = -1;
  private lodVersion = -1;
  /** The material writer's `version` when the runs were last resolved. */
  private materials = -1;
  /** The material writer's answer for one row, filled by `rowState`. */
  private readonly state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  /** The structure moved: every settled renderer's flags and group are compared again in `write`. */
  private recheck = false;
  private stamp = 0;
  /** Ids that name model meshes and surfaces in the shared rows' keys. */
  private readonly ids = new WeakMap<object, number>();
  private nextId = 1;
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly casterRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly bounds = new Float32Array(6);
  /** The core's device the mesh bytes were sent to (`CoreHost.deviceAttaches`). */
  private attaches: number;
  /**
   * Task O1: what the World's renderers and its HLOD proxies occlude with, one writer for both (the proxies' rows are
   * given it), the core frame's (it declares whatever `extraction` says).
   */
  private readonly occluders = new Occluders(true);
  /** Task D8b″: the cluster meshes the renderers' model meshes draw by, as the core's rows and bytes. */
  private readonly clusters: ClusterRows;
  /** The renderers with a cluster mesh. */
  private readonly clustered = new Map<Entry, ClusterUse>();
  /** `ClusterRows.version` when the settled renderers' `CLUSTERED` flags were last looked at. */
  private clusterVersion = 0;
  /** The material runs some renderer's row draws by clusters with (`MaterialRun.clustered` is not 0): what `tellClusters` walks. */
  private readonly clusterRuns: MaterialRun[] = [];
  /** The surfaces of the material runs some row may draw by clusters with, once an atlas (`binRun`): a bin each a cluster view may draw, mirrored and not. */
  private binSurfaces = 0;
  /**
   * FX37: the renderers with a cluster mesh that draws plain because `binSurfaces` had no room for its run
   * (`CLUSTER_SURFACES`), and whether some came since: they are resolved again then.
   */
  private readonly crowded = new Set<Entry>();
  private binsFreed = false;
  /** A renderer whose occluder the core holds from this frame on: its first row names it. */
  private readonly occluderDeclared = (owner: object, id: number): void => {
    const e = owner as Entry;
    if (e.seen !== -1 && e.handles.length > 0 && e.handles[0] !== 0 && e.role >= 0) this.host.drawables.setOcclusion(e.handles[0]!, e.role, id);
  };

  /** Task D8c1: the renderers' rows in the global distance field, and its `version` when they were last told. */
  private readonly field: FieldRows;
  private fieldVersion = 0;

  constructor(private readonly context: CoreFrameContext) {
    const host = (this.host = context.host);
    this.field = fieldRowsOf(host);
    this.attaches = host.deviceAttaches;
    this.lod = new LodRows(host);
    this.clusters = new ClusterRows(host);
    this.lightmaps = new LightmapRows(context);
    this.impostors = new ImpostorRows(context);
    this.impostorVersion = this.impostors.version;
    this.twins = new FadeTwins(host);
    this.views = new ViewRows(host, () => context.pixelGrid());
    this.answer = new VisibilityAnswer(host, {
      handlesOf: (renderer) => this.byRenderer.get(renderer)?.handles ?? null,
      membersOf: (group) => this.lod.membersOf(group),
    });
    const shared: StaticShared = {
      hold: (src, meshes, paths, flags, fades) => this.holdBatch(src, meshes, paths, flags, fades),
      drop: (batch) => this.dropHeld(batch as BatchRow),
      sortId: () => ++this.sortIds,
    };
    this.statics = new StaticBlockRows(host, shared);
    this.proxies = new HlodRows(host, shared, this.occluders);
    this.skins = skinRows(host);
    // (D14b) a skinned drawable's `LODGroup` is its member's, as a renderer's is its own (`LodRows` asks the
    // membership, which knows every kind of member; its parameter names the renderers' type: hence the cast)
    const lod = this.lod;
    this.skins.attach(shared, {
      get version() {
        return lod.version;
      },
      groupRowOf: (member) => lod.groupRowOf(member),
    });
    this.crowds = new CrowdRows(host);
  }

  sync(world: World): void {
    if (world !== this.world) {
      if (this.world !== null) this.releaseWorld();
      this.world = world;
      this.answer.bind(world);
    }
    // The World's streamed static blocks draw here (the first renderer of a World to sync takes them, as Babylon's mesh
    // feature does); refused ones are offered again.
    const route = staticBlockRoute(world);
    if (route.attached === null) route.attach(this.statics);
    if (route.attached === this.statics) {
      // (the World's HLOD selection fades its cells: `staticBlockRows.ts`, "Fade")
      this.statics.follow(hlodProxiesOf(world));
      route.frame();
    }
    this.proxies.sync(world);
    this.crowds.sync(world);
    this.lod.sync(world);
    const changes = MeshRenderer._changes;
    if (world.structureVersion !== this.structure || !changes.readable(this.cursor)) {
      this.structure = world.structureVersion;
      this.rescan(world);
    } else {
      for (let at = this.cursor; at < changes.end; at++) {
        const e = this.byRenderer.get(changes.at(at));
        if (e !== undefined) this.queue(e);
      }
    }
    this.cursor = changes.end;
    // A model loaded, or a project file changed: the look is what loads a model again whose file or import settings
    // changed (`meshesIfLoaded`: nothing else need ask for one these rows alone draw, Q10). One whose meshes are the
    // same stays (Q14). A load the look starts moves the version: it looks once more the next frame.
    const loads = modelLoadVersion(), files = Assets._version;
    if (loads !== this.loads || files !== this.files) {
      this.loads = loads;
      this.files = files;
      this.modelsChanged();
    }
    // A material file loaded or changed: every renderer's runs are keyed again (a run whose rows resolve the same is
    // kept; one of another kind is made, and the old one freed with its last user).
    // The static blocks' and the proxies' draws likewise (H1). A bake read or written: every renderer's place in it.
    this.lightmaps.follow(worldLightmaps(world));
    const materials = materialRunsOf(this.host).version, baked = worldLightmaps(world).generation;
    if (materials !== this.materials) {
      this.statics.materialsChanged();
      this.proxies.materialsChanged();
    }
    if (materials !== this.materials || baked !== this.baked) {
      this.materials = materials;
      this.baked = baked;
      const entries = this.entries;
      for (let i = 0; i < entries.length; i++) this.queue(entries[i]!);
    }
    // (D14) an impostor became drawable, or stopped being (its atlases taken, or lost with a device): the renderers
    // that carry one name its batch, or their last mesh level, from this frame on
    const impostors = this.impostors.version;
    if (impostors !== this.impostorVersion) {
      this.impostorVersion = impostors;
      const entries = this.entries;
      for (let i = 0; i < entries.length; i++) if (entries[i]!.impostors.length !== 0) this.queue(entries[i]!);
    }
    // (D8c1) the global distance field has a use from now on: every renderer's rows are told to it
    if (this.field.version !== this.fieldVersion) {
      this.fieldVersion = this.field.version;
      const entries = this.entries;
      for (let i = 0; i < entries.length; i++) this.queue(entries[i]!);
    }
  }

  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const world = this.world, room = listRoom(this.host);
    if (world === null) {
      room.instances = room.draws = room.casters = 0;
      return;
    }
    const pending = this.pending;
    if (this.binsFreed) {
      this.binsFreed = false;
      if (this.crowded.size !== 0) for (const e of this.crowded) this.queue(e);
    }
    for (let i = 0; i < pending.length; i++) this.resolve(pending[i]!);
    // (D14) the skinned drawables hold what they draw before the rows still to be made are counted
    this.skins.hold();
    // Runs of rows next to each other, which rows the core reuses one at a time may not be: room for the runs still to
    // be made beside every row held (as `coreMeshRows.ts` counts them).
    let submeshRuns = 0, materialRuns = 0;
    for (let i = 0; i < this.newMeshes.length; i++) if (this.newMeshes[i]!.handle === 0) submeshRuns += submeshRows(this.newMeshes[i]!.src);
    for (let i = 0; i < this.newRuns.length; i++) materialRuns += this.newRuns[i]!.surfaces.length;
    const held = this.held + this.twins.rows;
    this.statics.prepare(capacities, held, settings.renderOrigin);
    this.proxies.prepare(capacities, held + this.statics.drawablesHeld, this.statics.blockRowsHeld, settings.renderOrigin);
    this.twins.prepare(capacities);
    this.skins.prepare(capacities, settings, held + this.statics.drawablesHeld + this.proxies.drawablesHeld, this.meshes.size);
    capacities.batches = Math.max(capacities.batches, this.batches.size);
    capacities.meshes = Math.max(capacities.meshes, this.meshes.size);
    capacities.submeshes = Math.max(capacities.submeshes, this.submeshesHeld + submeshRuns);
    // (D14: and a row each impostor held, which `impostorRows.ts` makes)
    capacities.materials = Math.max(capacities.materials, this.materialsHeld + materialRuns + this.impostors.materials);
    this.lightmaps.prepare(capacities);
    this.crowds.prepare(capacities, settings); // after the materials' line: its rows are beside theirs
    this.lod.prepare(capacities, settings);
    // What one list of a pass can hold (`listRoom.ts`): a copy of every drawable these rows hold (a static block's rows
    // and a proxy's are drawn as a renderer's are) and a second of each row that can crossfade; a draw for each submesh
    // of each batch, and one for each bin of the crowds (which draw in the shadow rows' lists too). The cameras' passes
    // take it once each here, the shadow rows' lists in `lightRows.ts`.
    room.instances = held + this.statics.drawablesHeld + this.proxies.drawablesHeld + this.skins.drawablesHeld + this.fading;
    room.draws = this.batchDraws + this.crowds.bins;
    room.casters = this.parts + this.twins.parts + this.statics.partsHeld + this.proxies.partsHeld + this.skins.partsHeld;
    this.views.prepare(world, capacities, settings, room.instances, room.draws);
    // (after the views': a cluster view's bins are draws of its camera's list that are no range, counted a camera)
    // (`Graphics.clusters` off: no camera draws clusters, and the core asks for nothing of theirs)
    this.clusters.prepare(capacities, this.binSurfaces, Graphics.clusters ? this.views.cameraCount : 0);
    // Task O1: the occlusion stage, as Babylon's frame asks for it (`coreViewRows.ts`' `askOcclusion`): while the
    // quality tier occludes (a buffer, a budget, a view) and a camera asks (`OCCLUDE` on its view row, `viewRows.ts`),
    // with the tier's fields in the frame's settings and the arena's room for the declarations waiting.
    const tier = Graphics.tier;
    if (tier.occlusionBuffer !== "off" && tier.occluderBudget > 0 && tier.occlusionViews > 0 && this.views.occludes) {
      this.occluders.request(this.host);
      occlusionTier(tier, settings);
      this.occluders.prepare(capacities);
    }
  }

  write(): void {
    const world = this.world;
    if (world === null) return;
    this.lod.write();
    // (D8b″) the cluster models' rows, records and pages (streamed within the tier's `clusterMemory`, in megabytes),
    // before the flags that say they draw
    // and the views' error threshold, as Babylon's views have it (`clusterDraws.ts`): the tier's over its LOD bias
    const tier = Graphics.tier;
    this.clusters.write(tier.clusterMemory * 1024 * 1024, tier.clusterPixelError / Math.max(tier.lodBias, 1e-3));
    const attaches = this.host.deviceAttaches;
    if (attaches !== this.attaches) {
      this.attaches = attaches;
      this.sendAgain();
    }
    this.makeMeshes();
    this.makeRuns();
    // (D14) the impostors' material rows, before the batches that name them
    this.impostors.step();
    this.lightmaps.write();
    this.writeBatches();
    this.twins.write();
    this.statics.write();
    this.proxies.write();
    this.skins.write();
    const pending = this.pending;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const e = pending[i]!;
      if (this.writeEntry(world, e)) e.queued = false;
      else pending[kept++] = e;
    }
    pending.length = kept;
    // the renderers' occluders waiting, after the rows that name them were made (each owner told through its own)
    if (this.occluders.pending) this.occluders.flush(this.host);
    // The settled renderers: a moved node's matrix, a changed layer, a changed LOD group's row.
    const recheck = this.recheck, groups = recheck || this.lod.version !== this.lodVersion;
    this.recheck = false;
    this.lodVersion = this.lod.version;
    // (D8b″) a cluster model came in, went or was handed again: the renderers that draw by one are looked at again
    const clusters = this.clusters.version !== this.clusterVersion && this.clustered.size !== 0;
    this.clusterVersion = this.clusters.version;
    const entries = this.entries, tVersion = world.tVersion, layers = world.layers;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (!e.settled) continue;
      const entity = e.entity;
      if (tVersion[entity] !== e.tv) this.place(world, e);
      // (groups: a renderer that joined or left a crossfading group gets or loses its `FADE` and twins)
      if (groups || layers[entity] !== e.layer || (clusters && this.clustered.has(e))) this.writeFlags(e);
      if (groups) this.writeGroup(e);
    }
    if (this.clusterRuns.length !== 0) this.tellClusters();
    // (`Graphics.clusters` off: no pass draws clusters, so every row draws its plain mesh, `CLUSTERED` or not)
    this.views.write(this.clusters.any && Graphics.clusters);
    this.crowds.write(this.views.planned);
  }

  apply(): void {
    this.answer.apply(this.views.planned);
  }

  release(component: Component): void {
    if (!(component instanceof MeshRenderer)) return;
    const e = this.byRenderer.get(component);
    if (e === undefined) return;
    this.drop(e);
    this.byRenderer.delete(component);
    const i = this.entries.indexOf(e);
    if (i >= 0) this.entries.splice(i, 1);
  }

  releaseWorld(): void {
    const entries = this.entries;
    for (let i = 0; i < entries.length; i++) this.drop(entries[i]!);
    this.statics.release();
    this.proxies.release();
    this.skins.release();
    this.crowds.release();
    this.twins.release();
    this.impostors.release();
    this.lightmaps.unfollow();
    const world = this.world;
    if (world !== null && staticBlockRoute(world).attached === this.statics) staticBlockRoute(world).attach(null);
    this.lod.release();
    this.forget();
    this.host.forgetErrors(); // (V5: what this World was warned of is news to the next)
  }

  dispose(): void {
    const world = this.world;
    if (world !== null && staticBlockRoute(world).attached === this.statics) staticBlockRoute(world).attach(null);
    this.statics.forget();
    this.proxies.forget();
    this.skins.forget();
    this.crowds.forget();
    this.twins.forget();
    this.impostors.forget();
    this.lod.forget();
    this.clusters.forget();
    this.clustered.clear();
    this.clusterRuns.length = 0;
    this.binSurfaces = 0;
    this.crowded.clear();
    this.forget();
    this.occluders.reset(); // the core's declarations went with its host
  }

  // --- Renderers ----------------------------------------------------------------------------------------------------

  /** Every renderer of `world` looked at again: new ones queued, changed ones queued, gone ones dropped. */
  private rescan(world: World): void {
    const stamp = ++this.stamp;
    const list = world._componentsOfType(MeshRenderer);
    const entries = this.entries;
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      let e = this.byRenderer.get(r);
      if (e === undefined) {
        e = { renderer: r, entity: r.node.entity, sources: null, levels: [], runs: [], tops: [], impostors: NO_IMPOSTORS, lightmap: null, handles: [], sortIds: [], tv: -1, layer: -1, flags: -1, group: -2, role: -1, settled: false, fades: false, parts: 0, queued: false, seen: -2 };
        this.byRenderer.set(r, e);
        entries.push(e);
      }
      if (e.seen === -2) this.queue(e); // new
      e.seen = stamp;
    }
    // The others may have been enabled, disabled or moved in the tree: `write` looks at their flags and group again.
    this.recheck = true;
    let kept = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.seen === stamp) entries[kept++] = e;
      else {
        this.drop(e);
        this.byRenderer.delete(e.renderer);
      }
    }
    entries.length = kept;
  }

  /** Every model drawn is asked for again: the renderers and the static blocks whose model has other meshes now follow it. */
  private modelsChanged(): void {
    beginMeshLookups(); // each model asked for once, whoever draws it
    try {
      this.statics.modelsChanged();
      const entries = this.entries;
      for (let i = 0; i < entries.length; i++) if (!sameMeshes(meshesIfLoaded(entries[i]!.renderer.mesh), entries[i]!.sources)) this.queue(entries[i]!);
    } finally {
      endMeshLookups();
    }
  }

  private queue(e: Entry): void {
    e.settled = false;
    if (e.queued) return;
    e.queued = true;
    this.pending.push(e);
  }

  /** What a changed renderer draws: its model meshes' batches a level and material runs (made where missing). */
  private resolve(e: Entry): void {
    if (e.seen === -1) return; // dropped since it was queued
    const r = e.renderer;
    const sources = meshesIfLoaded(r.mesh);
    const levels: (BatchRow | null)[][] = [], runs: MaterialRun[] = [], tops: number[] = [];
    const fades = this.lod.crossfades(r);
    const lightmap = sources === null ? null : worldLightmaps(this.world!).slotsOf(r);
    // (D14) the impostors its model meshes carry, held before those it held are let go (`unuse`)
    let impostors = NO_IMPOSTORS;
    if (sources !== null) {
      for (let i = 0; i < sources.length; i++) {
        const impostor = sources[i]!.lods?.impostor;
        if (impostor === undefined || impostors.includes(impostor)) continue;
        this.impostors.hold(impostor);
        impostors = impostors === NO_IMPOSTORS ? [impostor] : [...impostors, impostor];
      }
    }
    if (sources !== null) {
      const slots = materialSlots(sources);
      let flags: number = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN;
      if (r.castShadows) flags |= BATCH_FLAGS.CAST_SHADOW;
      if (r.receiveShadows) flags |= BATCH_FLAGS.RECEIVE_SHADOW;
      // (K76) the "takes decals" bit is a draw's, so a renderer that refuses them draws from batches of its own
      if (!r.receiveDecals) flags |= BATCH_FLAGS.REFUSES_DECALS;
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i]!;
        const run = this.runFor(r, src, slots);
        runs.push(run);
        const perLevel: (BatchRow | null)[] = [];
        const n = src.lods?.levels.length ?? 1;
        const atlas = lightmap?.slot(i)?.atlas ?? null;
        // (D14) from its model's impostor level on, once the impostor is drawable: the card for the first mesh that
        // carries it, nothing for the others (`meshes.ts`' `meshLevel`)
        const impostor = src.lods?.impostor;
        const material = impostor !== undefined && impostor.level >= 1 ? this.impostors.materialOf(impostor) : 0;
        const top = material !== 0 ? Math.min(impostor!.level, DRAWABLE_LEVELS) - 1 : DRAWABLE_LEVELS - 1;
        let card: BatchRow | null = null;
        if (top < DRAWABLE_LEVELS - 1 && sources.findIndex((s) => s.lods?.impostor === impostor) === i) card = this.impostorBatch(impostor!, material, flags);
        for (let k = 0; k < DRAWABLE_LEVELS; k++) {
          if (k > top) {
            perLevel.push(card);
            continue;
          }
          const mesh = src.lods ? src.lods.levels[Math.min(k, n - 1)]!.mesh : src;
          perLevel.push(this.batchFor(mesh, run, this.culledFlags(mesh, run, flags), fades, atlas));
        }
        levels.push(perLevel);
        tops.push(top);
      }
      // What it occludes with (task O1), declared before `frame_begin` sizes the arena: by its rows as they are drawn,
      // so a material its import settings name (C8), a script Material and an override (C12) count.
      const o = drawnOccluder(sources, runs.map((run) => run.hides));
      this.occluders.occluder(e, o.geometries, o.local, o.opaque, this.occluderDeclared);
    }
    // What it draws now is held before what it drew is let go, so the shared rows it keeps are not freed between.
    for (let i = 0; i < levels.length; i++) {
      runs[i]!.users++;
      for (let k = 0; k < DRAWABLE_LEVELS; k++) {
        const batch = levels[i]![k] ?? null;
        if (batch === null) continue;
        batch.users++;
        if (batch.twin !== null || (batch.flags & BATCH_FLAGS.IMPOSTOR) !== 0) this.twins.ask(batch, this.world!.worldMatrix64(e.entity), e.entity * 16, ++this.sortIds);
      }
    }
    this.useClusters(e, sources !== null ? this.clusterMeshes(e, sources, runs, levels) : null, runs, levels);
    this.unuse(e);
    e.impostors = impostors;
    e.tops = tops;
    // (its rows that can crossfade: those it had while it faded go, those it has now it fades come)
    this.fading += (fades ? levels.length : 0) - (e.fades ? e.handles.length : 0);
    const parts = (fades ? 2 : 1) * partsOf(levels);
    this.parts += parts - e.parts;
    e.parts = parts;
    e.fades = fades;
    e.flags = -1; // its `FADE` bit is written again
    e.sources = sources;
    e.lightmap = lightmap;
    e.levels = levels;
    e.runs = runs;
    const n = levels.length;
    this.held += n - e.handles.length;
    // A row of a model mesh it no longer draws is let go here; new ones are made in `write`.
    for (let i = n; i < e.handles.length; i++) if (e.handles[i]) {
      this.field.drop(e.handles[i]!);
      this.host.drawables.release(e.handles[i]!);
    }
    if (e.handles.length > n) e.handles.length = e.sortIds.length = n;
    while (e.handles.length < n) {
      e.handles.push(0);
      e.sortIds.push(++this.sortIds);
    }
  }

  /** Writes a renderer's rows. False while one could not be made or what it names has no row yet: it waits a frame. */
  private writeEntry(world: World, e: Entry): boolean {
    if (e.seen === -1) return true;
    const d = this.host.drawables;
    const levelRows = this.levelRows, casterRows = this.casterRows;
    let done = true;
    for (let i = 0; i < e.handles.length; i++) {
      const levels = e.levels[i]!, run = e.runs[i]!;
      let ready = run.handles.length > 0;
      for (let k = 0; k < DRAWABLE_LEVELS && ready; k++) ready = (levels[k] ?? null) === null || levels[k]!.handle !== 0;
      if (!ready) {
        done = false;
        continue;
      }
      let handle = e.handles[i]!;
      if (handle === 0) {
        handle = d.create(e.entity);
        if (handle === 0) {
          done = false;
          continue;
        }
        e.handles[i] = handle;
      }
      this.levelsOf(e, i);
      d.setLevels(handle, levelRows, casterRows, levels[0]!.mesh.handle);
      d.setMaterials(handle, run.handles[0]! & HANDLE_INDEX_MASK, run.handles.length);
      this.field.hold(handle, levels[0]!.mesh.handle, e.sources![i]!, e.renderer.mesh, run.handles, inField(e.renderer));
      this.host.transforms.writeWorld(handle, world.worldMatrix64(e.entity), e.entity * 16);
      const st = e.lightmap?.slot(i)?.scaleOffset;
      if (st) d.setParams(handle, 0, st[0]!, st[1]!, st[2]!, st[3]!);
    }
    e.tv = world.tVersion[e.entity]!;
    e.flags = -1;
    e.group = -2;
    e.role = -1; // a row made reuses a row another drawable had: its role is written whatever it is
    this.writeFlags(e);
    this.writeGroup(e);
    e.settled = done && e.group >= 0;
    return e.settled || e.handles.length === 0;
  }

  /**
   * Fills `levelRows` and `casterRows` for model mesh `i` of renderer `e`, whose batches are made: the batch row a
   * level (0: nothing drawn there), and while it casts the caster's, which past the mesh's top level (`Entry.tops`:
   * where a drawn impostor's levels begin) stays that level's (task D14: a card casts as its model's last mesh level).
   */
  private levelsOf(e: Entry, i: number): void {
    const levels = e.levels[i]!, top = e.tops[i]!, casts = e.renderer.castShadows;
    const levelRows = this.levelRows, casterRows = this.casterRows;
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      const batch = levels[k] ?? null;
      levelRows[k] = batch === null ? 0 : batch.handle & HANDLE_INDEX_MASK;
      casterRows[k] = casts ? levels[Math.min(k, top)]!.handle & HANDLE_INDEX_MASK : 0;
    }
  }

  /** A moved node's matrix into its renderer's rows. */
  private place(world: World, e: Entry): void {
    const m = world.worldMatrix64(e.entity), at = e.entity * 16, transforms = this.host.transforms;
    for (let i = 0; i < e.handles.length; i++) if (e.handles[i]) transforms.writeWorld(e.handles[i]!, m, at);
    e.tv = world.tVersion[e.entity]!;
    // it moved off its baked place: resolved without a lightmap for the next frame
    if (e.lightmap !== null && worldLightmaps(world).slotsOf(e.renderer) === null) this.queue(e);
  }

  /** The flags and layers of a renderer's rows, written when they differ from what they were written with. */
  private writeFlags(e: Entry): void {
    const r = e.renderer, world = this.world!;
    let flags: number = DRAWABLE_FLAGS.LIVE;
    if (r.isActiveAndEnabled) flags |= DRAWABLE_FLAGS.VISIBLE;
    if (r.occlusion !== "none") flags |= DRAWABLE_FLAGS.OCCLUDABLE;
    if (r.castShadows) flags |= DRAWABLE_FLAGS.CAST_SHADOW;
    if (r.receiveShadows) flags |= DRAWABLE_FLAGS.RECEIVE_SHADOW;
    if (e.fades) flags |= DRAWABLE_FLAGS.FADE;
    // its group's crossfade switched (its `LODGroup.fade`, or the tier): resolved again, with or without twins
    if (this.lod.crossfades(r) !== e.fades) this.queue(e);
    // Layout revision 7: its occlusion role, and on its first row the occluder it occludes with, once the core holds it
    // (task O1, as `coreMeshRows.ts`; until then `occluderDeclared` names it when a flush declares it).
    const role = occlusionRole(r.occlusion);
    if (role !== e.role) {
      e.role = role;
      const d = this.host.drawables, id = this.occluders.idOf(e);
      for (let i = 0; i < e.handles.length; i++) if (e.handles[i]) d.setOcclusion(e.handles[i]!, role, i === 0 ? id : 0);
    }
    const layer = world.layers[e.entity]!;
    const inIt = inField(r);
    for (let i = 0; i < e.handles.length; i++) this.field.show(e.handles[i]!, inIt);
    const use = this.clustered.size !== 0 ? this.clustered.get(e) : undefined;
    const clusters = use !== undefined && this.flagClusters(e, use);
    if (flags === e.flags && layer === e.layer && !clusters) return;
    e.flags = flags;
    e.layer = layer;
    const d = this.host.drawables;
    for (let i = 0; i < e.handles.length; i++) {
      if (!e.handles[i]) continue;
      const rowFlags = use !== undefined && use.flagged[i] === 1 ? flags | DRAWABLE_FLAGS.CLUSTERED : flags;
      d.setFlags(e.handles[i]!, rowFlags, (1 << layer) >>> 0, NO_VIS_SLOT, e.sortIds[i]!, r.sortingOffset, 0);
    }
  }

  /**
   * Task D8b″: which of a renderer's rows draw by their clusters now, and the cluster model their level 0's mesh row
   * names. The mesh row names the model once both are made and the renderer is in no `LODGroup` (the cluster plan draws
   * an instance whatever level its group chose); the row draws by its clusters once its cluster model's records and
   * coarsest pages are in the core and the pipelines the core asked for since the mesh row named the model are made
   * (FX35: its bins', asked for while it draws plain). True when a row's answer changed: its flags are written again.
   */
  private flagClusters(e: Entry, use: ClusterUse): boolean {
    const host = this.host, clusters = this.clusters;
    const grouped = this.lod.groupRowOf(e.renderer) !== 0;
    let changed = false;
    for (let i = 0; i < use.meshes.length && i < e.handles.length; i++) {
      const mesh = use.meshes[i]!;
      let on = 0;
      // (the core asks for no bin of a row in a group: `clusters/plan.rs`' `never_clustered`. One that leaves its group
      // waits for its bins anew: the device may be another by then)
      if (grouped) use.since[i] = 0;
      if (mesh !== null && !grouped && e.handles[i] !== 0) {
        // (its level 0's batch may be still to make, and with it its mesh row)
        const row = e.levels[i]?.[0]?.mesh.handle ?? 0, model = clusters.modelOf(mesh) & HANDLE_INDEX_MASK;
        // (written each time it is looked at, which is when something changed: a model's row may be another by then)
        // (`markWritten` marks a mesh row as it marks any row table's, but its type lists the tables other writers
        // fill and not this one, whose only other column writer is `writeMesh`: hence the cast)
        const at = row !== 0 && model !== 0 ? host.meshes.markWritten(MESH as unknown as OtherTable, row) : 0;
        if (at !== 0) {
          host.table(MESH).clusterModel[at] = model;
          if (use.since[i] === 0) use.since[i] = clusters.linked();
          if (clusters.drawn(mesh, use.since[i])) on = 1;
        }
      }
      if (use.flagged[i] !== on) {
        use.flagged[i] = on;
        this.runClustered(e, i, on === 1 ? 1 : -1);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Row `i` of renderer `e` starts (`by` 1) or stops (-1) drawing by clusters: its material run is counted in or out
   * of the runs `tellClusters` walks. Called while `e.runs` are the runs the row was flagged with.
   */
  private runClustered(e: Entry, i: number, by: 1 | -1): void {
    const run = e.runs[i], list = this.clusterRuns;
    if (run === undefined) return;
    run.clustered += by;
    if (by === 1 && run.clusteredAt < 0) {
      run.clusteredAt = list.length;
      run.clusteredMesh = e.renderer.mesh;
      list.push(run);
    } else if (run.clustered === 0 && run.clusteredAt >= 0) {
      // out of the list: the last run takes its place
      const last = list.pop()!;
      if (last !== run) {
        list[run.clusteredAt] = last;
        last.clusteredAt = run.clusteredAt;
      }
      run.clusteredAt = -1;
    }
  }

  /**
   * Task D8b″, ruling R132: says, once a material, that its vertex code moves no mesh drawn by clusters. Asked every
   * frame of each material run some row draws by clusters with (`clusterRuns`: a run once, however many renderers
   * draw with it), and answered again only when a row's words of code moved (a plugin registered later turns its
   * code on in rows already made).
   */
  private tellClusters(): void {
    const runs = this.clusterRuns, t = this.host.table(MATERIAL);
    const shaders = t.shader, features = t.features, models = t.shadingModel;
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r]!, handles = run.handles, was = run.code;
      for (let j = 0; j < handles.length; j++) {
        const row = handles[j]! & HANDLE_INDEX_MASK, at = j * 4;
        const shader = shaders[row]!, low = features[row * 2]!, high = features[row * 2 + 1]!, lit = models[row]!;
        if (was[at] === shader && was[at + 1] === low && was[at + 2] === high && was[at + 3] === lit) continue;
        was[at] = shader;
        was[at + 1] = low;
        was[at + 2] = high;
        was[at + 3] = lit;
        if (!shaderRegistry(this.host).vertexCode(shader, low, high, lit)) continue;
        this.clusters.tellVertexCode(run.paths[j] !== "" ? `"${run.paths[j]}"` : `"${run.surfaces[j]!.name}" of ${run.clusteredMesh}`);
      }
    }
  }

  /**
   * Task D8b″: the cluster mesh each of a renderer's model meshes draws by (null: it draws plain), or null when none
   * does. As Babylon's `syncCluster`: a renderer that refuses decals draws plain (a bin's draw carries no bit a
   * renderer), and so does a mesh with a surface no bin draws (a bin is an opaque or cutout material row).
   * And so does a mesh whose material run no row of its lightmap atlas is drawn by clusters with yet, where the runs that are leave no room
   * for its surfaces (`CLUSTER_SURFACES`, FX37): said once, and looked at again when a run goes (`crowded`).
   */
  private clusterMeshes(e: Entry, sources: readonly ModelMesh[], runs: readonly MaterialRun[], levels: readonly (readonly (BatchRow | null)[])[]): (ClusterMesh | null)[] | null {
    this.crowded.delete(e);
    if (this.clusters.refusal !== null || !e.renderer.receiveDecals) return null;
    let meshes: (ClusterMesh | null)[] | null = null;
    let surfaces = this.binSurfaces;
    for (let i = 0; i < sources.length; i++) {
      const mesh = sources[i]!.lods?.clusters?.mesh, run = runs[i]!;
      if (mesh === undefined || !binned(run, mesh.surfaces)) continue;
      const atlas = atlasOf(levels[i]);
      // (a run is counted once an atlas, by its first row: `binRun`, once this is known of every mesh of the renderer)
      if (!run.binned.has(atlas) && !runs.some((other, k) => k < i && other === run && atlasOf(levels[k]) === atlas && meshes !== null && meshes[k] !== null)) {
        if (surfaces + run.surfaces.length > CLUSTER_SURFACES) {
          this.crowded.add(e);
          this.clusters.tellNoBins();
          continue;
        }
        surfaces += run.surfaces.length;
      }
      meshes ??= new Array<ClusterMesh | null>(sources.length).fill(null);
      meshes[i] = mesh;
    }
    return meshes;
  }

  /**
   * Task D8b″: a renderer's cluster meshes are held (the new ones before the old ones are let go) and remembered.
   * `runs` and `levels`: the material runs and the batches a level of the rows `meshes` are of (the renderer's from now
   * on; `e.runs` and `e.levels` are still those it had).
   *
   * **What a row keeps** (FX37). A renderer is resolved again whenever something of it, or of any material's draw
   * state, changed. A row drawn by the clusters it was, with the material run and the level 0 batch it had, makes the
   * core ask for nothing it did not: it stays flagged, or goes on with the wait it began. A material that changes how
   * *this* mesh is drawn (its surface kind, its flags, its cutoff) gives it another run, as another material does, and
   * a renderer that starts to cast another batch: its bins may have keys no bin had, so its row starts plain, and waits.
   */
  private useClusters(e: Entry, meshes: readonly (ClusterMesh | null)[] | null, runs: readonly MaterialRun[], levels: readonly (readonly (BatchRow | null)[])[]): void {
    const had = this.clustered.get(e);
    if (meshes === null && had === undefined) return;
    const flagged = new Uint8Array(meshes?.length ?? 0), since = new Uint32Array(flagged.length);
    if (meshes !== null) {
      for (let i = 0; i < meshes.length; i++) {
        if (meshes[i] === null) continue;
        this.clusters.acquire(meshes[i]!, e.renderer.mesh);
        this.binRun(runs[i], atlasOf(levels[i]), 1);
      }
    }
    if (had !== undefined) {
      for (let i = 0; i < had.meshes.length; i++) {
        const mesh = had.meshes[i]!, batch = e.levels[i]?.[0] ?? null;
        if (mesh !== null && mesh === meshes?.[i] && e.runs[i] === runs[i] && batch !== null && batch === levels[i]?.[0] && e.handles[i]) {
          flagged[i] = had.flagged[i]!;
          since[i] = had.since[i]!;
        } else if (had.flagged[i] === 1) this.runClustered(e, i, -1); // (with the run it was flagged with: `e.runs` still has it)
        if (mesh === null) continue;
        this.clusters.release(mesh);
        this.binRun(e.runs[i], atlasOf(e.levels[i]), -1);
      }
    }
    if (meshes !== null) this.clustered.set(e, { meshes, flagged, since });
    else this.clustered.delete(e);
  }

  /**
   * A row that may draw by clusters with material run `run` and lightmap atlas `atlas` (null: none) comes (`by` 1) or
   * goes (-1): the run's surfaces are counted for each atlas it has such a row of, each a bin a cluster view may draw (`ClusterRows.prepare`). Counted from the rows
   * that may, not from those flagged: a row is flagged between `frame_begin` and `plan`, after the frame's room is said.
   */
  private binRun(run: MaterialRun | undefined, atlas: LightmapAtlas | null, by: 1 | -1): void {
    if (run === undefined) return;
    const before = run.binned.get(atlas) ?? 0;
    if (before + by === 0) run.binned.delete(atlas);
    else run.binned.set(atlas, before + by);
    if (before === 0) this.binSurfaces += run.surfaces.length;
    else if (before + by === 0) {
      this.binSurfaces -= run.surfaces.length;
      this.binsFreed = true;
    }
  }

  /**
   * The LOD group row of a renderer's rows (layout revision 7's `lod_group`, group `MESH`: its levels are written again
   * to mark the row), written when it changed; -1 while its group has no row yet (`e.group` stays below 0).
   */
  private writeGroup(e: Entry): void {
    const group = this.lod.groupRowOf(e.renderer);
    if (group === e.group) return;
    e.group = group;
    if (group < 0) {
      e.settled = false;
      if (!e.queued) this.queue(e);
      return;
    }
    const host = this.host, d = host.drawables, levelRows = this.levelRows, casterRows = this.casterRows;
    for (let i = 0; i < e.handles.length; i++) {
      const handle = e.handles[i]!;
      if (handle === 0) continue;
      this.levelsOf(e, i);
      d.setLevels(handle, levelRows, casterRows, e.levels[i]![0]!.mesh.handle);
      const row = host.meshes.rowOf(handle);
      if (row !== 0) host.table(DRAWABLE).lodGroup[row] = group;
    }
  }

  /** A renderer's rows given back, and the shared rows it used let go. */
  private drop(e: Entry): void {
    this.occluders.release(e);
    e.role = -1;
    const d = this.host.drawables;
    for (let i = 0; i < e.handles.length; i++) if (e.handles[i]) {
      this.field.drop(e.handles[i]!);
      d.release(e.handles[i]!);
    }
    this.held -= e.handles.length;
    if (e.fades) this.fading -= e.handles.length;
    this.parts -= e.parts;
    e.parts = 0;
    e.fades = false;
    e.handles.length = e.sortIds.length = 0;
    this.useClusters(e, null, NO_RUNS, NO_LEVELS);
    this.crowded.delete(e);
    this.unuse(e);
    e.lightmap = null;
    e.sources = null;
    e.levels = [];
    e.runs = [];
    e.tops = [];
    e.seen = -1;
    e.settled = false;
  }

  /** The shared rows a renderer used are let go. */
  private unuse(e: Entry): void {
    for (let i = 0; i < e.levels.length; i++) {
      const run = e.runs[i]!;
      if (--run.users === 0) this.dropRun(run);
      const levels = e.levels[i]!;
      for (let k = 0; k < levels.length; k++) {
        const batch = levels[k] ?? null;
        if (batch !== null && --batch.users === 0) this.dropBatch(batch);
      }
    }
    // (D14) after the batches that name their rows
    const impostors = e.impostors;
    for (let i = 0; i < impostors.length; i++) this.impostors.drop(impostors[i]!);
    e.impostors = NO_IMPOSTORS;
  }

  // --- Shared rows --------------------------------------------------------------------------------------------------

  private id(o: object): number {
    let id = this.ids.get(o);
    if (id === undefined) this.ids.set(o, (id = this.nextId++));
    return id;
  }

  /**
   * The material run of model mesh `src` as renderer `r` resolves its slots (made when no renderer has it). Each row's
   * kind, flags and cutoff are the material writer's answer (`rowState`) and part of the run's key, so a material that
   * resolves to another kind gets a run of its own.
   */
  private runFor(r: SlotSource, src: ModelMesh, slots: readonly { readonly surface: SurfaceInfo }[]): MaterialRun {
    const surfaces = src.surfaces.length ? src.surfaces : [DEFAULT_SLOT];
    const port = materialRunsOf(this.host), state = this.state;
    const paths: string[] = [];
    const states: MaterialRowState[] = [];
    const hides: boolean[] = [];
    let key = "";
    let transparent = false;
    for (let j = 0; j < surfaces.length; j++) {
      const surface = surfaces[j]!;
      let slot = 0;
      while (slot < slots.length && slots[slot]!.surface !== surface) slot++;
      // The port's key: a material's path, or a key of the renderer's own for an override or an instance. (The port
      // types a renderer and reads what `SlotSource` names: hence the cast.)
      const path = port.slotPath(r as MeshRenderer, slot, surface);
      paths.push(path);
      port.rowState(surface, path, state);
      states.push({ kind: state.kind, flags: state.flags, alphaCutoff: state.alphaCutoff });
      const graph = namesGraph(r.materials[slot] ?? "") || namesGraph(r.material) || namesGraph(r._drawMaterial(slot)?.asset ?? "") || namesGraph(modelMaterialMap(r.mesh)?.[surface.name] ?? "");
      hides.push(state.kind === MATERIAL_SURFACE_OPAQUE && !graph);
      key += `${this.id(surface)}:${path}:${state.kind},${state.flags},${state.alphaCutoff}${graph ? ",graph" : ""}\u0000`;
      if (state.kind === MATERIAL_SURFACE_TRANSPARENT) transparent = true;
    }
    let run = this.runs.get(key);
    if (run === undefined) {
      run = { key, surfaces, paths, states, transparent, hides, opaque: !hides.includes(false), code: new Uint32Array(states.length * 4), clustered: 0, clusteredAt: -1, clusteredMesh: "", binned: new Map(), handles: NO_RUN, users: 0, impostor: null };
      this.runs.set(key, run);
      this.newRuns.push(run);
    }
    return run;
  }

  /**
   * Task D14: the batch of `impostor`'s card drawn with its material row `material` (`ImpostorRows.materialOf`, not
   * 0), for a renderer whose batches have `flags`: see the file's header ("Impostors"). The run is the one row, which
   * `impostorRows.ts` made and frees: it is named here, held by its batches, and forgotten with the last of them.
   */
  private impostorBatch(impostor: ModelImpostor, material: number, flags: number): BatchRow {
    const key = `impostor:${this.id(impostor)}:${material}`;
    let run = this.runs.get(key);
    if (run === undefined) {
      run = { key, surfaces: IMPOSTOR_SURFACES, paths: IMPOSTOR_PATHS, states: IMPOSTOR_STATES, transparent: false, hides: IMPOSTOR_HIDES, opaque: false, code: new Uint32Array(4), clustered: 0, clusteredAt: -1, clusteredMesh: "", binned: new Map(), handles: [material], users: 0, impostor };
      this.runs.set(key, run);
    }
    const own = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.IMPOSTOR | BATCH_FLAGS.FADE | (flags & (BATCH_FLAGS.RECEIVE_SHADOW | BATCH_FLAGS.REFUSES_DECALS));
    return this.batchFor(impostor.card, run, own);
  }

  /**
   * `flags` with `GPU_CULLED` for a batch of `mesh` drawn with `run` whose instances the core may cull on the GPU
   * (task F25): an opaque one, unless the mesh has a skin or morph targets (task D14). The cull's kind draws what it
   * culls from the mesh's own buffers, and knows nothing of the skin kernel's output: a skinned mesh it drew would
   * stand in its rest pose. Such a batch is hidden by the CPU's occlusion alone and drawn by the skin kind.
   */
  private culledFlags(mesh: ModelMesh, run: MaterialRun, flags: number): number {
    if (run.transparent) return flags;
    const deformed = meshStreams(mesh.data, null, mesh as MeshDeform) & (MESH_STREAMS.JOINTS | MESH_STREAMS.MORPHS);
    return deformed !== 0 ? flags : flags | BATCH_FLAGS.GPU_CULLED;
  }

  /**
   * The batch of `mesh` drawn with `run` under `flags`, lightmapped from `atlas` when one is given (made, and its
   * mesh's rows, when nothing has it).
   */
  private batchFor(mesh: ModelMesh, run: MaterialRun, flags: number, fades = false, atlas: LightmapAtlas | null = null): BatchRow {
    if (atlas !== null) flags |= BATCH_FLAGS.LIGHTMAP;
    const key = `${this.id(mesh)}|${run.key}|${flags}${fades ? "|twin" : ""}${atlas === null ? "" : `|a${this.id(atlas)}`}`;
    let batch = this.batches.get(key);
    if (batch === undefined) {
      // the twin first, so it is in the list of batches to write before the batch that names it
      const twin = fades ? this.batchFor(mesh, run, flags | BATCH_FLAGS.FADE, false, atlas) : null;
      if (twin !== null) twin.users++; // the batch's hold on its twin
      let m = this.meshes.get(mesh);
      if (m === undefined) {
        m = { src: mesh, handle: 0, submeshes: NO_RUN, staged: false, sent: false, short: false, users: 0 };
        this.meshes.set(mesh, m);
        this.newMeshes.push(m);
      }
      m.users++;
      run.users++; // the batch's hold on its run
      batch = { key, mesh: m, run, flags, twin, lightmap: atlas === null ? null : this.lightmaps.hold(atlas), handle: 0, users: 0 };
      this.batches.set(key, batch);
      this.batchDraws += submeshRows(mesh); // a list draws its range of the batch once a submesh
      this.newBatches.push(batch);
    }
    return batch;
  }

  /**
   * The static rows' hold (`StaticShared.hold`): the batch of model mesh `src` (of the model whose meshes are
   * `meshes`) with its slots resolved from `paths` under `flags` (GPU-culled unless a material blends), and its run,
   * each held once more.
   */
  private holdBatch(src: ModelMesh, meshes: readonly ModelMesh[], paths: StaticPaths, flags: number, fades: boolean): StaticBatch {
    const run = this.runFor(slotSource(paths), src, materialSlots(meshes));
    const batch = this.batchFor(src, run, this.culledFlags(src, run, flags), fades);
    run.users++;
    batch.users++;
    return batch;
  }

  /** Lets go of what {@link holdBatch} held. */
  private dropHeld(batch: BatchRow): void {
    const run = batch.run;
    if (--run.users === 0) this.dropRun(run);
    if (--batch.users === 0) this.dropBatch(batch);
  }

  private dropBatch(batch: BatchRow): void {
    if (this.batches.get(batch.key) !== batch) return;
    this.batches.delete(batch.key);
    this.twins.forgetBatch(batch);
    this.batchDraws -= submeshRows(batch.mesh.src);
    if (batch.handle !== 0) this.host.free(BATCH.id, batch.handle);
    batch.handle = 0;
    const m = batch.mesh;
    if (--m.users === 0) this.dropMesh(m);
    if (--batch.run.users === 0) this.dropRun(batch.run);
    if (batch.lightmap !== null) this.lightmaps.drop(batch.lightmap);
    const twin = batch.twin;
    if (twin !== null && --twin.users === 0) this.dropBatch(twin);
  }

  private dropMesh(m: MeshRow): void {
    if (this.meshes.get(m.src) !== m) return;
    this.meshes.delete(m.src);
    if (m.handle !== 0) {
      // its geometry back to the core's arena (task D24's `mesh_free`; the worker's core frees its own through the
      // memory's tap)
      this.host.meshFree(m.handle);
      this.host.free(MESH.id, m.handle);
      for (let i = 0; i < m.submeshes.length; i++) this.host.free(SUBMESH.id, m.submeshes[i]!);
      this.submeshesHeld -= m.submeshes.length;
    }
    m.handle = 0;
    m.submeshes = NO_RUN;
  }

  private dropRun(run: MaterialRun): void {
    if (this.runs.get(run.key) !== run) return;
    this.runs.delete(run.key);
    if (run.impostor !== null) {
      // (D14) an impostor's row is `impostorRows.ts`': not the material writer's, and not freed here
      run.handles = NO_RUN;
      return;
    }
    if (run.handles.length) materialRunsOf(this.host).runFreed(run.handles); // the material writer forgets the rows (C15)
    for (let i = 0; i < run.handles.length; i++) this.host.free(MATERIAL.id, run.handles[i]!);
    this.materialsHeld -= run.handles.length;
    run.handles = NO_RUN;
  }

  /** The mesh rows still to be made, and the bytes still to be handed over. */
  private makeMeshes(): void {
    if (this.unheard.length > 0) this.hearMeshes();
    const host = this.host, w = host.meshes, list = this.newMeshes;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      if (this.meshes.get(m.src) !== m) continue; // dropped before it was made
      if (m.handle === 0) {
        const data = m.src.data, groups = data.groups, count = submeshRows(m.src);
        const handle = host.alloc(MESH.id);
        const run = handle === 0 ? NO_RUN : count === 1 ? one(host.alloc(SUBMESH.id)) : host.allocRun(SUBMESH.id, count);
        if (run.length < count) {
          if (handle !== 0) host.free(MESH.id, handle);
          list[kept++] = m;
          continue;
        }
        m.handle = handle;
        m.submeshes = [...run];
        this.submeshesHeld += count;
        // A group's slot in its mesh's material run (one row a surface; a mesh with none has the one default slot).
        const lastSlot = Math.max(0, m.src.surfaces.length - 1);
        if (groups.length) for (let g = 0; g < count; g++) w.writeSubmesh(m.submeshes[g]!, groups[g]!.start, groups[g]!.count, Math.min(groups[g]!.materialIndex, lastSlot), 0);
        else w.writeSubmesh(m.submeshes[0]!, 0, data.indices.length, 0, 0);
        const b = meshBounds(m.src), bounds = this.bounds;
        for (let k = 0; k < 6; k++) bounds[k] = b[k]!;
        // No CPU copy (`gpuOnly`): the bytes go to the device and their room is given back at the commit.
        // (the streams count the mesh's own tangents, which stand beside its data: the same value in `send`)
        w.writeMesh(handle, MESH_FLAGS.LIVE, vertexLayout(data), MESH_INDEX_FORMAT_U32, data.positions.length / 3, data.indices.length, bounds, m.submeshes[0]! & HANDLE_INDEX_MASK, count, meshStreams(data, m.src.tangents, m.src as MeshDeform));
      }
      if (!m.sent && !(m.sent = this.send(m))) list[kept++] = m;
    }
    list.length = kept;
  }

  /**
   * What the device said since of the meshes it took (task Q34; `CoreHost.meshAnswer`): one it had no memory for is not
   * sent after all, and its bytes are handed over again, this frame and until the device has it.
   */
  private hearMeshes(): void {
    const list = this.unheard;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      if (m.handle === 0) continue; // dropped meanwhile
      const answer = this.host.meshAnswer(m.handle);
      if (answer === "waits") list[kept++] = m;
      if (answer === "waits" || answer === "taken") continue;
      m.sent = false;
      m.short = true;
      m.staged = answer === "refused";
      this.newMeshes.push(m);
    }
    list.length = kept;
  }

  /**
   * The core is on another device: every mesh row's bytes are handed over again (`makeMeshes`), once each. So are those
   * the core before refused, or was still taking: that core let them go, or is another worker's.
   */
  private sendAgain(): void {
    this.twins.again();
    this.unheard.length = 0;
    for (const m of this.meshes.values()) {
      m.staged = m.short = false;
      if (m.handle === 0 || !m.sent) continue; // not made or not sent yet: still listed, sent once
      m.sent = false;
      this.newMeshes.push(m);
    }
  }

  /**
   * Hands mesh `m`'s bytes to the core (`meshBytes.ts`'s layout, 32-bit indices after the vertices). False when the
   * core has no room for them, or its device refused them: they are then written once, and committed again each frame.
   * True for bytes the device took and has yet to say it had the memory for ({@link hearMeshes}), but not of a mesh it
   * had none for before: the core keeps those, and a commit a frame asks and tries again.
   */
  private send(m: MeshRow): boolean {
    const host = this.host;
    if (!m.staged) {
      // (D14) a mesh with a skin or morph targets hands them over too: what the core's skin kernel reads
      const data = m.src.data, tangents = m.src.tangents, deform = m.src as MeshDeform;
      const vertexBytes = meshVertexBytes(data, tangents, deform), indexBytes = data.indices.length * 4;
      if (vertexBytes === 0 || indexBytes === 0) return true; // nothing to draw: nothing to hand over
      const at = host.meshAlloc(m.handle, vertexBytes, indexBytes, meshLayoutWord(data, tangents, deform));
      if (at === 0) return false;
      const buffer = host.buffer();
      fillMesh(data, new Float32Array(buffer, at, vertexBytes / 4), tangents, deform);
      new Uint32Array(buffer, at + Math.ceil(vertexBytes / 4) * 4, data.indices.length).set(data.indices);
    }
    const taken = host.meshCommit(m.handle), waits = taken && host.meshWaits;
    m.staged = !taken || (waits && m.short);
    if (m.staged) return false;
    m.short = false;
    if (waits) this.unheard.push(m);
    return true;
  }

  /** The material runs still to be made, each row written from its surface. */
  private makeRuns(): void {
    const host = this.host, w = host.meshes, list = this.newRuns;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const run = list[i]!;
      if (this.runs.get(run.key) !== run || run.handles.length) continue;
      const n = run.surfaces.length;
      const rows = n === 1 ? one(host.alloc(MATERIAL.id)) : host.allocRun(MATERIAL.id, n);
      if (rows.length < n) {
        list[kept++] = run;
        continue;
      }
      run.handles = [...rows];
      this.materialsHeld += n;
      for (let j = 0; j < n; j++) {
        const s = run.states[j]!;
        w.writeMaterial(run.handles[j]!, s.kind, s.flags, s.alphaCutoff, 0, NO_UV_TRANSFORM, 1);
      }
      materialRunsOf(host).runMade(run.handles, run.surfaces, run.paths); // the surface columns of the same rows (C15)
    }
    list.length = kept;
  }

  /** The batches still to be written (made first), each once its mesh and material rows exist. */
  private writeBatches(): void {
    const host = this.host, w = host.meshes, list = this.newBatches;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const batch = list[i]!;
      if (this.batches.get(batch.key) !== batch) continue;
      const m = batch.mesh, run = batch.run;
      const twin = batch.twin;
      const lightmap = batch.lightmap;
      if (m.handle === 0 || run.handles.length === 0 || (twin !== null && twin.handle === 0) || lightmap?.handle === 0) {
        list[kept++] = batch;
        continue;
      }
      if (batch.handle === 0 && (batch.handle = host.alloc(BATCH.id)) === 0) {
        list[kept++] = batch;
        continue;
      }
      // (the mesh by its handle, generation included: the passes find its buffers by it, K50)
      // (D14) an impostor's batch is its own fading twin: its rows that crossfade are listed in it with their fade
      const fading = twin !== null ? twin.handle : (batch.flags & BATCH_FLAGS.IMPOSTOR) !== 0 ? batch.handle : 0;
      w.writeBatch(batch.handle, batch.flags, m.handle, run.handles[0]! & HANDLE_INDEX_MASK, run.handles.length, m.submeshes[0]! & HANDLE_INDEX_MASK, m.submeshes.length, fading & HANDLE_INDEX_MASK);
      if (lightmap !== null) host.table(BATCH).lightmap[batch.handle & HANDLE_INDEX_MASK] = lightmap.handle & HANDLE_INDEX_MASK;
    }
    list.length = kept;
  }

  /** Everything of the World dropped without giving rows back (they went, or were given back already). */
  private forget(): void {
    this.answer.unbind();
    this.views.forget();
    for (const e of this.entries) e.seen = -1;
    this.entries.length = this.pending.length = 0;
    this.byRenderer.clear();
    this.meshes.clear();
    this.runs.clear();
    this.batches.clear();
    this.lightmaps.forget();
    this.baked = -1;
    this.unheard.length = this.newMeshes.length = this.newRuns.length = this.newBatches.length = 0;
    this.held = this.submeshesHeld = this.materialsHeld = this.fading = this.parts = this.batchDraws = 0;
    this.structure = this.cursor = this.loads = this.files = this.lodVersion = this.materials = -1;
    this.recheck = false;
    this.world = null;
  }
}

/** A renderer's `occlusion` as the core's `OCCLUSION_ROLE_*` (as `coreMeshRows.ts`); anything else is `AUTO`. */
function occlusionRole(occlusion: string): number {
  return occlusion === "occluder" ? OCCLUSION_ROLE_OCCLUDER : occlusion === "occludee" ? OCCLUSION_ROLE_OCCLUDEE : occlusion === "none" ? OCCLUSION_ROLE_NONE : OCCLUSION_ROLE_AUTO;
}

/**
 * Task D8b″: whether every surface of a cluster mesh (`surfaces` of them, a cluster names one by its slot) has a bin
 * in `run`: a material row that is opaque or cutout (`render-core`'s `clusters::plan`: a cluster of any other surface
 * would not be drawn at all).
 */
function binned(run: MaterialRun, surfaces: number): boolean {
  const states = run.states;
  if (surfaces > states.length) return false;
  for (let j = 0; j < states.length; j++) {
    const kind = states[j]!.kind;
    if (kind !== MATERIAL_SURFACE_OPAQUE && kind !== MATERIAL_SURFACE_CUTOUT) return false;
  }
  return true;
}

/** The lightmap atlas a model mesh's batches (`levels`, one a level) draw with, null for none. */
function atlasOf(levels: readonly (BatchRow | null)[] | undefined): LightmapAtlas | null {
  return levels?.[0]?.lightmap?.atlas ?? null;
}

/** The alpha texture transform of a row with no alpha texture: scale 1, offset 0. */
const NO_UV_TRANSFORM: readonly number[] = [1, 1, 0, 0];

/** One handle as a run (none: an empty run). Allocates: only when a row is made. */
function one(handle: number): readonly number[] {
  return handle === 0 ? NO_RUN : [handle];
}


