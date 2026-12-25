/**
 * @internal The render interface's drawables on the Babylon backend (ADR 0827 §2.2 and §3, stage (a)): `DrawableHost`
 * over Babylon meshes, each named by a `DrawableId` from a table this module owns (`hostHandles.ts`).
 *
 * A drawable is a Babylon mesh drawing its mesh asset's geometry (`hostMeshes.ts`) with one submesh per submesh of the
 * asset and the material of that submesh's slot (`hostMaterials.ts`; a multi-material when it has several). Until every
 * slot's material has loaded it is kept disabled (it never draws Babylon's default material), and is enabled when they
 * have, checked before each frame while any is waiting.
 *
 * - **Matrices** arrive in world units (doubles or floats). The world translation is kept in doubles and the row's f32
 *   matrix is made relative to the World's render origin (ADR 0786), and made again when the origin moves (a listener of
 *   the World's render space). The mesh's world matrix is frozen to the row's (a `Matrix` per row, reused).
 * - **Flags** (`DRAWABLE_FLAGS`): `VISIBLE` enables the mesh, `RECEIVE_SHADOW` and `PICKABLE` set Babylon's, the layer
 *   mask its `layerMask` and the sort offset its blended sort (ADR 0779 §5). `CAST_SHADOW`, `STATIC`, `PER_OBJECT`,
 *   `FADE`, the render layer, the LOD group and bias, the owner and the four parameter vectors are kept in the row's
 *   columns: a feature's `casters` hook names the casters on this backend, and nothing Babylon draws reads the rest.
 * - **A backend's own mesh** (a skinned draw's) can be named by a handle with `adopt`; `free` then only forgets it.
 *
 * Every per-drawable setter writes typed-array columns and the row's own Babylon objects: no allocation. Resolving a
 * handle (`mesh`) is an array index. `free` disposes at once (the core applies frees at its next plan).
 */
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Observer } from "@babylonjs/core/Misc/observable.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { DRAWABLE_FLAGS } from "../core/abi.generated";
import type { DrawableId, LodGroupId, MaterialId, MeshId } from "../feature/ids";
import type { DrawableDesc, DrawableHost } from "../feature/services";
import { renderSpace, type RenderSpace } from "../renderOrigin";
import { HandleTable } from "./hostHandles";
import type { MeshAsset } from "./hostMeshes";
import { setSortingOffset } from "./queues";

/** What the drawables read of the other services and the renderer. */
export interface DrawableDeps {
  readonly scene: Scene;
  mesh(m: MeshId): MeshAsset | undefined;
  material(m: MaterialId): BabylonMaterial | null;
  /** The World being drawn (its render origin), or null. */
  world(): World | null;
  warnOnce(key: string, message: string): void;
}

/** Rows the table holds: the core's drawable reserve on this backend. */
const CAPACITY = 1 << 18;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

let listenerNames = 0;

/** See the file's header. */
export class BabylonDrawables implements DrawableHost {
  private readonly table = new HandleTable<AbstractMesh>(CAPACITY);
  /** By row: `DRAWABLE_FLAGS` bits (`LIVE` while live). */
  private flags = new Uint32Array(64);
  /** By row: its live handle (0 when free), so a row's own work (a rebase, a waiting material) resolves it by index. */
  private handles = new Uint32Array(64);
  /** By row: 1 for a mesh this module made (disposed by `free`), 0 for an adopted one. */
  private owned = new Uint8Array(64);
  /** By row: 1 while a slot's material hasn't loaded (kept disabled). */
  private waiting = new Uint8Array(64);
  private meshIds = new Uint32Array(64);
  private lodGroups = new Uint32Array(64);
  private lodBias = new Float32Array(64);
  private renderLayers = new Uint8Array(64);
  private owners = new Int32Array(64);
  /** By row: the world translation (3 doubles) and the origin-relative f32 matrix (16), and 4 parameter vec4s. */
  private translations = new Float64Array(64 * 3);
  private matrices = new Float32Array(64 * 16);
  private params = new Float32Array(64 * 16);
  /** By row: its Babylon matrix (frozen as the mesh's world matrix) and its slots' materials. */
  private readonly rowMatrix: Matrix[] = [];
  private readonly rowSlots: MaterialId[][] = [];
  /** Rows waiting for a material, and the frame observer that checks them. */
  private readonly pending: number[] = [];
  private pendingObserver: Observer<Scene> | null = null;
  /** The World whose render origin the matrices follow, and the listener's removal. */
  private originWorld: World | null = null;
  private space: RenderSpace | null = null;
  private unlisten: (() => void) | null = null;
  private readonly listenerName = `render interface drawables ${++listenerNames}`;
  private refused = 0;
  private made = 0;

