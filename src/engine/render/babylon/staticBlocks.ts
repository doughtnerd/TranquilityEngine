/**
 * Static blocks' apply half on Babylon (ADR 0786 §1.5, §1.6; T14): a streamed cell's static content into the tables
 * the rest of the renderer already draws from, one block a cell, never an object per row:
 * - **draw rows** become drawables of the mesh feature's batches (0740's `MeshBatches`, thin: static rows never move
 *   between rebases), resolved as `meshes.ts` resolves a MeshRenderer: the row's asset through `meshesIfLoaded`, its
 *   materials through the material library's slot rules (`slotMaterials`, the row's material or material set), its
 *   batch key from its flags (casts, receives, decals, render layer);
 * - rows of **cluster models** (0781) also take an instance of the cluster table (`ClusterDraws`), drawn in the views that
 *   draw clusters, as a MeshRenderer's are (the classic drawable stays for views that don't);
 * - **decal projectors** become instances of decal batches (0785) through the renderer's `DecalHost`, one batch per look,
 *   order and content layer;
 * - **point and spot lights** (0783) and the **distance-field rows** (0784 §2) are published while shown in the World's
 *   `render/staticContent.ts`, which the lighting rig and the field's feed read.
 *
 * Rows are added hidden (§1.5 "prepared hidden") and shown by content layer (`show(id, layers)`, bit `l` for manifest
 * layer `l`). The tables have a fixed capacity (`capacity` rows, 0781 §3's rule): a block that doesn't fit is refused
 * whole and the gather half offers it again each frame (`StaticBlocks.retry`); a block whose models haven't loaded is
 * refused the same way. Positions: a block keeps its rows relative to its cell's origin and places them at
 * `origin − O` (`staticRowMatrix`), again on each rebase (`frame`, by the render space's epoch).
 *
 * Not built here (T14 leaves them): LOD groups among static rows draw LOD0 (their levels and crossfade, §1.6, need the
 * visibility stage to choose for rows that are not entities); reflection probes and fog volumes in `statics` are counted
 * as skipped; static decals have no distance fade. Internal: not public API.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mat4 } from "../../core/mat4";
import type { World } from "../../core/World";
import type { ClusterMesh } from "../../models/clusters/types";
import { DRAW_FLAGS, NO_INDEX, OCCLUSION_ROLES } from "../../scene/partition/cellFile";
import type { CellStaticsSection } from "../../scene/partition/cellSections";
import { beginMeshLookups, endMeshLookups, meshesIfLoaded, type ModelMesh } from "../../scene/models";
import type { DecalBatch, DecalHost, DecalLook } from "../decals";
import { renderSpace } from "../renderOrigin";
import { staticContent, staticLightOf, type StaticContentBlock, type StaticLight } from "../staticContent";
import { STATIC_ROW, staticRowLayer, staticRowMatrix, type StaticBlockAdd, type StaticBlockId, type StaticBlockSink } from "../staticBlocks";
import type { ClusterDrawn, ClusterLook } from "./clusterDraws";
import type { BabylonMaterialLibrary } from "./materialLibrary";
import { CASTERS_PASS, type DrawKey, type Drawable, type PassKey } from "./meshBatches";
import { queueOfMaterial } from "./queues";
import type { Sink } from "./refill";

/** Rows the static blocks of one renderer may hold at once (estimate until spike S1: 0786 §1.11's ~16 active cells × ~300 rows, with room for loaded ones). */
export const STATIC_ROW_CAPACITY = 65_536;

/** What the apply half draws with: the mesh feature's batches and cluster table, the renderer's materials and decals. */
export interface StaticBlocksHost {
  readonly batches: {
    acquire(k: DrawKey, name: string, matrix?: Matrix): Drawable;
    release(d: Drawable, retain?: boolean): void;
    add(d: Drawable, pass: PassKey, meshes: Sink<AbstractMesh>, seen?: boolean, clustered?: boolean): void;
  };
  readonly clusters: { readonly ready: boolean; acquire(mesh: ClusterMesh, materials: readonly BabylonMaterial[], look: ClusterLook, pose: null): ClusterDrawn | null } | null;
  readonly materials: Pick<BabylonMaterialLibrary, "slotMaterials" | "fogless">;
  readonly decals: DecalHost | null;
  /** Rows (drawables) the blocks may hold at once. */
  readonly capacity: number;
}

