/**
 * @internal Decal volumes on the core frame's path (ADR 0395, ADR 0785 §6, ADR 0834; task D15a of CM4): the
 * {@link DecalHost} the Decals plugin draws through, and the row writer that keeps the core's decal table (32) and the
 * decals' own material rows, which `render-core`'s `passes/kinds/decals/` draws into the DBuffer. Without Babylon; what
 * it replaces is `babylon/decals.ts`.
 *
 * **One object, two callers.** `CoreRenderHost.decals` answers this writer while it runs (`decalService.ts`); the writer's steps run in the
 * frame (`hooks.ts`). The plugin hands its batches over in the features' sync, which comes before the writers' steps.
 *
 * **Rows.** One a decal. The decals lie in the rows in the order their batches were made, each batch's in the order it
 * was given them, so that the core, which draws equal orders by row, draws them as Babylon does. The rows are kept when
 * decals go (a row past the last decal is not `LIVE`) and freed with the World. A batch is written when it was given
 * something else, when its place moved (another batch's count changed) and when its look became drawable or stopped
 * being; a steady frame compares what the plugin handed over with what was written, and writes and allocates nothing.
 * - The matrices are the plugin's, in render space, as the core's rows are; an origin that moved comes as other
 *   matrices.
 * - The colour is linear by the exact sRGB curve (R131), its alpha the plugin's: opacity times every fade it has worked
 *   out, the distance's too, so `draw_distance` and `fade_range` stay 0.
 *
 * **Looks.** One material row a look, however many batches have it. The built-in decal material is white, with the
 * look's texture (colour and coverage), normal map, mask map (red occlusion: `MASK_OCCLUSION`), roughness and metalness.
 * A material asset's row holds the asset's colour, metalness, roughness, normal strength, tiling and first three
 * textures, as `materialRows.ts` writes them; an asset whose surface is opaque covers its whole box (Babylon reads no
 * alpha for it). It is written here, not through that writer's port, which says that a blended material isn't drawn.
 * A multiply decal is its colour alone. The import settings of an image choose its sampler and its green channel.
 * A shader graph's or a shader asset's row, named by the decal or by its material file, is `decalGraphs.ts`' to fill.
 *
 * **When a look draws.** Once its colour texture is whole on the core's device; the other maps join when they are.
 * (Babylon draws the box plain white until the texture is there.) A graph's decals wait for every texture it reads: only
 * the graph knows what each is for. A texture that can't be read is said by `materialTextures.ts`, and the decal draws
 * without it.
 *
 * **Refused by name, once each:** an additive decal (light over the finished surface, ADR 0785 §6.8: task F23), a
 * material that isn't there or isn't a material, and a shader graph or shader asset that can't be drawn (said where it
 * is compiled, `graphShaders.ts`). Such a decal has rows and shows nothing.
 */
import { srgbToLinear } from "../../../core/colorSpace";
import { onceWarner } from "../../../core/onceWarnings";
import { ReusedFloats } from "../../../core/reusedFloats";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { materialGraph, parseMaterial, type MaterialSettings } from "../../../scene/material";
import { isShaderAssetPath } from "../../../scene/shaderAsset";
import { isShaderGraphPath } from "../../../scene/shaderGraph";
import { DECAL_AFFECTS_ALL, type DecalBatch, type DecalHost, type DecalLook } from "../../decals";
import type { TextureUsage } from "../../feature/services";
import { Material } from "../../Material";
import { materialAssetSurface } from "../../materialSurface";
import { readAsset, samplingOf } from "../../materialResolution";
import {
  DECAL,
  DECAL_BLEND_ALPHA,
  DECAL_BLEND_MULTIPLY,
  DECAL_FLAGS,
  MATERIAL,
  MATERIAL_SAMPLER,
  MATERIAL_SAMPLER_BITS,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  SHADING_MODEL_DEFAULT,
  SURFACE_FLAGS,
} from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import { HANDLE_INDEX_MASK, type MaterialSurface } from "../MeshWriter";
import { DecalGraph, DecalGraphs, TEXTURE_SLOTS } from "./decalGraphs";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { serveDecals } from "./decalService";
import { materialResolversVersion, type MaterialTextureRef } from "./materialResolvers";
import { decodeOnPage, MaterialTextures, type ImageDecoder } from "./materialTextures";

