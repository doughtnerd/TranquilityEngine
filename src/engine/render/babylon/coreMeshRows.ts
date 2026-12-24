/**
 * The render core's rows of the mesh batches (ADR 0827, ADR 0829; the proof's task P3): while a core host runs for
 * the scene, every thin drawable of `MeshBatches` has a row in the core's drawable table, and every batch, model mesh
 * and material they draw with has one in tables 2 to 5 (`proof-layouts.md` section 2). Nothing reads the rows for
 * drawing yet.
 *
 * **Loaded with the core.** The batches offer a feed (`render/core/feeds.ts`) for their scene, which loads nothing;
 * this module, and the core's layouts with it, is imported when a host is first made for the scene (`CoreFeed.load`).
 * With every switch of `Graphics.renderCore` off it is never loaded, and the batches' only cost is a null check where
 * a drawable changes. While no host runs, a change does nothing here either.
 *
 * **Why a queue.** The core takes a frame's rows between `frame_begin` and `plan`, which the renderer calls once its
 * views are planned; the batches' drawables are moved earlier, while the World is synced. So a change marks the
 * drawable with the dirty groups it touched and puts it in a list once, and `write` writes those rows in the frame.
 * That is the core's own protocol (a mask and a log) one step earlier; a drawable that did not change costs nothing.
 *
 * **What a row is.** One drawable row for each thin drawable: a renderer's mesh at one LOD level (or its fade or tint
 * copy). Its `level_batch` names its batch at that level and no other, so the core draws it only where a view chose
 * that level. A drawable that is not enabled keeps its row without `VISIBLE`. Rows are made when a drawable is first
 * written while enabled, and freed when it is released. A new host starts from nothing: every enabled drawable is
 * queued again.
 *
 * Drawables of the `auto` and `off` instancing modes (Babylon instances and whole meshes) have no row: the proof's
 * feeds draw thin batches only.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import type { ModelMesh } from "../../scene/models";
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
  SUBMESH,
} from "../core/abi";
import type { CoreHost, FrameCapacities } from "../core/CoreHost";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../core/MeshWriter";
import { meshBounds } from "../visibility/bounds";
import { shadowMoves } from "./movingShadows";
import { surfaceOfMaterial } from "./queues";

/** The drawable's dirty groups (`DRAWABLE.groups`). */
const ROW_TRANSFORM = DRAWABLE.groups.TRANSFORM;
const ROW_MESH = DRAWABLE.groups.MESH;
const ROW_FLAGS = DRAWABLE.groups.FLAGS;
const ROW_PARAMS = DRAWABLE.groups.PARAMS;
const ROW_IDENTITY = DRAWABLE.groups.IDENTITY;
const ROW_ALL = ROW_TRANSFORM | ROW_MESH | ROW_FLAGS | ROW_PARAMS | ROW_IDENTITY | DRAWABLE.groups.MATERIAL;
/** `RowDrawable.pending` of a drawable that was given back: it is never queued again. */
const RELEASED = 0x80;

/** What the rows read of a thin drawable, and what they keep on it. */
export interface RowDrawable {
  /** Its drawable row's handle in the core, or 0: for the host of `coreEpoch` only. */
  row: number;
  /** The rows' attach count when `row` and `pending` were last set (`CoreMeshRows`). */
  coreEpoch: number;
  /** The dirty groups to be written in the next frame; 0: not queued. */
  pending: number;
  /** Its matrix mirrors (a negative determinant), when last written. */
  mirrored: boolean;
  /** The LOD level of its model mesh it draws, its renderer's slot in the visibility service (-1: none) and its entity. */
  readonly level: number;
  readonly visSlot: number;
  readonly entity: number;
  readonly id: number;
  readonly matrix: Float32Array;
  readonly st: Float32Array;
  readonly fade: number;
  readonly occludable: boolean;
  readonly enabled: boolean;
  readonly batch: RowBatch;
}

/** What the rows read of a thin batch, and what they keep on it. */
export interface RowBatch {
  /** Its batch row's handle in the core, or 0: for the host of `coreEpoch` only. */
  row: number;
  /** The rows' attach count when the batch was last counted; another value: the rows do not know it. */
  coreEpoch: number;
  /** What the batch draws (the batches' `DrawKey`, of which this is what the rows read). */
  readonly draw: {
    readonly src: ModelMesh;
    readonly material: BabylonMaterial;
    readonly receiveShadows: boolean;
    readonly fade?: boolean;
    readonly lightmap?: object | null;
    readonly layer?: number;
    readonly sortingOffset?: number;
  };
  readonly castShadows: boolean;
}