  constructor(private readonly deps: DrawableDeps) {}

  /** Creates refused because the reserve was exhausted. */
  get createRefused(): number {
    return this.refused;
  }

  /** Writes through stale handles, refused. */
  get stale(): number {
    return this.table.stale;
  }

  create(desc: DrawableDesc): DrawableId | null {
    const asset = this.deps.mesh(desc.mesh);
    if (!asset) {
      this.deps.warnOnce("drawables.create.mesh", "[myco] drawables.create: the mesh handle is stale or null");
      return null;
    }
    const mesh = new Mesh(`myco.drawable${++this.made}`, this.deps.scene);
    const id = this.table.alloc(mesh) as DrawableId;
    if (id === 0) {
      mesh.dispose();
      this.refused++;
      this.deps.warnOnce("drawables.create.refused", `[myco] drawables.create: the drawable reserve (${CAPACITY}) is exhausted`);
      return null;
    }
    const row = id & 0x3fffff;
    this.ensure(row);
    this.handles[row] = id;
    this.owned[row] = 1;
    this.lodGroups[row] = desc.lodGroup ?? 0;
    this.lodBias[row] = desc.lodBias ?? 0;
    this.renderLayers[row] = desc.renderLayer ?? 0;
    this.owners[row] = desc.owner;
    this.params.fill(0, row * 16, row * 16 + 16);
    this.rowMatrix[row] ??= new Matrix();
    mesh.layerMask = desc.layerMask ?? 0x0fffffff;
    if (desc.sortOffset) setSortingOffset(mesh, desc.sortOffset);
    this.flags[row] = 0;
    this.setGeometry(row, mesh, desc.mesh, asset);
    this.rowSlots[row] = desc.materials.slice();
    this.applyMaterials(row, mesh);
    this.writeMatrix(row, desc.world ?? IDENTITY, 0);
    this.applyFlags(row, mesh, (desc.flags | DRAWABLE_FLAGS.LIVE) >>> 0);
    return id;
  }

  setMatrix(d: DrawableId, world: Float32Array | Float64Array, offset = 0): void {
    const row = this.table.row(d);
    if (row >= 0) this.writeMatrix(row, world, offset);
  }

  setMesh(d: DrawableId, m: MeshId): void {
    const mesh = this.table.get(d), row = d & 0x3fffff;
    if (!mesh || !this.owned[row]) return;
    const asset = this.deps.mesh(m);
    if (!asset || this.meshIds[row] === m) return;
    this.setGeometry(row, mesh as Mesh, m, asset);
    this.applyMaterials(row, mesh as Mesh);
  }

  setMaterials(d: DrawableId, slots: readonly MaterialId[]): void {
    const mesh = this.table.get(d), row = d & 0x3fffff;
    if (!mesh || !this.owned[row]) return;
    const own = this.rowSlots[row]!;
    let same = own.length === slots.length;
    for (let i = 0; same && i < slots.length; i++) same = own[i] === slots[i];
    if (same) return;
    own.length = 0;
    for (let i = 0; i < slots.length; i++) own.push(slots[i]!);
    this.applyMaterials(row, mesh as Mesh);
  }

  setFlags(d: DrawableId, set: number, clear: number): void {
    const mesh = this.table.get(d);
    if (!mesh) return;
    const row = d & 0x3fffff;
    const live = DRAWABLE_FLAGS.LIVE;
    this.applyFlags(row, mesh, (((this.flags[row]! | set) & ~clear) | live) >>> 0);
  }

  setParams(d: DrawableId, i: 0 | 1 | 2 | 3, v: readonly [number, number, number, number]): void {
    const row = this.table.row(d);
    if (row < 0) return;
    const o = row * 16 + i * 4;
    this.params[o] = v[0];
    this.params[o + 1] = v[1];
    this.params[o + 2] = v[2];
    this.params[o + 3] = v[3];
  }

  setLod(d: DrawableId, group: LodGroupId | null): void {
    const row = this.table.row(d);
    if (row >= 0) this.lodGroups[row] = group ?? 0;
  }