/** A look's textures, in the material row's order (base colour, normal, metal and roughness), and how each is read. */
const USAGE: readonly TextureUsage[] = ["color", "data", "data"];
const NORMAL = 1;
const SHADING_PARAMS = 8;
const OWN_SLOTS = 8;
/** The orders the core sorts by (`layeredQuads.ts`' `placeDecal`). */
const ORDER_MOST = 1e9;
const NO_EDGES = new Float32Array(0);
const BLACK: readonly number[] = [0, 0, 0];

/** Whether `kept` holds a copy of `given`. */
function holds(kept: Float32Array, given: Float32Array): boolean {
  if (kept.length !== given.length) return false;
  for (let i = 0; i < given.length; i++) if (kept[i] !== given[i]) return false;
  return true;
}

const byRow = (a: number, b: number): number => (a & HANDLE_INDEX_MASK) - (b & HANDLE_INDEX_MASK);

/** One look's material row. */
interface Look {
  readonly key: string;
  readonly look: DecalLook;
  users: number;
  /** The row's handle (0: none yet) and the version it was last written with. */
  material: number;
  written: number;
  /** The textures it holds a reference of, a slot each ("": none), and how each is read: the three of {@link USAGE}, or a graph's own. */
  readonly held: MaterialTextureRef[];
  readonly usages: TextureUsage[];
  /** What it draws with when that is a shader graph or a shader asset, else null. */
  graph: DecalGraph | null;
  /** Whether its decals draw, and whether nothing more is to come of it. */
  drawable: boolean;
  loaded: boolean;
}

/** What a look's row is written from: the built-in material's values, or an asset's. */
interface Values {
  readonly images: [string, string, string];
  /** The base texture's alpha is the decal's coverage. */
  covers: boolean;
  tiled: boolean;
}

class Batch implements DecalBatch {
  count = 0;
  order = 0;
  visible = false;
  disposed = false;
  /** Given something its rows do not hold. */
  dirty = true;
  /** Its rows as last written: the first one's place (-1: none), its look's row and whether it showed. */
  first = -1;
  material = 0;
  shown = false;
  /** What it was given last: matrices, colours, UVs, angles, edges. */
  readonly given: [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array] = [NO_EDGES, NO_EDGES, NO_EDGES, NO_EDGES, NO_EDGES];
  private readonly kept = [new ReusedFloats(), new ReusedFloats(), new ReusedFloats(), new ReusedFloats(), new ReusedFloats()] as const;

  constructor(
    private readonly owner: Decals,
    readonly look: Look,
    /** The bits and blend every row of it has. */
    readonly flags: number,
    readonly blend: number,
  ) {}

  setInstances(count: number, matrices: Float32Array, colors: Float32Array, uvs: Float32Array, angles: Float32Array, edges: Float32Array = NO_EDGES): void {
    if (this.disposed) return;
    if (count !== this.count) this.dirty = true;
    this.count = count;
    if (count === 0) return;
    this.keep(0, matrices);
    this.keep(1, colors);
    this.keep(2, uvs);
    this.keep(3, angles);
    this.keep(4, edges);
  }

  private keep(which: 0 | 1 | 2 | 3 | 4, given: Float32Array): void {
    if (holds(this.given[which], given)) return;
    const kept = this.kept[which].sized(given.length);
    kept.set(given);
    this.given[which] = kept;
    this.dirty = true;
  }

