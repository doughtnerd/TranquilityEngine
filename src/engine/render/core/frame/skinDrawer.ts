/**
 * @internal The skinning drawer's core half (ADR 0834; task D14 part 1 of CM3; `hooks.ts`' `registerBuiltinDrawer`,
 * seam S0i): the `SkinHost` (`render/feature/host.ts`) the Animation plugin's feature drives, served by the render
 * core. It replaces Babylon's `builtinSkinning.ts` and `skinnedMeshes.ts` on the core's frame: a skinned drawable is
 * rows, and the core's skin kernel deforms its vertices (`native/render/crates/render-core/src/passes/kinds/skin.rs`).
 *
 * **Rows a skinned drawable has.** A batch of its model mesh with its materials (one a level, see "Levels"), held
 * from the World's shared rows (`worldRows.ts`, `heldDraws.ts`' `StaticShared`: the mesh row, whose bytes carry the
 * joints and the morph deltas, `meshBytes.ts`; the material run; the batch); a **skin instance** row (table 21: `LIVE`, the mesh, its palette's
 * first joint in the arena and its joints, its morph weights' place in the list); a **drawable** row drawing the batch
 * at every level and, while it casts, as a caster, placed by `setWorldMatrix`, that names the skin instance
 * (`MeshWriter.setSkin`). The core gives each live skin instance a range of its output buffers and draws the
 * drawable from it once the kernel wrote it; until then, and when the device has no memory for the outputs, it draws
 * the mesh's rest pose (said once by the core).
 *
 * **Palettes.** A `PaletteId` is a row of this drawer's own table. The arena's run for it (`Palettes.allocate`) is
 * laid out at its first `writePalette`, by the joints written (a palette written with another number of joints is
 * laid out again, and the skin instances that name it written again); `writePalette` is the arena's copy
 * (`Palettes.writePalette`: this is its caller). `Capacities.palette_joints` follows from the layout (`CoreHost`).
 *
 * **Morph weights.** The list (table 22) is written whole every frame from row 0: each drawable with morph targets
 * has a run of it, one weight a target of its mesh, in the drawables' order; `FrameInputs.morphWeightCount` is their
 * sum. A drawable's run moves when one before it goes: its skin instance row is written again that frame.
 *
 * **When the rows are written.** The plugin's feature calls the port in its `sync`; the World's row writer
 * (`worldRows.ts`) runs this part beside its static blocks: `hold` holds what the drawables draw, `prepare` counts
 * the rows, `write` makes and writes them. `dispatch` and `endDispatches` do nothing here: the kernel runs once a frame
 * for every live skin instance, from the arena and the list as they are at `plan`.
 *
 * **Bounds (task D14b, K40).** A skinned drawable's bounds are its pose's: the box `setBounds` gives (the skeleton's
 * model space, as the animation makes it at each dispatch), not its mesh's rest box. The core makes a drawable's world
 * box from the local box of the mesh row its `mesh` column names (`render_core::cull`), which no draw reads (a draw's
 * mesh is its batch's). So each skinned drawable has a **bounds row**: a mesh row of its own with no geometry, whose
 * `local_bounds` is the box, named by the drawable's `mesh` by its whole handle. It is written when `setBounds` gives
 * another box than the last (the rest box until it gives one), and the core then makes the drawable's world box again
 * (the cull's rule for the drawables of a mesh row written this frame). What reads the world box reads the pose's:
 * every view's frustum test, the cascades' and the local lights' caster lists, the casters' box, the caster feed (the
 * shadow planner is told the box of a caster that always moves every frame), the occlusion test and the queries.
 * The drawable carries `DRAWABLE_FLAGS.SKINNED`: its vertices move whatever its rows do, so it is a caster that always
 * moves, and no shadow map keeps it from the frame before.
 *
 * **Levels (task D14b, K42).** A model mesh's generated levels are its own vertices under other indices
 * (`scene/lod/types.ts`), so the skin's one range of deformed vertices serves every level: the drawable's one row
 * holds a batch a level (`levelMeshes`: the levels that share level 0's vertex arrays, eight at most; a level past
 * the last draws the last, as a renderer's rows do), the skin instance stays level 0's mesh, and the core draws a
 * level's batch from the skin's range because its mesh has the skin's vertex count. One deform a frame whatever
 * levels the views and the shadow maps draw, and a level change keeps the previous position true (the range is the
 * same one; nothing is seeded). `level(l)` is the one row and `showLevels` does nothing: which level a view draws is
 * the core's choice, by the row of the `LODGroup` the drawable's **member** is in (`SkinLodGroups`, asked again when
 * `LodRows`' version moves). The member is the component an `LODGroup` controls the drawable by (the plugin's
 * `SkinnedMeshRenderer`), named at `create`; its occlusion role is the drawable's too: tested by its pose's bounds
 * unless "none" (it never occludes: its stand-in would be the rest pose). A drawable made without a member is in no
 * group (level 0 everywhere) and is never hidden by occlusion. A group's crossfade is not drawn for a skinned
 * drawable (no fade twins: step 3's): its level switches at once.
 *
 * **What is deformed (task D14b, K39)** is the core's own choice and nothing here: the skin kind deforms the skin
 * instances a view or a shadow map draws this frame (`passes/kinds/skin.rs`), so a drawable whose bounds leave every
 * view and every map costs no dispatch, and the bounds above decide it. `Diagnostics.skinned_vertices` counts them.
 *
 * **What is not here yet** (said in the task's report): a warm item's draw (the core's warm-up waits on pipelines by
 * key, `warmWait.ts`), and `drawableOf` (no drawn object names a core row). The worker's copy of the palette is task
 * W12b part b's.
 *
 * Imports nothing of Babylon. A steady frame writes the morph weights and allocates nothing.
 */
