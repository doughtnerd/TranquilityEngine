/**
 * The render core's rows of the mesh renderers (ADR 0827, ADR 0829; the proof's tasks P3 and P3b): while a core host
 * runs for the scene, every renderer mesh has a row in the core's drawable table, and every batch, model mesh and
 * material it can draw with has one in tables 2 to 5 (`proof-layouts.md` section 2, revision 2).
 *
 * **What a row is.** One drawable row for each renderer mesh: a `MeshRenderer` and one of its model's meshes (the
 * mesh feature's `MeshEntry` and an index into its `sources`). The row lives from the sync that first works out what
 * the renderer draws to the one that releases it, **whether or not any view has drawn it**: nothing here waits for a
 * view. It says, for each level `k` the visibility service can answer for the renderer's slot, which batch draws the
 * renderer mesh there (`level_batch[k]`) and which batch casts its shadow there (`caster_batch[k]`), so the core
 * builds a view's lists from the service's answer alone, with no walk over renderers in TypeScript.
 *
 * - `level_batch[k]` is the batch of the level the mesh feature draws for group level `k` (its own `meshLevel` and
 *   `levelKey`, handed in as {@link RowSource}): a mesh with fewer levels than its group draws its last from there
 *   on; from the model's impostor level on, the first mesh that carries the impostor draws the impostor's card and
 *   the model's other meshes draw nothing (0).
 * - `caster_batch[k]` is the same without the impostor: an impostor casts as its model's last mesh level.
 * - `VISIBLE` follows the renderer's `isActiveAndEnabled`, not what a view drew.
 * - A renderer mesh whose batch is not thin (instancing `auto` or `off`, ruling R17) has a row flagged `PER_OBJECT`
 *   with no batch at any level: the core knows where it is and lists it nowhere.
 *
 * **A batch row** is made for a draw (the batches' `DrawKey`) when a row first names it, and needs no Babylon batch:
 * `MeshBatches` still makes those when something is first drawn in them. {@link CoreMeshRows.batchKey} gives the
 * draw of a batch row, so whoever draws a range of the core's lists makes the Babylon batch then. A batch whose
 * renderer mesh can crossfade names its crossfading twin in `fade_batch` (the same draw with `fade: true`).
 *
 * **A material's rows** are one a material slot (a multi-material's sub-materials are a run of rows), read again
 * every frame and written again when anything the row says changed: nothing reports a material's change, and there
 * are far fewer materials than renderers.
 *
 * **Loaded with the core.** The mesh feature offers a feed for its scene, which loads nothing; this module, and the
 * core's layouts with it, is imported when a host is first made for the scene (`CoreFeed.load`). With every switch
 * of `Graphics.renderCore` off it is never loaded, and the feature's only cost is a null check where a renderer
 * changes.
 *
 * **When a row is written.** The core's write window opens at the first write after a `plan` (ruling R55;
 * `core/MeshWriter.ts`), so a renderer the mesh feature moves while the World is synced, before `frame_begin`, has
 * its matrix written **then, once, straight into each row it has** ({@link CoreMeshRows.moved}, and
 * {@link CoreMeshRows.changed} with `moved`). Rows are **made** in the frame, after `frame_begin` sizes the tables: a
 * changed renderer is listed here once, and `write` makes and writes its rows, a new row taking its renderer's
 * matrix as it is made. A renderer that did not change costs nothing.
 *
 * **Through the drawable writer (task B2).** Every write of a drawable row goes through the host's `DrawableWriter`
 * (`core/DrawableWriter.ts`): `create`, `release`, `setTransform`, `setFlags`, `setLevels`, `setParams`, `setOwner`,
 * `setPalette`. They are called from what the mesh feature's change tracking reports (`changed`, `moved`, `released`),
 * so a steady frame makes no call and logs no drawable row, and a frame that moves N renderer meshes makes N transform
 * writes. A row's matrix is not the feature's f32 one (task B7): it is the renderer's world matrix in doubles, as the
 * World keeps it ({@link RowSource.worldMatrix}), given to the host's transform part (`Transforms.writeWorld`, task
 * B12), which subtracts the frame's render origin in doubles and rounds once, so a row far from the world's origin is as
 * exact as one at it, and a move of the origin rewrites every row once there (`Transforms.setOrigin`, which the host
 * calls before `frame_begin`), a hidden renderer's too. `setPalette` (when a row's model mesh has skin data, or had)
 * goes through task B8's palette part. Tables 2 to 5 are written through `MeshWriter` as before.
 *
 * **What a frame still goes through here, and why.** Not the renderers: `prepare` reads only the changed ones (and all
 * of them once when the visibility service numbers its slots anew). The **materials with rows** are read every frame
 * (`readMaterials`), because nothing reports a material's change (a script's `Material.setColor`, a texture's load);
 * a material that reads as before is written nothing. They are as many as the materials drawn, not the renderers.
 *
 * `MIRRORED` is not written here: the core derives it from the matrix.
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import type { ModelMesh } from "../../scene/models";
import { drawableRows, submeshRows } from "../../scene/modelRows";
import {
  BATCH,
  BATCH_FLAGS,
  DRAWABLE,
  DRAWABLE_FLAGS,
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSMISSIVE,
  MATERIAL_SURFACE_TRANSPARENT,
  MESH,
  MESH_FLAGS,
  MESH_INDEX_FORMAT_U32,
  OCCLUSION_ROLE_AUTO,
  OCCLUSION_ROLE_NONE,
  OCCLUSION_ROLE_OCCLUDEE,
  OCCLUSION_ROLE_OCCLUDER,
  SUBMESH,
} from "../core/abi";
import type { CoreHost, FrameCapacities } from "../core/CoreHost";
import type { DrawableWriter } from "../core/DrawableWriter";
import type { Transforms } from "../core/Transforms";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT, type MeshWriter } from "../core/MeshWriter";
import { Occluders } from "../core/Occluders";
import { rendererOccluder } from "../visibility/occlusion/occluders";
import { isBlendedQueue } from "../renderQueue";
import { meshBounds } from "../visibility/bounds";
import { casterLayout, type GeometryRow } from "./casterGeometry";
import { canFade } from "./lodFade";
import { drawKey, sameDraw, type DrawKey } from "./meshBatches";
import { shadowMoves } from "./movingShadows";
import { queueOfMaterial, surfaceOfMaterial } from "./queues";

/** What the rows read of a renderer's entry in the mesh feature (`MeshEntry`), and the one field they keep on it. */
export interface RowEntry {
  readonly renderer: { readonly isActiveAndEnabled: boolean; readonly occlusion: string; readonly mesh: string; readonly materials: readonly string[]; readonly material: string; readonly node: { readonly entity: number } };
  /** Per model mesh, the batch it wants at LOD0. The same object while the draw is the same. */
  readonly keys: readonly DrawKey[];
  readonly sources: readonly ModelMesh[] | null;
  /** Its world matrix: 16 floats, column-major, relative to the render origin. */
  readonly matrix: Float32Array | null;
  /** Per model mesh, the lightmap it samples, or null. */
  readonly lightmaps: readonly ({ readonly scaleOffset: ArrayLike<number> } | null)[];
  /** Per model mesh, its cluster instance (what a view that draws clusters draws instead of its levels), or null. */
  readonly clusters: readonly (object | null)[];
  /** Its rows in the core, kept by `CoreMeshRows`; null until the rows first hear of it. */
  core: EntryRows | null;
}

