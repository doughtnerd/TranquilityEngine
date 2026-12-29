/**
 * @internal A model's baked impostor on the core frame's path (ADR 0770, ADR 0834; task D14 part 2 of CM3): the
 * material row its card is drawn with, which the core's impostor kind reads (`render-core`'s
 * `passes/kinds/impostors.rs`, `shaders/kinds/impostor_*.wgsl`). The card is a mesh as any other and its batch a batch
 * as any other, made by the World's rows (`worldRows.ts`: the level choice, the batch flagged `IMPOSTOR`); this file
 * owns what is the impostor's alone. Without Babylon; what it replaces is `babylon/impostorMaterial.ts`.
 *
 * **The material row** of an impostor, one however many renderers draw its model:
 * - an opaque surface drawn from both sides that the core composes; white, with the bake's two numbers (`metallic`,
 *   `roughness`: the model's surfaces' area-weighted means), which light the card as Babylon's material does; it
 *   receives decals as an opaque surface at its defaults does, and casts nothing (its shadows are its model's last
 *   mesh level's, which the World's rows name as the caster);
 * - `shading_model` `SHADING_MODEL_IMPOSTOR` and `shading_params` 0 to 2: the frames a side, a frame's pixels
 *   (`floor(resolution / frames)`), 1 for the hemisphere layout (layout revision 11's columns, as `layouts.md` says an
 *   impostor row holds them). The core composes that model as the default one;
 * - **its block** (`values`, group 1 binding 9; `ImpostorValues` in `impostor_scene.wgsl`), 32 bytes: the bounding
 *   sphere's centre and radius in the model's space, then the same three numbers. The shader reads these: no template
 *   uniform carries `shading_params` or a mesh's bounds, and a kind of draws alone has no buffer of its own;
 * - **its atlases** in the row's own texture slots 4 (colour, read as colour: an sRGB format, so each texel is decoded
 *   before it is filtered; coverage in alpha) and 5 (the model-space normal and the depth, read as data), each clamped
 *   and filtered across its mips, as Babylon's path samples them. Rows bottom first, as every material texture
 *   (`materialTextures.ts`), which is how the bake's v runs.
 *
 * **Drawable** ({@link ImpostorRows.materialOf} answers the row) only while both atlases are whole on the core's
 * device and the block is written: a row that names a texture that is not there is refused by the core and counted,
 * and one that names neither would draw the card with the fallback textures, a white square. Until then, and after a
 * replaced device until the atlases are back, the World's rows draw the model's last mesh level in the impostor's
 * place (they ask again when {@link ImpostorRows.version} moves). Babylon's path draws nothing of the model at that
 * level until its material is ready; the last mesh level is the better stand-in.
 *
 * **Costs.** Two textures and one material row an impostor; one host buffer for every impostor's block
 * (`materialBlocks.ts`), made with the first. A steady frame compares four numbers and allocates nothing.
 */