interface MeshEntry {
  handle: number;
  /** Its submeshes' handles, in row order. */
  submeshes: number[];
  users: number;
}

interface MaterialEntry {
  handle: number;
  users: number;
}

const NO_OFFSET = [1, 1, 0, 0];
const NO_RUN: readonly number[] = [];

/** The material whose surface a batch's row names: a multi-material's first (the proof's batch row has one material). */
function rowMaterial(material: BabylonMaterial): BabylonMaterial {
  return material instanceof MultiMaterial ? (material.subMaterials[0] ?? material) : material;
}

/** The rows a model mesh has in the submesh table: one a group, or one for the whole mesh. */
function submeshesOf(src: ModelMesh): number {
  return Math.max(1, src.data.groups.length);
}

/** The sign of the determinant of a matrix's upper 3×3. */
function mirrors(m: Float32Array): boolean {
  return m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) + m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!) < 0;
}

/** See the file's header. */
export class CoreMeshRows {
  private host: CoreHost | null = null;
  private epoch = 0;
  private readonly queue: RowDrawable[] = [];
  private readonly meshes = new Map<ModelMesh, MeshEntry>();
  private readonly materials = new Map<BabylonMaterial, MaterialEntry>();
  /** Batches, meshes and materials counted this epoch whose rows are still to be made. */
  private readonly newBatches: RowBatch[] = [];
  private readonly newMeshes: ModelMesh[] = [];
  private readonly newMaterials: BabylonMaterial[] = [];
  /** What this host has been told of, with a row or still to get one: drawables, batches, and their meshes' submeshes. */
  private drawables = 0;
  private batches = 0;
  private submeshes = 0;

  /** @param each Calls its argument with every enabled thin drawable: what a new host starts from. */
  constructor(private readonly each: (visit: (d: RowDrawable) => void) => void) {}

  /** Whether a core host runs for the scene: only then does a change cost anything here. */
  get live(): boolean {
    return this.host !== null;
  }

  /** A drawable's matrix changed. */
  moved(d: RowDrawable): void {
    this.touch(d, ROW_TRANSFORM);
  }
  /** A drawable's lightmap placement or fade changed. */
  restyled(d: RowDrawable): void {
    this.touch(d, ROW_PARAMS);
  }
  /** What a drawable's flags say changed: enabled, occludable, its visibility slot. */
  flagged(d: RowDrawable): void {
    this.touch(d, ROW_FLAGS);
  }
  /** A drawable's level, visibility slot and entity were given. */
  identified(d: RowDrawable): void {
    this.touch(d, ROW_MESH | ROW_FLAGS | ROW_IDENTITY);
  }

  /** A drawable changed in the groups `bits`: it is written in the next frame. */
  private touch(d: RowDrawable, bits: number): void {
    if (!this.host) return;
    if (d.coreEpoch !== this.epoch) {
      if (d.pending & RELEASED) return;
      this.know(d);
    }
    if (d.pending === 0) this.queue.push(d);
    d.pending |= bits;
  }

  /** A drawable was given back: its row is freed. */
  released(d: RowDrawable): void {
    if (this.host && d.coreEpoch === this.epoch && !(d.pending & RELEASED)) {
      this.drawables--;
      if (d.row !== 0) this.host.free(DRAWABLE.id, d.row);
    }
    d.row = 0;
    d.pending = RELEASED;
  }

  /** A batch was disposed: its row is freed, and its mesh's and material's with their last batch. */
  batchGone(b: RowBatch): void {
    const host = this.host;
    if (!host || b.coreEpoch !== this.epoch) return;
    b.coreEpoch = -1;
    this.batches--;
    if (b.row !== 0) host.free(BATCH.id, b.row);
    b.row = 0;
    const src = b.draw.src, mesh = this.meshes.get(src);
    if (mesh && --mesh.users === 0) {
      this.meshes.delete(src);
      this.submeshes -= submeshesOf(src);
      if (mesh.handle !== 0) host.free(MESH.id, mesh.handle);
      for (let i = 0; i < mesh.submeshes.length; i++) host.free(SUBMESH.id, mesh.submeshes[i]!);
    }
    const key = rowMaterial(b.draw.material), material = this.materials.get(key);
    if (material && --material.users === 0) {
      this.materials.delete(key);
      if (material.handle !== 0) host.free(MATERIAL.id, material.handle);
    }
  }