/** A renderer's rows, and what the rows keep beside. */
export interface EntryRows {
  /** Its drawable rows' handles, one a model mesh (0: a row not made yet). A move writes each. */
  readonly handles: number[];
  /** The rows' attach count these are from: another value, and they are another host's or released. */
  epoch: number;
  /** In the list of renderers to write. */
  pending: boolean;
  /** The model meshes it has: the rows it wants. */
  count: number;
  /** Per model mesh: the key its level set was worked out from, the set it wants, the set its row names. */
  readonly keys: (DrawKey | undefined)[];
  readonly wanted: (LevelSet | null)[];
  readonly written: (LevelSet | null)[];
  /** Per model mesh, what its row was last written with: its order key, its flags, its lightmap rectangle (4 each). */
  readonly sortIds: number[];
  readonly flags: number[];
  readonly st: number[];
  /** The renderer's visibility slot and entity its rows were last written with. */
  slot: number;
  owner: number;
  /** The row of its LOD group in the core's table 19 its rows were last written with (0: none); -1: none yet. */
  group: number;
  /** The occlusion role (`OCCLUSION_ROLE_*`) its rows were last written with; -1: none yet. */
  role: number;
}

/** What the rows ask of the mesh feature. */
export interface RowSource {
  /** Calls `visit` with every renderer's entry: what a new host starts from, and what a renumbering of slots goes through. */
  each(visit: (e: RowEntry) => void): void;
  /**
   * The level of its model mesh that renderer mesh `i` draws for group level `level`: the feature's own rule. One
   * past the mesh's last level is the model's impostor; -1 is nothing. `shaded` false (shadow casters) never gives
   * the impostor.
   */
  level(sources: readonly ModelMesh[], i: number, level: number, shaded: boolean): number;
  /** `key` (a copy the caller owns, of a renderer mesh's LOD0 draw) changed into the draw of `level` of `src`, and returned. */
  levelKey(key: DrawKey, src: ModelMesh, level: number): DrawKey;
  /** The renderer's slot in the visibility service; -1: none. */
  slotOf(e: RowEntry): number;
  /**
   * The row of the renderer's LOD group in the core's LOD group table (task B23), which its rows' `lod_group` names: 0
   * for none (outside any `LODGroup`, or no visibility service), -1 for a group with no row yet (its rows wait).
   */
  lodGroup(e: RowEntry): number;
  /** A number that changes when the visibility service numbers its slots anew. */
  membership(): number;
  /**
   * The World's world matrices in doubles, node `entity`'s read at `entity × 16` (`World.worldMatrix64`): world space,
   * not relative to the render origin. Valid until the World's next change.
   */
  worldMatrix(entity: number): Float64Array;
}

/** A model mesh's row in the mesh table, and its submeshes' rows. */
interface MeshRows {
  readonly id: number;
  readonly src: ModelMesh;
  handle: number;
  /** Its submeshes' handles, in row order. */
  submeshes: number[];
  users: number;
}

/** A material's rows: one a slot (a multi-material's sub-materials), next to each other. */
interface MaterialRows {
  readonly material: BabylonMaterial;
  /** The material of each slot; null: an empty slot. */
  parts: (BabylonMaterial | null)[];
  /** The slots' handles, in row order; empty until made. */
  handles: number[];
  users: number;
  /** Its place in the list of materials read each frame; -1: not in it. */
  index: number;
  /** The batches that draw with it: written again when what they say of it changes. */
  readonly batches: BatchRow[];
  /** Whether the blended queue draws it, when last read. */
  blended: boolean;
  /** Per slot, what its row was last written with. */
  kinds: number[];
  flags: number[];
  cutoffs: number[];
  textures: (BaseTexture | null)[];
  uvs: number[];
  versions: number[];
}

/** A batch's row. */
interface BatchRow {
  readonly id: string;
  /** What it draws: a copy the rows own. */
  readonly key: DrawKey;
  /** It draws a model's impostor card. */
  readonly impostor: boolean;
  handle: number;
  users: number;
  /** In the list of batches to write. */
  dirty: boolean;
  readonly mesh: MeshRows;
  readonly material: MaterialRows;
  /** The batch that draws the same while a crossfade runs; null: none, or this is one. */
  fade: BatchRow | null;
}

/**
 * What every renderer mesh of one draw of one model mesh draws at each level: worked out once, shared by all of
 * them.
 */
interface LevelSet {
  readonly id: string;
  readonly key: DrawKey;
  readonly src: ModelMesh;
  /** It is the mesh of its model that draws the model's impostor. */
  readonly carrier: boolean;
  users: number;
  /** By group level: the batch a view draws it in, and the batch it casts in; null: nothing. */
  readonly levels: (BatchRow | null)[];
  readonly casters: (BatchRow | null)[];
  /** Its mesh at level 0. */
  readonly mesh: MeshRows;
  /** The drawable flags its draw gives: cast, receive, fade, shadow moves, per object. */
  readonly flags: number;
  readonly layerMask: number;
  readonly sortOffset: number;
  readonly lightmapped: boolean;
  /** The batches' rows, once every one has a row. */
  rows: Uint32Array | null;
  casterRows: Uint32Array | null;
}

const NO_ST: readonly number[] = [1, 1, 0, 0];
const NO_RUN: readonly number[] = [];
const NO_LEVELS = new Uint32Array(DRAWABLE_LEVELS);