  setOrder(order: number): void {
    const o = Number.isFinite(order) ? Math.max(-ORDER_MOST, Math.min(ORDER_MOST, order)) : 0;
    if (o === this.order) return;
    this.order = o;
    this.dirty = true;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  loaded(): boolean {
    return this.look.loaded;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.count = 0;
    this.owner.remove(this);
  }
}

/** See the file's header. One per surface. */
class Decals implements RowWriter, DecalHost {
  private readonly host: CoreHost;
  private readonly textures: MaterialTextures;
  private readonly withdraw: () => void;
  private readonly said = onceWarner({ prefix: "[myco] " });
  /** The batches, in the order they were made. */
  private readonly batches: Batch[] = [];
  private readonly byKey = new Map<string, Look>();
  /** The same looks, walked without an iterator. */
  private readonly looks: Look[] = [];
  /** The decal rows' handles by row, and how many of them, from the first, were last written live. */
  private readonly rows: number[] = [];
  private live = 0;
  /** A look is to be settled whatever the counters say: it is new, or its row had no room. */
  private stale = false;
  private assets = -1;
  private seen = -1;
  private taken = -1;
  private gone = -1;
  private attaches = -1;
  private resolvers = -1;
  private shared = -1;
  private readonly graphs: DecalGraphs;
  /** The textures the row being written takes, a slot each ("": none), and how each is read. */
  private readonly taking: MaterialTextureRef[] = new Array<MaterialTextureRef>(TEXTURE_SLOTS).fill("");
  private readonly takingUsage: TextureUsage[] = new Array<TextureUsage>(TEXTURE_SLOTS).fill("color");
  private readonly values: Values = { images: ["", "", ""], covers: true, tiled: false };
  private readonly surface: MaterialSurface & { readonly baseColor: Float32Array; readonly uvTransform: Float32Array } = {
    baseColor: new Float32Array(4),
    metallic: 0,
    roughness: 1,
    normalScale: 1,
    emissive: BLACK,
    baseColorTexture: 0,
    normalTexture: 0,
    metalRoughTexture: 0,
    emissiveTexture: 0,
    uvTransform: new Float32Array(4),
    sampler: 0,
    surfaceFlags: SURFACE_FLAGS.CORE_COMPOSES,
    geometryFlags: 0,
    reactive: 0,
  };

  constructor(context: CoreFrameContext, decode: ImageDecoder) {
    this.host = context.host;
    this.textures = new MaterialTextures(context, decode);
    this.graphs = new DecalGraphs(context.host, (slot, texture, usage) => this.hold(slot, texture, usage));
    this.withdraw = serveDecals(context.host, this);
  }

  // --- The host the plugin draws through ----------------------------------------------------------------------------

  createBatch(_name: string, look: DecalLook): DecalBatch {
    const affects = look.affects ?? DECAL_AFFECTS_ALL;
    let flags = 0;
    if (affects.albedo) flags |= DECAL_FLAGS.AFFECTS_ALBEDO;
    if (affects.normal) flags |= DECAL_FLAGS.AFFECTS_NORMAL;
    if (affects.mask) flags |= DECAL_FLAGS.AFFECTS_MASK;
    if (look.material === "" && look.maskMap) flags |= DECAL_FLAGS.MASK_OCCLUSION;
    const batch = new Batch(this, this.acquire(look), flags, look.blend === "multiply" ? DECAL_BLEND_MULTIPLY : DECAL_BLEND_ALPHA);
    this.batches.push(batch);
    return batch;
  }

  remove(batch: Batch): void {
    this.batches.splice(this.batches.indexOf(batch), 1);
    const look = batch.look;
    if (--look.users > 0) return;
    this.byKey.delete(look.key);
    this.looks.splice(this.looks.indexOf(look), 1);
    this.letGo(look);
    if (look.material !== 0) this.host.free(MATERIAL.id, look.material);
    look.material = 0;
  }

