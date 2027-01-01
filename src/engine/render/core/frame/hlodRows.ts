/**
 * @internal A World's HLOD proxies on the core frame (task D24; ADR 0786 §2.3, §2.4; ruling R110): each decoded proxy
 * of `hlodProxiesOf(world)` as one static block row (table 23, flagged `PROXY`) and a drawable a mesh of its baked
 * model, of the mesh kinds, as `render/babylon/hlodProxies.ts` makes them into Babylon meshes. Owned by
 * `worldRows.ts`, which hands it the shared rows (`StaticShared`, as `staticBlockRows.ts`).
 *
 * **The block row** carries what the selection decides each frame, so a crossfade writes one row a proxy and never a
 * drawable: `layer_mask` every layer while the proxy's opacity `o` is above 0, else 0 (hidden); `fade` while it is below
 * 1, 0 whole (the batch's rule 4 then lists its drawables in their batches' crossfade twins with that value; occlusion
 * takes the proxy as an occluder only whole); `caster_texel` its header's (`casterTexel`: it casts into the cascades at
 * least that coarse); its world bounds less the render origin. `fade` is signed as `inst_fade` is: `-o` for a proxy
 * dissolving in, which keeps the pixels whose rank in the 4 × 4 pattern is under 16 · o, and `1 - o` for one dissolving
 * out (`HlodProxies.target` 0), which keeps the ranks from 16 · (1 - o) up. So a proxy at `o` and the finer ones that
 * replace it at `1 - o` share no pixel and leave none out.
 *
 * **When a proxy may stand in** (`HlodProxies.drawable`, which the rows answer for their World): once its rows are made,
 * its meshes' bytes are in the core, and the pipelines its first draw asks for are made. For the last, a proxy still
 * hidden is listed at {@link WARMING}, a fade that keeps no pixel, until the core has no pipeline pending (of a core in a
 * worker: until it answered so of a frame that listed the proxy, `corePipelines.ts`). Until then
 * the selection leaves the cell, or the coarser proxy, drawn.
 *
 * **Occlusion** (ADR 0786 §2.4; `layouts.md` §12, `occlusion_role` 4; as `OcclusionPass.gatherProxyOccluders`): each
 * mesh's drawable names an occluder declared through an `Occluders` writer (one of its own, or the World's shared one
 * when given): the mesh's occluder geometry (`occluderGeometry`: its generated stand-in, else its own triangles up to
 * 512), its model-space box, while what it draws with is opaque (its material rows, as they are drawn). A mesh with no
 * geometry, or not opaque, names none. The core then takes it as an occluder whatever its width, only while its block
 * is whole (`fade` 0): never while it dissolves and the cell's own objects fade in.
 *
 * **Materials that change** (`heldDraws.ts`, {@link HlodRows.materialsChanged}): a merged proxy's material file loaded
 * after it was decoded, or changed, gives its drawable the batch a renderer's would have, and it occludes or not by
 * what it draws with then.
 *
 * **The drawables**: flagged live, visible, occludable, casting, receiving and `FADE`; occlusion role `PROXY`; on
 * layer 0 (a proxy is a node of no layer); their batches have crossfade twins; owner 0; their world matrix the proxy's
 * origin (its meshes are relative to it), in doubles. A merged proxy's mesh draws its material asset (the header's
 * `materials`); an approximate proxy's one mesh draws its model's own surface, the baked material, through the
 * material rows' model-surface path: the albedo atlas as `baseColorTexture`, the ORM atlas as `metalRoughTexture`
 * (glTF's packing: roughness G, metalness B), the emissive atlas as `emissiveTexture` times `emissiveScale`, and the
 * normal atlas as `normalTexture`, in object space (`SurfaceInfo.normalMapSpace`, which the material row says as
 * `SURFACE_FLAGS.NORMAL_MAP_OBJECT_SPACE`): the detail the simplification took from the mesh. Babylon's proxy binds no
 * normal atlas (`babylon/hlodProxies.ts`), so the two renderers differ there. Not bound (task D24b, reported): the
 * ORM's occlusion (R), which the material table has no column for.
 *
 * A steady frame reads each proxy's opacity and direction and writes the block rows whose fade moved. Allocates only when a
 * proxy is decoded or dropped (`HlodProxies.version`).
 */
