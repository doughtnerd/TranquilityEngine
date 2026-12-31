/**
 * @internal A World's part in the global distance field on the core frame (CM4 task D8c1; ADR 0784 §2): the field
 * instance table (33), what each mesh is in the field (`Mesh.field_shape`, its voxels), and the frame's rules (the
 * `GlobalIllumination` record). The core makes the field of them (`render-core/src/passes/distance_field/`).
 * `babylon/distanceFieldFeed.ts` is the same on Babylon's path.
 *
 * **Two halves.** {@link fieldRowsOf} is the store a core's row writers tell their drawables to: who makes a drawable
 * row says what it draws ({@link FieldRows.hold}), whether it is in the field ({@link FieldRows.show}) and that it is gone
 * ({@link FieldRows.drop}); the terrains' writer the same of a terrain. {@link distanceFieldRows} is the row writer that
 * sends them: it asks `giRules` whether there is a field this frame, and writes the record and the rows.
 *
 * **While there is no field the store holds nothing**, and each of its calls returns at once. When one starts,
 * {@link FieldRows.version} moves: whoever holds drawables tells them all again, as it does when a material's answers
 * move.
 *
 * **What a mesh is** ({@link FieldRows.hold}): a built-in mesh is its shape; a model mesh with a field of its own
 * (`ModelMesh.distanceField`: built at import, baked, or streamed with its file) is its voxels, handed over once a mesh
 * row through a {@link MeshFieldBytes}; any other is nothing in the field, and its rows are counted. A mesh named on its
 * own (`model#Part`) is drawn in its node's space while its field is baked in the model's: its twin in model space has
 * the field and the pose between the two, whose inverse goes with the voxels. While the twin loads the mesh waits.
 * The core keeps the voxels, a new device's sake included: they are sent again only for another mesh row, or to a core
 * that has lost them ({@link MeshFieldBytes.lost}: a worker started in another's place).
 *
 * **A row's colours** (`fieldColours.ts`) are of its mesh and its material run, shared by the rows that draw both, and
 * followed: a sign that changes its colour writes the rows it is on.
 *
 * **A static block's and an HLOD proxy's rows** are always in the table: which of the two is in the field follows from
 * their blocks' rows in the core. **Skinned meshes and crowds** are not in the field: such a mesh has no field of its
 * own (`models/distanceField/meshFields.ts`' `fieldIneligibility`), and a crowd tells nothing.
 *
 * **A terrain whose heights changed** under the same row has its row written again: that is what tells the core to read
 * them anew.
 *
 * A steady frame compares the material rows in use and writes the frame's record; it allocates nothing.
 */
import { Mat4 } from "../../../core/mat4";
import type { World } from "../../../core/World";
import { beginMeshLookups, BUILTIN_PREFIX, endMeshLookups, meshesIfLoaded, MODEL_SPACE_SUFFIX, modelLoadVersion, type ModelMesh } from "../../../scene/models";
import type { MeshField, StoredMeshField } from "../../../models/distanceField/format";
import { Environment } from "../../components";
import { GiColorMix } from "../../gi/materialColors";
import { giRules, type GatherMode, type GiContext, type GiRules, type ReflectionRays } from "../../gi/giRules";
import { Graphics } from "../../Graphics";
import {
  FIELD_INSTANCE,
  FIELD_INSTANCE_FLAGS,
  FIELD_SHAPE_BOX,
  FIELD_SHAPE_CAPSULE,
  FIELD_SHAPE_CYLINDER,
  FIELD_SHAPE_MESH,
  FIELD_SHAPE_NONE,
  FIELD_SHAPE_PLANE,
  FIELD_SHAPE_QUAD,
  FIELD_SHAPE_SPHERE,
  GI_GATHER_ADAPTIVE_PROBES,
  GI_GATHER_SCREEN_PROBES,
  GI_GATHER_WORLD_PROBES,
  GI_REFLECTION_RAYS_FULL,
  GI_REFLECTION_RAYS_OFF,
  GI_REFLECTION_RAYS_QUARTER,
  GLOBAL_ILLUMINATION,
  MATERIAL,
  MESH,
  MESH_FIELD,
  STATUS_MEMORY_REFUSED,
} from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK, type OtherTable } from "../MeshWriter";
import { FieldColours, type MaterialTextureOf } from "./fieldColours";
import type { RowWriter, RowWriterFactory } from "./hooks";

