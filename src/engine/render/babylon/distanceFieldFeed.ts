/**
 * The global distance field's feed (ADR 0784 §2, T18): the world's mesh renderers as rows of the field's instance
 * table, each frame. Built-in meshes are analytic shapes; model meshes with a mesh field (an `.sdf` companion, a baked
 * v8 model, or the editor's build at import, on since M6 wave 3: `BUILD_MESH_FIELDS`) read it from the atlas; meshes
 * without one are rows that merge nothing (`INSTANCE_SOURCE.INDEX_MASK` as their mesh), counted, and shown red by the
 * `fieldMeshes` view.
 * Terrain comes in through `setTerrain`, which `distanceFieldTask.ts` calls with the terrains the scene's terrain drawings
 * hand it (`setSceneFieldTerrain`, from `terrain/terrainDrawing.ts`). No Babylon: it reads
 * the scene through the same module interfaces the mesh sync does (`meshesIfLoaded`, the world's matrices and
 * transform versions), never `meshes.ts`. Internal: not public API.
 *
 * - A renderer is in the field while it is active and enabled with `distanceField` on, and its model has loaded.
 * - Its rows follow its node's world matrix: a matrix that changes makes the instance a mover (`instances.ts`' rule),
 *   so a teleport is merged as motion for `STILL_FRAMES` frames, then settles.
 * - A mesh drawn in its node's space (a model with node pivots, ADR 0118) carries a field built in model space: its
 *   instance matrix is the node's world matrix times the inverse of the mesh's pose.
 * - Mesh fields get the field's mesh numbers by identity, given back when the last instance of one goes.
 * - HLOD proxies (ADR 0786 §2.4 "GI", T22) are still instances while drawn (their selection opacity over 0): each mesh
 *   at the proxy's `origin − O` with the field its entry carries (a mesh without one merges nothing). They go in and out
 *   as the selection shows and hides them; a rebase moves them with the table.
 *
 * Steady frames allocate nothing: renderers are kept in arrays and compared by transform version. ADR 0793: a frame with
 * no structure change and no model load started or settled reads only the nodes that moved (`World._moved`) and the
 * renderers that reported a change (`MeshRenderer._changes`); any other frame reads every renderer.
 */
import type { World } from "../../core/World";
import { Mat4 } from "../../core/mat4";
import type { MeshField, StoredMeshField } from "../../models/distanceField/format";
import type { DistanceField, FieldHeightmap } from "../distanceField";
import { FieldInstanceTable } from "../distanceField/instances";
import { INSTANCE_FLAGS, INSTANCE_SOURCE, NONE } from "../distanceField/layout";
import { MeshRenderer } from "../meshRenderer";
import { beginMeshLookups, BUILTIN_PREFIX, endMeshLookups, meshesIfLoaded, modelLoadVersion, MODEL_SPACE_SUFFIX, type ModelMesh } from "../../scene/models";
import { OriginFollower, renderSpace, type RenderOriginFrame } from "../renderOrigin";
import { staticContent, staticRowMatrix64 } from "../staticContent";
import { hlodProxiesOf, type HlodProxies, type HlodProxyDecoded } from "../hlod/proxies";

const WORLD_ORIGIN: RenderOriginFrame = { x: 0, y: 0, z: 0, rebased: false, dx: 0, dy: 0, dz: 0, epoch: 0 };

/** Each built-in mesh's shape and local box (Unity's sizes, `scene/builtinMeshes.ts`; `shapes.ts` the distances). */
const BUILTIN_SHAPES: Readonly<Record<string, { kind: number; box: readonly number[] }>> = {
  cube: { kind: INSTANCE_SOURCE.BOX, box: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5] },
  sphere: { kind: INSTANCE_SOURCE.SPHERE, box: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5] },
  capsule: { kind: INSTANCE_SOURCE.CAPSULE, box: [-0.5, -1, -0.5, 0.5, 1, 0.5] },
  cylinder: { kind: INSTANCE_SOURCE.CYLINDER, box: [-0.5, -1, -0.5, 0.5, 1, 0.5] },
  plane: { kind: INSTANCE_SOURCE.PLANE, box: [-5, 0, -5, 5, 0, 5] },
  quad: { kind: INSTANCE_SOURCE.QUAD, box: [-0.5, -0.5, 0, 0.5, 0.5, 0] },
};