import type { World } from "../../../core/World";
import { submeshRows } from "../../../scene/modelRows";
import type { ModelMesh } from "../../../scene/models";
import { hlodProxiesOf, type HlodProxies, type HlodProxyDecoded } from "../../hlod/proxies";
import { BATCH_FLAGS, DRAWABLE_FLAGS, OCCLUSION_ROLE_PROXY, STATIC_BLOCK, STATIC_BLOCK_FLAGS } from "../abi";
import { meshBounds } from "../../visibility/bounds";
import { occluderGeometry } from "../../visibility/occlusion/occluders";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import { corePipelines } from "../corePipelines";
import { DRAWABLE_LEVELS, HANDLE_INDEX_MASK, NO_VIS_SLOT } from "../MeshWriter";
import { Occluders } from "../Occluders";
import { fieldRowsOf } from "./distanceFieldRows";
import { HeldDraws, type HeldDraw, type StaticShared } from "./heldDraws";

const ALL_LAYERS = 0xffffffff;
const NO_PATHS: readonly string[] = [];
const DRAW_FLAGS = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.OCCLUDABLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.RECEIVE_SHADOW | DRAWABLE_FLAGS.FADE;
const BATCH_BITS = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW;

/**
 * An approximate proxy's mesh as the core draws it: its surfaces say their normal atlas is in object space
 * (`HlodBakedMaterial.normalSpace`: the cell's axes, which are the proxy's own). Made once a decode; its vertex arrays
 * are the mesh's own.
 */
function withObjectNormals(mesh: ModelMesh): ModelMesh {
  return { ...mesh, surfaces: mesh.surfaces.map((s) => (s.normalMap ? { ...s, normalMapSpace: "object" as const } : s)) };
}

/** The fade of a proxy listed only so its pipelines are asked for: an incoming one that keeps none of the 16 ranks. */
const WARMING = -1e-6;

/** How far a proxy is from drawing: its meshes on their way, listed at {@link WARMING}, drawable. */
const enum Stage {
  Sending,
  Warming,
  Drawable,
}

/** A proxy mesh's occluder owner: the drawable that names it (0 until made). */
interface ProxyOccluder {
  handle: number;
}

/** One decoded proxy's rows. */
interface Entry {
  readonly proxy: HlodProxyDecoded;
  readonly draws: HeldDraw[];
  readonly handles: number[];
  /** Each mesh's occluder owner, or null for a mesh that occludes with nothing. */
  readonly occluders: (ProxyOccluder | null)[];
  readonly sortIds: number[];
  /** The proxy's origin as a world matrix (doubles). */
  readonly matrix: Float64Array;
  block: number;
  /** Every row made and written. */
  made: boolean;
  stage: Stage;
  /** The mark of the frame that first listed it, once {@link Stage.Warming} (`corePipelines.ts`). */
  mark: number;
  /** Whether its block row was last written shown, and the fade it was written with (NaN: never written). */
  shown: boolean;
  fade: number;
}

/** See the file's header. */
export class HlodRows {
  private readonly entries: (Entry | null)[] = [];
  private proxies: HlodProxies | null = null;
  private version = -1;
  private drawables = 0;
  /** The submeshes those draw: {@link partsHeld}. */
  private submeshes = 0;
  private blockRows = 0;
  /** The render origin the block rows were written for. */
  private readonly origin = new Float64Array(3);
  private originMoved = false;
  /** `FieldRows.version` when the drawables were last told to the distance field. */
  private fieldVersion = 0;
  private readonly levelRows = new Uint32Array(DRAWABLE_LEVELS);
  private readonly box = new Float32Array(6);
  private readonly occluders: Occluders;
  /** The writer is this one's own (a new core declares everything again): not the World's shared one. */
  private readonly ownsOccluders: boolean;
  /** What the drawables draw with, followed as their materials change. */
  private readonly draws: HeldDraws;
  /** A drawable names its occluder once the core holds it. */
  private readonly declared = (owner: object, id: number): void => {
    const handle = (owner as ProxyOccluder).handle;
    if (handle !== 0) this.host.drawables.setOcclusion(handle, OCCLUSION_ROLE_PROXY, id);
  };