const SHAPES: Readonly<Record<string, number>> = {
  cube: FIELD_SHAPE_BOX,
  sphere: FIELD_SHAPE_SPHERE,
  capsule: FIELD_SHAPE_CAPSULE,
  cylinder: FIELD_SHAPE_CYLINDER,
  plane: FIELD_SHAPE_PLANE,
  quad: FIELD_SHAPE_QUAD,
};
const GATHERS: Readonly<Record<GatherMode, number>> = { worldProbes: GI_GATHER_WORLD_PROBES, screenProbes: GI_GATHER_SCREEN_PROBES, adaptiveProbes: GI_GATHER_ADAPTIVE_PROBES };
const RAYS: Readonly<Record<ReflectionRays, number>> = { off: GI_REFLECTION_RAYS_OFF, quarter: GI_REFLECTION_RAYS_QUARTER, full: GI_REFLECTION_RAYS_FULL };
/** (Made once: this is asked every frame.) By the scene's indirect lighting and many lights. */
const CONTEXTS: readonly GiContext[] = ([false, true] as const).flatMap((manyLights) => (["auto", "baked"] as const).map((indirectLighting) => ({ webgpu: true, manyLights, indirectLighting })));
/** The bytes before the voxels: the record, then the matrix from the mesh's space to its field's (all zero: they are one). */
const HEAD = MESH_FIELD.stride + 64;
const WHITE: readonly number[] = [1, 1, 1];
const BLACK: readonly number[] = [0, 0, 0];

type Fielded = ModelMesh & { readonly distanceField?: StoredMeshField };

/** Where a mesh's voxels go. */
export interface MeshFieldBytes {
  /** Moves when the core has none of the voxels any more: all are sent again. */
  readonly lost: number;
  /** A mesh's field ({@link meshFieldBlock}); false: there is no room for it now, so it is offered again the next frame. */
  send(block: Uint8Array): boolean;
}

/** The record {@link MESH_FIELD} of mesh row `mesh`, the matrix, and the voxels: what `mesh_field` takes. */
export function meshFieldBlock(mesh: number, field: MeshField, unpose: Float64Array | null): Uint8Array {
  const block = new Uint8Array(HEAD + field.voxels.length + field.mip.length), at = new DataView(block.buffer), { fields } = MESH_FIELD;
  at.setUint16(0, MESH_FIELD.opcode, true);
  at.setUint16(2, MESH_FIELD.version, true);
  at.setUint32(fields.mesh.offset, mesh, true);
  for (let k = 0; k < 3; k++) {
    at.setFloat32(fields.min.offset + k * 4, field.min[k]!, true);
    at.setUint16(fields.dims.offset + k * 2, field.dims[k]!, true);
  }
  at.setFloat32(fields.voxel.offset, field.voxel, true);
  at.setUint16(fields.flags.offset, field.flags, true);
  if (unpose !== null) for (let k = 0; k < 16; k++) at.setFloat32(MESH_FIELD.stride + k * 4, unpose[k]!, true);
  block.set(field.voxels, HEAD);
  block.set(field.mip, HEAD + field.voxels.length);
  return block;
}

/** The core's `mesh_field` export (`render-wasm/src/exports/distance_field.rs`), of a core on the page. */
class CoreMeshFields implements MeshFieldBytes {
  readonly lost = 0;

  constructor(private readonly host: CoreHost) {}

  send(block: Uint8Array): boolean {
    const call = (this.host.memory.call as unknown as { mesh_field?(ptr: number, length: number): number }).mesh_field;
    const buffers = coreBuffers(this.host);
    if (call === undefined || !(buffers instanceof HostBuffers)) return true; // (a module that takes none)
    const at = buffers.staged(block);
    // (what it refuses for another reason than its memory it would refuse again)
    return at !== 0 && call(at, block.length) >>> 0 !== STATUS_MEMORY_REFUSED;
  }
}