import { submeshRows } from "../../../scene/modelRows";
import type { ModelMesh } from "../../../scene/models";
import type { WarmSkinnedMesh } from "../../../scene/warmUp";
import type { PaletteId, RenderFeature, SkinHost, SkinMaterials, SkinnedDrawable, WarmItem } from "../../feature/host";
import type { DrawableId } from "../../feature/ids";
import type { Box6 } from "../../skinning/skinBounds";
import type { SkinnedMeshSource } from "../../skinning/skinData";
import { meshBounds } from "../../visibility/bounds";
import type { LodMember } from "../../visibility/types";
import { BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION, MORPH_WEIGHT, OCCLUSION_ROLE_NONE, OCCLUSION_ROLE_OCCLUDEE, SKIN_FLAGS, SKIN_INSTANCE } from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../MeshWriter";
import { PALETTE_JOINT_FLOATS } from "../Palettes";
import type { StaticBatch, StaticPaths, StaticShared } from "./heldDraws";
import type { BuiltinDrawerFactory } from "./hooks";
import { meshMorphTargets } from "./meshBytes";

/** A palette of this drawer: its run in the arena (-1: none yet), its joints, and a number that moves with either. */
interface Palette {
  offset: number;
  joints: number;
  version: number;
}

const NO_PATHS: StaticPaths = { mesh: "", material: "", materials: [] };

/**
 * The meshes `model` is drawn with by level: itself, then each generated level that shares its vertex arrays (the
 * levels' contract, `scene/lod/types.ts`: LOD0's vertices under other indices), up to the levels a drawable row has.
 * A level that does not share them ends the list: it could not be drawn from the skin's one range.
 */
function levelMeshes(model: ModelMesh): ModelMesh[] {
  const meshes = [model], levels = model.lods?.levels;
  if (levels === undefined) return meshes;
  for (let k = 1; k < levels.length && k < DRAWABLE_LEVELS; k++) {
    const mesh = levels[k]!.mesh;
    if (mesh.data.positions !== model.data.positions) break;
    meshes.push(mesh);
  }
  return meshes;
}

/** What the World's row writer answers of `LODGroup`s (`lodRows.ts`), for the drawables whose member is known. */
export interface SkinLodGroups {
  /** Moves whenever {@link groupRowOf} may answer otherwise. */
  readonly version: number;
  /** The row of the member's `LODGroup`; 0: in none; -1: its group has no row yet. */
  groupRowOf(member: LodMember): number;
}

