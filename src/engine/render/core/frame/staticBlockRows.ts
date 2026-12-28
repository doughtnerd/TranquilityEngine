/**
 * @internal A World's static blocks on the core frame (task D24; ADR 0786 §1.5, §1.6; rulings R108 to R110): the apply
 * half of `render/staticBlocks.ts` (a `StaticBlockSink`) that makes a streamed cell's draw rows into drawables of the
 * mesh kinds, as `render/babylon/staticBlocks.ts` makes them into drawables of Babylon's mesh batches. Owned by
 * `worldRows.ts`, which hands it the World's shared rows (a model mesh's mesh, submesh, material and batch rows, made
 * once whoever draws them) through `StaticShared` (`heldDraws.ts`).
 *
 * **Rows.** A block (a loaded cell) has one **static block row** (table 23) a content layer its rows are on, and one
 * **drawable** a model mesh of each draw row, named by its row's block row (`Drawable.block`). The drawable is
 * resolved as a `MeshRenderer`'s is: the row's model through `meshesIfLoaded`, its materials by the slot rule (the
 * row's material, or its material set one a slot: the same `material` and `materials` a renderer has), its batch from
 * its flags (casts, receives; blended or GPU-culled by its materials), its layers from its node's render layer, its
 * occlusion role from its flags; owner 0 (no entity); its world matrix the row's matrix at the cell's origin, in
 * doubles (`Transforms.writeWorld`: the core rebases it). Static rows never move. A row of a LOD group draws its model
 * mesh's level 0 at every level, as Babylon's apply half does (the levels among static rows need the visibility stage
 * to choose for rows that are not entities).
 *
 * **Show and hide** write the block rows only: a content layer shown has the block row's `layer_mask` every layer
 * (so each drawable's own `layer_mask` meets it), a hidden one 0. One write a content layer, never one a drawable
 * (`render-core`'s batch rule 4 reads the block's mask). Rows are made hidden (§1.5 "prepared hidden").
 *
 * **Refusals.** A block whose models have not all loaded, or whose drawables would pass {@link STATIC_ROW_CAPACITY}
 * beside those held, is refused whole (the gather half offers it again, `StaticBlockRoute.frame`). Rows the core has
 * no room for yet (a table reserved at the next `frame_begin`, from {@link StaticBlockRows.prepare}'s capacities) are
 * made the frame after: the block waits, not drawn, until every row is.
 *
 * **Ready** (the HLOD crossfade waits for it, §2.1): shown, every row made and written, and every mesh's bytes handed
 * to the core.
 *
 * **Materials that change** (`heldDraws.ts`): a material file loaded after its block was added, changed on disk or
 * changed by a script gives the rows that draw it the batch a renderer's rows would have
 * ({@link StaticBlockRows.materialsChanged}). A block stays shown, and `ready`, while its rows are written again.
 *
 * **Not here** (reported, not built): the statics section (decals, lights, distance-field rows, probes) and cluster
 * instances.
 *
 * A steady frame walks nothing but the bounds' origin check: the blocks waiting to be written are a list.
 */