/** A view of `listInPasses`: its pass key and whether it draws clusters. */
export interface StaticPassView {
  readonly pass: PassKey;
  readonly clusters: boolean;
}

/** The counters, written in place. */
export interface StaticBlocksCounts {
  blocks: number;
  shown: number;
  /** Drawables held (of `capacity`). */
  rows: number;
  /** Blocks refused for want of room, and for models not loaded yet (each offer counts). */
  full: number;
  loading: number;
  /** Rows that also draw through the cluster table. */
  clustered: number;
  /** `statics` entries left out (reflection probes, fog volumes, directional, ambient and area lights). */
  skipped: number;
}

/** One model mesh of a row: its drawable, and its cluster instance where it has one. */
interface Part {
  readonly row: number;
  /** The row's content layer (manifest layer index). */
  readonly layer: number;
  readonly d: Drawable;
  readonly cluster: ClusterDrawn | null;
  readonly casts: boolean;
}

/** Decals of one look, order and content layer: one batch, re-placed on a rebase. */
interface DecalGroup {
  readonly layer: number;
  readonly batch: DecalBatch;
  /** Each instance's box relative to the cell's origin (16 a decal, column-major, doubles). */
  readonly boxes: number[];
  readonly matrices: Float32Array;
  readonly colors: Float32Array;
  readonly uvs: Float32Array;
  readonly angles: Float32Array;
  readonly edges: Float32Array;
}

/** A static light and its content layer. */
interface LayeredLight {
  readonly layer: number;
  readonly light: StaticLight;
}

interface Block {
  readonly id: StaticBlockId;
  readonly origin: readonly [number, number, number];
  /** The rows' own copy (the cell's buffer goes back to the pool when the cell unloads). */
  readonly floats: Float32Array;
  readonly parts: Part[];
  readonly decals: DecalGroup[];
  readonly lights: LayeredLight[];
  /** Distance-field rows and their content layers and meshes. */
  readonly fieldRows: number[];
  readonly fieldLayers: number[];
  readonly fieldMeshes: string[];
  /** The layers shown (0: hidden). */
  layers: number;
  /** The render-space epoch it is placed for. */
  epoch: number;
  /** What it publishes while shown, or null. */
  published: StaticContentBlock | null;
  ready: boolean;
}

const tmp16 = new Float32Array(16);
const tmpMatrix = new Matrix();
const box64 = new Float64Array(16);
const shape64 = new Float64Array(16);
const row64 = new Float64Array(16);
const NO_ORIGIN: readonly number[] = [0, 0, 0];

/** A surface that can draw from a cluster bin (as `meshes.ts`: PBR, opaque or cutout queue). */
function clusterSurface(m: BabylonMaterial | null | undefined): m is BabylonMaterial {
  if (!(m instanceof PBRBaseMaterial)) return false;
  const queue = queueOfMaterial(m);
  return queue === "opaque" || queue === "cutout";
}

type Data = Readonly<Record<string, unknown>>;
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** A scene-format vector (`[x, y, …]` or `{ x, y, … }`), component `i` (x, y, z, w), or `d`. */
const part = (v: unknown, i: number, d: number): number => {
  if (Array.isArray(v)) return num(v[i], d);
  if (v && typeof v === "object") return num((v as Data)["xyzw"[i]!], d);
  return d;
};

/** @internal The apply half: a `StaticBlockSink` over the mesh feature's tables. */
export class BabylonStaticBlocks implements StaticBlockSink {
  readonly counts: StaticBlocksCounts = { blocks: 0, shown: 0, rows: 0, full: 0, loading: 0, clustered: 0, skipped: 0 };
  /** Bumped when what the passes list changes (a block shown, hidden or removed): the mesh feature lists them again. */
  version = 0;
  private readonly blocks = new Map<StaticBlockId, Block>();
  /** The same blocks in a list, walked by index each frame. */
  private readonly list: Block[] = [];
  private world: World | null = null;
  private readonly key: DrawKey = { src: null as unknown as ModelMesh, material: null as unknown as BabylonMaterial, receiveShadows: true, castShadows: true, mode: "thin", applyFog: true, layer: 0, sortingOffset: 0, receiveDecals: true };
  private readonly look: { receiveShadows: boolean; applyFog: boolean; layer: number; lightmap: null } = { receiveShadows: true, applyFog: true, layer: 0, lightmap: null };