/** One skinned drawable's rows (see the file's header). */
class Skinned implements SkinnedDrawable {
  readonly lost = false;
  /** The drawable row (0: not made yet). */
  handle = 0;
  /** The skin instance row (0: not made yet). */
  skin = 0;
  /** Its model mesh by level ({@link levelMeshes}). */
  readonly meshes: readonly ModelMesh[];
  /** What each level draws, held from the shared rows; empty: not held (nothing asked yet, or the World was let go). */
  levels: StaticBatch[] = [];
  /** Its `LODGroup`'s row as last written (0: none), and its occlusion role (-1: not written yet). */
  group = 0;
  role = -1;
  /** What it draws at level 0 (`levels[0]`); null: not held. */
  batch: StaticBatch | null = null;
  /** The batch flags `batch` was held under. */
  held = 0;
  paths: StaticPaths = NO_PATHS;
  palette: PaletteId = 0 as PaletteId;
  /** The palette's version its skin row was written with. */
  paletteVersion = -1;
  readonly weights: Float32Array;
  /** Its morph weights' first row of the list, as its skin row says. */
  morphFirst = -1;
  readonly matrix = new Float64Array(16);
  enabled = false;
  casts = true;
  receives = true;
  layer = 0;
  /** What of its rows is to be written: the batch it draws, its flags, its matrix, its skin row. */
  dirtyBatch = true;
  dirtyFlags = true;
  dirtyMatrix = true;
  dirtySkin = true;
  /** Its bounds' mesh row (0: not made yet), see the header's "Bounds". */
  bounds = 0;
  /** The box `setBounds` last gave, model space; the mesh's rest box until it gives one. */
  readonly box = new Float32Array(6);
  dirtyBox = true;
  readonly sortId: number;
  /** The submeshes of its level with the most: the rows it has in a caster list at most. */
  readonly parts: number;

  constructor(
    private readonly rows: SkinRows,
    readonly source: SkinnedMeshSource,
    readonly name: string,
    /** The component an `LODGroup` controls it by, and whose occlusion role is its own; null: none was named. */
    readonly member: LodMember | null,
  ) {
    this.meshes = levelMeshes(source.model);
    this.parts = this.meshes.reduce((most, mesh) => Math.max(most, submeshRows(mesh)), 0);
    this.weights = new Float32Array(meshMorphTargets(source.model.data, source.geometry));
    this.matrix[0] = this.matrix[5] = this.matrix[10] = this.matrix[15] = 1;
    this.sortId = rows.sortId();
    const rest = meshBounds(source.model);
    for (let k = 0; k < 6; k++) this.box[k] = rest[k]!;
  }

  /** The drawable row's handle; 0 until the frame after it was made writes its rows. */
  get drawable(): DrawableId {
    return this.handle as DrawableId;
  }

  /** Levels its one row draws: its model mesh's that share its vertices. */
  get levelCount(): number {
    return this.meshes.length;
  }

  /** The one row: it draws every level, and the core chooses which in each view (its `LODGroup`'s row). */
  level(_level: number): DrawableId {
    return this.drawable;
  }

  /** Nothing: the core chooses each view's level and each caster's. */
  showLevels(_mask: number | null): void {}

  setPalette(palette: PaletteId): void {
    if (palette === this.palette) return;
    this.palette = palette;
    this.dirtySkin = true;
  }

  setMorphWeights(weights: ArrayLike<number>): void {
    const own = this.weights, n = Math.min(own.length, weights.length);
    for (let i = 0; i < n; i++) own[i] = weights[i]!;
  }

  dispatch(): void {}

  setWorldMatrix(matrix: ArrayLike<number>, offset: number): void {
    const own = this.matrix;
    for (let i = 0; i < 16; i++) own[i] = matrix[offset + i]!;
    this.dirtyMatrix = true;
  }

  /** The pose's box (K40): kept, and written to its bounds' row at the next write when it is another than the last. */
  setBounds(box: Box6): void {
    const own = this.box;
    let same = true;
    for (let k = 0; k < 6; k++) {
      const value = Math.fround(box[k]!);
      // (a box that is no box, from a pose that is none: the one before stands)
      if (!Number.isFinite(value)) return;
      if (value !== own[k]) same = false;
    }
    if (same) return;
    for (let k = 0; k < 6; k++) own[k] = box[k]!;
    this.dirtyBox = true;
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.dirtyFlags = true;
  }

