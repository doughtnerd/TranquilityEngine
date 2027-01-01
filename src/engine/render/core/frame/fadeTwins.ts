/**
 * @internal The pipelines of a World's crossfades, asked for before anything fades (the register's K60). A pipeline is
 * made after the frame that first draws with it, so a level change whose crossfade twin nobody drew with yet, or an
 * impostor's card at its first use, would leave its side out of the picture until it is made. Static cells and HLOD
 * proxies have theirs made while their block fades with no pixel kept (`staticBlockRows.ts`, `hlodRows.ts`); a
 * renderer has no block, so its batches are given a row that does. Owned by `worldRows.ts`, whose batches they are.
 *
 * **A row a batch.** A batch that can fade (it has a crossfade twin, or is an impostor's card, its own twin) is handed
 * over when a renderer first resolves it ({@link FadeTwins.ask}). Once its rows are made and its mesh is in the core it
 * gets one drawable, at that renderer's place, of one static block shared by all of them, whose fade keeps no pixel:
 * the batch stage lists it in the twin (rule 4), so every view, and every shadow map it stands in while its batch
 * casts, asks for the twin's pipeline and for the one without the fade beside it, and nothing of it is seen. When the
 * core has made what it was asked for (`corePipelines.ts`: in a worker too), the row is given back, and the block with
 * the last of them.
 *
 * **Asked again** when what a pipeline follows from moved: another device ({@link FadeTwins.again}), or a material
 * row's textures or code (a texture that arrived after the batch was made is another variant).
 *
 * **Not covered:** a shadow map the renderer that first resolved the batch does not stand in, and a mirrored renderer's
 * variant where that one is not mirrored: those are asked for by the first fade that needs them.
 *
 * A steady frame compares a few words a material run whose batches fade, writes nothing and allocates nothing.
 */
import { BATCH_FLAGS, DRAWABLE_FLAGS, MATERIAL, OCCLUSION_ROLE_NONE, STATIC_BLOCK, STATIC_BLOCK_FLAGS, type TableViews } from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import { corePipelines } from "../corePipelines";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../MeshWriter";
import { submeshRows } from "../../../scene/modelRows";
import type { ModelMesh } from "../../../scene/models";
import type { StaticBatch } from "./heldDraws";

/** The fade that lists a row in its batch's twin and keeps none of its pixels (`hlodRows.ts`' `WARMING`). */
const NO_PIXEL = -1e-6;
const ALL_LAYERS = 0xffffffff;
/** The block's bounds: no stage reads them, and its rows stand anywhere. */
const NO_BOUNDS = new Float32Array(6);
/** The frames a row is listed in before it waits: the first on a device makes the layouts the passes' keys are made of, and asks for none. */
const LISTED = 2;
/** The words of a material row a pipeline's variant follows from, beside those a run is keyed by. */
const WORDS = 11;

/** A batch that can fade, as `worldRows.ts` holds it. */
export interface FadingBatch extends StaticBatch {
  /** Bits of `BATCH_FLAGS`. */
  readonly flags: number;
  readonly mesh: StaticBatch["mesh"] & { readonly src: ModelMesh };
}

/** A material run some batch draws with here, and what its rows held when its pipelines were last asked for. */
interface Watched {
  readonly run: FadingBatch["run"];
  readonly asked: Asked[];
  words: Uint32Array;
}

/** A batch handed over. */
interface Asked {
  readonly batch: FadingBatch;
  readonly watched: Watched;
  /** Where its row stands: the world matrix, in doubles. */
  readonly matrix: Float64Array;
  readonly sortId: number;
  /** Its row, while it asks (0: none). */
  handle: number;
  /** In the list of those that ask. */
  asking: boolean;
  /** The frames that listed its row with its mesh there, up to {@link LISTED}; the last one's mark (`corePipelines.ts`). */
  listed: number;
  mark: number;
  /** Its batch went. */
  gone: boolean;
}