/** A part of a renderer in the field: one instance row. */
interface Part {
  row: number;
  /** Mesh number (MESH sources), or -1. */
  mesh: number;
  /** The inverse of the mesh's pose (node-space meshes), or null. */
  unpose: Float64Array | null;
}

/** A renderer the feed has seen. */
interface Entry {
  renderer: MeshRenderer;
  entity: number;
  ref: string;
  version: number;
  stamp: number;
  parts: Part[];
  /** Model meshes without a field (counted). */
  withoutField: number;
}

/** A terrain's heightmap and where it is. */
interface Terrain {
  row: number;
  heightmap: number;
  /** The heights it was put in with: the same object again is a move. */
  map: FieldHeightmap;
  /** The matrix it was last placed with, moved with the render origin (a rebase isn't a move of the terrain). */
  readonly matrix: Float64Array;
}

const sameColor = (a: readonly number[] | null, b: readonly number[] | null): boolean => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

/** A render-space matrix the same placement as `kept` (one moved by a rebase): equal but for f32 rounding of the move. */
const samePlace = (kept: Float64Array, m: ArrayLike<number>): boolean => {
  for (let i = 0; i < 16; i++) if (Math.abs(kept[i]! - m[i]!) > (i >= 12 && i < 15 ? 1e-3 : 0)) return false;
  return true;
};

export interface FeedCounts {
  /** Renderers in the field, and model meshes of them left out for want of a mesh field. */
  renderers: number;
  meshesWithoutField: number;
}

/** The feed of one world into one field. */
export class DistanceFieldFeed {
  /** The instance table the field reads (`DistanceField.setInstances`). */
  readonly table = new FieldInstanceTable(256);
  readonly counts: FeedCounts = { renderers: 0, meshesWithoutField: 0 };
  /**
   * ADR 0784 §4 (T24): per instance row, the renderer it draws for and which of the renderer's meshes it is (its index in
   * the model's meshes), so GI's material rows follow; null (and -1) for terrain rows and free rows.
   */
  readonly rowRenderer: (MeshRenderer | null)[] = [];
  readonly rowMesh: number[] = [];
  /** Per row: a terrain's colour (linear RGB, its layers' mean, `gi/terrainAlbedo.ts`); null for other rows and a terrain without one. */
  readonly rowAlbedo: (readonly number[] | null)[] = [];
  /** Bumped whenever a row is added or removed, or a terrain's colour changes. */
  rowsVersion = 0;

  private readonly entries: Entry[] = [];
  private readonly entryOf = new Map<MeshRenderer, number>();
  /** ADR 0793: entries by node, what a steady frame was read up to, and the model loads and structure it saw. */
  private readonly byEntity = new Map<number, Entry[]>();
  private movedRead = -1;
  private changesRead = -1;
  private loadsSeen = -1;
  private structureSeen = -1;
  private withoutField = 0;
  private stamp = 0;
  private readonly meshNumber = new Map<MeshField, number>();
  private readonly meshUsers: number[] = [];
  private readonly freeMeshes: number[] = [];
  private readonly terrains = new Map<string, Terrain>();
  private readonly freeHeightmaps: number[] = [];
  private nextHeightmap = 0;
  private readonly matrix = new Float64Array(16);
  /** Static blocks' rows (T14), the content version they were made from, and scratch for placing them. */
  private readonly staticParts: Part[] = [];
  private staticVersion = -1;
  private readonly rowMatrix = new Float64Array(16);
  private readonly renderAt = new Float64Array(3);
  private readonly desc = { source: 0, localBox: [0, 0, 0, 0, 0, 0] as number[], coverage: 1, flags: 0, material: NONE };
  /** Each drawn HLOD proxy's rows by its index (null: not in the field), and the proxies they were read from. */
  private readonly proxyParts: (Part[] | null)[] = [];
  private proxySource: HlodProxies | null = null;
  private proxyVersion = -1;

  /** The render origin the rows are in (ADR 0786 §3.2), and the move not yet handed to the field (`takeOriginShift`). */
  private readonly origin = new OriginFollower();
  private readonly shift = new Float64Array(3);
  private readonly shiftOut = new Float64Array(3);
  private shifted = false;

  constructor(
    private readonly field: DistanceField,
    private readonly meshFields: number,
    /** The render origin the scene draws at this frame (the world origin by default). */
    private readonly renderOrigin: () => RenderOriginFrame = () => WORLD_ORIGIN,
  ) {
    field.setInstances(this.table);
    this.origin.follow(renderOrigin());
  }