  setShadows(cast: boolean, receive: boolean): void {
    if (cast === this.casts && receive === this.receives) return;
    this.casts = cast;
    this.receives = receive;
    this.dirtyBatch = this.dirtyFlags = true;
  }

  setLayer(layer: number): void {
    if (layer === this.layer) return;
    this.layer = layer;
    this.dirtyFlags = true;
  }

  setMaterials(request: SkinMaterials): void {
    const was = this.paths, materials = request.materials ?? NO_PATHS.materials;
    if (was.mesh === request.mesh && was.material === request.material && was.materials.length === materials.length && was.materials.every((path, i) => path === materials[i])) return;
    this.paths = { mesh: request.mesh, material: request.material, materials: [...materials] };
    this.dirtyBatch = true;
  }

  dispose(): void {
    this.rows.remove(this);
  }
}

/**
 * One core's skinned drawables and palettes: the port the plugin's feature drives ({@link SkinRows.port}) and the part
 * of the World's row writer that writes their rows ({@link SkinRows.prepare}, {@link SkinRows.write}).
 */
export class SkinRows {
  private shared: StaticShared | null = null;
  private lod: SkinLodGroups | null = null;
  /** {@link SkinLodGroups.version} at the last write. */
  private lodVersion = -1;
  private readonly drawn: Skinned[] = [];
  private readonly palettes: (Palette | null)[] = [null];
  private readonly freePalettes: number[] = [];
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly casterRows = new Uint32Array(DRAWABLE_LEVELS);
  private sortIds = 0;
  /** The morph weights the drawables hold in all: the list's rows a frame. */
  private morphs = 0;
  private parts = 0;
  /** The list's layout moved (a drawable with targets came or went): every run is placed again at the next write. */
  private placed = false;

  constructor(private readonly host: CoreHost) {}

  /**
   * The World's shared rows (`worldRows.ts`) and its `LODGroup`s' rows, while a World's row writer draws; null: none
   * (nothing is drawn).
   */
  attach(shared: StaticShared | null, lod: SkinLodGroups | null = null): void {
    this.lod = lod;
    this.lodVersion = -1;
    if (shared === this.shared) return;
    this.release();
    this.shared = shared;
  }

  /** The drawable rows this part holds: what one list of a pass needs room for beside the World's (`listRoom.ts`). */
  get drawablesHeld(): number {
    return this.drawn.length;
  }

  /** The rows those have in a caster list at most: one a submesh. */
  get partsHeld(): number {
    return this.parts;
  }

  sortId(): number {
    return this.shared?.sortId() ?? ++this.sortIds;
  }

  /** The port (`SkinHost`). */
  port(): SkinHost {
    return {
      palette: () => this.makePalette(),
      writePalette: (palette, matrices) => this.writePalette(palette, matrices),
      freePalette: (palette) => this.freePalette(palette),
      // (`member`: the component an `LODGroup` controls the drawable by; none named, it is in no group and never hidden)
      create: (source, name, member?: LodMember) => {
        const made = new Skinned(this, source, name, member ?? null);
        this.drawn.push(made);
        this.morphs += made.weights.length;
        this.parts += made.parts;
        this.placed = false;
        return made;
      },
      endDispatches: () => {},
      drawableOf: () => null,
      warmItem: (key: string, _item: WarmSkinnedMesh, _sources: () => readonly SkinnedMeshSource[] | null): WarmItem => ({ key, build: () => null }),
    };
  }