/** See the file's header. One a World's rows. */
export class FadeTwins {
  private readonly byBatch = new Map<FadingBatch, Asked>();
  private readonly watched: Watched[] = [];
  private readonly asking: Asked[] = [];
  /** The block every row here is of (0: none made). */
  private block = 0;
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly casterRows = new Uint32Array(DRAWABLE_LEVELS);

  constructor(private readonly host: CoreHost) {}

  /** The drawable rows held or about to be made. */
  get rows(): number {
    return this.asking.length;
  }

  /** The rows those have in a caster list: one a submesh. */
  get parts(): number {
    let parts = 0;
    for (let i = 0; i < this.asking.length; i++) parts += submeshRows(this.asking[i]!.batch.mesh.src);
    return parts;
  }

  /** `batch` can fade from now on; the renderer that draws it stands at `world` (16 doubles from `at`). Again: nothing. */
  ask(batch: FadingBatch, world: ArrayLike<number>, at: number, sortId: number): void {
    if (this.byBatch.has(batch)) return;
    const matrix = new Float64Array(16);
    for (let i = 0; i < 16; i++) matrix[i] = world[at + i]!;
    let watched = this.watched.find((w) => w.run === batch.run);
    if (watched === undefined) this.watched.push((watched = { run: batch.run, asked: [], words: new Uint32Array(0) }));
    const asked: Asked = { batch, watched, matrix, sortId, handle: 0, asking: false, listed: 0, mark: 0, gone: false };
    watched.asked.push(asked);
    this.byBatch.set(batch, asked);
    this.start(asked);
  }

  /** `batch`'s rows are about to be freed. */
  forgetBatch(batch: FadingBatch): void {
    const asked = this.byBatch.get(batch);
    if (asked === undefined) return;
    this.byBatch.delete(batch);
    asked.gone = true;
    this.giveBack(asked);
    const watched = asked.watched;
    watched.asked.splice(watched.asked.indexOf(asked), 1);
    if (watched.asked.length === 0) this.watched.splice(this.watched.indexOf(watched), 1);
  }

  /** The core is on another device, which has none of the pipelines. */
  again(): void {
    for (let i = 0; i < this.watched.length; i++) this.startAll(this.watched[i]!);
  }

  /** Room for the block, beside the rows of the World's own (after `staticBlockRows.ts` and `hlodRows.ts` said theirs). */
  prepare(capacities: FrameCapacities): void {
    if (this.asking.length === 0) return;
    capacities.staticBlocks = (capacities.staticBlocks ?? 0) + 1;
    // (the table has no rows until it is asked for some)
    if (this.block === 0) this.host.reserve(STATIC_BLOCK.id, 1);
  }

  /** The rows made where they can be, and given back where the core has made what they asked for. After the batches' writes. */
  write(): void {
    for (let i = 0; i < this.watched.length; i++) this.look(this.watched[i]!);
    const asking = this.asking;
    if (asking.length === 0) return;
    const pipelines = corePipelines(this.host);
    let kept = 0, settled: number | undefined;
    for (let i = 0; i < asking.length; i++) {
      const a = asking[i]!;
      if (a.gone) continue;
      if (!a.batch.mesh.sent) a.listed = 0;
      else if (a.listed === LISTED) {
        settled ??= pipelines.settled(); // (once a frame, whatever waits)
        if (settled >= a.mark) {
          this.giveBack(a);
          a.asking = false;
          a.listed = 0;
          continue;
        }
      } else if (this.make(a)) {
        a.listed++;
        a.mark = pipelines.mark();
      }
      asking[kept++] = a;
    }
    asking.length = kept;
    if (kept === 0 && this.block !== 0) {
      this.host.free(STATIC_BLOCK.id, this.block);
      this.block = 0;
    }
  }

  /** Every row given back (the World goes). */
  release(): void {
    for (let i = 0; i < this.asking.length; i++) this.giveBack(this.asking[i]!);
    if (this.block !== 0) this.host.free(STATIC_BLOCK.id, this.block);
    this.forget();
  }