  /**
   * The render origin's move since the field last took it (`DistanceFieldFrame.originShift`), or null without one. The
   * rows already moved: a rebase moves the table (`FieldInstanceTable.rebase`), not a node, so nothing re-merges.
   */
  takeOriginShift(): Float64Array | null {
    this.follow();
    if (!this.shifted) return null;
    this.shiftOut.set(this.shift);
    this.shift.fill(0);
    this.shifted = false;
    return this.shiftOut;
  }

  /** The rows caught up with the render origin. */
  private follow(): void {
    const o = this.origin;
    if (!o.follow(this.renderOrigin())) return;
    this.table.rebase(o.dx, o.dy, o.dz);
    this.terrains.forEach((t) => {
      t.matrix[12] -= o.dx;
      t.matrix[13] -= o.dy;
      t.matrix[14] -= o.dz;
    });
    this.shift[0] += o.dx;
    this.shift[1] += o.dy;
    this.shift[2] += o.dz;
    this.shifted = true;
  }

  /**
   * The frame's renderers: rows added for renderers that came into the field, moved for those whose node moved,
   * removed for those that left. Call once a frame before the field's `encodeFrame`.
   */
  update(world: World): void {
    this.table.endFrame();
    this.follow();
    const moved = world._moved, changes = MeshRenderer._changes, loads = modelLoadVersion();
    const steady = world.structureVersion === this.structureSeen && loads === this.loadsSeen && moved.readable(this.movedRead) && changes.readable(this.changesRead);
    this.structureSeen = world.structureVersion;
    this.loadsSeen = loads;
    if (steady) this.updateChanged(world);
    else this.updateAll(world);
    this.movedRead = moved.end;
    this.changesRead = changes.end;
    this.syncStatic(world);
    this.syncProxies(world);
    this.counts.renderers = this.entries.length;
    this.counts.meshesWithoutField = this.withoutField;
  }

  /** A steady frame: the entries whose nodes moved, and the renderers that reported a change. */
  private updateChanged(world: World): void {
    const space = renderSpace(world);
    const moved = world._moved;
    for (let p = this.movedRead; p < moved.end; p++) {
      const e = moved.at(p);
      const list = this.byEntity.get(e);
      if (list) for (let k = 0; k < list.length; k++) this.place(world, space, list[k]!);
    }
    const changes = MeshRenderer._changes;
    if (this.changesRead === changes.end) return;
    beginMeshLookups();
    try {
      for (let p = this.changesRead; p < changes.end; p++) {
        const r = changes.at(p);
        const index = this.entryOf.get(r);
        if (r._world !== world && index === undefined) continue; // another World's
        const wanted = !r._destroyed && r.isActiveAndEnabled && r.distanceField;
        let entry = index === undefined ? undefined : this.entries[index];
        if (entry && (!wanted || entry.ref !== r.mesh)) {
          this.drop(index!);
          entry = undefined;
        }
        if (!entry && wanted) this.add(world, r, r.node.entity, this.stamp);
      }
    } finally {
      endMeshLookups();
    }
  }

  /** An entry's rows to its node's world matrix, when its node moved. */
  private place(world: World, space: ReturnType<typeof renderSpace>, entry: Entry): void {
    const e = entry.entity;
    if (world.tVersion[e] === entry.version) return;
    entry.version = world.tVersion[e]!;
    const m = space.matrix(world, e);
    for (let p = 0; p < entry.parts.length; p++) this.table.setMatrix(entry.parts[p]!.row, this.instanceMatrix(m, e * 16, entry.parts[p]!.unpose));
  }