  /**
   * Before `frame_begin`, before the World's row writer counts the rows still to be made: holds what each drawable
   * draws from the shared rows, so its mesh, its material run and its batch are counted and made with the World's.
   */
  hold(): void {
    const shared = this.shared, drawn = this.drawn;
    if (shared === null) return;
    for (let i = 0; i < drawn.length; i++) {
      const s = drawn[i]!;
      if (!s.dirtyBatch) continue;
      const flags = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | (s.casts ? BATCH_FLAGS.CAST_SHADOW : 0) | (s.receives ? BATCH_FLAGS.RECEIVE_SHADOW : 0);
      const model: ModelMesh = s.source.model, meshes = s.meshes, was = s.levels;
      // what it draws now is held before what it drew is let go, so the rows it keeps are not freed between
      const levels: StaticBatch[] = [];
      for (let k = 0; k < meshes.length; k++) levels.push(shared.hold(meshes[k]!, [model], s.paths, flags, false));
      for (let k = 0; k < was.length; k++) shared.drop(was[k]!);
      s.levels = levels;
      s.batch = levels[0]!;
      s.held = flags;
      s.dirtyBatch = false;
      // the drawable names the batch and its materials again, and the skin instance its mesh
      s.dirtyFlags = s.dirtySkin = true;
    }
  }

  /** Before `frame_begin`, beside the World's rows (`others` drawables): raises the capacities this part's rows need. */
  prepare(capacities: FrameCapacities, settings: FrameInputs, others: number, meshes: number): void {
    const drawn = this.drawn;
    if (this.shared === null || drawn.length === 0) return;
    capacities.drawables = Math.max(capacities.drawables, others + drawn.length);
    // (a mesh row each for its bounds, beside the `meshes` the shared rows hold)
    capacities.meshes = Math.max(capacities.meshes, meshes + drawn.length);
    capacities.skinInstances = Math.max(capacities.skinInstances ?? 0, drawn.length);
    // (a table on demand has no row, whatever the capacities say, until it is asked for once)
    if (this.host.room(SKIN_INSTANCE.id) === 0) this.host.reserve(SKIN_INSTANCE.id, drawn.length);
    capacities.morphWeights = Math.max(capacities.morphWeights ?? 0, this.morphs);
    settings.morphWeightCount = Math.max(settings.morphWeightCount ?? 0, this.morphs);
  }