/**
 * A renderer's world matrix into each of its rows (0: a row not made yet, which the part skips): one transform write a
 * row, of the World's doubles (`world` read at `entity × 16`), through the host's transform part (task B12's
 * `writeWorld`; task B7 wired it). `m`, the feature's f32 matrix, says only whether the feature has placed the renderer
 * yet: null, it has not, and nothing is written. The hot path of a moving renderer.
 */
function writeWorld(t: Transforms, handles: readonly number[], world: Float64Array, entity: number, m: Float32Array | null): void {
  if (m === null) return;
  const at = entity * 16;
  for (let i = 0; i < handles.length; i++) t.writeWorld(handles[i]!, world, at);
}

/** A renderer's `occlusion` as the core's `OCCLUSION_ROLE_*` (`render_core::occlusion::role`); anything else is `AUTO`. */
function occlusionRole(occlusion: string): number {
  return occlusion === "occluder" ? OCCLUSION_ROLE_OCCLUDER : occlusion === "occludee" ? OCCLUSION_ROLE_OCCLUDEE : occlusion === "none" ? OCCLUSION_ROLE_NONE : OCCLUSION_ROLE_AUTO;
}

/** A material's slots: a multi-material's sub-materials, else itself. */
function partsOf(material: BabylonMaterial): (BabylonMaterial | null)[] {
  return material instanceof MultiMaterial ? material.subMaterials.map((m) => m ?? null) : [material];
}

/** What {@link readPart} read. */
const part = { kind: 0, flags: 0, cutoff: 0, texture: null as BaseTexture | null, uv: [1, 1, 0, 0] };

/** What a material slot's row says, into `part`. An empty slot draws as an opaque surface that casts. */
function readPart(material: BabylonMaterial | null): void {
  const uv = part.uv;
  uv[0] = uv[1] = 1;
  uv[2] = uv[3] = 0;
  part.texture = null;
  part.cutoff = 0;
  if (!material) {
    part.kind = MATERIAL_SURFACE_OPAQUE;
    part.flags = MATERIAL_FLAGS.CASTS;
    return;
  }
  const surface = surfaceOfMaterial(material);
  part.kind = surface.kind === "opaque" ? MATERIAL_SURFACE_OPAQUE : surface.kind === "cutout" ? MATERIAL_SURFACE_CUTOUT : surface.transmissive ? MATERIAL_SURFACE_TRANSMISSIVE : MATERIAL_SURFACE_TRANSPARENT;
  let flags = 0;
  if (!material.backFaceCulling) flags |= MATERIAL_FLAGS.DOUBLE_SIDED;
  if (surface.depthPrepass) flags |= MATERIAL_FLAGS.DEPTH_PREPASS;
  if (shadowMoves(material)) flags |= MATERIAL_FLAGS.SHADOW_MOVES;
  // A blended surface casts only what its depth prepass draws (`Surface.depthPrepass`).
  if (surface.kind !== "transparent" || surface.depthPrepass) flags |= MATERIAL_FLAGS.CASTS;
  part.flags = flags;
  const cutoff = (material as { alphaCutOff?: number }).alphaCutOff;
  if (typeof cutoff === "number") part.cutoff = cutoff;
  // The texture whose alpha a caster pass tests: a cutout's, and a blended surface's whose prepass casts.
  if (surface.kind === "cutout" || (surface.kind === "transparent" && surface.depthPrepass)) {
    const texture = material.getAlphaTestTexture();
    part.texture = texture;
    const t = texture as { uScale?: number; vScale?: number; uOffset?: number; vOffset?: number } | null;
    if (t && typeof t.uScale === "number" && typeof t.vScale === "number") {
      uv[0] = t.uScale;
      uv[1] = t.vScale;
      uv[2] = t.uOffset ?? 0;
      uv[3] = t.vOffset ?? 0;
    }
  }
}

/** See the file's header. */
export class CoreMeshRows {
  private host: CoreHost | null = null;
  /** The host's drawable writer (`CoreHost.drawables`): every write of a drawable row goes through it. */
  private writer: DrawableWriter | null = null;
  private epoch = 0;
  private membership = -1;
  /** Drawable rows made so far: a row's order key. */
  private made = 0;
  private meshIds = 0;
  /** What this host has been told of, with a row or still to get one: drawables, submeshes, material slots. */
  private held = 0;
  private submeshes = 0;
  private slots = 0;
  /** Of the drawables, those that can crossfade; and the most submeshes any mesh so far had. */
  private fades = 0;
  private mostSubmeshes = 1;
  /** The renderers whose rows are to be written. */
  private readonly pending: RowEntry[] = [];
  private readonly sets = new Map<string, LevelSet>();
  /** The set last asked for: renderers of one draw come one after another. */
  private last: LevelSet | null = null;
  private readonly batches = new Map<string, BatchRow>();
  /** By batch row. */
  private readonly byRow: (BatchRow | undefined)[] = [];
  private readonly meshes = new Map<ModelMesh, MeshRows>();
  private readonly materials = new Map<BabylonMaterial, MaterialRows>();
  /** The materials with rows: read again each frame. */
  private readonly polled: MaterialRows[] = [];
  /** Meshes and materials whose rows are still to be made, and batches to be written. */
  private readonly newMeshes: MeshRows[] = [];
  private readonly newMaterials: MaterialRows[] = [];
  private readonly dirtyBatches: BatchRow[] = [];
  /**
   * The textures the material rows name: `alpha_texture` is a texture's place here plus one. An id is counted by the
   * slot rows that name its texture, and given out again once the last lets go (`freeTextureIds`), so the ids, and the
   * core's import slots they name, are as many as the textures named at once, not every texture ever named.
   */
  private readonly textures: (BaseTexture | null)[] = [];
  private readonly textureUses: number[] = [];
  private readonly freeTextureIds: number[] = [];
  private readonly textureIds = new Map<BaseTexture, number>();
  /** Bumped when an id is given a texture or let go (`textureVersion`), and when a mesh row is made or freed. */
  private textureChanges = 0;
  private meshChanges = 0;
  /**
   * Task B25: what each renderer occludes with, declared to the core; a renderer's first row names it (`occluder`).
   * Whoever asks the core to occlude (the stage, the tier, the views' inputs) reads the results through it.
   */
  readonly occluders = new Occluders();
  /** An entry whose occluder the core holds from this frame: its first row names it (B25). */
  private readonly occluderDeclared = (owner: object, id: number): void => {
    const s = (owner as RowEntry).core, w = this.writer;
    if (s !== null && w !== null && s.epoch === this.epoch && s.handles[0] && s.role >= 0) w.setOcclusion(s.handles[0], s.role, id);
  };

