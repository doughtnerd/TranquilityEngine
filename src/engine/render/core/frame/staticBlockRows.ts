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
 * **Fade** (task D14 part 2; ADR 0786 §2.1, 0542 §4): a cell crossfades with the HLOD proxy that stands for it. The
 * World's selection says which proxy that is and each side's share (`HlodProxies.cellProxy`, `cellFade`, by the cell's
 * key through `HlodProxies.cells`; given by {@link StaticBlockRows.follow}), and the block rows carry it as `fade`,
 * signed as `inst_fade` is, so the batch's rule 4 lists the cell's drawables in their batches' crossfade twins:
 * - no proxy draws over the cell (or the World has no HLOD): 0, whole; until the cell is ready, {@link WARM}, whole
 *   and listed in the twins, so the pipelines its first fade draws with are made before it is ready (a pipeline
 *   first asked for by a fade's first frame leaves that side undrawn until it is made);
 * - a proxy at opacity `o` dissolves out over the shown cell: `-(1 - o)`, the cell coming in; the proxy's own row is
 *   `1 - o` (`hlodRows.ts`);
 * - a proxy at `o` dissolves in over the leaving cell: `o`, the cell going out; the proxy's row is `-o`;
 * - a proxy draws over a cell the selection gives no share (`cellFade` 0: it is not ready yet, or the proxy is whole
 *   over it): {@link HIDDEN}, a fade that keeps no pixel, so the cell is still listed and its pipelines asked for, and
 *   it is ready, under a proxy that is not drawn through.
 * The cell's value is the proxy's negated, from the same number (`o` in single precision, as the proxy's row is made),
 * not from `cellFade` (`1 - (1 - o)` is not `o` in every bit): the template keeps a pixel whose rank in the 4 x 4
 * pattern is under `round(16 |fade|)` for the side coming in and from it up for the side going out
 * (`geometry.wgsl`'s `fade_keeps`; the casters' the same), so two rows whose fades are each other's negative keep
 * each pixel exactly once, in the views and in every shadow map, at every opacity. At the ends nothing pops: one frame
 * before the proxy is gone the cell keeps every rank and the frame after it is whole; under a whole proxy it keeps
 * none. The parts are held with crossfade twins only in a World that streams HLOD proxies (asked when the block is
 * added: a partition's view is made before its first cell is offered, `scene/partition/runtime.ts`), so a World
 * without them has no batch row more. No renderer drew this before (Babylon's apply half never read `cellFade`): the
 * reference is the rule, which `staticBlockFade.test.ts` states.
 *
 * **Refusals.** A block whose models have not all loaded, or whose drawables would pass {@link STATIC_ROW_CAPACITY}
 * beside those held, is refused whole (the gather half offers it again, `StaticBlockRoute.frame`). Rows the core has
 * no room for yet (a table reserved at the next `frame_begin`, from {@link StaticBlockRows.prepare}'s capacities) are
 * made the frame after: the block waits, not drawn, until every row is.
 *
 * **Ready** (the HLOD crossfade waits for it, §2.1): shown, every row made and written, every mesh's bytes handed to
 * the core, and the pipelines its draws asked for made: from the frame that first lists it so, it waits for a later
 * one that finds no pipeline of the core's pending, as `hlodRows.ts` waits for a proxy's (the count is the core's, so
 * another object's pipelines are waited for too). Of a core in a worker that later frame is one the worker answered
 * (`corePipelines.ts`). Once ready it stays so, hidden and shown again too.
 *
 * **A mesh the core keeps refusing** ({@link REFUSED_FRAMES}: no memory for it, or a mesh it can't take) is said once a
 * cell, by the model's name, and the cell counts as ready without it: its proxy would stand over, and through, all
 * that the cell does draw for want of one mesh. The mesh is still offered each frame, and draws if it is taken.
 * **A cell past the room for rows** is said once too, and its proxy stays: nothing else is drawn of it.
 *
 * **Materials that change** (`heldDraws.ts`): a material file loaded after its block was added, changed on disk or
 * changed by a script gives the rows that draw it the batch a renderer's rows would have
 * ({@link StaticBlockRows.materialsChanged}). A block stays shown, and `ready`, while its rows are written again.
 *
 * **Models that change** (H6): a model loaded again gives the blocks that draw it rows of its new meshes
 * ({@link StaticBlockRows.modelsChanged}), which replace the old ones in one frame, once they can draw. New meshes the
 * core keeps refusing leave the old ones drawn; that is said too after {@link REFUSED_FRAMES}, by the model's name, and
 * they are still offered (Q6).
 *
 * **Not here** (reported, not built): the statics section (decals, lights, distance-field rows, probes) and cluster
 * instances.
 *
 * A steady frame walks nothing but the bounds' origin check, and in a World that streams HLOD proxies each block's
 * fade (three reads a block, written only when it moved): the blocks waiting to be written are a list, and those
 * waiting to be ready another.
 */
import { cellKeyText } from "../../../scene/partition/grid";
import { DRAW_FLAGS, NO_INDEX } from "../../../scene/partition/cellFile";
import type { CellStaticsSection } from "../../../scene/partition/cellSections";
import { submeshRows } from "../../../scene/modelRows";
import { beginMeshLookups, endMeshLookups, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import type { HlodProxies } from "../../hlod/proxies";
import { meshBounds } from "../../visibility/bounds";
import { STATIC_ROW, staticRowLayer, staticRowMatrix, type StaticBlockAdd, type StaticBlockId, type StaticBlockSink } from "../../staticBlocks";
import { BATCH_FLAGS, DRAWABLE_FLAGS, OCCLUSION_ROLE_NONE, STATIC_BLOCK, STATIC_BLOCK_FLAGS } from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import { corePipelines } from "../corePipelines";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../MeshWriter";
import { fieldRowsOf } from "./distanceFieldRows";
import { HeldDraws, type HeldDraw, type StaticPaths, type StaticShared } from "./heldDraws";
import { sameMeshes } from "./meshLists";

/** Drawables the static blocks of a World may hold at once (as Babylon's apply half: `STATIC_ROW_CAPACITY`). */
export const STATIC_ROW_CAPACITY = 65_536;

/** The frames a shown block waits for a mesh the core refuses before it is ready without it (a second at 60 Hz). */
const REFUSED_FRAMES = 60;
const REFUSED_WHY = `for ${REFUSED_FRAMES} frames (no memory for it, or a mesh it can't draw)`;

/**
 * The fade of a cell a proxy draws over while the cell has no share (the file's header, "Fade"): the side coming in,
 * with no rank kept (`hlodRows.ts` lists a proxy that warms the same way).
 */
const HIDDEN = -1e-6;

/**
 * The fade of a cell that is whole and not ready yet, where a proxy can stand for it: the side going out, with every
 * rank kept, so the cell is drawn whole from its batches' fading twins and their pipelines are made before a fade
 * needs them (the core asks for the unfading ones beside them, `passes/scene.rs`' `unfaded`).
 */
const WARM = 1e-6;

/** What is said of a cell: it is past the room for rows, it draws without a mesh, it keeps a reloaded model's old one. */
const ROOM = 0, WITHOUT = 1, KEPT = 2;

/** One drawable: a model mesh of a draw row. */
interface Part {
  readonly draw: HeldDraw;
  /** Its content layer's place in the block's `layers`. */
  readonly layer: number;
  readonly flags: number;
  readonly layerMask: number;
  readonly role: number;
  readonly casts: boolean;
  /** It is in the global distance field (`DRAW_FLAGS.NO_DISTANCE_FIELD`; task D8c1). */
  readonly field: boolean;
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

/** A block's rows, of its models' meshes as they were loaded. */
interface Rows {
  readonly parts: Part[];
  readonly layers: Layer[];
  readonly matrices: Float64Array;
  /** Each draw row's model meshes (`meshesIfLoaded`), by row: other meshes once its model was loaded again. */
  readonly sources: (readonly ModelMesh[])[];
  /** Every row made and written. */
  made: boolean;
}

/** The submeshes of `rows`' draws: a part draws each mesh of its row's model. */
function partsOf(rows: Rows): number {
  let parts = 0;
  for (const meshes of rows.sources) for (const mesh of meshes) parts += submeshRows(mesh);
  return parts;
}

interface Block {
  readonly id: StaticBlockId;
  /** What it was made from; its views hold until the block is removed. */
  readonly add: StaticBlockAdd;
  rows: Rows;
  /** Its rows of a model loaded again, which take the place of `rows` once they are made and their meshes sent. */
  next: Rows | null;
  /** Frames `next` waited, made, for a mesh the core refused. */
  kept: number;
  /** The content layers shown (bit `l` for manifest layer `l`; 0: hidden). */
  shown: number;
  /** Its block rows' `fade` (the file's header, "Fade"). */
  fade: number;
  /** Its cell's place in the selection's arrays (-1: not a cell of it), looked up in `cells`. */
  cell: number;
  cells: ReadonlyMap<number, number> | null;
  /** Drawn whole once since it was added (the file's header, "Ready"). */
  ready: boolean;
  /** In the list of blocks waiting to be ready. */
  warming: boolean;
  /** A frame has listed it shown with its rows and meshes there, so its pipelines were asked for. */
  listed: boolean;
  /** The mark of the frame that listed it: its pipelines are made once the host's settled one reaches it (`corePipelines.ts`). */
  mark: number;
  /** Frames it waited, shown and made, for a mesh the core refused. */
  refused: number;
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

/** The first of `rows`' parts whose mesh's bytes are not handed to the core; -1: every one's are. */
function unsent(rows: Rows): number {
  for (let i = 0; i < rows.parts.length; i++) if (!rows.parts[i]!.draw.batch.mesh.sent) return i;
  return -1;
}

/** What a warning calls `add`'s cell. */
const nameOf = (add: StaticBlockAdd): string => `the static cell ${cellKeyText(add.cell, false)}`;

/** The model draw row `r` of `add` names. */
const modelOf = (add: StaticBlockAdd, r: number): string => add.assets[add.words[r * STATIC_ROW.WORDS + STATIC_ROW.ASSET]!] ?? "";

/** The model part `part` of `rows` (those of `add`) is a mesh of. */
function modelOfPart(add: StaticBlockAdd, rows: Rows, part: number): string {
  let r = 0;
  for (let left = part; left >= rows.sources[r]!.length; r++) left -= rows.sources[r]!.length;
  return modelOf(add, r);
}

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

/** The `fade` of `b`'s block rows by the selection `p` (the file's header, "Fade"). */
function fadeOf(b: Block, p: HlodProxies): number {
  if (b.cells !== p.cells) {
    b.cells = p.cells;
    b.cell = p.cells.get(b.add.cell) ?? -1;
  }
  const c = b.cell;
  if (c < 0 || c >= p.cellProxy.length) return 0;
  const h = p.cellProxy[c]!;
  if (h < 0 || h >= p.opacity.length) return b.ready ? 0 : WARM;
  const o = p.opacity[h]!;
  if (!(o > 0)) return b.ready ? 0 : WARM;
  if (!(o < 1) || !(p.cellFade[c]! > 0)) return HIDDEN;
  // the proxy's row, negated (`hlodRows.ts`: `1 - o` going out, `-o` coming in; without a target it comes in)
  return h < p.target.length && p.target[h] === 0 ? -Math.fround(1 - o) : o;
}

/** See the file's header. */
export class StaticBlockRows implements StaticBlockSink {
  private readonly blocks = new Map<StaticBlockId, Block>();
  private readonly list: Block[] = [];
  private readonly pending: Block[] = [];
  /** The blocks shown and not ready yet. */
  private readonly warming: Block[] = [];
  /** The cells each cause ({@link ROOM}, {@link WITHOUT}, {@link KEPT}) was said of: once each a World. */
  private readonly said = [new Set<number>(), new Set<number>(), new Set<number>()] as const;
  /** Drawables and block rows held (made or to be made). */
  private drawables = 0;
  /** The submeshes those draw: {@link partsHeld}. */
  private submeshes = 0;
  private blockRows = 0;
  /** The render origin the block rows' bounds were written for. */
  private readonly origin = new Float64Array(3);
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly casterRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly box = new Float32Array(6);
  /** `FieldRows.version` when the drawables were last told to the distance field. */
  private fieldVersion = 0;
  /** What the parts draw with, followed as their materials change. */
  private readonly draws: HeldDraws;
  /** The World's HLOD proxies, whose selection fades the cells (the file's header, "Fade"); null: none followed. */
  private proxies: HlodProxies | null = null;

  constructor(
    private readonly host: CoreHost,
    private readonly shared: StaticShared,
  ) {
    this.draws = new HeldDraws(shared);
  }

  /** The proxies of the World whose blocks these are (null: of none), before its blocks are offered. */
  follow(proxies: HlodProxies | null): void {
    this.proxies = proxies;
  }

  add(add: StaticBlockAdd): boolean {
    beginMeshLookups();
    try {
      const rows = this.rowsOf(add, this.drawables);
      if (rows === null) return false;
      const block: Block = { id: add.id, add, rows, next: null, kept: 0, shown: 0, fade: 0, cell: -1, cells: null, ready: false, warming: false, listed: false, mark: 0, refused: 0, dirty: true, queued: false, removed: false };
      this.blocks.set(block.id, block);
      this.list.push(block);
      this.queue(block);
      return true;
    } finally {
      endMeshLookups();
    }
  }

  /**
   * A model was loaded, or loaded again, or a project file changed (Q10: the look here is what loads a changed model):
   * each block that draws one whose meshes are others now is given rows of those, and draws the ones it has until they
   * are ready to draw ({@link write}). While a model loads, its blocks draw what they did; one that failed to load draws
   * nothing, as a renderer of it.
   */
  modelsChanged(): void {
    beginMeshLookups();
    try {
      for (let i = 0; i < this.list.length; i++) {
        const b = this.list[i]!;
        if (!this.reloaded(b.add, (b.next ?? b.rows).sources)) continue;
        const next = this.rowsOf(b.add, this.drawables - b.rows.parts.length);
        if (next === null) continue; // one still loads (looked at again when it has), or there is no room for it
        if (b.next !== null) this.freeRows(b.next);
        b.next = next;
        b.kept = 0;
        this.queue(b);
      }
    } finally {
      endMeshLookups();
    }
  }

  /**
   * Whether a draw row's model has other meshes than `sources`, those the row was made of (or loads: the asking
   * starts the load of a changed one). Asked of the meshes: no block is made again because some other model loaded (Q1).
   */
  private reloaded(add: StaticBlockAdd, sources: readonly (readonly ModelMesh[])[]): boolean {
    for (let r = 0; r < sources.length; r++) {
      if (!sameMeshes(meshesIfLoaded(modelOf(add, r)), sources[r]!)) return true;
    }
    return false;
  }

  /** `add`'s rows, held and still to be made; null while one of its models loads, or when they don't fit beside `held` drawables. */
  private rowsOf(add: StaticBlockAdd, held: number): Rows | null {
    const statics = (add.statics as CellStaticsSection | null) ?? null, sources: (readonly ModelMesh[])[] = [];
    let parts = 0;
    for (let r = 0; r < add.rows; r++) {
      const meshes = meshesIfLoaded(modelOf(add, r));
      if (!meshes) return null;
      sources.push(meshes);
      parts += meshes.length;
    }
    if (held + parts > STATIC_ROW_CAPACITY) {
      const n = (count: number): string => count.toLocaleString("en-US");
      this.say(ROOM, add, this.blocks.has(add.id) ? "draws its models as they were before one was loaded again" : "is not drawn, and its proxy stays where it has one", `it takes ${n(parts)} static rows beside the ${n(held)} held, and a World has room for ${n(STATIC_ROW_CAPACITY)}`);
      return null;
    }
    const rows: Rows = { parts: [], layers: [], matrices: new Float64Array(parts * 16), sources, made: false };
    for (let r = 0; r < add.rows; r++) this.addRow(rows, add, statics, r);
    this.drawables += rows.parts.length;
    this.submeshes += partsOf(rows);
    this.blockRows += rows.layers.length;
    // the table has no rows until it is asked for some (P13)
    this.host.reserve(STATIC_BLOCK.id, rows.layers.length);
    return rows;
  }

  show(id: StaticBlockId, layers: number): void {
    const b = this.blocks.get(id);
    if (!b || b.shown === layers) return;
    b.shown = layers;
    b.dirty = true;
    this.queue(b);
    if (b.ready || b.warming || layers === 0) return;
    b.warming = true;
    this.warming.push(b);
  }

  /** Warns once a cell of `cause`. */
  private say(cause: number, add: StaticBlockAdd, what: string, why: string): void {
    const said = this.said[cause]!;
    if (said.has(add.cell)) return;
    said.add(add.cell);
    console.warn(`[render] ${nameOf(add)} ${what}: ${why}`);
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
    return b !== undefined && b.shown !== 0 && b.ready;
  }

  /** The blocks shown and not ready, each a step nearer (the file's header, "Ready"). After the frame's block rows were written. */
  private warm(): void {
    const warming = this.warming, pipelines = corePipelines(this.host);
    let kept = 0, settled: number | undefined;
    for (let i = 0; i < warming.length; i++) {
      const b = warming[i]!;
      if (b.removed || b.shown === 0) {
        b.warming = b.listed = false;
        continue;
      }
      // another device since it was listed: its meshes are handed over again, and it waits for them as before (D36)
      if (b.listed && b.refused < REFUSED_FRAMES && unsent(b.rows) >= 0) b.listed = false;
      if (b.listed) {
        settled ??= pipelines.settled(); // (once a frame, whatever waits)
        b.ready = settled >= b.mark;
      } else if (b.rows.made) {
        const part = unsent(b.rows);
        // listed by this frame, whose draws ask for its pipelines
        b.listed = part < 0 || ++b.refused >= REFUSED_FRAMES;
        b.mark = pipelines.mark();
        if (b.listed && part >= 0) this.say(WITHOUT, b.add, `is drawn without a mesh of ${modelOfPart(b.add, b.rows, part)}`, `the core has refused it ${REFUSED_WHY}`);
      }
      if (b.ready) b.warming = false;
      else warming[kept++] = b;
    }
    warming.length = kept;
  }

  /** The material writer's answers moved (`MaterialRuns.version`), before {@link prepare}: each draw's batch is asked for again. */
  materialsChanged(): void {
    this.draws.follow();
  }

  /** Drawables and block rows the blocks hold (made or to be made). */
  get drawablesHeld(): number {
    return this.drawables;
  }
  /** The submeshes of those drawables' meshes, a drawable's each time: the rows they have in a caster list. */
  get partsHeld(): number {
    return this.submeshes;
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
    const field = fieldRowsOf(this.host).version;
    if (field !== this.fieldVersion) {
      // (D8c1) the global distance field has a use from now on: every drawable is told to it
      this.fieldVersion = field;
      for (let i = 0; i < this.list.length; i++) {
        this.writeMoved(this.list[i]!.rows, true);
        if (this.list[i]!.next !== null) this.writeMoved(this.list[i]!.next!, true);
      }
    }
    if (this.draws.advance()) {
      for (let i = 0; i < this.list.length; i++) {
        this.writeMoved(this.list[i]!.rows);
        if (this.list[i]!.next !== null) this.writeMoved(this.list[i]!.next!);
      }
      this.draws.settle();
    }
    this.fade();
    const pending = this.pending;
    let kept = 0;
    for (let i = 0; i < pending.length; i++) {
      const b = pending[i]!;
      if (b.removed) continue;
      const next = b.next;
      if (next !== null && (next.made ||= this.make(next))) {
        const part = unsent(next);
        if (part < 0) {
          this.freeRows(b.rows);
          b.rows = next;
          b.next = null;
          b.dirty = true;
          this.said[KEPT]!.delete(b.add.cell);
        } else if (++b.kept === REFUSED_FRAMES) this.say(KEPT, b.add, `draws ${modelOfPart(b.add, next, part)} as it was before it was loaded again`, `the core has refused its new mesh ${REFUSED_WHY}`);
      }
      if (b.next === null && !b.rows.made) b.rows.made = this.make(b.rows);
      if (b.rows.made && b.dirty) {
        this.writeLayers(b);
        b.dirty = false;
      }
      if (b.next === null && !b.dirty) b.queued = false;
      else pending[kept++] = b;
    }
    pending.length = kept;
    if (this.warming.length > 0) this.warm();
  }

  /** Each shown block's fade as the World's selection has it now; a block whose fade moved is written again. */
  private fade(): void {
    const p = this.proxies;
    // (a World that streams no HLOD proxies: every block whole, nothing walked)
    if (p === null || p.cells.size === 0) return;
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      if (b.shown === 0) continue; // (hidden: looked at in the frame that shows it, before it is written)
      const fade = fadeOf(b, p);
      if (fade === b.fade) continue;
      b.fade = fade;
      // (a block that waits is written by the frame's walk of those; one that does not has its rows, and nothing else
      // to write: no list grows in a frame of a fade)
      if (b.queued) b.dirty = true;
      else this.writeLayers(b);
    }
  }

  /** The drawables of `rows` whose draw was given another batch (`all`: every one), written again. */
  private writeMoved(rows: Rows, all = false): void {
    const parts = rows.parts;
    for (let i = 0; i < parts.length; i++) if ((all || parts[i]!.draw.moved) && parts[i]!.handle !== 0) this.writeDraw(parts[i]!);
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
    this.warming.length = 0;
    for (const cells of this.said) cells.clear();
    this.draws.forget();
    this.drawables = this.submeshes = this.blockRows = 0;
    this.proxies = null;
  }

  // --- rows ---------------------------------------------------------------------------------------------------------

  private addRow(block: Rows, add: StaticBlockAdd, statics: CellStaticsSection | null, r: number): void {
    const { words, assets } = add;
    const o = r * STATIC_ROW.WORDS;
    const mesh = modelOf(add, r), meshes = block.sources[r]!;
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
    // (K76) as a renderer that refuses decals: batches of its own, and never a cluster's
    if (flags & DRAW_FLAGS.NO_DECALS) batchFlags |= BATCH_FLAGS.REFUSES_DECALS;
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
    // with crossfade twins where a proxy can stand for the cell (the file's header, "Fade")
    const fades = this.proxies !== null && this.proxies.cells.size > 0;
    for (let i = 0; i < meshes.length; i++) {
      const src = meshes[i]!;
      const at = block.parts.length * 16;
      // world space, doubles: the core subtracts its render origin (`Transforms.writeWorld`)
      staticRowMatrix(add.floats, r, add.origin, ORIGIN, block.matrices, at);
      unionBox(meshBounds(src), block.matrices, at, box);
      const draw = this.draws.hold(src, meshes, paths, batchFlags, fades);
      block.parts.push({ draw, layer, flags: drawFlags, layerMask: (1 << renderLayer) >>> 0, role, casts, field: (flags & DRAW_FLAGS.NO_DISTANCE_FIELD) === 0, sortId: this.shared.sortId(), at, handle: 0 });
    }
  }

  /** Makes a block's rows that are missing; true once every one is made and written. */
  private make(b: Rows): boolean {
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
    d.setLevels(p.handle, this.levelRows, this.casterRows, batch.mesh.handle);
    d.setMaterials(p.handle, batch.run.handles[0]! & HANDLE_INDEX_MASK, batch.run.handles.length);
    if (p.field) fieldRowsOf(this.host).hold(p.handle, batch.mesh.handle, p.draw.src, p.draw.paths.mesh, batch.run.handles, true);
  }

  /** The block's rows of table 23: its layers shown or not, its bounds for the render origin. */
  private writeLayers(b: Block): void {
    const w = this.host.meshes, box = this.box, o = this.origin;
    const layers = b.rows.layers;
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i]!;
      for (let k = 0; k < 3; k++) {
        box[k] = l.bounds[k]! - o[k]!;
        box[3 + k] = l.bounds[3 + k]! - o[k]!;
      }
      const shown = (b.shown >>> l.layer) & 1;
      w.writeStaticBlock(l.handle, STATIC_BLOCK_FLAGS.LIVE, shown ? ALL_LAYERS : 0, b.fade, box, 0, b.add.cell, 0);
    }
  }

  private queue(b: Block): void {
    if (b.queued) return;
    b.queued = true;
    this.pending.push(b);
  }

  /** A block's rows given back, and the shared rows it held let go. */
  private free(b: Block): void {
    this.freeRows(b.rows);
    if (b.next !== null) this.freeRows(b.next);
    b.next = null;
    b.removed = true;
  }

  private freeRows(b: Rows): void {
    const host = this.host;
    for (let i = 0; i < b.parts.length; i++) {
      const p = b.parts[i]!;
      if (p.handle !== 0) {
        fieldRowsOf(host).drop(p.handle);
        host.drawables.release(p.handle);
      }
      p.handle = 0;
      this.draws.drop(p.draw);
    }
    for (let i = 0; i < b.layers.length; i++) {
      const l = b.layers[i]!;
      if (l.handle !== 0) host.free(STATIC_BLOCK.id, l.handle);
      l.handle = 0;
    }
    this.drawables -= b.parts.length;
    this.submeshes -= partsOf(b);
    this.blockRows -= b.layers.length;
  }
}