  /**
   * The first the rows hear of a drawable under this host: it is counted, and so is what it draws with, so that the
   * next frame reserves their rows before any is written.
   */
  private know(d: RowDrawable): void {
    const epoch = this.epoch;
    d.coreEpoch = epoch;
    d.row = 0;
    d.pending = 0;
    this.drawables++;
    const b = d.batch;
    if (b.coreEpoch === epoch) return;
    b.coreEpoch = epoch;
    b.row = 0;
    this.batches++;
    this.newBatches.push(b);
    const src = b.draw.src;
    let mesh = this.meshes.get(src);
    if (!mesh) {
      this.meshes.set(src, (mesh = { handle: 0, submeshes: [], users: 0 }));
      this.submeshes += submeshesOf(src);
      this.newMeshes.push(src);
    }
    mesh.users++;
    const key = rowMaterial(b.draw.material);
    let material = this.materials.get(key);
    if (!material) {
      this.materials.set(key, (material = { handle: 0, users: 0 }));
      this.newMaterials.push(key);
    }
    material.users++;
  }

  prepare(host: CoreHost, capacities: FrameCapacities): void {
    if (host !== this.host) this.attach(host);
    // A mesh's submeshes are a run of rows next to each other, which the rows the core reuses one at a time may not
    // be: room for the runs still to be made beside every row held.
    let runs = 0;
    for (let i = 0; i < this.newMeshes.length; i++) runs += submeshesOf(this.newMeshes[i]!);
    capacities.drawables = Math.max(capacities.drawables, this.drawables);
    capacities.batches = Math.max(capacities.batches, this.batches);
    capacities.meshes = Math.max(capacities.meshes, this.meshes.size);
    capacities.materials = Math.max(capacities.materials, this.materials.size);
    capacities.submeshes = Math.max(capacities.submeshes, this.submeshes + runs);
  }

  write(host: CoreHost): void {
    if (host !== this.host) return; // `prepare` has not seen this host: nothing is counted for it
    const w = host.meshes;
    this.writeMaterials(host);
    this.writeMeshes(host);
    this.writeBatches(host);
    const queue = this.queue;
    let kept = 0;
    for (let i = 0; i < queue.length; i++) {
      const d = queue[i]!;
      let bits = d.pending;
      if (bits & RELEASED) continue;
      const b = d.batch;
      if (d.row === 0) {
        if (!d.enabled) {
          d.pending = 0;
          continue;
        }
        // Its batch has no row yet, or the table is full: it waits for the next frame.
        if (b.row === 0 || (d.row = host.alloc(DRAWABLE.id)) === 0) {
          queue[kept++] = d;
          continue;
        }
        bits = ROW_ALL;
      }
      d.pending = 0;
      if (bits & ROW_TRANSFORM) {
        const mirrored = mirrors(d.matrix);
        if (mirrored !== d.mirrored) {
          d.mirrored = mirrored;
          bits |= ROW_FLAGS;
        }
        w.setWorld(d.row, d.matrix);
      }
      if (bits & ROW_MESH && d.level < DRAWABLE_LEVELS) w.setLevel(d.row, d.level, b.row & HANDLE_INDEX_MASK, this.meshes.get(b.draw.src)!.handle & HANDLE_INDEX_MASK);
      if (bits & ROW_FLAGS) {
        const draw = b.draw;
        let flags = DRAWABLE_FLAGS.LIVE;
        if (d.enabled) flags |= DRAWABLE_FLAGS.VISIBLE;
        if (b.castShadows) flags |= DRAWABLE_FLAGS.CAST_SHADOW;
        if (draw.receiveShadows) flags |= DRAWABLE_FLAGS.RECEIVE_SHADOW;
        if (draw.fade) flags |= DRAWABLE_FLAGS.FADE;
        if (d.occludable) flags |= DRAWABLE_FLAGS.OCCLUDABLE;
        if (shadowMoves(draw.material)) flags |= DRAWABLE_FLAGS.SHADOW_MOVES;
        if (d.mirrored) flags |= DRAWABLE_FLAGS.MIRRORED;
        w.setFlags(d.row, flags, 1 << (draw.layer ?? 0), d.visSlot < 0 ? NO_VIS_SLOT : d.visSlot, d.id, draw.sortingOffset ?? 0, 0);
      }
      if (bits & ROW_PARAMS) w.setParams(d.row, d.st, d.fade);
      if (bits & ROW_IDENTITY) w.setOwner(d.row, d.entity);
    }
    queue.length = kept;
  }

  /** The host is gone, or the batches are: every row is forgotten. */
  detach(host: CoreHost | null): void {
    if (host && host !== this.host) return;
    this.host = null;
    this.reset();
  }