  /** `HlodProxies.drawable` for the World's proxies. */
  private readonly drawable = (hlod: number): boolean => {
    const e = this.entries[hlod];
    return e != null && e.stage === Stage.Drawable && e.proxy === this.proxies!.decoded[hlod];
  };

  constructor(
    private readonly host: CoreHost,
    private readonly shared: StaticShared,
    occluders?: Occluders,
  ) {
    this.occluders = occluders ?? new Occluders();
    this.ownsOccluders = occluders === undefined;
    this.draws = new HeldDraws(shared);
  }

  /** The World's proxies as they were decoded or dropped since the last call. */
  sync(world: World): void {
    const proxies = hlodProxiesOf(world);
    if (proxies !== this.proxies) {
      this.release();
      this.proxies = proxies;
      this.version = -1;
    }
    proxies.drawable ??= this.drawable;
    if (proxies.version === this.version) return;
    this.version = proxies.version;
    const decoded = proxies.decoded, entries = this.entries;
    for (let h = decoded.length; h < entries.length; h++) this.free(h);
    if (entries.length > decoded.length) entries.length = decoded.length;
    for (let h = 0; h < decoded.length; h++) {
      const proxy = decoded[h] ?? null;
      if ((entries[h]?.proxy ?? null) === proxy) continue;
      this.free(h);
      entries[h] = proxy === null ? null : this.hold(proxy);
    }
  }

  /** The material writer's answers moved (`MaterialRuns.version`), before {@link prepare}: each draw's batch is asked for again. */
  materialsChanged(): void {
    this.draws.follow();
  }

  /** The drawables of the proxies held, made or not. */
  get drawablesHeld(): number {
    return this.drawables;
  }

  /** The submeshes of those drawables' meshes: the rows they have in a caster list. */
  get partsHeld(): number {
    return this.submeshes;
  }

  /** Room for the rows held: the drawables (beside `others`) and the block rows (beside `otherBlocks`). */
  prepare(capacities: FrameCapacities, others: number, otherBlocks: number, origin: ArrayLike<number>): void {
    capacities.drawables = Math.max(capacities.drawables, others + this.drawables);
    capacities.staticBlocks = Math.max(capacities.staticBlocks ?? 0, otherBlocks + this.blockRows);
    // the occlusion stage, and the arena room the declarations waiting need (the last proxies' given back among them)
    if (this.drawables > 0) this.occluders.request(this.host);
    this.occluders.prepare(capacities);
    const o = this.origin;
    if (origin[0] !== o[0] || origin[1] !== o[1] || origin[2] !== o[2]) {
      o[0] = origin[0]!;
      o[1] = origin[1]!;
      o[2] = origin[2]!;
      this.originMoved = true;
    }
  }

  /** The proxies' rows made where missing, and each block row whose fade moved written. */
  write(): void {
    const entries = this.entries, opacity = this.proxies?.opacity, target = this.proxies?.target;
    const field = fieldRowsOf(this.host).version;
    if (field !== this.fieldVersion) {
      // (D8c1) the global distance field has a use from now on: every drawable is told to it
      this.fieldVersion = field;
      for (const e of entries) if (e) for (let i = 0; i < e.draws.length; i++) if (e.handles[i] !== 0) this.writeDraw(e.handles[i]!, e.draws[i]!);
    }
    const moved = this.originMoved;
    this.originMoved = false;
    if (this.draws.advance()) {
      for (const e of entries) {
        if (!e) continue;
        for (let i = 0; i < e.draws.length; i++) {
          if (!e.draws[i]!.moved) continue;
          if (e.handles[i] !== 0) this.writeDraw(e.handles[i]!, e.draws[i]!);
          this.occlude(e, i);
        }
      }
      this.draws.settle();
    }
    for (let h = 0; h < entries.length; h++) {
      const e = entries[h];
      if (!e) continue;
      if (!e.made && !(e.made = this.make(e))) continue;
      if (e.stage !== Stage.Drawable) this.advance(e);
      const o = opacity !== undefined && h < opacity.length ? opacity[h]! : 0;
      const warming = o <= 0 && e.stage === Stage.Warming;
      // without a target (nothing selects) a proxy counts as coming in
      const out = target !== undefined && h < target.length && target[h] === 0;
      const shown = o > 0 || warming, fade = warming ? WARMING : o > 0 && o < 1 ? Math.fround(out ? 1 - o : -o) : 0;
      if (shown === e.shown && fade === e.fade && !moved) continue;
      e.shown = shown;
      e.fade = fade;
      this.writeBlock(e);
    }
    // the occluders waiting, after the drawables that name them were made
    if (this.drawables > 0 || this.occluders.pending) this.occluders.flush(this.host, this.declared);
  }