  /** Every renderer: rows added, moved or removed. */
  private updateAll(world: World): void {
    const stamp = ++this.stamp;
    const space = renderSpace(world);
    const renderers = world._componentsOfType(MeshRenderer);
    beginMeshLookups();
    try {
      for (let i = 0; i < renderers.length; i++) {
        const r = renderers[i]!;
        if (!r.isActiveAndEnabled || !r.distanceField) continue;
        const e = r.node.entity;
        let index = this.entryOf.get(r);
        let entry = index === undefined ? undefined : this.entries[index];
        if (entry && entry.ref !== r.mesh) {
          this.drop(index!);
          entry = undefined;
        }
        if (!entry) {
          entry = this.add(world, r, e, stamp);
          if (!entry) continue;
        } else if (world.tVersion[e] !== entry.version) {
          entry.version = world.tVersion[e]!;
          const m = space.matrix(world, e);
          for (let p = 0; p < entry.parts.length; p++) this.table.setMatrix(entry.parts[p]!.row, this.instanceMatrix(m, e * 16, entry.parts[p]!.unpose));
        }
        entry.stamp = stamp;
      }
    } finally {
      endMeshLookups();
    }
    // Renderers that left: swap-removed from the back.
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i]!.stamp !== stamp) this.drop(i);
  }

  /**
   * A terrain's heightmap in the field under `id` (the terrain plugin's hook): its world matrix (column-major; its local
   * space has the first sample at the origin, x along columns, z along rows) and heights. Null takes it out. `albedo`:
   * its colour for GI's material rows (`rowAlbedo`), null for the stand-in.
   */
  setTerrain(id: string, matrix: ArrayLike<number> | null, map: FieldHeightmap | null, albedo: readonly number[] | null = null): void {
    this.follow();
    const old = this.terrains.get(id);
    if (old && matrix && map && !sameColor(this.rowAlbedo[old.row] ?? null, albedo)) {
      this.rowAlbedo[old.row] = albedo ? [albedo[0]!, albedo[1]!, albedo[2]!] : null;
      this.rowsVersion++;
    }
    // The same heights moved: only the row's matrix changes (the field merges it as a mover); nothing is uploaded again.
    // Its drawing's matrix after a rebase is the same place, already moved with the table: not a move.
    if (old && matrix && map && old.map === map) {
      if (samePlace(old.matrix, matrix)) return;
      this.table.setMatrix(old.row, matrix);
      for (let i = 0; i < 16; i++) old.matrix[i] = matrix[i]!;
      return;
    }
    if (old) {
      this.table.remove(old.row);
      this.ownRow(old.row, null, -1);
      this.field.setHeightmap(old.heightmap, null);
      this.freeHeightmaps.push(old.heightmap);
      this.terrains.delete(id);
    }
    if (!matrix || !map || map.columns < 2 || map.rows < 2) return;
    const heightmap = this.freeHeightmaps.pop() ?? this.nextHeightmap++;
    this.field.setHeightmap(heightmap, map);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < map.heights.length; i++) {
      lo = Math.min(lo, map.heights[i]!);
      hi = Math.max(hi, map.heights[i]!);
    }
    // Ground is solid below: the box reaches a band below the lowest sample.
    const box = [0, lo - 4 * map.cell, 0, (map.columns - 1) * map.cell, hi, (map.rows - 1) * map.cell];
    const row = this.table.add(matrix, { source: (INSTANCE_SOURCE.HEIGHTMAP << INSTANCE_SOURCE.KIND_SHIFT) | heightmap, localBox: box, coverage: 1, flags: 0, material: NONE });
    this.ownRow(row, null, -1);
    this.rowAlbedo[row] = albedo ? [albedo[0]!, albedo[1]!, albedo[2]!] : null;
    this.terrains.set(id, { row, heightmap, map, matrix: Float64Array.from({ length: 16 }, (_, i) => matrix[i]!) });
  }

  /**
   * ADR 0786 §2.4 (T14): the shown static blocks' rows (`render/staticContent.ts`), still instances like a renderer's.
   * Read again whenever the shown set changes (a cell shown or hidden: rows removed and added, never per frame); a rebase
   * moves them with the table. A row whose model hasn't loaded is tried again next frame.
   */
  private syncStatic(world: World): void {
    const content = staticContent(world);
    if (content.version === this.staticVersion) return;
    this.dropStatic();
    this.staticVersion = content.version;
    const f = renderSpace(world).frame;
    const at = this.renderAt;
    at[0] = f.x;
    at[1] = f.y;
    at[2] = f.z;
    beginMeshLookups();
    try {
      for (let b = 0; b < content.blocks.length; b++) {
        const block = content.blocks[b]!;
        for (let j = 0; j < block.fieldRows.length; j++) {
          const ref = block.fieldMeshes[j]!;
          const meshes = meshesIfLoaded(ref);
          if (!meshes) {
            this.staticVersion = -1; // its model still loads: read the blocks again next frame
            continue;
          }
          staticRowMatrix64(block.floats, block.fieldRows[j]!, block.origin, at, this.rowMatrix);
          this.addStaticRow(ref, meshes, this.rowMatrix);
        }
      }
    } finally {
      endMeshLookups();
    }
  }

  /** The HLOD proxies drawn this frame in the field, the others out (module comment). Allocates nothing on a steady frame. */
  private syncProxies(world: World): void {
    const proxies = hlodProxiesOf(world);
    if (proxies !== this.proxySource || proxies.version !== this.proxyVersion) {
      // Proxies decoded or unloaded: their rows read again (a proxy's meshes are new objects each decode).
      this.dropProxies();
      this.proxySource = proxies;
      this.proxyVersion = proxies.version;
    }
    const decoded = proxies.decoded, opacity = proxies.opacity, parts = this.proxyParts;
    for (let i = 0; i < decoded.length; i++) {
      const shown = decoded[i] != null && i < opacity.length && opacity[i]! > 0;
      const held = i < parts.length && parts[i] != null;
      if (shown && !held) this.addProxy(world, i, decoded[i]!);
      else if (!shown && held) this.dropProxy(i);
    }
    for (let i = decoded.length; i < parts.length; i++) if (parts[i]) this.dropProxy(i);
  }

  /** Proxy `p` (index `i`) in: one still row a mesh at its origin in render space. */
  private addProxy(world: World, i: number, p: HlodProxyDecoded): void {
    const f = renderSpace(world).frame, o = p.header.origin, m = this.rowMatrix;
    m.fill(0);
    m[0] = m[5] = m[10] = m[15] = 1;
    m[12] = o[0] - f.x;
    m[13] = o[1] - f.y;
    m[14] = o[2] - f.z;
    const list: Part[] = [];
    while (this.proxyParts.length <= i) this.proxyParts.push(null);
    this.proxyParts[i] = list;
    for (let k = 0; k < p.meshes.length; k++) {
      const mesh = p.meshes[k]!;
      const stored = (mesh as FieldedMesh).distanceField?.field ?? null;
      const number = stored ? this.meshFor(stored) : -1;
      if (!stored || number < 0) this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | INSTANCE_SOURCE.INDEX_MASK, positionBox(mesh), 0);
      else this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | number, [stored.min[0], stored.min[1], stored.min[2], stored.min[0] + stored.dims[0] * stored.voxel, stored.min[1] + stored.dims[1] * stored.voxel, stored.min[2] + stored.dims[2] * stored.voxel], 0);
      this.staticPart(m, number, null, list);
    }
  }

  private dropProxy(i: number): void {
    const list = this.proxyParts[i]!;
    this.dropParts(list);
    this.proxyParts[i] = null;
  }

  private dropProxies(): void {
    for (let i = 0; i < this.proxyParts.length; i++) if (this.proxyParts[i]) this.dropProxy(i);
    this.proxyParts.length = 0;
  }

  /** One static row's parts: a built-in shape, or each model mesh with a field (or without one, counted as merging nothing). */
  private addStaticRow(ref: string, meshes: readonly ModelMesh[], m: Float64Array): void {
    if (ref.startsWith(BUILTIN_PREFIX)) {
      const shape = BUILTIN_SHAPES[ref.slice(BUILTIN_PREFIX.length)];
      if (!shape) return;
      this.describe(shape.kind << INSTANCE_SOURCE.KIND_SHIFT, shape.box, shape.kind === INSTANCE_SOURCE.PLANE || shape.kind === INSTANCE_SOURCE.QUAD ? INSTANCE_FLAGS.TWO_SIDED : 0);
      this.staticPart(m, -1, null);
      return;
    }
    const single = meshes.length === 1 && ref.includes("#") && !ref.endsWith(MODEL_SPACE_SUFFIX);
    const twin = single ? (meshesIfLoaded(ref + MODEL_SPACE_SUFFIX)?.[0] ?? null) : null;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i]!;
      const stored = ((twin ?? mesh) as FieldedMesh).distanceField?.field ?? null;
      const number = stored ? this.meshFor(stored) : -1;
      const unpose = twin && twin.data !== mesh.data ? inversePose(twin) : null;
      if (!stored || number < 0) {
        this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | INSTANCE_SOURCE.INDEX_MASK, positionBox(twin ?? mesh), 0);
        this.staticPart(m, -1, unpose);
        continue;
      }
      const fd = stored;
      this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | number, [fd.min[0], fd.min[1], fd.min[2], fd.min[0] + fd.dims[0] * fd.voxel, fd.min[1] + fd.dims[1] * fd.voxel, fd.min[2] + fd.dims[2] * fd.voxel], 0);
      this.staticPart(m, number, unpose);
    }
  }

  /** A still instance at `m` (times `unpose`), with the description `describe` set, kept in `into`. */
  private staticPart(m: Float64Array, mesh: number, unpose: Float64Array | null, into: Part[] = this.staticParts): void {
    if (unpose) Mat4.multiply(this.matrix, 0, m, 0, unpose, 0);
    else this.matrix.set(m);
    const row = this.table.add(this.matrix, this.desc);
    this.ownRow(row, null, -1);
    into.push({ row, mesh, unpose });
  }

  private dropStatic(): void {
    this.dropParts(this.staticParts);
  }

  /** Still rows out: removed, their mesh numbers given back. */
  private dropParts(parts: Part[]): void {
    for (let i = 0; i < parts.length; i++) {
      this.table.remove(parts[i]!.row);
      this.ownRow(parts[i]!.row, null, -1);
      if (parts[i]!.mesh >= 0) this.releaseMesh(parts[i]!.mesh);
    }
    parts.length = 0;
  }

  /** Static rows in the field now. */
  get staticRows(): number {
    return this.staticParts.length;
  }

  /** Every row out (the world is gone or the field is replaced). */
  clear(): void {
    this.dropStatic();
    this.staticVersion = -1;
    this.dropProxies();
    this.proxyVersion = -1;
    for (let i = this.entries.length - 1; i >= 0; i--) this.drop(i);
    for (const id of [...this.terrains.keys()]) this.setTerrain(id, null, null);
  }

  /** A renderer into the field: one row a mesh that is a shape or has a field. Undefined while its model loads. */
  private add(world: World, r: MeshRenderer, e: number, stamp: number): Entry | undefined {
    const ref = r.mesh;
    const meshes = meshesIfLoaded(ref);
    if (!meshes) return undefined;
    const entry: Entry = { renderer: r, entity: e, ref, version: world.tVersion[e]!, stamp, parts: [], withoutField: 0 };
    const m = renderSpace(world).matrix(world, e);
    if (ref.startsWith(BUILTIN_PREFIX)) {
      const shape = BUILTIN_SHAPES[ref.slice(BUILTIN_PREFIX.length)];
      if (shape) {
        this.describe(shape.kind << INSTANCE_SOURCE.KIND_SHIFT, shape.box, shape.kind === INSTANCE_SOURCE.PLANE || shape.kind === INSTANCE_SOURCE.QUAD ? INSTANCE_FLAGS.TWO_SIDED : 0);
        entry.parts.push({ row: this.table.add(this.instanceMatrix(m, e * 16, null), this.desc), mesh: -1, unpose: null });
        this.ownRow(entry.parts[0]!.row, r, 0);
      }
    } else {
      // One mesh named on its own (`#Part`) may be drawn in its node's space: its model-space twin says the pose.
      const single = meshes.length === 1 && ref.includes("#") && !ref.endsWith(MODEL_SPACE_SUFFIX);
      const twin = single ? (meshesIfLoaded(ref + MODEL_SPACE_SUFFIX)?.[0] ?? null) : null;
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i]!;
        const stored = ((twin ?? mesh) as FieldedMesh).distanceField?.field ?? null;
        const number = stored ? this.meshFor(stored) : -1;
        const unpose = twin && twin.data !== mesh.data ? inversePose(twin) : null;
        if (!stored || number < 0) {
          // In the table with no field (it merges nothing), so the views can show it in red and the counters count it.
          entry.withoutField++;
          this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | INSTANCE_SOURCE.INDEX_MASK, positionBox(twin ?? mesh), 0);
          entry.parts.push({ row: this.table.add(this.instanceMatrix(m, e * 16, unpose), this.desc), mesh: -1, unpose });
          this.ownRow(entry.parts[entry.parts.length - 1]!.row, r, i);
          continue;
        }
        const f = stored;
        this.describe((INSTANCE_SOURCE.MESH << INSTANCE_SOURCE.KIND_SHIFT) | number, [f.min[0], f.min[1], f.min[2], f.min[0] + f.dims[0] * f.voxel, f.min[1] + f.dims[1] * f.voxel, f.min[2] + f.dims[2] * f.voxel], 0);
        entry.parts.push({ row: this.table.add(this.instanceMatrix(m, e * 16, unpose), this.desc), mesh: number, unpose });
        this.ownRow(entry.parts[entry.parts.length - 1]!.row, r, i);
      }
    }
    this.entryOf.set(r, this.entries.length);
    this.entries.push(entry);
    this.withoutField += entry.withoutField;
    const list = this.byEntity.get(e);
    if (list) list.push(entry);
    else this.byEntity.set(e, [entry]);
    return entry;
  }

  /** Row `row` draws mesh `mesh` of `r` (null: a terrain's or a free row). */
  private ownRow(row: number, r: MeshRenderer | null, mesh: number): void {
    while (this.rowRenderer.length <= row) {
      this.rowRenderer.push(null);
      this.rowMesh.push(-1);
      this.rowAlbedo.push(null);
    }
    this.rowRenderer[row] = r;
    this.rowMesh[row] = r ? mesh : -1;
    this.rowAlbedo[row] = null;
    this.rowsVersion++;
  }

  private describe(source: number, box: readonly number[], flags: number): void {
    this.desc.source = source;
    for (let i = 0; i < 6; i++) this.desc.localBox[i] = box[i]!;
    this.desc.flags = flags;
  }

  /** Entry `i` out of the field: its rows removed, its mesh numbers released, swap-removed. */
  private drop(i: number): void {
    const entry = this.entries[i]!;
    for (const part of entry.parts) {
      this.table.remove(part.row);
      this.ownRow(part.row, null, -1);
      if (part.mesh >= 0) this.releaseMesh(part.mesh);
    }
    this.entryOf.delete(entry.renderer);
    this.withoutField -= entry.withoutField;
    const list = this.byEntity.get(entry.entity);
    if (list) {
      const k = list.indexOf(entry);
      if (k >= 0) list.splice(k, 1);
      if (list.length === 0) this.byEntity.delete(entry.entity);
    }
    const last = this.entries.pop()!;
    if (last !== entry) {
      this.entries[i] = last;
      this.entryOf.set(last.renderer, i);
    }
  }

  /** The field's number for a mesh field (registered on first use); -1 when the field's table is full. */
  private meshFor(field: MeshField): number {
    let n = this.meshNumber.get(field);
    if (n === undefined) {
      n = this.freeMeshes.pop() ?? this.meshUsers.length;
      if (n >= this.meshFields) return -1;
      this.meshNumber.set(field, n);
      this.meshUsers[n] = 0;
      this.field.setMeshField(n, field);
    }
    this.meshUsers[n]!++;
    return n;
  }

  private releaseMesh(n: number): void {
    if (--this.meshUsers[n]! > 0) return;
    for (const [field, number] of this.meshNumber)
      if (number === n) {
        this.meshNumber.delete(field);
        break;
      }
    this.field.setMeshField(n, null);
    this.freeMeshes.push(n);
  }

  /** World matrix `m` (at `o`), times `unpose` when given, into the scratch matrix. */
  private instanceMatrix(m: Float32Array, o: number, unpose: Float64Array | null): Float64Array {
    if (unpose) Mat4.multiply(this.matrix, 0, m, o, unpose, 0);
    else for (let i = 0; i < 16; i++) this.matrix[i] = m[o + i]!;
    return this.matrix;
  }
}

/** A mesh's model-space box from its positions. */
/**
 * A mesh with the field it may carry (`ModelMesh.distanceField`, which `models/distanceField/meshFields.ts` declares
 * by augmentation; named here so this file doesn't pull that module into every program that imports it).
 */
type FieldedMesh = ModelMesh & { readonly distanceField?: StoredMeshField };

function positionBox(mesh: ModelMesh): number[] {
  const p = mesh.data.positions;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3)
    for (let a = 0; a < 3; a++) {
      box[a] = Math.min(box[a]!, p[i + a]!);
      box[a + 3] = Math.max(box[a + 3]!, p[i + a]!);
    }
  return p.length ? box : [0, 0, 0, 0, 0, 0];
}

/** The inverse of a mesh's node pose (model space to node space). */
function inversePose(mesh: ModelMesh): Float64Array | null {
  const pose = mesh.pose;
  if (!pose) return null;
  const m = new Float64Array(16);
  Mat4.compose(m, 0, [...pose.position], 0, [...pose.rotation], 0, [...pose.scale], 0);
  const inv = new Float64Array(16);
  return Mat4.invert(inv, 0, m, 0) ? inv : null;
}