  /** A host this object has not seen: every row it held is another core's. Every enabled drawable is queued whole. */
  private attach(host: CoreHost): void {
    this.reset();
    this.host = host;
    this.each((d) => {
      if (d.pending & RELEASED) return;
      this.know(d);
      d.pending = ROW_ALL;
      this.queue.push(d);
    });
  }

  private reset(): void {
    this.epoch++;
    this.queue.length = this.newBatches.length = this.newMeshes.length = this.newMaterials.length = 0;
    this.meshes.clear();
    this.materials.clear();
    this.drawables = this.batches = this.submeshes = 0;
  }

  private writeMaterials(host: CoreHost): void {
    const list = this.newMaterials;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const material = list[i]!, entry = this.materials.get(material);
      if (!entry || entry.handle !== 0) continue; // its last batch went before its row was made
      if ((entry.handle = host.alloc(MATERIAL.id)) === 0) {
        list[kept++] = material;
        continue;
      }
      const surface = surfaceOfMaterial(material);
      const kind = surface.kind === "opaque" ? MATERIAL_SURFACE_OPAQUE : surface.kind === "cutout" ? MATERIAL_SURFACE_CUTOUT : surface.transmissive ? MATERIAL_SURFACE_TRANSMISSIVE : MATERIAL_SURFACE_TRANSPARENT;
      let flags = 0;
      if (!material.backFaceCulling) flags |= MATERIAL_FLAGS.DOUBLE_SIDED;
      if (surface.depthPrepass) flags |= MATERIAL_FLAGS.DEPTH_PREPASS;
      if (shadowMoves(material)) flags |= MATERIAL_FLAGS.SHADOW_MOVES;
      // A blended surface casts only what its depth prepass draws (`Surface.depthPrepass`).
      if (surface.kind !== "transparent" || surface.depthPrepass) flags |= MATERIAL_FLAGS.CASTS;
      const cutoff = (material as { alphaCutOff?: number }).alphaCutOff;
      host.meshes.writeMaterial(entry.handle, kind, flags, typeof cutoff === "number" ? cutoff : 0, 0, NO_OFFSET, 1);
    }
    list.length = kept;
  }

  private writeMeshes(host: CoreHost): void {
    const list = this.newMeshes;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const src = list[i]!, entry = this.meshes.get(src);
      if (!entry || entry.handle !== 0) continue;
      const data = src.data;
      const groups = data.groups;
      const count = submeshesOf(src);
      const handle = host.alloc(MESH.id);
      const run = handle === 0 ? NO_RUN : host.allocRun(SUBMESH.id, count);
      if (run.length < count) {
        if (handle !== 0) host.free(MESH.id, handle);
        list[kept++] = src;
        continue;
      }
      entry.handle = handle;
      entry.submeshes = [...run];
      const w = host.meshes;
      if (groups.length) for (let g = 0; g < count; g++) w.writeSubmesh(run[g]!, groups[g]!.start, groups[g]!.count, groups[g]!.materialIndex, 0);
      else w.writeSubmesh(run[0]!, 0, data.indices.length, 0, 0);
      let flags = MESH_FLAGS.LIVE | MESH_FLAGS.HAS_CPU_COPY;
      if (src.skin) flags |= MESH_FLAGS.SKINNED;
      // The proof's two vertex layouts: 0 position only, 1 position with one UV set.
      w.writeMesh(handle, flags, data.uvs ? 1 : 0, MESH_INDEX_FORMAT_U32, data.positions.length / 3, data.indices.length, meshBounds(src), run[0]! & HANDLE_INDEX_MASK, count);
    }
    list.length = kept;
  }

  private writeBatches(host: CoreHost): void {
    const list = this.newBatches;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      if (b.coreEpoch !== this.epoch || b.row !== 0) continue; // disposed before its row was made
      const mesh = this.meshes.get(b.draw.src), material = this.materials.get(rowMaterial(b.draw.material));
      if (!mesh?.handle || !material?.handle || (b.row = host.alloc(BATCH.id)) === 0) {
        list[kept++] = b;
        continue;
      }
      const draw = b.draw;
      let flags = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN;
      if (b.castShadows) flags |= BATCH_FLAGS.CAST_SHADOW;
      if (draw.receiveShadows) flags |= BATCH_FLAGS.RECEIVE_SHADOW;
      if (draw.fade) flags |= BATCH_FLAGS.FADE;
      if (draw.lightmap) flags |= BATCH_FLAGS.LIGHTMAP;
      host.meshes.writeBatch(b.row, flags, mesh.handle & HANDLE_INDEX_MASK, material.handle & HANDLE_INDEX_MASK, mesh.submeshes[0]! & HANDLE_INDEX_MASK, mesh.submeshes.length);
    }
    list.length = kept;
  }
}