  /** Everything forgotten without a call (the core's rows went with it). */
  forget(): void {
    this.byBatch.clear();
    this.watched.length = this.asking.length = this.block = 0;
  }

  private start(a: Asked): void {
    a.listed = 0;
    if (a.asking) return;
    a.asking = true;
    this.asking.push(a);
  }

  private startAll(watched: Watched): void {
    for (let i = 0; i < watched.asked.length; i++) this.start(watched.asked[i]!);
  }

  /** Has `watched`'s batches ask again when its material rows hold other textures or code than when they last did. */
  private look(watched: Watched): void {
    const handles = watched.run.handles;
    if (handles.length === 0) return;
    if (watched.words.length !== handles.length * WORDS) watched.words = new Uint32Array(handles.length * WORDS);
    const t = this.host.table(MATERIAL), words = watched.words;
    let moved = false;
    for (let j = 0; j < handles.length; j++) {
      const row = handles[j]! & HANDLE_INDEX_MASK;
      for (let k = 0; k < WORDS; k++) {
        const word = wordOf(t, row, k) >>> 0;
        if (words[j * WORDS + k] === word) continue;
        words[j * WORDS + k] = word;
        moved = true;
      }
    }
    if (moved) this.startAll(watched);
  }

  /** Makes `a`'s row, where it has none; false while the core has no room for it. */
  private make(a: Asked): boolean {
    if (a.handle !== 0) return true;
    const host = this.host, d = host.drawables, batch = a.batch;
    if (batch.handle === 0 || batch.run.handles.length === 0) return false;
    if (this.block === 0) {
      if ((this.block = host.alloc(STATIC_BLOCK.id)) === 0) return false;
      host.meshes.writeStaticBlock(this.block, STATIC_BLOCK_FLAGS.LIVE, ALL_LAYERS, NO_PIXEL, NO_BOUNDS, 0, 0, 0);
    }
    if ((a.handle = d.create(0)) === 0) return false;
    const row = batch.handle & HANDLE_INDEX_MASK, casts = (batch.flags & BATCH_FLAGS.CAST_SHADOW) !== 0;
    this.levelRows.fill(row);
    this.casterRows.fill(casts ? row : 0);
    d.setLevels(a.handle, this.levelRows, this.casterRows, batch.mesh.handle);
    d.setMaterials(a.handle, batch.run.handles[0]! & HANDLE_INDEX_MASK, batch.run.handles.length);
    d.setFlags(a.handle, DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | (casts ? DRAWABLE_FLAGS.CAST_SHADOW : 0), ALL_LAYERS, NO_VIS_SLOT, a.sortId, 0, 0);
    d.setOcclusion(a.handle, OCCLUSION_ROLE_NONE, 0);
    host.meshes.setBlock(a.handle, this.block & HANDLE_INDEX_MASK);
    host.transforms.writeWorld(a.handle, a.matrix, 0);
    return true;
  }

  private giveBack(a: Asked): void {
    if (a.handle !== 0) this.host.drawables.release(a.handle);
    a.handle = 0;
  }
}

/** Word `k` of material row `row` ({@link WORDS}): its maps, its code, how it is composed. */
function wordOf(t: TableViews<typeof MATERIAL>,row: number, k: number): number {
  switch (k) {
    case 0:
      return t.baseColorTexture[row]!;
    case 1:
      return t.normalTexture[row]!;
    case 2:
      return t.metalRoughTexture[row]!;
    case 3:
      return t.emissiveTexture[row]!;
    case 4:
      return t.surfaceFlags[row]!;
    case 5:
      return t.shader[row]!;
    case 6:
      return t.shadingModel[row]!;
    case 7:
    case 8:
      return t.features[row * 2 + k - 7]!;
    default:
      return t.keywords[row * 2 + k - 9]!;
  }
}
