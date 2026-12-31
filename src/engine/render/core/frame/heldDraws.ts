/**
 * @internal The batches the rows that are not renderers' draw with (a static block's rows, `staticBlockRows.ts`; an
 * HLOD proxy's, `hlodRows.ts`), kept in step with their materials (the correctness reviews' H1). Whether a batch is
 * blended, and which material rows it names, follow from its material files, which may load after the cell or the proxy
 * did, be changed on disk or be changed by a script. A renderer is resolved again then (`worldRows.ts`); these rows
 * have no renderer, so what each was made from is kept here, once for all the rows that draw the same: a cell of
 * thousands of rows names a few draws.
 *
 * **The steps.** {@link HeldDraws.follow} when the material writer's answers moved (`MaterialRuns.version`), before the
 * frame's rows are counted: each draw asks for its batch again, and one that is given another waits with it.
 * {@link HeldDraws.advance} between `frame_begin` and `plan`, after the shared rows were written: a waiting draw whose
 * new batch has its rows takes it and is marked {@link HeldDraw.moved}; the caller writes the drawables of those draws
 * again and calls {@link HeldDraws.settle}, which lets the old batches go. So a drawable never names a freed row, and
 * one whose new batch has no room yet draws as it did. A frame in which no material moved does neither.
 */
import type { ModelMesh } from "../../../scene/models";
import type { MeshRenderer } from "../../meshRenderer";

/**
 * What such a row draws as the slot rule reads it (`MaterialRuns.slotPath`): a renderer's `mesh` (the model, whose
 * import settings map its surfaces to materials; "" for meshes of no asset), `material` and `materials`.
 */
export interface StaticPaths {
  readonly mesh: string;
  readonly material: string;
  readonly materials: readonly string[];
}

/** What the material port reads of a renderer to resolve its slots. */
export type SlotSource = Pick<MeshRenderer, "mesh" | "material" | "materials" | "_materialProperties" | "_slotMaterialProperties" | "_drawMaterial">;
const NO_PROPERTIES: MeshRenderer["_materialProperties"] = new Map();
const NO_SLOT_PROPERTIES: MeshRenderer["_slotMaterialProperties"] = new Map();
const noMaterial = (): null => null;

/** Such a row's paths as the material port reads a renderer: one with no override and no script Material (H2). */
export const slotSource = ({ mesh, material, materials }: StaticPaths): SlotSource => ({
  mesh,
  material,
  materials: materials as string[],
  _materialProperties: NO_PROPERTIES,
  _slotMaterialProperties: NO_SLOT_PROPERTIES,
  _drawMaterial: noMaterial,
});

/** A shared batch row, as such rows read it. */
export interface StaticBatch {
  readonly handle: number;
  readonly mesh: { readonly handle: number; readonly sent: boolean };
  /** Its material rows, and whether each hides all that is behind it (none is blended, cut out or glass). */
  readonly run: { readonly handles: readonly number[]; readonly opaque: boolean };
}

/** The World's shared rows (`worldRows.ts`). */
export interface StaticShared {
  /**
   * The batch model mesh `src` (of the model whose meshes are `meshes`) draws with, its slots resolved from `paths`,
   * under the batch flags `flags` (`LIVE | THIN` and the shadow bits; the writer adds `GPU_CULLED` unless a material
   * blends): held for the caller, made where missing (its rows are written by the shared writer's frame). `fades`:
   * with its crossfade twin (`BATCH_FLAGS.FADE`), for drawables whose block fades (HLOD proxies).
   */
  hold(src: ModelMesh, meshes: readonly ModelMesh[], paths: StaticPaths, flags: number, fades: boolean): StaticBatch;
  /** Lets go of a batch {@link hold} gave. */
  drop(batch: StaticBatch): void;
  /** A new drawable's `sort_id`, from the same count the renderers' come from. */
  sortId(): number;
}

/** One draw: a model mesh with a row's materials under its flags, held once for every row that draws it. */
export interface HeldDraw {
  /** The model mesh it draws, and what its slots are resolved from. */
  readonly src: ModelMesh;
  readonly paths: StaticPaths;
  /** The batch its drawables name. */
  readonly batch: StaticBatch;
  /** Between {@link HeldDraws.advance} and {@link HeldDraws.settle}: `batch` is another than the drawables were written with. */
  readonly moved: boolean;
}