import { DRAW_FLAGS, NO_INDEX } from "../../../scene/partition/cellFile";
import type { CellStaticsSection } from "../../../scene/partition/cellSections";
import { beginMeshLookups, endMeshLookups, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { meshBounds } from "../../visibility/bounds";
import { STATIC_ROW, staticRowLayer, staticRowMatrix, type StaticBlockAdd, type StaticBlockId, type StaticBlockSink } from "../../staticBlocks";
import { BATCH_FLAGS, DRAWABLE_FLAGS, OCCLUSION_ROLE_NONE, STATIC_BLOCK, STATIC_BLOCK_FLAGS } from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../MeshWriter";
import { HeldDraws, type HeldDraw, type StaticPaths, type StaticShared } from "./heldDraws";

/** Drawables the static blocks of a World may hold at once (as Babylon's apply half: `STATIC_ROW_CAPACITY`). */
export const STATIC_ROW_CAPACITY = 65_536;

/** One drawable: a model mesh of a draw row. */
interface Part {
  readonly draw: HeldDraw;
  /** Its content layer's place in the block's `layers`. */
  readonly layer: number;
  readonly flags: number;
  readonly layerMask: number;
  readonly role: number;
  readonly casts: boolean;
  readonly sortId: number;
  /** Its world matrix, doubles, column-major (16 at `block.matrices[part × 16]`). */
  readonly at: number;
  handle: number;
}

/** One content layer of a block: its static block row and its rows' world bounds (doubles). */
interface Layer {
  readonly layer: number;
  readonly bounds: Float64Array;
  handle: number;
}

interface Block {
  readonly id: StaticBlockId;
  readonly cell: number;
  readonly parts: Part[];
  readonly layers: Layer[];
  readonly matrices: Float64Array;
  /** The content layers shown (bit `l` for manifest layer `l`; 0: hidden). */
  shown: number;
  /** Every row made and written. */
  made: boolean;
  /** `ready` answered yes since its rows were made. */
  ready: boolean;
  /** Its block rows are to be written again (shown, hidden, made, or the origin moved). */
  dirty: boolean;
  /** In the list of blocks to write. */
  queued: boolean;
  removed: boolean;
}

const NO_PATHS: readonly string[] = [];
const NO_SET: readonly number[] = [];
const ORIGIN = [0, 0, 0] as const;
const ALL_LAYERS = 0xffffffff;

/** Unions the world box of model-space box `local` under the doubles matrix `m` (at `o`) into `out`. */
function unionBox(local: ArrayLike<number>, m: ArrayLike<number>, o: number, out: Float64Array): void {
  const cx = (local[0]! + local[3]!) / 2, cy = (local[1]! + local[4]!) / 2, cz = (local[2]! + local[5]!) / 2;
  const ex = (local[3]! - local[0]!) / 2, ey = (local[4]! - local[1]!) / 2, ez = (local[5]! - local[2]!) / 2;
  for (let r = 0; r < 3; r++) {
    const c = m[o + r]! * cx + m[o + 4 + r]! * cy + m[o + 8 + r]! * cz + m[o + 12 + r]!;
    const e = Math.abs(m[o + r]!) * ex + Math.abs(m[o + 4 + r]!) * ey + Math.abs(m[o + 8 + r]!) * ez;
    if (c - e < out[r]!) out[r] = c - e;
    if (c + e > out[3 + r]!) out[3 + r] = c + e;
  }
}

/** See the file's header. */
export class StaticBlockRows implements StaticBlockSink {
  private readonly blocks = new Map<StaticBlockId, Block>();
  private readonly list: Block[] = [];
  private readonly pending: Block[] = [];
  /** Drawables and block rows held (made or to be made). */
  private drawables = 0;
  private blockRows = 0;
  /** The render origin the block rows' bounds were written for. */
  private readonly origin = new Float64Array(3);
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly casterRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly box = new Float32Array(6);
  /** What the parts draw with, followed as their materials change. */
  private readonly draws: HeldDraws;

  constructor(
    private readonly host: CoreHost,
    private readonly shared: StaticShared,
  ) {
    this.draws = new HeldDraws(shared);
  }

  add(add: StaticBlockAdd): boolean {
    const { words, rows, assets } = add;
    const statics = (add.statics as CellStaticsSection | null) ?? null;
    beginMeshLookups();
    try {
      let parts = 0;
      for (let r = 0; r < rows; r++) {
        const meshes = meshesIfLoaded(assets[words[r * STATIC_ROW.WORDS + STATIC_ROW.ASSET]!] ?? "");
        if (!meshes) return false;
        parts += meshes.length;
      }
      if (this.drawables + parts > STATIC_ROW_CAPACITY) return false;
      const block: Block = { id: add.id, cell: add.cell, parts: [], layers: [], matrices: new Float64Array(parts * 16), shown: 0, made: false, ready: false, dirty: true, queued: false, removed: false };
      for (let r = 0; r < rows; r++) this.addRow(block, add, statics, r);
      this.blocks.set(block.id, block);
      this.list.push(block);
      this.drawables += block.parts.length;
      this.blockRows += block.layers.length;
      this.queue(block);
      return true;
    } finally {
      endMeshLookups();
    }
  }

  show(id: StaticBlockId, layers: number): void {
    const b = this.blocks.get(id);
    if (!b || b.shown === layers) return;
    b.shown = layers;
    b.dirty = true;
    this.queue(b);
  }

  hide(id: StaticBlockId): void {
    this.show(id, 0);
  }

  remove(id: StaticBlockId): void {
    const b = this.blocks.get(id);
    if (!b) return;
    this.free(b);
    this.blocks.delete(id);
    const at = this.list.indexOf(b);
    this.list[at] = this.list[this.list.length - 1]!;
    this.list.pop();
  }

  ready(id: StaticBlockId): boolean {
    const b = this.blocks.get(id);
    if (!b || b.shown === 0 || !b.made) return false;
    if (b.ready) return true; // (asked each frame for every active cell: once is enough)
    for (let i = 0; i < b.parts.length; i++) if (!b.parts[i]!.draw.batch.mesh.sent) return false;
    return (b.ready = true);
  }

  /** The material writer's answers moved (`MaterialRuns.version`), before {@link prepare}: each draw's batch is asked for again. */
  materialsChanged(): void {
    this.draws.follow();
  }

  /** Drawables and block rows the blocks hold (made or to be made). */
  get drawablesHeld(): number {
    return this.drawables;
  }
  get blockRowsHeld(): number {
    return this.blockRows;
  }

  /** Room for the rows held and still to be made: the drawables (beside `others`) and the block rows. */
  prepare(capacities: FrameCapacities, others: number, origin: ArrayLike<number>): void {
    capacities.drawables = Math.max(capacities.drawables, others + this.drawables);
    capacities.staticBlocks = Math.max(capacities.staticBlocks ?? 0, this.blockRows);
    const o = this.origin;
    if (origin[0] === o[0] && origin[1] === o[1] && origin[2] === o[2]) return;
    o[0] = origin[0]!;
    o[1] = origin[1]!;
    o[2] = origin[2]!;
    // the bounds are render-origin-relative: every block row is written again for the new origin
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i]!;
      b.dirty = true;
      this.queue(b);
    }
  }

  /** The blocks waiting: their rows made where they can be, and written. After the shared rows' writes. */
  write(): void {
    if (this.draws.advance()) {
      for (let i = 0; i < this.list.length; i++) {
        const parts = this.list[i]!.parts;
        for (let j = 0; j < parts.length; j++) if (parts[j]!.draw.moved && parts[j]!.handle !== 0) this.writeDraw(parts[j]!);
      }
      this.draws.settle();
    }
    const pending = this.pending;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const b = pending[i]!;
      if (b.removed) continue;
      if (!b.made) b.made = this.make(b);
      if (b.made && b.dirty) {
        this.writeLayers(b);
        b.dirty = false;
      }
      if (b.made && !b.dirty) b.queued = false;
      else pending[kept++] = b;
    }
    pending.length = kept;
  }

  /** Every block's rows given back (the World goes). */
  release(): void {
    for (let i = 0; i < this.list.length; i++) this.free(this.list[i]!);
    this.forget();
  }

  /** Every block forgotten without a call (the core's rows went with it). */
  forget(): void {
    this.blocks.clear();
    this.list.length = 0;
    this.pending.length = 0;
    this.draws.forget();
    this.drawables = this.blockRows = 0;
  }

  // --- rows ---------------------------------------------------------------------------------------------------------

  private addRow(block: Block, add: StaticBlockAdd, statics: CellStaticsSection | null, r: number): void {
    const { words, assets } = add;
    const o = r * STATIC_ROW.WORDS;
    const mesh = assets[words[o + STATIC_ROW.ASSET]!] ?? "", meshes = meshesIfLoaded(mesh)!;
    const flags = words[o + STATIC_ROW.FLAGS]!;
    const material = words[o + STATIC_ROW.MATERIAL]!;
    let paths: StaticPaths;
    if (flags & DRAW_FLAGS.MATERIAL_SET) {
      const set = statics?.materialSets[material] ?? NO_SET;
      paths = { mesh, material: "", materials: set.map((i) => (i === NO_INDEX ? "" : (assets[i] ?? ""))) };
    } else paths = { mesh, material:material !== NO_INDEX ? (assets[material] ?? "") : "", materials: NO_PATHS };
    const casts = (flags & DRAW_FLAGS.CASTS) !== 0, receives = (flags & DRAW_FLAGS.RECEIVES) !== 0;
    const role = (flags & DRAW_FLAGS.OCCLUSION_MASK) >>> DRAW_FLAGS.OCCLUSION_SHIFT;
    const renderLayer = (flags & DRAW_FLAGS.LAYER_MASK) >>> DRAW_FLAGS.LAYER_SHIFT;
    let batchFlags: number = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN;
    if (casts) batchFlags |= BATCH_FLAGS.CAST_SHADOW;
    if (receives) batchFlags |= BATCH_FLAGS.RECEIVE_SHADOW;
    let drawFlags: number = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE;
    if (role !== OCCLUSION_ROLE_NONE) drawFlags |= DRAWABLE_FLAGS.OCCLUDABLE;
    if (casts) drawFlags |= DRAWABLE_FLAGS.CAST_SHADOW;
    if (receives) drawFlags |= DRAWABLE_FLAGS.RECEIVE_SHADOW;
    const contentLayer = staticRowLayer(add.layerRuns, r);
    let layer = 0;
    while (layer < block.layers.length && block.layers[layer]!.layer !== contentLayer) layer++;
    if (layer === block.layers.length) {
      const bounds = new Float64Array(6);
      bounds.fill(Infinity, 0, 3);
      bounds.fill(-Infinity, 3, 6);
      block.layers.push({ layer: contentLayer, bounds, handle: 0 });
    }
    const box = block.layers[layer]!.bounds;
    for (let i = 0; i < meshes.length; i++) {
      const src = meshes[i]!;
      const at = block.parts.length * 16;
      // world space, doubles: the core subtracts its render origin (`Transforms.writeWorld`)
      staticRowMatrix(add.floats, r, add.origin, ORIGIN, block.matrices, at);
      unionBox(meshBounds(src), block.matrices, at, box);
      const draw = this.draws.hold(src, meshes, paths, batchFlags, false);
      block.parts.push({ draw, layer, flags: drawFlags, layerMask: (1 << renderLayer) >>> 0, role, casts, sortId: this.shared.sortId(), at, handle: 0 });
    }
  }

  /** Makes a block's rows that are missing; true once every one is made and written. */
  private make(b: Block): boolean {
    const host = this.host, d = host.drawables, w = host.meshes;
    let done = true;
    for (let i = 0; i < b.layers.length; i++) {
      const l = b.layers[i]!;
      if (l.handle === 0) l.handle = host.alloc(STATIC_BLOCK.id);
      if (l.handle === 0) done = false;
    }
    if (!done) return false;
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      if (p.handle !== 0) continue;
      const batch = p.draw.batch;
      if (batch.handle === 0 || batch.run.handles.length === 0) {
        done = false;
        continue;
      }
      const handle = d.create(0);
      if (handle === 0) {
        done = false;
        continue;
      }
      p.handle = handle;
      this.writeDraw(p);
      d.setFlags(handle, p.flags, p.layerMask, NO_VIS_SLOT, p.sortId, 0, 0);
      d.setOcclusion(handle, p.role, 0);
      w.setBlock(handle, b.layers[p.layer]!.handle & HANDLE_INDEX_MASK);
      host.transforms.writeWorld(handle, b.matrices, p.at);
    }
    return done;
  }

  /** What `p`'s drawable draws with: its batch at every level and as a caster, and its material rows. */
  private writeDraw(p: Part): void {
    const d = this.host.drawables, batch = p.draw.batch, row = batch.handle & HANDLE_INDEX_MASK;
    this.levelRows.fill(row);
    this.casterRows.fill(p.casts ? row : 0);
    d.setLevels(p.handle, this.levelRows, this.casterRows, batch.mesh.handle & HANDLE_INDEX_MASK);
    d.setMaterials(p.handle, batch.run.handles[0]! & HANDLE_INDEX_MASK, batch.run.handles.length);
  }

  /** The block's rows of table 23: its layers shown or not, its bounds for the render origin. */
  private writeLayers(b: Block): void {
    const w = this.host.meshes, box = this.box, o = this.origin;
    for (let i = 0; i < b.layers.length; i++) {
      const l = b.layers[i]!;
      for (let k = 0; k < 3; k++) {
        box[k] = l.bounds[k]! - o[k]!;
        box[3 + k] = l.bounds[3 + k]! - o[k]!;
      }
      const shown = (b.shown >>> l.layer) & 1;
      w.writeStaticBlock(l.handle, STATIC_BLOCK_FLAGS.LIVE, shown ? ALL_LAYERS : 0, 0, box, 0, b.cell, 0);
    }
  }

  private queue(b: Block): void {
    if (b.queued) return;
    b.queued = true;
    this.pending.push(b);
  }

  /** A block's rows given back, and the shared rows it held let go. */
  private free(b: Block): void {
    const host = this.host;
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      if (p.handle !== 0) host.drawables.release(p.handle);
      p.handle = 0;
      this.draws.drop(p.draw);
    }
    for (let i = 0; i < b.layers.length; i++) {
      const l = b.layers[i]!;
      if (l.handle !== 0) host.free(STATIC_BLOCK.id, l.handle);
      l.handle = 0;
    }
    this.drawables -= b.parts.length;
    this.blockRows -= b.layers.length;
    b.removed = true;
  }
}