  /** Between `frame_begin` and `plan`, after the shared rows were made: the rows that are missing or changed, and the list. */
  write(): void {
    const drawn = this.drawn;
    if (this.shared === null || drawn.length === 0) return;
    const host = this.host, d = host.drawables, w = host.meshes;
    if (!this.placed) {
      let at = 0;
      for (let i = 0; i < drawn.length; i++) {
        const s = drawn[i]!;
        if (s.morphFirst !== at) s.dirtySkin = true;
        s.morphFirst = at;
        at += s.weights.length;
      }
      this.placed = true;
    }
    // (a `LODGroup` came, went or changed its members: every drawable with a member is asked for its group again)
    const lod = this.lod, regroup = lod !== null && lod.version !== this.lodVersion;
    if (lod !== null) this.lodVersion = lod.version;
    for (let i = 0; i < drawn.length; i++) {
      const s = drawn[i]!, batch = s.batch, levels = s.levels;
      if (batch === null || batch.run.handles.length === 0) continue;
      // every level's batch has its row before the drawable names any (they are made together, by the shared writer)
      let made = true;
      for (let k = 0; k < levels.length; k++) if (levels[k]!.handle === 0) made = false;
      if (!made) continue;
      if (s.skin === 0 && (s.skin = host.alloc(SKIN_INSTANCE.id)) === 0) continue;
      if (s.bounds === 0) {
        if ((s.bounds = host.alloc(MESH.id)) === 0) continue;
        s.dirtyBox = s.dirtyFlags = true;
      }
      if (s.handle === 0) {
        if ((s.handle = d.create(0)) === 0) continue;
        d.setOcclusion(s.handle, OCCLUSION_ROLE_NONE, 0);
        s.role = OCCLUSION_ROLE_NONE;
        s.group = 0;
        s.dirtyFlags = s.dirtyMatrix = s.dirtySkin = true;
      }
      const member = s.member;
      if (member !== null) {
        // its `LODGroup`'s row, which chooses its level in each view; one with no row yet is asked for again
        if (lod !== null && (regroup || s.group < 0 || s.dirtyFlags)) {
          const group = lod.groupRowOf(member);
          if (group !== s.group) {
            s.group = group;
            s.dirtyFlags = true;
          }
        }
        // a skinned mesh hides nothing (its occluder would be its rest pose): it is tested, by its pose's bounds, or not
        const role = member.occlusion === "none" ? OCCLUSION_ROLE_NONE : OCCLUSION_ROLE_OCCLUDEE;
        if (role !== s.role) {
          s.role = role;
          d.setOcclusion(s.handle, role, 0);
          s.dirtyFlags = true;
        }
      }
      if (s.dirtyBox) {
        // a mesh row of no geometry: the box alone, which the core's bounds are made from (and made again from, for
        // the drawables that name a mesh row written this frame)
        w.writeMesh(s.bounds, MESH_FLAGS.LIVE, MESH_VERTEX_LAYOUT_POSITION, MESH_INDEX_FORMAT_U32, 0, 0, s.box, 0, 0, 0);
        s.dirtyBox = false;
      }
      const palette = this.palettes[s.palette] ?? null;
      if (s.dirtySkin || (palette !== null && palette.version !== s.paletteVersion)) {
        const row = w.markWritten(SKIN_INSTANCE, s.skin);
        if (row !== 0) {
          const t = host.table(SKIN_INSTANCE), laid = palette !== null && palette.offset > 0;
          t.flags[row] = SKIN_FLAGS.LIVE;
          t.mesh[row] = batch.mesh.handle;
          t.palette[row] = laid ? palette.offset : 0;
          t.joints[row] = laid ? palette.joints : 0;
          t.morphFirst[row] = s.morphFirst;
          t.morphCount[row] = s.weights.length;
          t.owner[row] = 0;
          w.setSkin(s.handle, laid ? palette.offset : 0, row);
          s.paletteVersion = palette?.version ?? -1;
          s.dirtySkin = false;
        }
      }
      if (s.dirtyFlags) {
        // each level its batch, a level past its last the last one's (as a renderer's rows, `worldRows.ts`)
        const levelRows = this.levelRows, casterRows = this.casterRows, last = levels.length - 1;
        for (let k = 0; k < DRAWABLE_LEVELS; k++) {
          levelRows[k] = levels[k < last ? k : last]!.handle & HANDLE_INDEX_MASK;
          casterRows[k] = s.casts ? levelRows[k]! : 0;
        }
        // its mesh is its bounds' row, by its handle (the core reads the box of a row whose generation is the handle's)
        d.setLevels(s.handle, levelRows, casterRows, s.bounds);
        // (group `MESH`, which the levels' write just marked)
        const at = w.rowOf(s.handle);
        if (at !== 0) host.table(DRAWABLE).lodGroup[at] = s.group > 0 ? s.group : 0;
        d.setMaterials(s.handle, batch.run.handles[0]! & HANDLE_INDEX_MASK, batch.run.handles.length);
        // (`SKINNED`: its vertices move whatever its rows do, so no shadow map keeps it from the frame before)
        let flags: number = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.SKINNED;
        if (s.role !== OCCLUSION_ROLE_NONE) flags |= DRAWABLE_FLAGS.OCCLUDABLE;
        if (s.enabled) flags |= DRAWABLE_FLAGS.VISIBLE;
        if (s.casts) flags |= DRAWABLE_FLAGS.CAST_SHADOW;
        if (s.receives) flags |= DRAWABLE_FLAGS.RECEIVE_SHADOW;
        d.setFlags(s.handle, flags, (1 << s.layer) >>> 0, NO_VIS_SLOT, s.sortId, 0, 0);
        s.dirtyFlags = false;
      }
      if (s.dirtyMatrix) {
        host.transforms.writeWorld(s.handle, s.matrix, 0);
        s.dirtyMatrix = false;
      }
    }
    // the list, whole, as it is every frame (the core reads `morphWeightCount` rows of it from row 0)
    if (this.morphs !== 0) {
      const weight = host.table(MORPH_WEIGHT).weight;
      for (let i = 0; i < drawn.length; i++) {
        const s = drawn[i]!;
        if (s.weights.length !== 0 && s.morphFirst + s.weights.length <= weight.length) weight.set(s.weights, s.morphFirst);
      }
    }
  }