  constructor(private readonly source: RowSource) {}

  /** Whether a core host runs for the scene: only then does a change cost anything here. */
  get live(): boolean {
    return this.host !== null;
  }

  /**
   * The row of a model mesh in the core's mesh table (a LOD level's mesh has its own), or 0 while it has none: no
   * renderer mesh draws it, or its row is still to be made. Task P7b uploads a mesh's geometry by this row.
   */
  meshRow(src: ModelMesh): number {
    return (this.meshes.get(src)?.handle ?? 0) & HANDLE_INDEX_MASK;
  }

  /**
   * What the batch at `row` of the core's batch table draws, or null for a row that is no batch's. Whoever draws a
   * range of the core's lists (task P5) has `MeshBatches` make the Babylon batch of this draw when a range first
   * names the row. The object is the rows': don't change it.
   */
  batchKey(row: number): DrawKey | null {
    return this.byRow[row]?.key ?? null;
  }

  /**
   * What bounds the core's lists, for whoever sizes them (the view rows): the drawable rows held, how many of them
   * can crossfade (a pass lists such a one twice at most), the batch rows, and the most submeshes any mesh has had.
   */
  get drawables(): number {
    return this.held;
  }
  get fading(): number {
    return this.fades;
  }
  get batchCount(): number {
    return this.batches.size;
  }
  get submeshesMost(): number {
    return this.mostSubmeshes;
  }

  /**
   * Whether every renderer's rows say what the renderer now draws: false while a changed renderer still waits for a
   * row (the table was full, or a batch or mesh it names has no row yet), so a frame's lists may show it as it was.
   * Read after `write`. The batch feed (task P5) draws a frame from the core's lists only when this holds.
   */
  get settled(): boolean {
    return this.pending.length === 0;
  }

  /** The texture a material row's `alpha_texture` names (0: none), or null. The numbers start again with a new host. */
  alphaTexture(id: number): BaseTexture | null {
    return this.textures[id - 1] ?? null;
  }

  /** The ids material rows can name now: `alphaTexture` answers for 1 to this (task P7b), null for an id let go. */
  get textureCount(): number {
    return this.textures.length;
  }

  /**
   * A number that changes whenever `alphaTexture` would answer otherwise for some id (a texture named, an id let go),
   * and with a new host: whoever imports the textures goes through the ids again only then.
   */
  get textureVersion(): number {
    return this.textureChanges;
  }

  /**
   * A number that changes whenever {@link geometryRows} would list otherwise (a mesh row made or freed), and with a new
   * host: the cascades' geometry is gone through again only then.
   */
  get geometryVersion(): number {
    return this.meshChanges;
  }

  /**
   * A number that changes when the meshes the core keeps a copy of change (the picking feed's marks, `coreFeeds.ts`):
   * the core decides at a mesh's commit whether it keeps a copy, so the cascades' feed hands every mesh over again.
   */
  keptVersion = 0;

  /**
   * Task P7b: every model mesh with rows, its data and its mesh row's handle (0: not made yet), for the cascades'
   * geometry (`casterGeometry.ts`), read when {@link geometryVersion} changed. The object is reused: read it before
   * the next step.
   */
  *geometryRows(): Iterable<GeometryRow> {
    const row = { data: null as unknown as GeometryRow["data"], handle: 0 };
    for (const mesh of this.meshes.values()) {
      row.data = mesh.src.data;
      row.handle = mesh.handle;
      yield row;
    }
  }

  /**
   * What a renderer draws was worked out again: its sources, its draws, whether it is enabled, its layer, its
   * lightmap, its clusters. `moved`: its matrix changed too, and is written now into the rows it has. Its rows are
   * made or written in the next frame.
   */
  changed(e: RowEntry, moved: boolean): void {
    if (this.writer === null) return;
    let s = e.core;
    if (s === null || s.epoch !== this.epoch) {
      s = e.core = { handles: [], epoch: this.epoch, pending: false, count: 0, keys: [], wanted: [], written: [], sortIds: [], flags: [], st: [], slot: -2, owner: -1, group: -1, role: -1 };
    }
    if (moved) this.placed(e, s.handles);
    if (!s.pending) {
      s.pending = true;
      this.pending.push(e);
    }
  }

  /**
   * A renderer's matrix changed, and nothing else: the per-frame path of a moving renderer. Its rows take the matrix
   * now, whenever in the frame this is (the first write after a `plan` opens the core's write window).
   */
  moved(e: RowEntry): void {
    const s = e.core;
    if (s === null || s.epoch !== this.epoch) return;
    this.placed(e, s.handles);
  }

  /** `e`'s matrix into its rows `handles` (`writeWorld`), while a host runs. */
  private placed(e: RowEntry, handles: readonly number[]): void {
    const host = this.host;
    if (host === null || e.matrix === null) return;
    const entity = e.renderer.node.entity;
    writeWorld(host.transforms, handles, this.source.worldMatrix(entity), entity, e.matrix);
  }

  /** A renderer is gone: its rows are freed. */
  released(e: RowEntry): void {
    const s = e.core;
    e.core = null;
    this.occluders.release(e);
    const writer = this.writer;
    if (s === null || writer === null || s.epoch !== this.epoch) return;
    s.epoch = -1;
    // A move written this frame needs no taking back: the core frees the row at `plan` before it reads the log.
    for (let i = 0; i < s.handles.length; i++) writer.release(s.handles[i]!);
    for (let i = 0; i < s.wanted.length; i++) if (s.wanted[i]) this.unwant(s.wanted[i]!);
    for (let i = 0; i < s.written.length; i++) if (s.written[i]) this.dropSet(s.written[i]!);
    this.held -= s.count;
    s.count = 0;
    s.handles.length = s.wanted.length = s.written.length = 0;
  }