import type { ModelImpostor } from "../../../scene/lod/types";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { MATERIAL, MATERIAL_FLAGS, MATERIAL_SAMPLER, MATERIAL_SAMPLER_BITS, MATERIAL_SURFACE_OPAQUE, SHADING_MODEL_IMPOSTOR, SURFACE_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { HANDLE_INDEX_MASK, type MaterialSurface } from "../MeshWriter";
import type { CoreFrameContext } from "./hooks";
import { MaterialBlocks } from "./materialBlocks";
import { decodeOnPage, MaterialTextures } from "./materialTextures";

/** The row's own texture slots the atlases are in (`impostor_scene.wgsl`: bindings 10 to 13), of slots 4 to 11. */
const SLOT_COLOUR = 4;
const SLOT_NORMAL = 5;
const OWN_SLOT_FIRST = 4;
const OWN_SLOTS = 8;
const CLAMPED = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
/** The two atlases' sampler words: each clamped along both axes, filtered across its mips. */
const SAMPLERS = (CLAMPED << ((SLOT_COLOUR - OWN_SLOT_FIRST) * MATERIAL_SAMPLER_BITS)) | (CLAMPED << ((SLOT_NORMAL - OWN_SLOT_FIRST) * MATERIAL_SAMPLER_BITS));
/** The block's bytes: two `vec4f` (`ImpostorValues`). */
const BLOCK_BYTES = 32;
const SHADING_PARAMS = 8;
const NO_UV_TRANSFORM: readonly number[] = [1, 1, 0, 0];
const WHITE: readonly number[] = [1, 1, 1, 1];
const BLACK: readonly number[] = [0, 0, 0];

/** One impostor's row. */
interface Row {
  readonly impostor: ModelImpostor;
  users: number;
  /** The material row's handle (0: not made yet) and the version it was last written with. */
  material: number;
  written: number;
  /** Its block (`MaterialBlocks`; 0: none on this device yet). */
  block: number;
  /** The atlases the row names, as last written (0: none: it is not drawable). */
  colour: number;
  normal: number;
  drawable: boolean;
}

/** See the file's header. One per surface, made by the World's rows. */
export class ImpostorRows {
  /** Moves when an impostor becomes drawable or stops being: what {@link materialOf} answers changed. */
  version = 0;
  private readonly host: CoreHost;
  private readonly rows = new Map<ModelImpostor, Row>();
  /** The same rows, walked without an iterator. */
  private readonly list: Row[] = [];
  private readonly textures: MaterialTextures;
  private readonly blocks: MaterialBlocks;
  /** A row is to be looked at whatever the textures say: it is new, had no room, or its block was not taken. */
  private stale = false;
  /** The textures' counters and the core's device when the rows were last looked at. */
  private seen = -1;
  private taken = -1;
  private gone = -1;
  private attaches: number;
  /** A block's values as they are written, and the `values` words that name it. */
  private readonly block = new Float32Array(BLOCK_BYTES / 4);
  private readonly blockBytes = new Uint8Array(this.block.buffer);
  private readonly values = new Uint32Array(4);
  private readonly surface: MaterialSurface = {
    baseColor: WHITE,
    metallic: 0,
    roughness: 1,
    normalScale: 1,
    emissive: BLACK,
    baseColorTexture: 0,
    normalTexture: 0,
    metalRoughTexture: 0,
    emissiveTexture: 0,
    uvTransform: NO_UV_TRANSFORM,
    sampler: 0,
    surfaceFlags: SURFACE_FLAGS.CORE_COMPOSES,
    geometryFlags: GEOMETRY_FLAG_RECEIVES_DECALS,
    reactive: 0,
  };

  constructor(context: CoreFrameContext) {
    this.host = context.host;
    this.textures = new MaterialTextures(context, decodeOnPage);
    this.blocks = new MaterialBlocks(coreBuffers(context.host));
    this.attaches = context.host.deviceAttaches;
  }

  /** The material rows held: room for them beside the World's (`worldRows.ts`' `prepare`). */
  get materials(): number {
    return this.list.length;
  }

  /** Holds `impostor`: its atlases are asked for with its first holder. */
  hold(impostor: ModelImpostor): void {
    let row = this.rows.get(impostor);
    if (row === undefined) {
      row = { impostor, users: 0, material: 0, written: 0, block: 0, colour: 0, normal: 0, drawable: false };
      this.rows.set(impostor, row);
      this.list.push(row);
      this.textures.textureId(impostor.color, "color");
      this.textures.textureId(impostor.normal, "data");
      this.stale = true;
    }
    row.users++;
  }

  /** Lets go of one {@link hold}: with the last, its row, block and atlases are given back. */
  drop(impostor: ModelImpostor): void {
    const row = this.rows.get(impostor);
    if (row === undefined || --row.users > 0) return;
    this.rows.delete(impostor);
    this.list.splice(this.list.indexOf(row), 1);
    this.free(row, true);
  }

  /** The material row `impostor`'s card is drawn with (a handle), while it is drawable; else 0. */
  materialOf(impostor: ModelImpostor): number {
    const row = this.rows.get(impostor);
    return row !== undefined && row.drawable ? row.material : 0;
  }

  /**
   * Once a frame, before the World's renderers are resolved: the atlases' levels offered, and each row made and
   * written when what it can name changed (an atlas taken or lost, another device).
   */
  step(): void {
    const list = this.list;
    if (list.length === 0) return;
    const textures = this.textures, host = this.host;
    textures.step();
    if (host.deviceAttaches !== this.attaches) {
      // the blocks went with the device before; the atlases are whole again when they are back
      this.attaches = host.deviceAttaches;
      this.blocks.reset();
      for (let i = 0; i < list.length; i++) list[i]!.block = 0;
      this.stale = true;
    }
    if (!this.stale && textures.version === this.seen && textures.taken === this.taken && textures.gone === this.gone) return;
    this.seen = textures.version;
    this.taken = textures.taken;
    this.gone = textures.gone;
    this.stale = false;
    for (let i = 0; i < list.length; i++) this.settle(list[i]!);
  }

  /** The World is let go: every row, block and atlas given back. */
  release(): void {
    const list = this.list;
    for (let i = 0; i < list.length; i++) this.free(list[i]!, true);
    this.clear();
  }

  /**
   * The surface's host goes, and the rows with it. The atlases are given back first: an image still being read would
   * otherwise be sent when it lands, to a core that may be another surface's by then (as `lightmapRows.ts`).
   */
  forget(): void {
    const list = this.list;
    for (let i = 0; i < list.length; i++) this.free(list[i]!, false);
    this.clear();
    if (this.host.deviceAttaches === this.attaches) this.blocks.dispose();
    else this.blocks.reset();
  }

  private clear(): void {
    this.rows.clear();
    this.list.length = 0;
    this.stale = false;
    this.version++;
  }

  private free(row: Row, rows: boolean): void {
    this.textures.release(row.impostor.color, "color");
    this.textures.release(row.impostor.normal, "data");
    this.blocks.give(row.block);
    if (rows && row.material !== 0) this.host.free(MATERIAL.id, row.material);
    row.material = row.block = 0;
    row.drawable = false;
  }

  /** Makes `row`'s material row if it has none, and writes it when what it names is not what it holds. */
  private settle(row: Row): void {
    const host = this.host, impostor = row.impostor, made = row.material === 0;
    if (made && (row.material = host.alloc(MATERIAL.id)) === 0) {
      this.stale = true; // no room yet: the next frame's
      return;
    }
    let colour = this.textures.whole(impostor.color, "color"), normal = this.textures.whole(impostor.normal, "data");
    const frames = impostor.frames, pixels = Math.floor(impostor.resolution / Math.max(frames, 1)), hemisphere = impostor.layout === "hemisphere" ? 1 : 0;
    let drawable = colour !== 0 && normal !== 0;
    if (drawable) {
      if (row.block === 0) row.block = this.blocks.take();
      const block = this.block;
      block[0] = impostor.center[0];
      block[1] = impostor.center[1];
      block[2] = impostor.center[2];
      block[3] = impostor.radius;
      block[4] = frames;
      block[5] = pixels;
      block[6] = hemisphere;
      block[7] = 0;
      drawable = this.blocks.write(row.block, this.blockBytes, BLOCK_BYTES, this.values);
      // (no buffer for it yet, as before the first device: asked again the next frame)
      if (!drawable) this.stale = true;
    }
    if (!drawable) colour = normal = 0;
    const values = this.values;
    const at = row.material & HANDLE_INDEX_MASK, before = host.table(MATERIAL);
    const same = !made && row.drawable === drawable && row.colour === colour && row.normal === normal && (!drawable || (before.values[at * 4] === values[0] && before.values[at * 4 + 1] === values[1]));
    if (!same) {
      const surface = this.surface;
      surface.metallic = impostor.metallic;
      surface.roughness = impostor.roughness;
      host.meshes.writeMaterial(row.material, MATERIAL_SURFACE_OPAQUE, MATERIAL_FLAGS.DOUBLE_SIDED, 0, 0, NO_UV_TRANSFORM, ++row.written);
      host.meshes.writeMaterialSurface(row.material, surface);
      const t = host.table(MATERIAL);
      t.shadingModel[at] = SHADING_MODEL_IMPOSTOR;
      for (let i = 0; i < SHADING_PARAMS; i++) t.shadingParams[at * SHADING_PARAMS + i] = 0;
      t.shadingParams[at * SHADING_PARAMS] = frames;
      t.shadingParams[at * SHADING_PARAMS + 1] = pixels;
      t.shadingParams[at * SHADING_PARAMS + 2] = hemisphere;
      t.shader[at] = 0;
      for (let i = 0; i < 2; i++) t.keywords[at * 2 + i] = t.features[at * 2 + i] = 0;
      for (let i = 0; i < 4; i++) t.values[at * 4 + i] = drawable ? values[i]! : 0;
      for (let i = 0; i < OWN_SLOTS; i++) t.textures[at * OWN_SLOTS + i] = 0;
      t.textures[at * OWN_SLOTS + SLOT_COLOUR - OWN_SLOT_FIRST] = colour;
      t.textures[at * OWN_SLOTS + SLOT_NORMAL - OWN_SLOT_FIRST] = normal;
      t.textureSamplers[at] = SAMPLERS;
      row.colour = colour;
      row.normal = normal;
    }
    if (drawable !== row.drawable) {
      row.drawable = drawable;
      this.version++;
    }
  }
}