  free(d: DrawableId): void {
    const mesh = this.table.free(d);
    if (!mesh) return;
    const row = d & 0x3fffff;
    if (this.owned[row]) mesh.dispose(false, false);
    this.flags[row] = 0;
    this.handles[row] = 0;
    this.waiting[row] = 0;
    this.owned[row] = 0;
    this.meshIds[row] = 0;
    if (this.rowSlots[row]) this.rowSlots[row]!.length = 0;
  }

  /** A backend's own mesh named by a drawable handle (a skinned draw's); `free` forgets it, the backend disposes it. Null when the reserve is exhausted. */
  adopt(mesh: AbstractMesh, owner = -1): DrawableId | null {
    const id = this.table.alloc(mesh) as DrawableId;
    if (id === 0) {
      this.refused++;
      return null;
    }
    const row = id & 0x3fffff;
    this.ensure(row);
    this.handles[row] = id;
    this.owned[row] = 0;
    this.owners[row] = owner;
    this.flags[row] = DRAWABLE_FLAGS.LIVE | (mesh.isEnabled(false) ? DRAWABLE_FLAGS.VISIBLE : 0) | (mesh.receiveShadows ? DRAWABLE_FLAGS.RECEIVE_SHADOW : 0) | (mesh.isPickable ? DRAWABLE_FLAGS.PICKABLE : 0);
    return id;
  }

  /** The Babylon mesh `d` names (what a drawing or a caster list of handles draws on this backend), or null when stale. */
  mesh(d: DrawableId): AbstractMesh | null {
    return this.table.get(d) ?? null;
  }

  /** The `DRAWABLE_FLAGS` of `d`, or 0 when stale. */
  flagsOf(d: DrawableId): number {
    const row = this.table.row(d);
    return row < 0 ? 0 : this.flags[row]!;
  }

  /** Free every drawable (adopted meshes are left to their owners). */
  dispose(): void {
    this.table.forEach((_mesh, id) => this.free(id as DrawableId));
    this.unlisten?.();
    this.unlisten = null;
    if (this.pendingObserver) this.deps.scene.onBeforeRenderObservable.remove(this.pendingObserver);
    this.pendingObserver = null;
  }

  // ---------------------------------------------------------------------------------------------------------------------

  /** Columns long enough for `row` (doubling; at create, never on a per-frame path). */
  private ensure(row: number): void {
    if (row < this.flags.length) return;
    let n = this.flags.length;
    while (n <= row) n *= 2;
    this.flags = grow(this.flags, n);
    this.handles = grow(this.handles, n);
    this.owned = grow(this.owned, n);
    this.waiting = grow(this.waiting, n);
    this.meshIds = grow(this.meshIds, n);
    this.lodGroups = grow(this.lodGroups, n);
    this.lodBias = grow(this.lodBias, n);
    this.renderLayers = grow(this.renderLayers, n);
    this.owners = grow(this.owners, n);
    this.translations = grow(this.translations, n * 3);
    this.matrices = grow(this.matrices, n * 16);
    this.params = grow(this.params, n * 16);
  }

  /** The asset's geometry on the row's mesh, one submesh per submesh of the asset, and its bounds. */
  private setGeometry(row: number, mesh: Mesh, id: MeshId, asset: MeshAsset): void {
    this.meshIds[row] = id;
    asset.geometry.applyToMesh(mesh);
    mesh.subMeshes = [];
    for (const s of asset.submeshes) new SubMesh(s.materialSlot, 0, asset.vertexCount, s.firstIndex, s.indexCount, mesh);
    mesh.setBoundingInfo(new BoundingInfo(asset.min, asset.max, mesh.getWorldMatrix()));
  }

  /** The row's slots' materials on its mesh: one, or a multi-material; disabled while any is still loading. */
  private applyMaterials(row: number, mesh: Mesh): void {
    const slots = this.rowSlots[row]!;
    let missing = slots.length === 0;
    const materials: (BabylonMaterial | null)[] = [];
    for (let i = 0; i < slots.length; i++) {
      const m = this.deps.material(slots[i]!);
      if (!m) missing = true;
      materials.push(m);
    }
    const old = mesh.material;
    if (missing) mesh.material = null;
    else if (materials.length === 1) mesh.material = materials[0]!;
    else {
      const multi = old instanceof MultiMaterial && old.name === mesh.name ? old : new MultiMaterial(mesh.name, this.deps.scene);
      multi.subMaterials = materials;
      mesh.material = multi;
    }
    if (old instanceof MultiMaterial && old !== mesh.material && old.name === mesh.name) old.dispose();
    const was = this.waiting[row]!;
    this.waiting[row] = missing ? 1 : 0;
    if (missing && !was) this.wait(row);
    this.enable(row, mesh);
  }