/** The inverse of a mesh's node pose: from its node's space to its model's. */
function inversePose(mesh: ModelMesh): Float64Array | null {
  if (!mesh.pose) return null;
  const m = new Float64Array(16), inverse = new Float64Array(16);
  Mat4.compose(m, 0, [...mesh.pose.position], 0, [...mesh.pose.rotation], 0, [...mesh.pose.scale], 0);
  return Mat4.invert(inverse, 0, m, 0) ? inverse : null;
}

/** A mesh row some row of the field names. */
interface FieldMesh {
  readonly handle: number;
  readonly src: ModelMesh;
  readonly ref: string;
  /** What it is (`FIELD_SHAPE_*`); -1 while that is not known. */
  shape: number;
  /** Its voxels, and whether the core took them. */
  field: MeshField | null;
  sent: boolean;
  unpose: Float64Array | null;
  /** What draws it, by the run's first material row. */
  readonly looks: Map<number, Look>;
}

/** A mesh drawn with a material run. */
interface Look {
  readonly mesh: FieldMesh;
  readonly key: number;
  readonly colours: FieldColours;
  readonly rows: Row[];
}

/** A row of table 33. */
interface Row {
  /** Its handle; 0: not made yet. */
  handle: number;
  /** What it is of, and whether that is in the field. */
  drawable: number;
  terrain: number;
  shown: boolean;
  look: Look | null;
  /** Its place in its look's rows. */
  at: number;
  low: number;
  high: number;
  /** A terrain's colour, and the step of its heights. */
  albedo: readonly number[];
  heights: number;
  queued: boolean;
  gone: boolean;
}

/** What a core's row writers tell of the field (the file's header). */
export class FieldRows {
  /** Moves when a field starts: every drawable and terrain is to be told again. */
  version = 0;
  /** Where the voxels go, and what textures a material row draws with. */
  bytes: MeshFieldBytes;
  textureOf: MaterialTextureOf = () => null;
  private on = false;
  private readonly drawables = new Map<number, Row>();
  private readonly terrains = new Map<number, Row>();
  private readonly meshes = new Map<number, FieldMesh>();
  private readonly looks: Look[] = [];
  private readonly pending: Row[] = [];
  /** The meshes whose twin loads, or whose voxels the core has not taken. */
  private readonly waiting: FieldMesh[] = [];
  private loads = -1;
  /** {@link MeshFieldBytes.lost} as the voxels were last sent. */
  private lost = 0;
  private readonly mix = new GiColorMix();

  constructor(private readonly host: CoreHost) {
    this.bytes = new CoreMeshFields(host);
  }

  /** Whether there is a field: without one the calls below do nothing. */
  get following(): boolean {
    return this.on;
  }

  /** Rows held, and those of a mesh that is nothing in the field. */
  get counts(): { readonly rows: number; readonly withoutField: number } {
    let withoutField = 0;
    for (const row of this.drawables.values()) if (row.look!.mesh.shape === FIELD_SHAPE_NONE) withoutField++;
    return { rows: this.drawables.size + this.terrains.size, withoutField };
  }

  /**
   * Drawable `drawable` draws, at its level 0, model mesh `src` (asked for by `ref`; "": of no asset) through mesh row
   * `mesh`, with the material rows `materials` (one a geometry group), and is in the field or not.
   */
  hold(drawable: number, mesh: number, src: ModelMesh, ref: string, materials: readonly number[], shown: boolean): void {
    if (!this.on || drawable === 0 || mesh === 0 || materials.length === 0) return;
    const row = this.drawables.get(drawable) ?? this.row(this.drawables, drawable, true);
    const was = row.look;
    if (was === null || was.mesh.handle !== mesh || was.key !== materials[0]) {
      const look = this.lookOf(mesh, src, ref, materials);
      if (was !== null) this.leave(row, was);
      row.look = look;
      row.at = look.rows.push(row) - 1;
      this.queue(row);
    }
    this.set(row, shown);
  }

  /** Whether drawable `drawable` is in the field: what draws it is active, enabled and has its `distanceField` on. */
  show(drawable: number, shown: boolean): void {
    if (!this.on) return;
    const row = this.drawables.get(drawable);
    if (row !== undefined) this.set(row, shown);
  }