  private acquire(look: DecalLook): Look {
    // a multiply decal is its colour: what else its look says makes no other row
    const surface = look.blend === "alpha" && look.material === "" ? `|${look.normalMap ?? ""}|${look.maskMap ?? ""}|${look.roughness ?? 1}|${look.metallic ?? 0}` : "";
    const key = `${look.blend}|${look.material}|${look.texture}${surface}`;
    let l = this.byKey.get(key);
    if (l === undefined) {
      l = { key, look, users: 0, material: 0, written: 0, held: new Array<MaterialTextureRef>(TEXTURE_SLOTS).fill(""), usages: new Array<TextureUsage>(TEXTURE_SLOTS).fill("color"), graph: null, drawable: false, loaded: false };
      this.byKey.set(key, l);
      this.looks.push(l);
      this.stale = true;
    }
    l.users++;
    return l;
  }

  // --- The writer's steps -------------------------------------------------------------------------------------------

  sync(): void {}

  prepare(capacities: FrameCapacities): void {
    const batches = this.batches;
    if (batches.length === 0 && this.rows.length === 0) return;
    let count = 0;
    for (let i = 0; i < batches.length; i++) count += batches[i]!.count;
    // (the table has no row until it is asked for one)
    if (this.rows.length === 0 && count > 0) this.host.reserve(DECAL.id, count);
    capacities.decals = Math.max(capacities.decals ?? 0, count, this.rows.length);
    capacities.materials += this.looks.length;
  }