  constructor(private readonly host: StaticBlocksHost) {}

  /** The World whose blocks these are (their lights and fields are published to it). */
  setWorld(world: World): void {
    if (world === this.world) return;
    for (let i = 0; i < this.list.length; i++) this.unpublish(this.list[i]!);
    this.world = world;
    for (let i = 0; i < this.list.length; i++) if (this.list[i]!.layers) this.publish(this.list[i]!);
  }

  add(add: StaticBlockAdd): boolean {
    const { words, rows, assets } = add;
    const statics = (add.statics as CellStaticsSection | null) ?? null;
    // First pass: every row's model must have loaded, and every row's meshes must fit.
    let parts = 0;
    beginMeshLookups();
    try {
      for (let r = 0; r < rows; r++) {
        const meshes = meshesIfLoaded(assets[words[r * STATIC_ROW.WORDS + STATIC_ROW.ASSET]!] ?? "");
        if (!meshes) {
          this.counts.loading++;
          return false;
        }
        parts += meshes.length;
      }
      if (this.counts.rows + parts > this.host.capacity) {
        this.counts.full++;
        return false;
      }
      const block: Block = { id: add.id, origin: [add.origin[0], add.origin[1], add.origin[2]], floats: add.floats.slice(0, rows * STATIC_ROW.WORDS), parts: [], decals: [], lights: [], fieldRows: [], fieldLayers: [], fieldMeshes: [], layers: 0, epoch: -1, published: null, ready: false };
      const space = this.world ? renderSpace(this.world).frame : null;
      const at = space ? [space.x, space.y, space.z] : NO_ORIGIN;
      for (let r = 0; r < rows; r++) this.addRow(block, add, statics, r, at);
      if (statics) this.addStatics(block, statics, at);
      block.epoch = space ? space.epoch : 0;
      this.blocks.set(block.id, block);
      this.list.push(block);
      this.counts.blocks++;
      this.counts.rows += block.parts.length;
      return true;
    } finally {
      endMeshLookups();
    }
  }

  show(id: StaticBlockId, layers: number): void {
    const b = this.blocks.get(id);
    if (!b || b.layers === layers) return;
    if (!b.layers) this.counts.shown++;
    b.layers = layers;
    b.ready = false;
    this.apply(b);
    this.unpublish(b);
    this.publish(b);
    this.version++;
  }

  hide(id: StaticBlockId): void {
    const b = this.blocks.get(id);
    if (!b || !b.layers) return;
    b.layers = 0;
    b.ready = false;
    this.counts.shown--;
    this.apply(b);
    this.unpublish(b);
    this.version++;
  }