  /** Drawable `drawable` is about to be freed. */
  drop(drawable: number): void {
    if (!this.on) return;
    const row = this.drawables.get(drawable);
    if (row === undefined) return;
    this.drawables.delete(drawable);
    this.free(row);
  }

  /**
   * Terrain `terrain` is in the field or not, between heights `low` and `high` (metres, in its own space), with the
   * linear colour `albedo`. `heights` steps whenever its samples changed.
   */
  terrain(terrain: number, shown: boolean, heights: number, low: number, high: number, albedo: readonly number[]): void {
    if (!this.on || terrain === 0) return;
    const row = this.terrains.get(terrain) ?? this.row(this.terrains, terrain, false);
    if (row.heights !== heights || row.low !== low || row.high !== high || row.albedo !== albedo) this.queue(row);
    row.heights = heights;
    row.low = low;
    row.high = high;
    row.albedo = albedo;
    this.set(row, shown);
  }

  /** Terrain `terrain` is about to be freed. */
  dropTerrain(terrain: number): void {
    const row = this.terrains.get(terrain);
    if (row === undefined) return;
    this.terrains.delete(terrain);
    this.free(row);
  }

  /** There is a field from now on, or none. */
  follow(on: boolean): void {
    if (on === this.on) return;
    if (on) this.version++;
    else this.release();
    this.on = on;
  }

  /** Every row given back. */
  release(): void {
    for (const rows of [this.drawables, this.terrains]) for (const row of rows.values()) if (row.handle !== 0) this.host.free(FIELD_INSTANCE.id, row.handle);
    this.forget();
  }

  /** Every row forgotten without a call: the core's went with it. */
  forget(): void {
    this.drawables.clear();
    this.terrains.clear();
    this.meshes.clear();
    this.looks.length = this.pending.length = this.waiting.length = 0;
  }

  prepare(capacities: FrameCapacities): void {
    capacities.fieldInstances = Math.max(capacities.fieldInstances ?? 0, this.drawables.size + this.terrains.size);
  }