  /** Every proxy's rows given back (the World goes). */
  release(): void {
    for (let h = 0; h < this.entries.length; h++) this.free(h);
    this.clear();
  }

  /** Every proxy forgotten without a call (the core's rows went with it, and its occluders). */
  forget(): void {
    this.clear();
    if (this.ownsOccluders) this.occluders.reset();
  }

  private clear(): void {
    if (this.proxies?.drawable === this.drawable) this.proxies.drawable = null;
    this.entries.length = 0;
    this.draws.forget();
    this.proxies = null;
    this.version = -1;
    this.drawables = this.submeshes = this.blockRows = 0;
  }

  private hold(proxy: HlodProxyDecoded): Entry {
    const { header, meshes } = proxy;
    const approximate = header.baked !== undefined;
    const draws: HeldDraw[] = [], handles: number[] = [], sortIds: number[] = [], occluders: (ProxyOccluder | null)[] = [];
    // the meshes as drawn: the normal atlas said to be in object space (see the file's header)
    const drawn = header.baked?.normalSpace === "object" ? meshes.map(withObjectNormals) : meshes;
    for (let i = 0; i < meshes.length; i++) {
      const material = approximate ? "" : (header.materials[i] ?? "");
      // (a proxy's meshes are of no model asset: no import settings map their surfaces)
      draws.push(this.draws.hold(drawn[i]!, drawn, { mesh: "", material, materials: NO_PATHS }, BATCH_BITS, true));
      handles.push(0);
      sortIds.push(this.shared.sortId());
      occluders.push(null);
    }
    const matrix = new Float64Array(16);
    matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1;
    matrix[12] = header.origin[0];
    matrix[13] = header.origin[1];
    matrix[14] = header.origin[2];
    this.drawables += meshes.length;
    for (let i = 0; i < meshes.length; i++) this.submeshes += submeshRows(meshes[i]!);
    this.blockRows++;
    this.host.reserve(STATIC_BLOCK.id, 1); // the table has no rows until it is asked for some (P13)
    const entry: Entry = { proxy, draws, handles, occluders, sortIds, matrix, block: 0, made: false, stage: Stage.Sending, mark: 0, shown: false, fade: NaN };
    for (let i = 0; i < meshes.length; i++) this.occlude(entry, i);
    return entry;
  }

  /** Proxy mesh `i` occludes with its geometry while what it draws with is opaque: its occluder declared, or given back. */
  private occlude(e: Entry, i: number): void {
    const mesh = e.proxy.meshes[i]!, geometry = e.draws[i]!.batch.run.opaque ? occluderGeometry(mesh) : null, owner = e.occluders[i]!;
    if (geometry !== null && owner === null) {
      const made: ProxyOccluder = { handle: e.handles[i]! };
      this.occluders.occluder(made, [geometry], meshBounds(mesh), true);
      e.occluders[i] = made;
    } else if (geometry === null && owner !== null) {
      if (owner.handle !== 0) this.host.drawables.setOcclusion(owner.handle, OCCLUSION_ROLE_PROXY, 0);
      owner.handle = 0;
      this.occluders.release(owner);
      e.occluders[i] = null;
    }
  }