  remove(id: StaticBlockId): void {
    const b = this.blocks.get(id);
    if (!b) return;
    this.hide(id);
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      this.host.batches.release(p.d);
      if (p.cluster) {
        p.cluster.release();
        this.counts.clustered--;
      }
    }
    for (let i = 0; i < b.decals.length; i++) b.decals[i]!.batch.dispose();
    this.counts.rows -= b.parts.length;
    this.counts.blocks--;
    this.blocks.delete(id);
    const at = this.list.indexOf(b);
    this.list[at] = this.list[this.list.length - 1]!;
    this.list.pop();
    this.version++;
  }

  /** Shown, and every drawable's mesh and decal batch is ready to draw (the HLOD crossfade waits for it, §2.1). */
  ready(id: StaticBlockId): boolean {
    const b = this.blocks.get(id);
    if (!b || !b.layers) return false;
    if (b.ready) return true;
    for (let i = 0; i < b.parts.length; i++) if (!b.parts[i]!.d.source.isReady(true)) return false;
    for (let i = 0; i < b.decals.length; i++) if (!b.decals[i]!.batch.loaded()) return false;
    return (b.ready = true);
  }

  /** Once a frame: blocks placed for another render origin are placed again (a rebase). Allocates nothing otherwise. */
  frame(world: World): void {
    this.setWorld(world);
    const space = renderSpace(world).frame;
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i]!;
      if (b.epoch === space.epoch) continue;
      b.epoch = space.epoch;
      this.place(b, space.x, space.y, space.z);
      this.version++;
    }
  }

  /**
   * With levels per view (the mesh feature's `prepareViews`, ADR 0542 §3): every shown row into each view's pass, and its
   * casters into the casters pass. A view that draws clusters draws a clustered row's cluster instance instead.
   */
  listInPasses(views: readonly StaticPassView[], lists: readonly Sink<AbstractMesh>[], casters: Sink<AbstractMesh>): void {
    const batches = this.host.batches;
    let anyClusters = false;
    for (let k = 0; k < views.length; k++) anyClusters ||= views[k]!.clusters;
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i]!;
      for (let j = 0; j < b.parts.length; j++) {
        const p = b.parts[j]!;
        const on = (b.layers >>> p.layer) & 1;
        p.cluster?.setHidden(!on || !anyClusters);
        p.cluster?.setCasts(!!on && anyClusters && p.casts);
        if (!on) continue;
        for (let k = 0; k < views.length; k++) {
          if (p.cluster && views[k]!.clusters) continue;
          batches.add(p.d, views[k]!.pass, lists[k]!);
        }
        if (p.casts) batches.add(p.d, CASTERS_PASS, casters, true, !!p.cluster?.state.casts);
      }
    }
  }

  /** Every block's rows given back (the feature goes). */
  dispose(): void {
    for (let i = this.list.length - 1; i >= 0; i--) this.remove(this.list[i]!.id);
  }

  // --- rows -------------------------------------------------------------------------------------------------------------

  private addRow(block: Block, add: StaticBlockAdd, statics: CellStaticsSection | null, r: number, at: ArrayLike<number>): void {
    const { words, assets } = add;
    const o = r * STATIC_ROW.WORDS;
    const path = assets[words[o + STATIC_ROW.ASSET]!] ?? "";
    const meshes = meshesIfLoaded(path)!;
    const flags = words[o + STATIC_ROW.FLAGS]!;
    const material = words[o + STATIC_ROW.MATERIAL]!;
    let slots: string[] | undefined;
    let single = "";
    if (flags & DRAW_FLAGS.MATERIAL_SET) {
      const set = statics?.materialSets[material] ?? [];
      slots = set.map((i) => (i === NO_INDEX ? "" : (assets[i] ?? "")));
    } else if (material !== NO_INDEX) single = assets[material] ?? "";
    const pick = this.host.materials.slotMaterials({ mesh: path, material: single, materials: slots }, meshes);
    const layer = staticRowLayer(add.layerRuns, r);
    const casts = (flags & DRAW_FLAGS.CASTS) !== 0;
    const role = OCCLUSION_ROLES[(flags & DRAW_FLAGS.OCCLUSION_MASK) >>> DRAW_FLAGS.OCCLUSION_SHIFT] ?? "auto";
    staticRowMatrix(block.floats, r, block.origin, at, tmp16, 0);
    Matrix.FromArrayToRef(tmp16, 0, tmpMatrix);
    const key = this.key;
    key.receiveShadows = (flags & DRAW_FLAGS.RECEIVES) !== 0;
    key.castShadows = casts;
    key.layer = (flags & DRAW_FLAGS.LAYER_MASK) >>> DRAW_FLAGS.LAYER_SHIFT;
    key.receiveDecals = (flags & DRAW_FLAGS.NO_DECALS) === 0;
    for (let i = 0; i < meshes.length; i++) {
      const src = meshes[i]!;
      const m = pick(src);
      key.src = src;
      key.material = m;
      key.applyFog = !this.host.materials.fogless(m);
      const d = this.host.batches.acquire(key, `cell:${add.cell}:${r}:${i}`, tmpMatrix);
      d.setEnabled(false);
      d.setOccludable(role !== "none");
      const cluster = this.clusterOf(src, m, key, role !== "none");
      if (cluster) cluster.setMatrix(tmp16, 0);
      block.parts.push({ row: r, layer, d, cluster, casts });
    }
    if ((flags & DRAW_FLAGS.NO_DISTANCE_FIELD) === 0) {
      block.fieldRows.push(r);
      block.fieldLayers.push(layer);
      block.fieldMeshes.push(path);
    }
  }

  /** A cluster instance for a row's mesh (0781) when the table is ready and every surface can draw from a bin. */
  private clusterOf(src: ModelMesh, material: BabylonMaterial, key: DrawKey, occludable: boolean): ClusterDrawn | null {
    const clusters = this.host.clusters;
    const mesh = clusters?.ready && key.receiveDecals ? (src.lods?.clusters?.mesh ?? null) : null;
    if (!mesh) return null;
    const surfaces: BabylonMaterial[] = [];
    for (let s = 0; s < mesh.surfaces; s++) {
      const surface = material instanceof MultiMaterial ? material.subMaterials[s] : material;
      if (!clusterSurface(surface)) return null;
      surfaces.push(surface);
    }
    const look = this.look;
    look.receiveShadows = key.receiveShadows;
    look.applyFog = key.applyFog;
    look.layer = key.layer ?? 0;
    const c = clusters!.acquire(mesh, surfaces, { ...look }, null);
    if (!c) return null;
    c.setHidden(true);
    c.setOccludable(occludable);
    this.counts.clustered++;
    return c;
  }

  /** Shows the parts and decals on the block's layers, hides the rest. */
  private apply(b: Block): void {
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      const on = ((b.layers >>> p.layer) & 1) === 1;
      p.d.setEnabled(on);
      if (!on) {
        p.cluster?.setHidden(true);
        p.cluster?.setCasts(false);
      }
    }
    for (let i = 0; i < b.decals.length; i++) b.decals[i]!.batch.setVisible(((b.layers >>> b.decals[i]!.layer) & 1) === 1);
  }

  /** Every row, cluster instance and decal at the cell's origin less `(x, y, z)`. */
  private place(b: Block, x: number, y: number, z: number): void {
    const at = row64;
    at[0] = x;
    at[1] = y;
    at[2] = z;
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      staticRowMatrix(b.floats, p.row, b.origin, at, tmp16, 0);
      Matrix.FromArrayToRef(tmp16, 0, tmpMatrix);
      p.d.setMatrix(tmpMatrix);
      p.cluster?.setMatrix(tmp16, 0);
    }
    for (let i = 0; i < b.decals.length; i++) this.placeDecals(b, b.decals[i]!, x, y, z);
  }

  // --- statics: decals and lights ---------------------------------------------------------------------------------------

  private addStatics(block: Block, statics: CellStaticsSection, at: ArrayLike<number>): void {
    const groups = new Map<string, { layer: number; look: DecalLook; order: number; boxes: number[]; colors: number[]; uvs: number[]; angles: number[]; edges: number[] }>();
    for (const e of statics.entries) {
      if (e.type === "engine.Light") {
        const light = staticLightOf(e.data, e.matrix);
        if (light) block.lights.push({ layer: e.layer, light });
        else this.counts.skipped++;
        continue;
      }
      if (e.type !== "engine.DecalProjector" || !this.host.decals) {
        this.counts.skipped++;
        continue;
      }
      const d = e.data;
      const blend = d.blend === "multiply" || d.blend === "additive" ? d.blend : "alpha";
      const look: DecalLook =
        blend !== "alpha"
          ? { material: str(d.material), texture: str(d.texture), blend }
          : { material: str(d.material), texture: str(d.texture), blend, affects: { albedo: d.affectsAlbedo !== false, normal: d.affectsNormal !== false, mask: d.affectsMask !== false }, normalBlend: clamp01(num(d.normalBlend, 1)), normalMap: str(d.normalMap), maskMap: str(d.maskMap), roughness: clamp01(num(d.roughness, 1)), metallic: clamp01(num(d.metallic, 0)) };
      const order = num(d.order, 0);
      const key = `${JSON.stringify(look)}|${order}|${e.layer}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { layer: e.layer, look, order, boxes: [], colors: [], uvs: [], angles: [], edges: [] }));
      // The box: the node's matrix (rows from the cell's origin) times pivot and size, as the decal renderer composes it.
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) row64[c * 4 + r] = num(e.matrix[r * 4 + c], 0);
        row64[3 + r * 4] = 0;
      }
      row64[15] = 1;
      Mat4.compose(shape64, 0, [part(d.pivot, 0, 0), part(d.pivot, 1, 0), part(d.pivot, 2, 0.5)], 0, [0, 0, 0, 1], 0, [part(d.size, 0, 1), part(d.size, 1, 1), part(d.size, 2, 1)], 0);
      Mat4.multiply(box64, 0, row64, 0, shape64, 0);
      if (!Mat4.invert(shape64, 0, box64, 0)) continue; // a flat box projects nothing
      for (let i = 0; i < 16; i++) g.boxes.push(box64[i]!);
      const color = d.color;
      g.colors.push(part(color, 0, 1), part(color, 1, 1), part(color, 2, 1), part(color, 3, 1) * clamp01(num(d.opacity, 1)));
      g.uvs.push(part(d.uvScale, 0, 1), part(d.uvScale, 1, 1), part(d.uvOffset, 0, 0), part(d.uvOffset, 1, 0));
      g.angles.push(Math.cos(part(d.angleFade, 0, Math.PI / 3)), Math.cos(part(d.angleFade, 1, Math.PI / 2)));
      g.edges.push(Math.min(0.5, Math.max(0, part(d.edgeFade, 0, 0))), clamp01(part(d.edgeFade, 1, 0)), clamp01(part(d.edgeFade, 2, 0)));
    }
    let n = 0;
    for (const g of groups.values()) {
      const count = g.colors.length / 4;
      const batch = this.host.decals!.createBatch(`cell-block:${block.id}:${n++}`, g.look);
      batch.setOrder(g.order);
      batch.setVisible(false);
      const group: DecalGroup = { layer: g.layer, batch, boxes: g.boxes, matrices: new Float32Array(count * 16), colors: Float32Array.from(g.colors), uvs: Float32Array.from(g.uvs), angles: Float32Array.from(g.angles), edges: Float32Array.from(g.edges) };
      block.decals.push(group);
      this.placeDecals(block, group, at[0]!, at[1]!, at[2]!);
    }
  }

  private placeDecals(b: Block, g: DecalGroup, x: number, y: number, z: number): void {
    const count = g.boxes.length / 16;
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < 16; i++) g.matrices[k * 16 + i] = g.boxes[k * 16 + i]!;
      g.matrices[k * 16 + 12] = g.boxes[k * 16 + 12]! + (b.origin[0] - x);
      g.matrices[k * 16 + 13] = g.boxes[k * 16 + 13]! + (b.origin[1] - y);
      g.matrices[k * 16 + 14] = g.boxes[k * 16 + 14]! + (b.origin[2] - z);
    }
    g.batch.setInstances(count, g.matrices, g.colors, g.uvs, g.angles, g.edges);
  }

  // --- the World's tables -----------------------------------------------------------------------------------------------

  /** The block's lights and field rows on its shown layers, into the World's static content. */
  private publish(b: Block): void {
    if (!this.world || !b.layers) return;
    const fieldRows: number[] = [], fieldMeshes: string[] = [], lights: StaticLight[] = [];
    for (let i = 0; i < b.fieldRows.length; i++)
      if ((b.layers >>> b.fieldLayers[i]!) & 1) {
        fieldRows.push(b.fieldRows[i]!);
        fieldMeshes.push(b.fieldMeshes[i]!);
      }
    for (let i = 0; i < b.lights.length; i++) if ((b.layers >>> b.lights[i]!.layer) & 1) lights.push(b.lights[i]!.light);
    if (!fieldRows.length && !lights.length) return;
    b.published = { origin: b.origin, floats: b.floats, fieldRows, fieldMeshes, lights };
    staticContent(this.world).add(b.published);
  }

  private unpublish(b: Block): void {
    if (!b.published) return;
    if (this.world) staticContent(this.world).remove(b.published);
    b.published = null;
  }
}