  prepare(host: CoreHost, capacities: FrameCapacities): void {
    if (host !== this.host) this.attach(host);
    // The visibility service numbered its slots anew: the renderers whose slot changed are written again.
    const membership = this.source.membership();
    if (membership !== this.membership) {
      this.membership = membership;
      this.source.each(this.reslot);
    }
    // What the changed renderers draw with is counted before `frame_begin`, so it reserves their rows.
    const pending = this.pending;
    for (let i = 0; i < pending.length; i++) this.resolve(pending[i]!);
    // A mesh's submeshes and a multi-material's slots are runs of rows next to each other, which the rows the core
    // reuses one at a time may not be: room for the runs still to be made beside every row held.
    let submeshRuns = 0, slotRuns = 0;
    for (let i = 0; i < this.newMeshes.length; i++) submeshRuns += submeshRows(this.newMeshes[i]!.src);
    for (let i = 0; i < this.newMaterials.length; i++) slotRuns += this.newMaterials[i]!.parts.length;
    capacities.drawables = Math.max(capacities.drawables, this.held);
    capacities.batches = Math.max(capacities.batches, this.batches.size);
    capacities.meshes = Math.max(capacities.meshes, this.meshes.size);
    capacities.submeshes = Math.max(capacities.submeshes, this.submeshes + submeshRuns);
    capacities.materials = Math.max(capacities.materials, this.slots + slotRuns);
    this.occluders.prepare(capacities);
  }