  /** A made proxy one step nearer to drawing (the file's header, "When a proxy may stand in"). */
  private advance(e: Entry): void {
    // (warming too: another device since has every mesh handed over again, and may refuse it: D36)
    for (let i = 0; i < e.draws.length; i++) if (!e.draws[i]!.batch.mesh.sent) return void (e.stage = Stage.Sending);
    if (e.stage === Stage.Sending) {
      e.stage = Stage.Warming; // listed by this frame, whose draws ask for its pipelines
      e.mark = corePipelines(this.host).mark();
    } else if (corePipelines(this.host).settled() >= e.mark) e.stage = Stage.Drawable;
  }

  private make(e: Entry): boolean {
    const host = this.host, d = host.drawables;
    if (e.block === 0 && (e.block = host.alloc(STATIC_BLOCK.id)) === 0) return false;
    let done = true;
    for (let i = 0; i < e.draws.length; i++) {
      if (e.handles[i] !== 0) continue;
      const batch = e.draws[i]!.batch;
      if (batch.handle === 0 || batch.run.handles.length === 0) {
        done = false;
        continue;
      }
      const handle = d.create(0);
      if (handle === 0) {
        done = false;
        continue;
      }
      e.handles[i] = handle;
      this.writeDraw(handle, e.draws[i]!);
      d.setFlags(handle, DRAW_FLAGS, 1, NO_VIS_SLOT, e.sortIds[i]!, 0, 0);
      // its occluder once the core holds it (else `declared` names it when a flush declares it)
      const owner = e.occluders[i];
      if (owner) owner.handle = handle;
      d.setOcclusion(handle, OCCLUSION_ROLE_PROXY, owner ? this.occluders.idOf(owner) : 0);
      host.meshes.setBlock(handle, e.block & HANDLE_INDEX_MASK);
      host.transforms.writeWorld(handle, e.matrix, 0);
    }
    return done;
  }

  /** What drawable `handle` draws with: its batch at every level and as a caster, and its material rows. */
  private writeDraw(handle: number, draw: HeldDraw): void {
    const d = this.host.drawables, batch = draw.batch, levelRows = this.levelRows;
    levelRows.fill(batch.handle & HANDLE_INDEX_MASK);
    d.setLevels(handle, levelRows, levelRows, batch.mesh.handle);
    d.setMaterials(handle, batch.run.handles[0]! & HANDLE_INDEX_MASK, batch.run.handles.length);
    fieldRowsOf(this.host).hold(handle, batch.mesh.handle, draw.src, draw.paths.mesh, batch.run.handles, true);
  }

  /** A proxy's block row, as `e.shown` and `e.fade` say. */
  private writeBlock(e: Entry): void {
    const header = e.proxy.header, box = this.box, origin = this.origin;
    for (let k = 0; k < 3; k++) {
      box[k] = header.bounds[k]! - origin[k]!;
      box[3 + k] = header.bounds[3 + k]! - origin[k]!;
    }
    this.host.meshes.writeStaticBlock(e.block, STATIC_BLOCK_FLAGS.LIVE | STATIC_BLOCK_FLAGS.PROXY, e.shown ? ALL_LAYERS : 0, e.fade, box, header.casterTexel ?? 0, 0, 0);
  }

  private free(h: number): void {
    const e = this.entries[h];
    if (!e) return;
    const host = this.host;
    for (let i = 0; i < e.handles.length; i++) {
      if (e.handles[i] !== 0) {
        fieldRowsOf(host).drop(e.handles[i]!);
        host.drawables.release(e.handles[i]!);
      }
      this.draws.drop(e.draws[i]!);
      const owner = e.occluders[i];
      if (owner) {
        owner.handle = 0;
        this.occluders.release(owner);
      }
    }
    if (e.block !== 0) host.free(STATIC_BLOCK.id, e.block);
    this.drawables -= e.handles.length;
    for (let i = 0; i < e.proxy.meshes.length; i++) this.submeshes -= submeshRows(e.proxy.meshes[i]!);
    this.blockRows--;
    this.entries[h] = null;
  }
}