  write(): void {
    if (this.batches.length === 0 && this.live === 0) return;
    this.settleLooks();
    const batches = this.batches, rows = this.rows;
    let count = 0;
    for (let i = 0; i < batches.length; i++) count += batches[i]!.count;
    if (count > rows.length) this.grow(count);
    let at = 0;
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i]!, shown = b.visible && b.look.drawable;
      const fits = Math.min(b.count, rows.length - at);
      if (b.dirty || b.first !== at || b.shown !== shown || b.material !== b.look.material) this.writeBatch(b, at, fits, shown);
      // (no room for all of it: the rows left out are written when there is)
      if (fits < b.count) b.dirty = true;
      at += fits;
    }
    for (let r = at; r < this.live; r++) {
      const row = this.host.meshes.markWritten(DECAL, rows[r]!);
      if (row !== 0) this.host.table(DECAL).flags[row] = 0;
    }
    this.live = at;
  }

  releaseWorld(): void {
    const { host, rows, looks, batches } = this;
    for (let i = 0; i < rows.length; i++) host.free(DECAL.id, rows[i]!);
    rows.length = this.live = 0;
    // what is still held (a feature lets go of its batches itself) is written again for the World after
    for (let i = 0; i < batches.length; i++) batches[i]!.first = -1;
    for (let i = 0; i < looks.length; i++) {
      const l = looks[i]!;
      if (l.material !== 0) host.free(MATERIAL.id, l.material);
      l.material = 0;
      l.drawable = false;
    }
    this.stale = true;
  }

  /** The surface's host goes, and the rows with it. */
  dispose(): void {
    for (let i = 0; i < this.looks.length; i++) {
      this.letGo(this.looks[i]!);
      this.looks[i]!.material = 0; // (a batch disposed after this frees no row)
    }
    this.looks.length = this.batches.length = this.rows.length = this.live = 0;
    this.byKey.clear();
    if (this.host.deviceAttaches === this.attaches) this.graphs.dispose();
    this.withdraw();
  }

  // --- Decal rows ---------------------------------------------------------------------------------------------------

  /** Rows for `count` decals. The rows stay in the table's order, so every batch may have moved. */
  private grow(count: number): void {
    const rows = this.rows;
    while (rows.length < count) {
      const handle = this.host.alloc(DECAL.id);
      if (handle === 0) break; // the table grows with the next frame's `frame_begin`
      rows.push(handle);
    }
    rows.sort(byRow);
    for (let i = 0; i < this.batches.length; i++) this.batches[i]!.first = -1;
  }

  /** The first `count` decals of `b` into the rows from `at` on. */
  private writeBatch(b: Batch, at: number, count: number, shown: boolean): void {
    const host = this.host, [matrices, colors, uvs, angles, edges] = b.given;
    const flags = DECAL_FLAGS.LIVE | b.flags | (shown ? DECAL_FLAGS.ENABLED : 0);
    for (let i = 0; i < count; i++) {
      const row = host.meshes.markWritten(DECAL, this.rows[at + i]!);
      if (row === 0) continue;
      const t = host.table(DECAL);
      t.flags[row] = flags;
      t.blend[row] = b.blend;
      for (let k = 0; k < 16; k++) t.world[row * 16 + k] = matrices[i * 16 + k]!;
      t.drawDistance[row] = 0;
      t.fadeRange[row] = 0;
      t.order[row] = b.order;
      t.material[row] = b.look.material;
      for (let k = 0; k < 3; k++) t.color[row * 4 + k] = srgbToLinear(colors[i * 4 + k]!);
      t.color[row * 4 + 3] = colors[i * 4 + 3]!;
      for (let k = 0; k < 4; k++) t.uv[row * 4 + k] = uvs[i * 4 + k]!;
      t.angleFade[row * 2] = angles[i * 2]!;
      t.angleFade[row * 2 + 1] = angles[i * 2 + 1]!;
      for (let k = 0; k < 3; k++) t.edgeFade[row * 3 + k] = i * 3 + k < edges.length ? edges[i * 3 + k]! : 0;
      t.normalBlend[row] = b.look.look.normalBlend ?? 1;
      t.owner[row] = 0;
    }
    b.dirty = false;
    b.first = at;
    b.shown = shown;
    b.material = b.look.material;
  }

  // --- Looks --------------------------------------------------------------------------------------------------------

  /**
   * The textures' step; then, when a file, a texture, what draws graphs or the device moved, every look settled again,
   * and else each whose values a script changed.
   */
  private settleLooks(): void {
    const { textures, looks } = this, attaches = this.host.deviceAttaches, assets = Assets._version, resolvers = materialResolversVersion(), shared = Material._sharedCount;
    textures.step();
    // a texture that fails moves no counter: what waits asks
    for (let i = 0; i < looks.length; i++) if (!looks[i]!.loaded && this.here(looks[i]!)) this.stale = true;
    if (
      !this.stale && assets === this.assets && textures.version === this.seen && textures.taken === this.taken && textures.gone === this.gone &&
      attaches === this.attaches && resolvers === this.resolvers && shared === this.shared
    ) {
      for (let i = 0; i < looks.length; i++) if (looks[i]!.graph?.changed()) this.writeGraph(looks[i]!);
      return;
    }
    if (attaches !== this.attaches) {
      this.graphs.reset();
      for (let i = 0; i < looks.length; i++) if (looks[i]!.graph !== null) looks[i]!.graph!.block = 0;
    }
    this.stale = false;
    this.assets = assets;
    this.attaches = attaches;
    this.resolvers = resolvers;
    this.shared = shared;
    for (let i = 0; i < looks.length; i++) this.settle(looks[i]!);
    this.seen = textures.version;
    this.taken = textures.taken;
    this.gone = textures.gone;
  }

  /** `l`'s row, made and written from what its look names now. */
  private settle(l: Look): void {
    const host = this.host;
    l.drawable = false;
    l.loaded = false;
    const drawn = this.valuesOf(l), graph = drawn instanceof DecalGraph ? drawn : null;
    if (l.graph !== null) {
      if (graph === null) this.graphs.free(l.graph);
      else graph.block = l.graph.block;
    }
    l.graph = graph;
    if (drawn === null) return;
    if (l.material === 0 && (l.material = host.alloc(MATERIAL.id)) === 0) {
      this.stale = true;
      return;
    }
    if (graph !== null) {
      this.writeGraph(l);
      return;
    }
    const { images, covers, tiled } = this.values, surface = this.surface;
    for (let t = 0; t < USAGE.length; t++) if (images[t] !== "") this.hold(t, images[t]!, USAGE[t]!);
    this.keep(l);
    surface.sampler = 0;
    surface.surfaceFlags = SURFACE_FLAGS.CORE_COMPOSES;
    l.loaded = this.here(l);
    for (let t = 0; t < USAGE.length; t++) {
      if (images[t] === "") continue;
      surface.sampler |= this.sampler(images[t]!, tiled) << (t * MATERIAL_SAMPLER_BITS);
    }
    if (images[NORMAL] !== "" && Assets.importSettings(images[NORMAL]).normalMapGreen === "down") surface.surfaceFlags |= SURFACE_FLAGS.NORMAL_MAP_GREEN_DOWN;
    surface.baseColorTexture = this.whole(images, 0);
    surface.normalTexture = this.whole(images, 1);
    surface.metalRoughTexture = this.whole(images, 2);
    host.meshes.writeMaterial(l.material, covers ? MATERIAL_SURFACE_TRANSPARENT : MATERIAL_SURFACE_OPAQUE, 0, 0, 0, surface.uvTransform, ++l.written);
    host.meshes.writeMaterialSurface(l.material, surface);
    const at = l.material & HANDLE_INDEX_MASK, t = host.table(MATERIAL);
    // (a row freed by another writer may hold its words still)
    t.shadingModel[at] = SHADING_MODEL_DEFAULT;
    for (let i = 0; i < SHADING_PARAMS; i++) t.shadingParams[at * SHADING_PARAMS + i] = 0;
    t.shader[at] = 0;
    for (let i = 0; i < 2; i++) t.keywords[at * 2 + i] = t.features[at * 2 + i] = 0;
    for (let i = 0; i < 4; i++) t.values[at * 4 + i] = 0;
    for (let i = 0; i < OWN_SLOTS; i++) t.textures[at * OWN_SLOTS + i] = 0;
    t.textureSamplers[at] = 0;
    l.drawable = images[0] === "" || this.arrived(images[0], "color");
  }

  /** The row of `l`, whose look is a graph's. */
  private writeGraph(l: Look): void {
    const draws = this.graphs.write(l.graph!, l.material, ++l.written);
    this.keep(l);
    l.loaded = this.here(l);
    l.drawable = draws && l.loaded;
  }

  /** A reference to `texture` for slot `slot` of the row being written; its handle. */
  private hold(slot: number, texture: MaterialTextureRef, usage: TextureUsage): number {
    if (!(slot >= 0 && slot < TEXTURE_SLOTS)) return 0;
    if (this.taking[slot] !== "") this.textures.release(this.taking[slot]!, this.takingUsage[slot]!);
    this.taking[slot] = texture;
    this.takingUsage[slot] = usage;
    return this.textures.textureId(texture, usage);
  }

  /** The references the row being written took are `l`'s now, and those it held are given back (after: a texture both have is never freed). */
  private keep(l: Look): void {
    const { taking, takingUsage } = this;
    this.letTexturesGo(l);
    for (let t = 0; t < TEXTURE_SLOTS; t++) {
      l.held[t] = taking[t]!;
      l.usages[t] = takingUsage[t]!;
      taking[t] = "";
    }
  }

  /** What `l` draws with: a graph, or {@link values} and {@link surface}, filled here; null for a look that draws nothing (said once). */
  private valuesOf(l: Look): DecalGraph | Values | null {
    const look = l.look, v = this.values, s = this.surface;
    const lit = look.blend === "alpha";
    if (look.blend === "additive") {
      this.said("additive", "the core frame does not draw additive decals yet (task F23); drawn without them.");
      l.loaded = true;
      return null;
    }
    if (look.material === "") {
      s.baseColor.fill(1);
      s.uvTransform[0] = s.uvTransform[1] = 1;
      s.uvTransform[2] = s.uvTransform[3] = 0;
      s.metallic = look.metallic ?? 0;
      s.roughness = look.roughness ?? 1;
      s.normalScale = 1;
      v.images[0] = normalizeAssetPath(look.texture);
      v.images[1] = lit ? normalizeAssetPath(look.normalMap ?? "") : "";
      v.images[2] = lit ? normalizeAssetPath(look.maskMap ?? "") : "";
      v.covers = true;
      v.tiled = false;
      return v;
    }
    const m = this.assetOf(l);
    if (m === null || m instanceof DecalGraph) return m;
    const drawn = materialAssetSurface(m), covers = drawn.kind !== "opaque";
    s.baseColor[0] = srgbToLinear(m.color.r);
    s.baseColor[1] = srgbToLinear(m.color.g);
    s.baseColor[2] = srgbToLinear(m.color.b);
    s.baseColor[3] = drawn.kind === "transparent" ? m.color.a : 1;
    s.uvTransform[0] = m.tiling[0];
    s.uvTransform[1] = m.tiling[1];
    s.uvTransform[2] = s.uvTransform[3] = 0;
    s.metallic = m.metalness;
    s.roughness = m.roughness;
    s.normalScale = m.normalScale;
    v.images[0] = normalizeAssetPath(m.texture);
    v.images[1] = lit ? normalizeAssetPath(m.normalMap) : "";
    v.images[2] = lit ? normalizeAssetPath(m.metalRoughMap) : "";
    v.covers = covers;
    v.tiled = m.tiling[0] !== 1 || m.tiling[1] !== 1;
    return v;
  }

  /** The settings of `l`'s material asset, or the graph it names or is; null, said once, for one that is not there or not a material. */
  private assetOf(l: Look): MaterialSettings | DecalGraph | null {
    const path = l.look.material;
    if (isShaderGraphPath(path) || isShaderAssetPath(path)) return new DecalGraph(path, null, path);
    const raw = readAsset(path);
    l.loaded = true;
    if (raw === undefined) {
      this.said(`missing|${path}`, `decal material "${path}" couldn't be loaded; its decals don't draw.`);
      return null;
    }
    try {
      const { settings } = parseMaterial(raw, path), graph = materialGraph(settings);
      l.loaded = false;
      return graph === null ? settings : new DecalGraph(path, settings, graph);
    } catch {
      this.said(`unread|${path}`, `decal material "${path}" can't be read as a material; its decals don't draw.`);
      return null;
    }
  }

  /** Whether every texture `l` holds is whole, or never will be. */
  private here(l: Look): boolean {
    for (let t = 0; t < TEXTURE_SLOTS; t++) if (l.held[t] !== "" && !this.arrived(l.held[t]!, l.usages[t]!)) return false;
    return true;
  }

  /** Whether `image` is whole on the core's device, or never will be. */
  private arrived(image: MaterialTextureRef, usage: TextureUsage): boolean {
    return this.textures.whole(image, usage) !== 0 || this.textures.failure(image, usage) !== null;
  }

  private whole(images: readonly string[], t: number): number {
    return images[t] === "" ? 0 : this.textures.whole(images[t]!, USAGE[t]!);
  }

  /** The sampler bits of `image` on a 3D surface, by its import settings (`materialRows.ts`' table). */
  private sampler(image: string, tiled: boolean): number {
    const sampling = samplingOf(Assets.importSettings(image), "surface");
    let bits = 0;
    if (sampling.wrap === "clamp" && !tiled) bits |= MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
    if (sampling.wrap === "mirror" && !tiled) bits |= MATERIAL_SAMPLER.MIRROR;
    if (sampling.filter === "nearest") bits |= MATERIAL_SAMPLER.NEAREST;
    return bits;
  }

  /** Gives back all `l` holds but its row. */
  private letGo(l: Look): void {
    this.letTexturesGo(l);
    if (l.graph !== null) this.graphs.free(l.graph);
    l.graph = null;
  }

  private letTexturesGo(l: Look): void {
    for (let t = 0; t < TEXTURE_SLOTS; t++) {
      if (l.held[t] !== "") this.textures.release(l.held[t]!, l.usages[t]!);
      l.held[t] = "";
    }
  }
}

/** The decals' row writer whose images `decode` reads. */
export function decalRowsWith(decode: ImageDecoder): RowWriterFactory {
  return (context) => new Decals(context, decode);
}

/** The decals' row writer: registered in `parts.ts`. */
export const decalRows: RowWriterFactory = decalRowsWith(decodeOnPage);