  /** A drawable goes: its rows are given back and what it held of the shared rows is let go. */
  remove(s: Skinned): void {
    const at = this.drawn.indexOf(s);
    if (at < 0) return;
    this.drawn.splice(at, 1);
    this.morphs -= s.weights.length;
    this.parts -= s.parts;
    this.placed = false;
    this.free(s);
  }

  /** The World's rows are let go (`RowWriter.releaseWorld`): this part's rows go with them, to be made again for the next. */
  release(): void {
    for (const s of this.drawn) this.free(s);
  }

  /** The surface's core went (`RowWriter.dispose`): its rows went with it, so nothing is freed. */
  forget(): void {
    for (const s of this.drawn) {
      s.handle = s.skin = s.bounds = 0;
      s.batch = null;
      s.levels = [];
      s.dirtyBatch = true;
    }
    this.shared = null;
    this.lod = null;
  }

  private free(s: Skinned): void {
    const host = this.host;
    if (s.handle !== 0) host.drawables.release(s.handle);
    if (s.skin !== 0) host.free(SKIN_INSTANCE.id, s.skin);
    if (s.bounds !== 0) host.free(MESH.id, s.bounds);
    const shared = this.shared, levels = s.levels;
    if (shared !== null) for (let k = 0; k < levels.length; k++) shared.drop(levels[k]!);
    s.handle = s.skin = s.bounds = 0;
    s.batch = null;
    s.levels = [];
    s.dirtyBatch = true;
    s.morphFirst = -1;
  }

  private makePalette(): PaletteId {
    const made: Palette = { offset: -1, joints: 0, version: 0 };
    const id = this.freePalettes.pop() ?? this.palettes.length;
    this.palettes[id] = made;
    return id as PaletteId;
  }

  private writePalette(id: PaletteId, matrices: Float32Array): void {
    const palette = this.palettes[id], arena = this.host.palettes;
    const joints = Math.floor(matrices.length / PALETTE_JOINT_FLOATS);
    if (!palette || joints === 0) return;
    if (palette.offset < 0 || palette.joints !== joints) {
      if (palette.offset > 0) arena.free(palette.offset);
      palette.offset = arena.allocate(joints);
      palette.joints = joints;
      palette.version++;
      // (the arena is full: the skin instances that name the palette name none, and draw their rest pose)
      if (palette.offset < 0) return;
    }
    arena.writePalette(palette.offset, matrices, 0, joints);
  }

  private freePalette(id: PaletteId): void {
    const palette = this.palettes[id];
    if (!palette) return;
    if (palette.offset > 0) this.host.palettes.free(palette.offset);
    this.palettes[id] = null;
    this.freePalettes.push(id);
    // a drawable that still names it names none from its next write
    for (const s of this.drawn) if (s.palette === id) s.dirtySkin = true;
  }

  /** Every palette still laid out (the feature's own `dispose` frees its own first) and every drawable's rows. */
  dispose(): void {
    for (const s of [...this.drawn]) this.remove(s);
    for (let id = 1; id < this.palettes.length; id++) if (this.palettes[id]) this.freePalette(id as PaletteId);
  }
}

const byHost = new WeakMap<CoreHost, SkinRows>();

/** The skinned rows of `host`'s core, made at the first ask: the drawer's and the World's row writer's are the same. */
export function skinRows(host: CoreHost): SkinRows {
  let rows = byHost.get(host);
  if (rows === undefined) byHost.set(host, (rows = new SkinRows(host)));
  return rows;
}

/** `feature` with `after` run once, after its own `dispose`. */
function disposingAfter(feature: RenderFeature, after: () => void): RenderFeature {
  const dispose = feature.dispose;
  let disposed = false;
  feature.dispose = () => {
    if (disposed) return;
    disposed = true;
    dispose.call(feature);
    after();
  };
  return feature;
}

/** The skinning drawer's core half: `registerBuiltinDrawer("skinning", () => import("./skinDrawer").then((m) => m.skinDrawer))`. */
export const skinDrawer: BuiltinDrawerFactory<"skinning"> = (context, options) => {
  const rows = skinRows(context.host);
  return disposingAfter(options.feature(rows.port()), () => rows.dispose());
};