  write(host: CoreHost): void {
    if (host !== this.host) return; // `prepare` has not seen this host: nothing is counted for it
    const w = host.meshes;
    // The moved renderers' rows were written as they moved. A row made below takes its renderer's matrix as it is made.
    this.readMaterials(host, w);
    this.writeMaterials(host, w);
    this.writeMeshes(host, w);
    this.writeBatches(host, w);
    this.occluders.flush(host, this.occluderDeclared);
    const pending = this.pending;
    const drawables = host.drawables;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const e = pending[i]!;
      if (!this.writeEntry(drawables, e)) pending[kept++] = e;
    }
    pending.length = kept;
  }

  /** The host is gone (or, with null, the mesh feature is): every row is forgotten. */
  detach(host: CoreHost | null): void {
    if (host && host !== this.host) return;
    this.host = null;
    this.writer = null;
    this.reset();
  }

  /** A host this object has not seen: every row it held is another core's. Every renderer is queued whole. */
  private attach(host: CoreHost): void {
    this.reset();
    this.occluders.reset();
    this.host = host;
    this.writer = host.drawables;
    this.membership = this.source.membership();
    this.source.each((e) => this.changed(e, true));
  }

  private reset(): void {
    this.epoch++;
    this.pending.length = this.newMeshes.length = this.newMaterials.length = this.dirtyBatches.length = 0;
    this.polled.length = this.byRow.length = this.textures.length = this.textureUses.length = this.freeTextureIds.length = 0;
    this.sets.clear();
    this.batches.clear();
    this.meshes.clear();
    this.materials.clear();
    this.textureIds.clear();
    this.textureChanges++;
    this.meshChanges++;
    this.last = null;
    this.held = this.submeshes = this.slots = this.fades = 0;
  }

  /** `each`'s visitor when the slots were numbered anew. */
  private readonly reslot = (e: RowEntry): void => {
    const s = e.core;
    if (s !== null && s.epoch === this.epoch && (this.source.slotOf(e) !== s.slot || this.source.lodGroup(e) !== s.group)) this.changed(e, false);
  };

  /** Works out what a changed renderer's meshes draw at each level: which sets, so which batches, meshes and materials. */
  private resolve(e: RowEntry): void {
    const s = e.core;
    if (s === null || s.epoch !== this.epoch) return;
    const sources = e.sources, keys = e.keys;
    // What it occludes with, declared before `frame_begin` sizes the arena, so its rows name it this frame (B25).
    if (sources) {
      const o = rendererOccluder(e.renderer.materials, e.renderer.material, sources, e.renderer.mesh);
      this.occluders.occluder(e, o.geometries, o.local, o.opaque);
    }
    const n = Math.min(drawableRows(sources), keys.length);
    this.held += n - s.count;
    s.count = n;
    for (let i = 0; i < n; i++) {
      const key = keys[i]!;
      if (s.keys[i] === key && s.wanted[i]) continue;
      const set = this.setFor(e, i, key);
      set.users++;
      if (set.flags & DRAWABLE_FLAGS.FADE) this.fades++;
      const had = s.wanted[i];
      if (had) this.unwant(had);
      s.wanted[i] = set;
      s.keys[i] = key;
    }
    for (let i = n; i < s.wanted.length; i++) if (s.wanted[i]) this.unwant(s.wanted[i]!);
    s.wanted.length = s.keys.length = n;
  }

  /** A renderer mesh no longer wants `set`. */
  private unwant(set: LevelSet): void {
    if (set.flags & DRAWABLE_FLAGS.FADE) this.fades--;
    this.dropSet(set);
  }

  /** Writes a changed renderer's rows. False while a row could not be made or what it names has no row yet: it waits for the next frame. */
  private writeEntry(w: DrawableWriter, e: RowEntry): boolean {
    const s = e.core;
    if (s === null || s.epoch !== this.epoch) return true;
    const n = s.count;
    // The rows of model meshes it no longer has.
    for (let i = n; i < s.handles.length; i++) {
      w.release(s.handles[i]!);
      if (s.written[i]) this.dropSet(s.written[i]!);
    }
    if (s.handles.length > n) s.handles.length = s.written.length = s.sortIds.length = s.flags.length = n;
    if (s.st.length > n * 4) s.st.length = n * 4;
    while (s.handles.length < n) {
      s.handles.push(0);
      s.written.push(null);
      s.sortIds.push(0);
      s.flags.push(-1);
      s.st.push(NaN, NaN, NaN, NaN);
    }
    const r = e.renderer;
    const slot = this.source.slotOf(e);
    const owner = r.node.entity;
    let base: number = DRAWABLE_FLAGS.LIVE;
    if (r.isActiveAndEnabled) base |= DRAWABLE_FLAGS.VISIBLE;
    if (r.occlusion !== "none") base |= DRAWABLE_FLAGS.OCCLUDABLE;
    const role = occlusionRole(r.occlusion);
    // Its LOD group's row (task B23); -1: the group has no row yet, so the rows wait a frame (`settled` is false).
    const group = this.source.lodGroup(e);
    let done = group >= 0;
    for (let i = 0; i < n; i++) {
      const set = s.wanted[i]!;
      if (!this.ready(set)) {
        done = false;
        continue;
      }
      let handle = s.handles[i]!;
      const fresh = handle === 0;
      if (fresh) {
        // A new row, its owner written with it.
        handle = w.create(owner);
        if (handle === 0) {
          done = false;
          continue;
        }
        s.handles[i] = handle;
        s.sortIds[i] = ++this.made;
      }
      const had = s.written[i]!;
      const other = fresh || had !== set;
      if (other) {
        w.setLevels(handle, set.rows ?? NO_LEVELS, set.casterRows ?? NO_LEVELS, set.mesh.handle & HANDLE_INDEX_MASK);
        // A model mesh with skin data, or one it drew before: the palette columns, through the drawable writer's
        // palette part (task B8's call site, seam T5; by default nothing is written, as the proof wrote nothing).
        if (set.src.skin || had?.src.skin) w.setPalette(handle, owner, !!set.src.skin);
        set.users++;
        if (had) this.dropSet(had);
        s.written[i] = set;
      }
      // Layout revision 7: `lod_group`, its LOD group's row (group MESH, so the levels are written again to mark it
      // when only the group changed). A row made reuses a row another drawable had: its group is written whatever it is,
      // none while its group has no row.
      if (other || Math.max(group, 0) !== s.group) {
        if (!other) w.setLevels(handle, set.rows ?? NO_LEVELS, set.casterRows ?? NO_LEVELS, set.mesh.handle & HANDLE_INDEX_MASK);
        const at = this.host!.meshes.rowOf(handle);
        if (at !== 0) this.host!.table(DRAWABLE).lodGroup[at] = Math.max(group, 0);
      }
      const flags = base | set.flags | (e.clusters[i] ? DRAWABLE_FLAGS.CLUSTERED : 0);
      if (other || flags !== s.flags[i] || slot !== s.slot) {
        w.setFlags(handle, flags, set.layerMask, slot < 0 ? NO_VIS_SLOT : slot, s.sortIds[i]!, set.sortOffset, 0);
        s.flags[i] = flags;
      }
      // Layout revision 7: the renderer's occlusion role, and on its first row the occluder it occludes with (task B25;
      // the id is the renderer's for as long as it has rows). A row made reuses a row another drawable had: its role is
      // written whatever it is.
      if (fresh || role !== s.role) w.setOcclusion(handle, role, i === 0 ? this.occluders.idOf(e) : 0);
      const st = (set.lightmapped ? e.lightmaps[i]?.scaleOffset : undefined) ?? NO_ST;
      const at = i * 4;
      if (st[0] !== s.st[at] || st[1] !== s.st[at + 1] || st[2] !== s.st[at + 2] || st[3] !== s.st[at + 3]) {
        w.setParams(handle, 0, st[0]!, st[1]!, st[2]!, st[3]!);
        for (let c = 0; c < 4; c++) s.st[at + c] = st[c]!;
      }
      if (!fresh && owner !== s.owner) w.setOwner(handle, owner);
      if (fresh && e.matrix) this.host!.transforms.writeWorld(handle, this.source.worldMatrix(owner), owner * 16);
    }
    if (!done) return false;
    s.slot = slot;
    s.owner = owner;
    s.group = group;
    s.role = role;
    s.pending = false;
    return true;
  }

  /** Whether every batch `set` names, and its mesh, has a row: its drawables' rows can then be written. */
  private ready(set: LevelSet): boolean {
    if (set.rows) return true;
    if (set.mesh.handle === 0) return false;
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      const level = set.levels[k], caster = set.casters[k];
      if ((level && level.handle === 0) || (caster && caster.handle === 0)) return false;
    }
    const rows = new Uint32Array(DRAWABLE_LEVELS), casterRows = new Uint32Array(DRAWABLE_LEVELS);
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      rows[k] = (set.levels[k]?.handle ?? 0) & HANDLE_INDEX_MASK;
      casterRows[k] = (set.casters[k]?.handle ?? 0) & HANDLE_INDEX_MASK;
    }
    set.rows = rows;
    set.casterRows = casterRows;
    return true;
  }

  /** The level set of renderer mesh `i` of `e`, whose LOD0 draw is `key`: made on first need, shared after. */
  private setFor(e: RowEntry, i: number, key: DrawKey): LevelSet {
    const sources = e.sources!, src = sources[i]!;
    const impostor = src.lods?.impostor;
    // The model's impostor is one card: the first mesh that carries it draws it, the others nothing.
    const carrier = !!impostor && this.source.level(sources, i, impostor.level, true) >= 0;
    const last = this.last;
    if (last !== null && last.users > 0 && last.src === src && last.carrier === carrier && sameDraw(last.key, key)) return last;
    const mesh = this.meshOf(src);
    const id = `${drawKey(key)}#${mesh.id}${carrier ? "c" : ""}`;
    let set = this.sets.get(id);
    if (!set) {
      const thin = key.mode === "thin";
      // Whether the renderer mesh can crossfade is its LOD0 draw's to say, as the mesh feature has it.
      const fades = thin && canFade(key.material);
      const levels: (BatchRow | null)[] = [], casters: (BatchRow | null)[] = [];
      for (let k = 0; k < DRAWABLE_LEVELS; k++) {
        levels.push(thin ? this.batchAt(sources, i, key, k, true, fades) : null);
        casters.push(thin ? this.batchAt(sources, i, key, k, false, fades) : null);
      }
      let flags = 0;
      if (key.castShadows) flags |= DRAWABLE_FLAGS.CAST_SHADOW;
      if (key.receiveShadows) flags |= DRAWABLE_FLAGS.RECEIVE_SHADOW;
      if (fades) flags |= DRAWABLE_FLAGS.FADE;
      if (shadowMoves(key.material)) flags |= DRAWABLE_FLAGS.SHADOW_MOVES;
      if (!thin) flags |= DRAWABLE_FLAGS.PER_OBJECT;
      mesh.users++;
      set = { id, key: { ...key }, src, carrier, users: 0, levels, casters, mesh, flags, layerMask: (1 << (key.layer ?? 0)) >>> 0, sortOffset: key.sortingOffset ?? 0, lightmapped: !!key.lightmap, rows: null, casterRows: null };
      this.sets.set(id, set);
    }
    return (this.last = set);
  }

  /** The batch renderer mesh `i` draws (or, `shaded` false, casts) in at group level `level`, counted once more; null: none. */
  private batchAt(sources: readonly ModelMesh[], i: number, key: DrawKey, level: number, shaded: boolean, fades: boolean): BatchRow | null {
    const at = this.source.level(sources, i, level, shaded);
    if (at < 0) return null;
    const src = sources[i]!;
    const batch = this.intern(this.source.levelKey({ ...key }, src, at), at >= (src.lods?.levels.length ?? 1));
    batch.users++;
    if (fades && batch.fade === null) {
      const fade = this.intern({ ...batch.key, fade: true }, batch.impostor);
      fade.users++;
      batch.fade = fade;
      this.dirty(batch);
    }
    return batch;
  }

  /** The batch row of a draw, made (without a row yet) on first need. */
  private intern(key: DrawKey, impostor: boolean): BatchRow {
    const id = drawKey(key);
    let batch = this.batches.get(id);
    if (batch) return batch;
    const mesh = this.meshOf(key.src);
    mesh.users++;
    const material = this.materialOf(key.material);
    material.users++;
    batch = { id, key, impostor, handle: 0, users: 0, dirty: false, mesh, material, fade: null };
    material.batches.push(batch);
    this.batches.set(id, batch);
    this.dirty(batch);
    return batch;
  }

  private dirty(batch: BatchRow): void {
    if (batch.dirty) return;
    batch.dirty = true;
    this.dirtyBatches.push(batch);
  }

  private meshOf(src: ModelMesh): MeshRows {
    let mesh = this.meshes.get(src);
    if (!mesh) {
      this.meshes.set(src, (mesh = { id: ++this.meshIds, src, handle: 0, submeshes: [], users: 0 }));
      const count = submeshRows(src);
      this.submeshes += count;
      if (count > this.mostSubmeshes) this.mostSubmeshes = count;
      this.newMeshes.push(mesh);
    }
    return mesh;
  }

  private materialOf(material: BabylonMaterial): MaterialRows {
    let rows = this.materials.get(material);
    if (!rows) {
      rows = { material, parts: partsOf(material), handles: [], users: 0, index: -1, batches: [], blended: false, kinds: [], flags: [], cutoffs: [], textures: [], uvs: [], versions: [] };
      this.materials.set(material, rows);
      this.slots += rows.parts.length;
      this.newMaterials.push(rows);
    }
    return rows;
  }

  private dropSet(set: LevelSet): void {
    if (--set.users > 0) return;
    this.sets.delete(set.id);
    if (this.last === set) this.last = null;
    for (let k = 0; k < DRAWABLE_LEVELS; k++) {
      if (set.levels[k]) this.dropBatch(set.levels[k]!);
      if (set.casters[k]) this.dropBatch(set.casters[k]!);
    }
    this.dropMesh(set.mesh);
  }

  private dropBatch(batch: BatchRow): void {
    if (--batch.users > 0) return;
    this.batches.delete(batch.id);
    if (batch.handle !== 0) {
      this.byRow[batch.handle & HANDLE_INDEX_MASK] = undefined;
      this.host!.free(BATCH.id, batch.handle);
      batch.handle = 0;
    }
    const users = batch.material.batches, at = users.indexOf(batch);
    if (at >= 0) users.splice(at, 1);
    this.dropMesh(batch.mesh);
    this.dropMaterial(batch.material);
    const fade = batch.fade;
    batch.fade = null;
    if (fade) this.dropBatch(fade);
  }

  private dropMesh(mesh: MeshRows): void {
    if (--mesh.users > 0) return;
    this.meshes.delete(mesh.src);
    this.submeshes -= submeshRows(mesh.src);
    const host = this.host!;
    if (mesh.handle !== 0) {
      host.free(MESH.id, mesh.handle);
      this.meshChanges++;
    }
    for (let i = 0; i < mesh.submeshes.length; i++) host.free(SUBMESH.id, mesh.submeshes[i]!);
    mesh.handle = 0;
    mesh.submeshes = [];
  }

  private dropMaterial(rows: MaterialRows): void {
    if (--rows.users > 0) return;
    this.materials.delete(rows.material);
    this.slots -= rows.parts.length;
    this.freeSlots(rows);
  }

  /** Gives a material's rows back and takes it out of the list read each frame. */
  private freeSlots(rows: MaterialRows): void {
    const host = this.host!;
    for (let i = 0; i < rows.handles.length; i++) host.free(MATERIAL.id, rows.handles[i]!);
    rows.handles = [];
    // The textures its rows named: each id counts one row less (a run made again names them again as it is written).
    for (let j = 0; j < rows.textures.length; j++) this.letGo(rows.textures[j]!);
    rows.textures.length = 0;
    const at = rows.index;
    if (at < 0) return;
    const last = this.polled.pop()!;
    if (last !== rows) {
      this.polled[at] = last;
      last.index = at;
    }
    rows.index = -1;
  }

  /**
   * A texture's number in the material rows (its place in `textures` plus one), counted once more: a slot row names it.
   * A texture not named yet takes an id let go, or a new one.
   */
  private name(texture: BaseTexture | null): number {
    if (!texture) return 0;
    let id = this.textureIds.get(texture);
    if (id === undefined) {
      id = this.freeTextureIds.pop() ?? this.textures.push(null);
      this.textures[id - 1] = texture;
      this.textureUses[id - 1] = 0;
      this.textureIds.set(texture, id);
      this.textureChanges++;
    }
    this.textureUses[id - 1]!++;
    return id;
  }

  /** A slot row no longer names `texture`: its id is let go, and given out again, once no row names it. */
  private letGo(texture: BaseTexture | null | undefined): void {
    if (!texture) return;
    const id = this.textureIds.get(texture);
    if (id === undefined || --this.textureUses[id - 1]! > 0) return;
    this.textureIds.delete(texture);
    this.textures[id - 1] = null;
    this.freeTextureIds.push(id);
    this.textureChanges++;
  }

  /**
   * Reads every material with rows again and writes the rows of the slots that say something else now (a material
   * changed after its row was made): its surface, its flags, its cutout state. A multi-material with another number
   * of slots gets a new run of rows. The batches of a material that moved between the blended queue and the others
   * are written again (`GPU_CULLED`).
   */
  private readMaterials(host: CoreHost, w: MeshWriter): void {
    const polled = this.polled;
    for (let p = polled.length - 1; p >= 0; p--) {
      const rows = polled[p]!;
      const material = rows.material;
      const parts = rows.parts;
      if (material instanceof MultiMaterial) {
        const subs = material.subMaterials;
        if (subs.length !== parts.length) {
          // Another run: its batches name the new rows once they are made.
          this.freeSlots(rows);
          this.slots += subs.length - parts.length;
          rows.parts = partsOf(material);
          this.newMaterials.push(rows);
          for (let b = 0; b < rows.batches.length; b++) this.dirty(rows.batches[b]!);
          continue;
        }
        for (let j = 0; j < parts.length; j++) parts[j] = subs[j] ?? null;
      }
      for (let j = 0; j < parts.length; j++) {
        readPart(parts[j]!);
        const uv = part.uv, at = j * 4, uvs = rows.uvs;
        if (part.kind === rows.kinds[j] && part.flags === rows.flags[j] && part.cutoff === rows.cutoffs[j] && part.texture === rows.textures[j] && uv[0] === uvs[at] && uv[1] === uvs[at + 1] && uv[2] === uvs[at + 2] && uv[3] === uvs[at + 3]) continue;
        this.writeSlot(w, rows, j, rows.versions[j]! + 1);
      }
      const blended = isBlendedQueue(queueOfMaterial(material));
      if (blended !== rows.blended) {
        rows.blended = blended;
        for (let b = 0; b < rows.batches.length; b++) this.dirty(rows.batches[b]!);
      }
    }
  }

  /** Writes slot `j`'s row from what `readPart` just read, and keeps what it wrote. */
  private writeSlot(w: MeshWriter, rows: MaterialRows, j: number, version: number): void {
    const uv = part.uv, at = j * 4;
    rows.kinds[j] = part.kind;
    rows.flags[j] = part.flags;
    rows.cutoffs[j] = part.cutoff;
    // The new texture named before the old one is let go: the same texture keeps its id.
    const texture = this.name(part.texture);
    this.letGo(rows.textures[j]);
    rows.textures[j] = part.texture;
    for (let c = 0; c < 4; c++) rows.uvs[at + c] = uv[c]!;
    rows.versions[j] = version;
    w.writeMaterial(rows.handles[j]!, part.kind, part.flags, part.cutoff, texture, uv, version);
  }

  private writeMaterials(host: CoreHost, w: MeshWriter): void {
    const list = this.newMaterials;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const rows = list[i]!;
      if (rows.users === 0 || rows.handles.length) continue; // its last batch went before its rows were made
      const n = rows.parts.length;
      if (n === 0) continue; // a multi-material with no slot: its batches wait until it has one
      const run = n === 1 ? this.one(host.alloc(MATERIAL.id)) : host.allocRun(MATERIAL.id, n);
      if (run.length < n) {
        list[kept++] = rows;
        continue;
      }
      rows.handles = [...run];
      for (let j = 0; j < n; j++) {
        readPart(rows.parts[j]!);
        this.writeSlot(w, rows, j, 1);
      }
      rows.blended = isBlendedQueue(queueOfMaterial(rows.material));
      rows.index = this.polled.push(rows) - 1;
    }
    list.length = kept;
  }

  private readonly single: number[] = [0];
  private one(handle: number): readonly number[] {
    if (handle === 0) return NO_RUN;
    this.single[0] = handle;
    return this.single;
  }

  private writeMeshes(host: CoreHost, w: MeshWriter): void {
    const list = this.newMeshes;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const mesh = list[i]!;
      if (mesh.users === 0 || mesh.handle !== 0) continue; // dropped before its row was made
      const src = mesh.src;
      const data = src.data;
      const groups = data.groups;
      const count = submeshRows(src);
      const handle = host.alloc(MESH.id);
      const run = handle === 0 ? NO_RUN : host.allocRun(SUBMESH.id, count);
      if (run.length < count) {
        if (handle !== 0) host.free(MESH.id, handle);
        list[kept++] = mesh;
        continue;
      }
      mesh.handle = handle;
      mesh.submeshes = [...run];
      this.meshChanges++;
      if (groups.length) for (let g = 0; g < count; g++) w.writeSubmesh(run[g]!, groups[g]!.start, groups[g]!.count, groups[g]!.materialIndex, 0);
      else w.writeSubmesh(run[0]!, 0, data.indices.length, 0, 0);
      let flags = MESH_FLAGS.LIVE; // no CPU copy (`gpuOnly`) until its residency says one: the picking feed then sets `HAS_CPU_COPY` (task C8b, `coreFeeds.ts`)
      if (src.skin) flags |= MESH_FLAGS.SKINNED;
      // Position and normal, with the UV set when it has one: the layout the cascades' geometry is handed over in
      // (`casterGeometry.ts`, task P7b), which the core's cascade pass draws a mesh in only when its row says the same.
      w.writeMesh(handle, flags, casterLayout(data), MESH_INDEX_FORMAT_U32, data.positions.length / 3, data.indices.length, meshBounds(src), mesh.submeshes[0]! & HANDLE_INDEX_MASK, count);
    }
    list.length = kept;
  }

  private writeBatches(host: CoreHost, w: MeshWriter): void {
    const list = this.dirtyBatches;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const batch = list[i]!;
      if (batch.users === 0) batch.dirty = false; // dropped before it was written
      else if (this.writeBatch(host, w, batch)) batch.dirty = false;
      else list[kept++] = batch;
    }
    list.length = kept;
  }

  /** Writes a batch's row, making it (and its crossfading twin's) first. False while what it names has no row yet. */
  private writeBatch(host: CoreHost, w: MeshWriter, batch: BatchRow): boolean {
    const mesh = batch.mesh, material = batch.material;
    if (mesh.handle === 0 || material.handles.length === 0) return false;
    const fade = batch.fade;
    if (fade !== null && fade.handle === 0 && !this.writeBatch(host, w, fade)) return false;
    if (batch.handle === 0) {
      const handle = host.alloc(BATCH.id);
      if (handle === 0) return false;
      batch.handle = handle;
      this.byRow[handle & HANDLE_INDEX_MASK] = batch;
    }
    const key = batch.key;
    let flags = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN;
    if (key.castShadows) flags |= BATCH_FLAGS.CAST_SHADOW;
    if (key.receiveShadows) flags |= BATCH_FLAGS.RECEIVE_SHADOW;
    if (key.fade) flags |= BATCH_FLAGS.FADE;
    if (key.lightmap) flags |= BATCH_FLAGS.LIGHTMAP;
    if (!material.blended) flags |= BATCH_FLAGS.GPU_CULLED;
    if (batch.impostor) flags |= BATCH_FLAGS.IMPOSTOR;
    w.writeBatch(batch.handle, flags, mesh.handle & HANDLE_INDEX_MASK, material.handles[0]! & HANDLE_INDEX_MASK, material.handles.length, mesh.submeshes[0]! & HANDLE_INDEX_MASK, mesh.submeshes.length, fade ? fade.handle & HANDLE_INDEX_MASK : 0);
    return true;
  }
}