  /** The meshes that wait, the rows that changed, and those whose colours did. */
  write(): void {
    if (this.bytes.lost !== this.lost) this.sendAgain();
    if (this.waiting.length > 0) this.wait();
    const t = this.host.table(MATERIAL), looks = this.looks;
    for (let i = 0; i < looks.length; i++) {
      const look = looks[i]!;
      if (look.colours.follow(t, this.textureOf, this.mix)) for (let k = 0; k < look.rows.length; k++) this.queue(look.rows[k]!);
    }
    const pending = this.pending;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const row = pending[i]!;
      if (row.gone) continue;
      if (row.handle === 0 && (row.handle = this.host.alloc(FIELD_INSTANCE.id)) === 0) pending[kept++] = row;
      else {
        this.writeRow(row);
        row.queued = false;
      }
    }
    pending.length = kept;
  }

  private writeRow(row: Row): void {
    const at = this.host.meshes.markWritten(FIELD_INSTANCE, row.handle);
    if (at === 0) return;
    const t = this.host.table(FIELD_INSTANCE), colours = row.look?.colours;
    const albedo = colours?.albedo ?? row.albedo, emission = colours?.emission ?? BLACK;
    t.flags[at] = FIELD_INSTANCE_FLAGS.LIVE | (row.shown ? FIELD_INSTANCE_FLAGS.ENABLED : 0) | (colours?.cutout ? FIELD_INSTANCE_FLAGS.CUTOUT : 0);
    t.drawable[at] = row.drawable;
    t.terrain[at] = row.terrain;
    t.heights[at * 2] = row.low;
    t.heights[at * 2 + 1] = row.high;
    for (let k = 0; k < 3; k++) {
      t.albedo[at * 4 + k] = albedo[k]!;
      t.emission[at * 3 + k] = emission[k]!;
    }
    t.albedo[at * 4 + 3] = colours?.albedo[3] ?? 1;
  }

  private sendAgain(): void {
    this.lost = this.bytes.lost;
    for (const mesh of this.meshes.values()) {
      if (!mesh.sent) continue;
      mesh.sent = false;
      this.waiting.push(mesh);
    }
  }

  /** The meshes that wait, looked at again: what each is, and its voxels offered. */
  private wait(): void {
    const loads = modelLoadVersion(), loaded = loads !== this.loads, waiting = this.waiting;
    this.loads = loads;
    let kept = 0;
    beginMeshLookups();
    try {
      for (let i = 0; i < waiting.length; i++) {
        const mesh = waiting[i]!;
        if (this.meshes.get(mesh.handle) !== mesh) continue;
        if (mesh.shape === -1 && loaded) this.know(mesh);
        // (its shape is told before its voxels: the core counts its rows among those that wait for them)
        if (mesh.shape === -1 || !this.tell(mesh)) waiting[kept++] = mesh;
      }
    } finally {
      endMeshLookups();
    }
    waiting.length = kept;
  }

  /** What `mesh` is in the field, once its twin in model space is loaded (the file's header). */
  private know(mesh: FieldMesh): void {
    const { src, ref } = mesh;
    if (ref.startsWith(BUILTIN_PREFIX)) {
      mesh.shape = SHAPES[ref.slice(BUILTIN_PREFIX.length)] ?? FIELD_SHAPE_NONE;
      return;
    }
    let of: Fielded = src;
    if (ref.includes("#") && !ref.endsWith(MODEL_SPACE_SUFFIX) && meshesIfLoaded(ref)?.length === 1) {
      const twins = meshesIfLoaded(ref + MODEL_SPACE_SUFFIX);
      if (twins === null) return;
      const twin = twins[0];
      if (twin !== undefined) {
        of = twin;
        if (twin.data !== src.data) mesh.unpose = inversePose(twin);
      }
    }
    mesh.field = of.distanceField?.field ?? null;
    mesh.shape = mesh.field === null ? FIELD_SHAPE_NONE : FIELD_SHAPE_MESH;
  }

  /** `mesh`'s shape into its row, and its voxels to the core; whether both are there. */
  private tell(mesh: FieldMesh): boolean {
    // (`markWritten`'s type lists the tables other writers fill, and not this one: `worldRows.ts` names a cluster model so)
    const at = this.host.meshes.markWritten(MESH as unknown as OtherTable, mesh.handle);
    if (at === 0) return false;
    this.host.table(MESH).fieldShape[at] = mesh.shape;
    return mesh.field === null || (mesh.sent = this.bytes.send(meshFieldBlock(mesh.handle, mesh.field, mesh.unpose)));
  }

  private lookOf(handle: number, src: ModelMesh, ref: string, materials: readonly number[]): Look {
    let mesh = this.meshes.get(handle);
    if (mesh === undefined) {
      mesh = { handle, src, ref, shape: -1, field: null, sent: false, unpose: null, looks: new Map() };
      this.meshes.set(handle, mesh);
      this.waiting.push(mesh);
      this.loads = -1; // (looked at in the next `write`, whatever loaded)
    }
    let look = mesh.looks.get(materials[0]!);
    if (look === undefined) {
      look = { mesh, key: materials[0]!, colours: new FieldColours(src, materials), rows: [] };
      mesh.looks.set(look.key, look);
      this.looks.push(look);
    }
    return look;
  }

  /** `row` is no longer of `look`, which goes with its last row, and its mesh with its last look. */
  private leave(row: Row, look: Look): void {
    const last = look.rows.pop()!;
    if (last !== row) {
      look.rows[row.at] = last;
      last.at = row.at;
    }
    if (look.rows.length > 0) return;
    this.looks.splice(this.looks.indexOf(look), 1);
    look.mesh.looks.delete(look.key);
    if (look.mesh.looks.size === 0) this.meshes.delete(look.mesh.handle);
  }

  private row(rows: Map<number, Row>, of: number, drawable: boolean): Row {
    const row: Row = { handle: 0, drawable: drawable ? of : 0, terrain: drawable ? 0 : of, shown: false, look: null, at: 0, low: 0, high: 0, albedo: WHITE, heights: -1, queued: false, gone: false };
    rows.set(of, row);
    // the table has no rows until it is asked for some (P13)
    this.host.reserve(FIELD_INSTANCE.id, 1);
    return row;
  }

  private set(row: Row, shown: boolean): void {
    if (row.shown === shown) return;
    row.shown = shown;
    this.queue(row);
  }

  private queue(row: Row): void {
    if (row.queued) return;
    row.queued = true;
    this.pending.push(row);
  }

  private free(row: Row): void {
    row.gone = true;
    if (row.look !== null) this.leave(row, row.look);
    if (row.handle !== 0) this.host.free(FIELD_INSTANCE.id, row.handle);
  }
}