  private wait(row: number): void {
    this.pending.push(row);
    this.pendingObserver ??= this.deps.scene.onBeforeRenderObservable.add(this.retry);
  }

  /** Before a frame: the rows waiting for a material try again; the observer goes when none waits. */
  private readonly retry = (): void => {
    const pending = this.pending;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const row = pending[i]!;
      if (!this.waiting[row]) continue;
      const mesh = this.meshOfRow(row);
      if (mesh) this.applyMaterials(row, mesh as Mesh);
      if (this.waiting[row]) pending[kept++] = row;
    }
    pending.length = kept;
    if (kept === 0 && this.pendingObserver) {
      this.deps.scene.onBeforeRenderObservable.remove(this.pendingObserver);
      this.pendingObserver = null;
    }
  };

  /** A live row's mesh, through its handle (an array index). */
  private meshOfRow(row: number): AbstractMesh | null {
    const handle = this.handles[row]!;
    return handle === 0 ? null : (this.table.get(handle) ?? null);
  }

  private applyFlags(row: number, mesh: AbstractMesh, flags: number): void {
    this.flags[row] = flags;
    mesh.receiveShadows = (flags & DRAWABLE_FLAGS.RECEIVE_SHADOW) !== 0;
    mesh.isPickable = (flags & DRAWABLE_FLAGS.PICKABLE) !== 0;
    this.enable(row, mesh);
  }

  private enable(row: number, mesh: AbstractMesh): void {
    const on = (this.flags[row]! & DRAWABLE_FLAGS.VISIBLE) !== 0 && !this.waiting[row];
    if (mesh.isEnabled(false) !== on) mesh.setEnabled(on);
  }

  /** The row's world matrix: the translation kept in doubles, the f32 row relative to the render origin, frozen on the mesh. */
  private writeMatrix(row: number, world: ArrayLike<number>, offset: number): void {
    const m = this.matrices, o = row * 16, t = row * 3;
    for (let k = 0; k < 12; k++) m[o + k] = world[offset + k]!;
    this.translations[t] = world[offset + 12]!;
    this.translations[t + 1] = world[offset + 13]!;
    this.translations[t + 2] = world[offset + 14]!;
    m[o + 15] = world[offset + 15]!;
    this.follow();
    this.relative(row);
  }

  /** The row's f32 translation from its doubles less the origin, and the mesh's frozen matrix from the row. */
  private relative(row: number): void {
    const m = this.matrices, o = row * 16, t = row * 3;
    const origin = this.space?.frame ?? null;
    m[o + 12] = this.translations[t]! - (origin?.x ?? 0);
    m[o + 13] = this.translations[t + 1]! - (origin?.y ?? 0);
    m[o + 14] = this.translations[t + 2]! - (origin?.z ?? 0);
    const mesh = this.meshOfRow(row);
    if (!mesh) return;
    const matrix = this.rowMatrix[row]!;
    Matrix.FromArrayToRef(m, o, matrix);
    mesh.freezeWorldMatrix(matrix);
  }

  /** Follow the World being drawn's render origin (a listener of its render space; made again for another World). */
  private follow(): void {
    const world = this.deps.world();
    if (world === this.originWorld) return;
    this.unlisten?.();
    this.unlisten = null;
    this.originWorld = world;
    this.space = world ? renderSpace(world) : null;
    if (this.space) this.unlisten = this.space.listeners.add({ name: this.listenerName, rebase: () => this.rebase() });
    this.table.forEach((_mesh, id) => {
      const row = id & 0x3fffff;
      if (this.owned[row]) this.relative(row);
    });
  }

  /** The origin moved: every made row's matrix again from its doubles. */
  private rebase(): void {
    this.table.forEach((_mesh, id) => {
      const row = id & 0x3fffff;
      if (this.owned[row]) this.relative(row);
    });
  }
}

function grow<A extends Uint32Array | Uint8Array | Int32Array | Float32Array | Float64Array>(a: A, n: number): A {
  const b = new (a.constructor as new (n: number) => A)(n);
  b.set(a);
  return b;
}