interface Held extends HeldDraw {
  readonly meshes: readonly ModelMesh[];
  readonly flags: number;
  readonly fades: boolean;
  readonly key: string;
  batch: StaticBatch;
  /** The batch it draws with once that batch has its rows; null while `batch` is the one its materials ask for. */
  next: StaticBatch | null;
  moved: boolean;
  users: number;
}

/** See the file's header. */
export class HeldDraws {
  private readonly bySource = new Map<ModelMesh, Map<string, Held>>();
  /** The draws waiting for a batch's rows, and the batches the moved ones drew with. */
  private readonly waiting: Held[] = [];
  private readonly left: StaticBatch[] = [];

  constructor(private readonly shared: StaticShared) {}

  /** The draw of `src` as {@link StaticShared.hold} takes it, held once more. */
  hold(src: ModelMesh, meshes: readonly ModelMesh[], paths: StaticPaths, flags: number, fades: boolean): HeldDraw {
    let byKey = this.bySource.get(src);
    if (byKey === undefined) this.bySource.set(src, (byKey = new Map()));
    const key = `${flags}|${fades ? 1 : 0}|${paths.mesh}\u0000${paths.material}\u0000${paths.materials.join("\u0000")}`;
    let draw = byKey.get(key);
    if (draw === undefined) {
      draw = { src, meshes, paths, flags, fades, key, batch: this.shared.hold(src, meshes, paths, flags, fades), next: null, moved: false, users: 0 };
      byKey.set(key, draw);
    }
    draw.users++;
    return draw;
  }

  /** Lets go of a draw {@link hold} gave: its batches go with its last user. */
  drop(held: HeldDraw): void {
    const draw = held as Held;
    if (--draw.users > 0) return;
    const byKey = this.bySource.get(draw.src);
    if (byKey?.get(draw.key) !== draw) return;
    byKey.delete(draw.key);
    if (byKey.size === 0) this.bySource.delete(draw.src);
    this.shared.drop(draw.batch);
    if (draw.next !== null) this.wait(draw, null);
  }

  /** The material writer's answers moved: each draw's batch asked for again. */
  follow(): void {
    for (const byKey of this.bySource.values()) {
      for (const draw of byKey.values()) {
        const batch = this.shared.hold(draw.src, draw.meshes, draw.paths, draw.flags, draw.fades);
        if (batch === (draw.next ?? draw.batch)) this.shared.drop(batch);
        else if (batch === draw.batch) {
          this.shared.drop(batch);
          this.wait(draw, null); // back to what it draws with
        } else this.wait(draw, batch);
      }
    }
  }

  /** The waiting draws whose new batch has its rows take it. True when one did: its drawables are to be written again. */
  advance(): boolean {
    const waiting = this.waiting;
    let kept = 0;
    for (let i = 0; i < waiting.length; i++) {
      const draw = waiting[i]!, next = draw.next!;
      if (next.handle === 0 || next.run.handles.length === 0) {
        waiting[kept++] = draw;
        continue;
      }
      this.left.push(draw.batch);
      draw.batch = next;
      draw.next = null;
      draw.moved = true;
    }
    const moved = kept !== waiting.length;
    waiting.length = kept;
    return moved;
  }

  /** The drawables of the draws that moved were written: the batches they drew with are let go. */
  settle(): void {
    for (const byKey of this.bySource.values()) for (const draw of byKey.values()) draw.moved = false;
    for (let i = 0; i < this.left.length; i++) this.shared.drop(this.left[i]!);
    this.left.length = 0;
  }

  /** Every draw forgotten without a call (the shared rows went with them). */
  forget(): void {
    this.bySource.clear();
    this.waiting.length = this.left.length = 0;
  }

  /** `draw` waits for `batch` (null: for none), and no longer for the batch it waited for. */
  private wait(draw: Held, batch: StaticBatch | null): void {
    const before = draw.next;
    draw.next = batch;
    if (before === null) this.waiting.push(draw);
    else {
      this.shared.drop(before);
      if (batch === null) this.waiting.splice(this.waiting.indexOf(draw), 1);
    }
  }
}