const stores = new WeakMap<CoreHost, FieldRows>();

/** The store of core `host`, made on first use. */
export function fieldRowsOf(host: CoreHost): FieldRows {
  let store = stores.get(host);
  if (store === undefined) stores.set(host, (store = new FieldRows(host)));
  return store;
}

/** The tier's rules for `world` on the core frame, which is WebGPU's. */
function rulesOf(world: World): GiRules {
  const tier = Graphics.tier, all = world._componentsOfType(Environment);
  let baked = 0;
  for (let i = 0; i < all.length; i++) {
    if (!all[i]!.isActiveAndEnabled) continue;
    baked = all[i]!.indirectLighting === "baked" ? 1 : 0;
    break;
  }
  return giRules(tier.globalIllumination, tier.tracedReflections, CONTEXTS[(tier.manyLights !== "off" ? 2 : 0) + baked]!);
}

/** The frame's `GlobalIllumination` record, of `rules` that have a field. (Without a closure: it is written every frame.) */
function writeRules(rules: GiRules, settings: FrameInputs): void {
  const { field, world, gather, reflections } = rules;
  if (field === null || settings.records === undefined) return;
  const at = settings.records.add(GLOBAL_ILLUMINATION), data = settings.records.data, f = GLOBAL_ILLUMINATION.fields;
  data.setUint16(at + f.fieldSize.offset, field.fieldSize, true);
  data.setUint16(at + f.fieldSteps.offset, field.steps, true);
  data.setUint32(at + f.fieldAtlasBytes.offset, field.atlasBytes, true);
  data.setUint32(at + f.fieldInstances.offset, field.instances, true);
  data.setUint16(at + f.fieldMeshes.offset, field.meshFields, true);
  if (world !== null) {
    data.setUint16(at + f.voxelSize.offset, world.voxelSize, true);
    data.setUint8(at + f.voxelsPerBrick.offset, world.voxelsPerBrick);
    data.setUint8(at + f.voxelLights.offset, world.voxelLights);
    for (let k = 0; k < 3; k++) data.setUint8(at + f.probeGrid.offset + k, world.probeGrid[k]!);
    data.setUint16(at + f.probesPerFrame.offset, world.probesPerFrame, true);
    data.setUint16(at + f.probeRays.offset, world.probeRays, true);
  }
  if (gather !== null) {
    data.setUint8(at + f.gather.offset, GATHERS[gather.mode]);
    data.setUint16(at + f.gatherScreenSteps.offset, gather.screenSteps, true);
    data.setFloat32(at + f.gatherDirectionShare.offset, gather.directionShare, true);
    data.setFloat32(at + f.gatherTraceDistance.offset, gather.probeTraceDistance, true);
  }
  if (reflections !== null) {
    data.setUint8(at + f.reflectionRays.offset, RAYS[reflections.rays]);
    data.setFloat32(at + f.reflectionRoughnessMost.offset, reflections.maxRoughnessToTrace, true);
    data.setFloat32(at + f.reflectionTraceDistance.offset, reflections.traceDistance, true);
  }
}

/** The row writer of the field (the file's header). Registered after the writers of the drawables' and terrains' rows. */
export const distanceFieldRows: RowWriterFactory = (context): RowWriter => {
  const rows = fieldRowsOf(context.host);
  let rules: GiRules | null = null;
  return {
    sync(world) {
      rules = rulesOf(world);
      rows.follow(rules.field !== null);
    },
    prepare(capacities, settings) {
      if (rules === null || rules.field === null) return;
      rows.prepare(capacities);
      writeRules(rules, settings);
    },
    write() {
      if (rows.following) rows.write();
    },
    releaseWorld() {
      rows.follow(false);
      rules = null;
    },
    dispose: () => rows.forget(),
  };
};
