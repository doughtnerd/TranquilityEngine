/**
 * @internal A World's terrains on the core frame (task D17a part 1; ADR 0689 §2; rulings R136 and R137): the `terrain`
 * built-in drawer's core half. The Terrain plugin's feature (`TerrainBuiltinOptions.feature`) keeps what is its own
 * (the terrain's data, the quadtree, which patches a frame draws) and writes it through the ports of
 * `render/feature/terrain.ts`; here those ports are rows of the core's terrain table (28), the frame's patch list (29),
 * a material row of the terrain's own and the terrain's five maps in the core's texture table. The core draws them
 * (`render-core/src/terrain/`: one draw a stitch mask in the views, and each shadow map's own patches).
 * `babylon/terrain/terrainDrawing.ts` is the same ports on Babylon's path.
 *
 * **Two exports, two lines of `parts.ts`** (the coordinator's): {@link terrainDrawer}, the drawer's half
 * (`registerBuiltinDrawer("terrain", …)`), and {@link terrainRows}, a row writer (`registerRowWriter`), because a
 * drawer's feature runs in the render features' sync alone and the rows need the frame's two other steps: the
 * capacities and the patch count before `frame_begin` (with them the maps and the two rows, so the count is of the
 * terrains live in this frame), the list after it. They share one store a core ({@link terrainsOf}); without the row
 * writer's line the drawer draws nothing.
 *
 * **Maps** (`terrainMaps.ts` has the texels):
 * - the height map: RGBA8 data, a texel a sample, the full mip chain: the 16-bit height in red and green, the
 *   surface's normal in blue and alpha. The material row's own texture of slot 5.
 * - the splat maps, as the plugin gives them (RGBA8, four layers' weights each): slots 6 and 7.
 * - the layers' albedo array (sRGB, the height mask in alpha) and normal array, {@link LAYER_TEXTURE_SIZE}² a layer,
 *   decoded from the layers' image files: `Terrain.albedo` and `Terrain.normal`, bound as the draw's own textures.
 *   Until they are decoded and taken, and where the platform decodes no image, a layer draws its tint.
 *
 * The first three are clamped at the terrain's edge (`Material.texture_samplers`). A map is written whole: the core
 * has no write of a part of a level, so a sculpt stroke sends the height map's level 0 again (a 513² terrain: 1 MiB).
 *
 * **The terrain's row is live once the core holds what it needs**: a row of each table, the height map and every
 * splat map taken by the device. The terrain's row names its material row (`Terrain.material`, layout revision 13:
 * the core searches no table for it). **A row is written only when something of it changed**, because a written row
 * has every shadow map over the terrain drawn again (the core's `TerrainFeed`, R137): its matrix, its shape, its
 * heights, its maps, its layers' tints, whether it is shown or casts.
 *
 * **A terrain follows its node's whole matrix** (`Terrain.world`, layout revision 13): its place, its turn and its
 * scale, as `TerrainDrawingPort.setMatrix` gives them, in render space. A patch's corner is written in the terrain's
 * own space (`TerrainPatch.corner`), which the matrix places. The plugin chooses the patches by an error it measures
 * in the terrain's own space: a scale alike along the axes scales that error with it, and one that differs by axis
 * leaves a patch's error on screen off by as much as the axes' scales differ (`layouts.md` §20, "A terrain's
 * matrix", says what that is).
 * **Its baked lightmap is not drawn** (said once: the "cannot draw yet" table's `terrainLightmaps`). It is one
 * rectangle of an atlas at the height map's UV, but the core has nowhere to put it: `Terrain` has no column for the
 * atlas's row and the rectangle, the slots a lightmap takes (10 and 11) hold the layers' arrays, and the terrain's
 * textures and the lighting's are the 16 a stage is sure of already. It is lit as without one: by the environment, and
 * by a `baked` light only until the World's meshes draw with their lightmaps (`lightmapRows.ts`).
 *
 * **Its details** (grass, plants) are `terrainDetails.ts`' (part 2 of the task): the rows of table 30, their meshes,
 * materials and instances, prepared and written in this writer's two steps, after the terrains' rows.
 *
 * **A device replaced** forgets the maps' texels and keeps their handles: the height and splat maps are written again
 * from the plugin's arrays, the layers decoded again. A level the core does not take yet (no device) is offered each
 * frame until it is; one the device refuses for good (a map past its largest side) is said once and its terrain is
 * not drawn.
 *
 * **A map the device had no memory for** (task K58; a material's texture since Q34, `materialTextures.ts`) is known
 * only after its levels were taken: `texture_answer` is asked of a map once a frame from then until the device has
 * said. When it had none the levels are gone (the core names the texture and draws its fallback): the height and
 * splat maps are written again from the plugin's arrays, the layers decoded again, as after a replaced device, and
 * offered each frame until the core takes them. **What ends it:** the core takes a level of such a texture only once
 * the device has the memory for it, and answers "again" once for each time the levels were lost
 * (`render_core::gpu::texture_answer`), so a map is sent once a loss and not once a frame; a device that never has
 * the memory never takes it, nothing is asked while nothing is taken, and the terrain is drawn without that map.
 *
 * A steady frame copies the patch list and allocates nothing. Imports nothing of Babylon.
 */
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import type { RenderFeature } from "../../feature/host";
import type { TerrainCameraInfo, TerrainDrawingHost, TerrainDrawingPort, TerrainDrawLayer, TerrainDrawPatches, TerrainGrassGeometry } from "../../feature/terrain";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { terrainAlbedo } from "../../gi/terrainAlbedo";
import type { LightmapSlot } from "../../lightmaps/worldLightmaps";
import { renderSpace } from "../../renderOrigin";
import { fieldRowsOf } from "./distanceFieldRows";
import {
  MATERIAL,
  MATERIAL_SAMPLER,
  MATERIAL_SAMPLER_BITS,
  MATERIAL_SURFACE_OPAQUE,
  SURFACE_FLAGS,
  TERRAIN,
  TERRAIN_FLAGS,
  TERRAIN_LAYERS_MOST,
  TERRAIN_PATCH,
  TEXTURE_FORMAT_RGBA8,
  TEXTURE_FORMAT_RGBA8_SRGB,
  TEXTURE_GENERATE_MIPS,
  type TableViews,
} from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { HANDLE_INDEX_MASK, type MaterialSurface } from "../MeshWriter";
import type { CannotDraw } from "./cannotDraw";
import type { BuiltinDrawerFactory, CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { TerrainDetailRows } from "./terrainDetails";
import { albedoLayer, encodeHeightMap, normalLayer } from "./terrainMaps";
import { waitsFor } from "./worldReady";

/** Texels a side of each layer's textures in the layer arrays (as Babylon's path). */
export const LAYER_TEXTURE_SIZE = 1024;
/** The material's own texture slots the terrain's maps are in (`render-core/src/terrain/layout.rs`), of slots 4 to 11. */
const SLOT_HEIGHT = 5;
const SLOT_SPLAT = 6;
const OWN_SLOT_FIRST = 4;
const OWN_SLOTS = 8;
/** A patch's cells a side (`render-core/src/terrain/layout.rs`' `TERRAIN_CELLS`; the plugin's `PATCH_CELLS`). */
const PATCH_CELLS = 32;
/** `texture_write`'s answers. */
const TAKEN = 1, REFUSED_FOR_GOOD = 2;
/** `texture_answer`'s answers (`render_core::gpu::texture_answer`; 1: the device has the texture). */
const ANSWER_WAITING = 0, ANSWER_AGAIN = 2;
const CLAMPED = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
/** The three maps' sampler words: each clamped along both axes, filtered. */
const SAMPLERS = (CLAMPED << ((SLOT_HEIGHT - OWN_SLOT_FIRST) * MATERIAL_SAMPLER_BITS)) | (CLAMPED << ((SLOT_SPLAT - OWN_SLOT_FIRST) * MATERIAL_SAMPLER_BITS)) | (CLAMPED << ((SLOT_SPLAT + 1 - OWN_SLOT_FIRST) * MATERIAL_SAMPLER_BITS));
const NO_UV_TRANSFORM: readonly number[] = [1, 1, 0, 0];
const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const NO_LAYER: readonly number[] = [0.5, 0.5, 0.5, 10];

/** The texture table's exports (`render-wasm/src/exports/textures.rs`), as `materialTextures.ts` reads them. */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
  texture_free(texture: number): number;
  /** What the device said since of the levels taken (the file's header); a core without it vouches for none. */
  texture_answer?(texture: number): number;
}

function textureCalls(host: CoreHost): TextureCalls | null {
  const call = host.memory.call as unknown as Partial<TextureCalls>;
  return call.texture_alloc && call.texture_stage && call.texture_write && call.texture_free ? (call as TextureCalls) : null;
}

/** An image file's RGBA8 texels at `size`², its first row first; null where the platform decodes no image. */
type LayerImages = (reference: string, size: number) => Promise<Uint8Array | null>;

/** Decodes a project image resized to `size`², as Babylon's path does (`canvasImageLoader`), with its colour as the file has it. */
const layerImages: LayerImages = async (reference, size) => {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const bytes = await Assets.bytes(normalizeAssetPath(reference));
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { resizeWidth: size, resizeHeight: size, resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    const ctx = new OffscreenCanvas(size, size).getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, size, size).data;
    return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  } finally {
    bitmap.close();
  }
};

/** One map in the core's texture table: its handle, and which of its layers the device has. */
class CoreMap {
  handle = 0;
  /** The device never takes it (said by its terrain). */
  refused = false;
  private width = 0;
  private height = 0;
  private depth = 0;
  /** A bit a layer whose level 0 the core has not taken. */
  private waiting = 0;
  /** A level was taken that the device has yet to say it had the memory for. */
  private unvouched = false;

  constructor(
    private readonly host: CoreHost,
    private readonly calls: TextureCalls,
    private readonly format: number,
  ) {}

  /** The device has every layer. */
  get whole(): boolean {
    return this.handle !== 0 && this.waiting === 0 && !this.refused;
  }

  /** Makes it `width` × `height` texels, `depth` layers, none taken; true when it is another texture than before. False, with no texture, where the core has no room. */
  shape(width: number, height: number, depth: number): boolean {
    if (this.handle !== 0 && this.width === width && this.height === height && this.depth === depth) return false;
    this.free();
    this.handle = this.calls.texture_alloc(width, height, depth, this.format, TEXTURE_GENERATE_MIPS) >>> 0;
    this.width = width;
    this.height = height;
    this.depth = depth;
    this.waiting = this.handle === 0 ? 0 : depth >= 32 ? 0xffffffff : (1 << depth) - 1;
    return true;
  }

  /** Layer `layer` is to be written again (its texels changed, or the device was replaced). */
  stale(layer: number): void {
    if (this.handle !== 0) this.waiting |= 1 << layer;
  }

  /** Whether `layer` is still to be written. */
  wants(layer: number): boolean {
    return this.handle !== 0 && !this.refused && (this.waiting & (1 << layer)) !== 0;
  }

  /** Offers `bytes` as level 0 of `layer`; true when the core took them. */
  write(layer: number, bytes: Uint8Array): boolean {
    const calls = this.calls;
    const at = calls.texture_stage(bytes.length) >>> 0;
    if (at === 0) return false;
    // the staging call may grow the memory: its buffer is read after it
    new Uint8Array(this.host.memory.memory.buffer, at, bytes.length).set(bytes);
    const answer = calls.texture_write(this.handle, 0, at, bytes.length, layer) >>> 0;
    if (answer === REFUSED_FOR_GOOD) this.refused = true;
    if (answer !== TAKEN) return false;
    this.waiting &= ~(1 << layer);
    this.unvouched = this.calls.texture_answer !== undefined;
    return true;
  }

  /**
   * What the device said since of the levels taken (the file's header): true, once, when it had no memory for them.
   * Every layer is then to be written again. Asked once a frame while a taking is unanswered; else a comparison.
   */
  lost(): boolean {
    if (!this.unvouched) return false;
    const answer = this.calls.texture_answer!(this.handle) >>> 0;
    if (answer === ANSWER_WAITING) return false;
    this.unvouched = false;
    if (answer !== ANSWER_AGAIN) return false;
    this.waiting = this.depth >= 32 ? 0xffffffff : (1 << this.depth) - 1;
    return true;
  }

  free(): void {
    if (this.handle !== 0) this.calls.texture_free(this.handle);
    this.handle = 0;
    this.waiting = 0;
    this.refused = false;
    this.unvouched = false;
  }
}

/** The layer arrays' texels decoded and not all taken yet. */
interface LayerTexels {
  readonly depth: number;
  /** A layer after another, {@link LAYER_TEXTURE_SIZE}² × 4 bytes each; null: no layer has one. */
  readonly albedo: Uint8Array | null;
  readonly normal: Uint8Array | null;
}

/** The colour of a terrain with no layers in the distance field (`babylon/terrain/terrainDrawing.ts`). */
const NO_LAYERS_COLOUR = [0.5, 0.5, 0.5] as const;

/** One terrain: the plugin's port, and its rows and maps in the core. */
class CoreTerrain implements TerrainDrawingPort {
  /** Its rows' handles; 0 until the core gave one. */
  row = 0;
  material = 0;
  private readonly heightMap: CoreMap | null;
  private readonly splatMaps: readonly [CoreMap, CoreMap] | null;
  private readonly albedoMap: CoreMap | null;
  private readonly normalMap: CoreMap | null;
  // --- what the plugin gave ---
  private sizeX = 0;
  private sizeZ = 0;
  private heightRange = 0;
  private samples = 0;
  /** Its heights' ends, metres (task D8c1: its row in the distance field). */
  private low = 0;
  private high = 0;
  private heights: Uint16Array | null = null;
  private heightBytes: Uint8Array | null = null;
  /** The height rows to encode again (`dirtyLast` under `dirtyFirst`: none). */
  private dirtyFirst = 0;
  private dirtyLast = -1;
  private splatSize = 0;
  private splats: readonly Uint8Array[] = [];
  /** The node's matrix, column-major, in render space. */
  private readonly world = new Float64Array(IDENTITY);
  private readonly layers = new Float32Array(TERRAIN_LAYERS_MOST * 4);
  private layerCount = 0;
  private triplanar = Math.cos(Math.PI / 4);
  private layerKey = "";
  private layerFiles: readonly TerrainDrawLayer[] = [];
  /** The layers' texels read last, kept until the device has them; and whether the arrays hold colour and normals. */
  private texels: LayerTexels | null = null;
  /** The reads of the layers' images in flight. */
  private reading = 0;
  private hasAlbedo = false;
  private hasNormal = false;
  private visible = true;
  private casts = false;
  /** This frame's patches: the plugin's selection, kept by it, and how its levels are read. */
  private patches: TerrainDrawPatches | null = null;
  private cells = 0;
  private skirt: ((level: number) => number) | null = null;
  // --- what the core has ---
  /** The terrain row, and the material row, are to be written. */
  private stale = true;
  private materialStale = true;
  /** The row as written last is live: its patches are in the list. */
  private live = false;
  /** Whether the row as written last is live: its details' rows are live with it (`terrainDetails.ts`). */
  get rowLive(): boolean {
    return this.live;
  }
  private version = 0;
  private attaches: number;
  /** Task D8c1: steps with each height map the core took; its one colour (null: to be worked out again), and its layers' texels. */
  private heightsTaken = 0;
  /** The heights its row was last written with, and whether its matrix has changed since (see {@link write}). */
  private heightsSaid = 0;
  private placed = false;
  private colour: readonly number[] | null = null;
  private colourTexels: readonly (Uint8Array | null)[] = [];
  private refusedSaid = false;
  private disposed = false;

  constructor(
    private readonly store: Terrains,
    private readonly name: string,
    private readonly cannotDraw: CannotDraw,
  ) {
    const host = store.host, calls = store.calls;
    this.attaches = host.deviceAttaches;
    this.heightMap = calls && new CoreMap(host, calls, TEXTURE_FORMAT_RGBA8);
    this.splatMaps = calls ? [new CoreMap(host, calls, TEXTURE_FORMAT_RGBA8), new CoreMap(host, calls, TEXTURE_FORMAT_RGBA8)] : null;
    this.albedoMap = calls && new CoreMap(host, calls, TEXTURE_FORMAT_RGBA8_SRGB);
    this.normalMap = calls && new CoreMap(host, calls, TEXTURE_FORMAT_RGBA8);
    this.layers.set(NO_LAYER);
  }

  // --- The plugin's port ----------------------------------------------------------------------------------------------

  setShape(sizeX: number, sizeZ: number, height: number, minY: number, maxY: number): void {
    if (this.low !== minY || this.high !== maxY) this.stale = true;
    this.low = minY;
    this.high = maxY;
    if (this.sizeX === sizeX && this.sizeZ === sizeZ && this.heightRange === height) return;
    this.sizeX = sizeX;
    this.sizeZ = sizeZ;
    this.heightRange = height;
    // the normals are of the shape too
    this.dirtyFirst = 0;
    this.dirtyLast = this.samples - 1;
    this.stale = true;
  }

  setHeights(resolution: number, data: Uint16Array, z0 = 0, z1 = resolution - 1): void {
    if (this.samples !== resolution || this.heightBytes === null) {
      this.heightBytes = new Uint8Array(resolution * resolution * 4);
      this.samples = resolution;
      z0 = 0;
      z1 = resolution - 1;
    }
    this.heights = data;
    if (this.dirtyLast < this.dirtyFirst) {
      this.dirtyFirst = z0;
      this.dirtyLast = z1;
    } else {
      this.dirtyFirst = Math.min(this.dirtyFirst, z0);
      this.dirtyLast = Math.max(this.dirtyLast, z1);
    }
  }

  setSplat(resolution: number, maps: readonly Uint8Array[]): void {
    const count = Math.min(maps.length, 2);
    if (this.splatSize !== resolution || this.splats.length !== count) this.materialStale = this.stale = true;
    this.splatSize = resolution;
    this.splats = maps;
    const held = this.splatMaps;
    if (held === null) return;
    for (let i = 0; i < 2; i++) {
      if (i >= count) held[i]!.free();
      else if (!held[i]!.shape(resolution, resolution, 1)) held[i]!.stale(0);
      else this.materialStale = this.stale = true;
    }
  }

  setLayers(layers: readonly TerrainDrawLayer[], triplanarAngleDeg: number): void {
    const count = Math.min(layers.length, TERRAIN_LAYERS_MOST), into = this.layers;
    const triplanar = Math.cos((triplanarAngleDeg * Math.PI) / 180);
    let moved = count !== this.layerCount || triplanar !== this.triplanar;
    for (let i = 0; i < Math.max(count, 1); i++) {
      const l = layers[i];
      for (let k = 0; k < 4; k++) {
        const value = Math.fround(l === undefined ? NO_LAYER[k]! : k < 3 ? l.tint[k]! : l.tiling);
        if (into[i * 4 + k] !== value) moved = true;
        into[i * 4 + k] = value;
      }
    }
    this.layerCount = count;
    this.triplanar = triplanar;
    if (moved) {
      this.stale = true;
      this.colour = null;
    }
    let key = "";
    for (let i = 0; i < count; i++) key += `${layers[i]!.albedo}|${layers[i]!.normal}|${layers[i]!.mask};`;
    if (key === this.layerKey) return;
    this.layerKey = key;
    this.layerFiles = layers.slice(0, count);
    void this.loadLayers(this.layerFiles, key);
  }

  /** The node's whole matrix (place, turn and scale), in render space: the row's `world` (layout revision 13). */
  setMatrix(m: ArrayLike<number> | null, offset = 0): void {
    const w = this.world;
    for (let i = 0; i < 16; i++) {
      const value = m ? m[offset + i]! : IDENTITY[i]!;
      if (w[i] !== value) {
        w[i] = value;
        this.placed = this.stale = true;
      }
    }
  }

  /** Not drawn yet (see the file's header). */
  setLightmap(slot: LightmapSlot | null): void {
    if (slot !== null) this.cannotDraw.warnOnce("terrainLightmaps");
  }

  /** Its row is written again: the distance field asks for it (task D8c1). */
  tell(): void {
    this.stale = true;
  }

  setPatches(patches: TerrainDrawPatches, cells: number, skirt: (level: number) => number): void {
    this.patches = patches;
    this.cells = cells;
    this.skirt = skirt;
  }

  setVisible(visible: boolean): void {
    if (visible !== this.visible) this.stale = true;
    this.visible = visible;
  }

  setCastShadows(on: boolean): void {
    if (on !== this.casts) this.stale = true;
    this.casts = on;
  }

  /** The core tells its shadow plan of the terrain itself (`TerrainFeed`): no drawable casts for it. */
  casters(): void {}

  /** Whether its heights are with the core, so what it draws is the terrain (or never will be: nothing waits for it). */
  loaded(): boolean {
    const map = this.heightMap;
    return this.heights !== null && (map === null || map.refused || (map.whole && this.dirtyLast < this.dirtyFirst));
  }

  /** Whether its layers' images are with the core, or are not to come: what a reflection probe's picture waits for (task D13b). */
  layered(): boolean {
    return this.reading === 0 && (this.texels === null || this.albedoMap === null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const host = this.store.host;
    if (this.row !== 0) {
      fieldRowsOf(host).dropTerrain(this.row);
      host.free(TERRAIN.id, this.row);
    }
    if (this.material !== 0) host.free(MATERIAL.id, this.material);
    this.row = this.material = 0;
    this.heightMap?.free();
    this.splatMaps?.[0].free();
    this.splatMaps?.[1].free();
    this.albedoMap?.free();
    this.normalMap?.free();
    this.texels = null;
    this.store.remove(this);
  }

  // --- The frame ------------------------------------------------------------------------------------------------------

  /** The patches the frame's list takes of it: those of the selection while its row, as last written, is live. */
  get patchCount(): number {
    return this.live && this.patches !== null ? this.patches.count : 0;
  }

  /** The maps whose texels changed, or that the device has not taken, are offered (a call here may grow the memory: no view is held over it). */
  upload(): void {
    const host = this.store.host;
    if (host.deviceAttaches !== this.attaches) {
      // a new device has none of the texels: the handles stand
      this.attaches = host.deviceAttaches;
      this.dirtyFirst = 0;
      this.dirtyLast = this.samples - 1;
      this.heightMap?.stale(0);
      this.splatMaps?.[0].stale(0);
      this.splatMaps?.[1].stale(0);
      if (this.layerKey !== "") void this.loadLayers(this.layerFiles, this.layerKey);
    }
    // A map the device had no memory for (K58; the file's header): the height and splat maps' texels are kept here and
    // are offered below; the layer arrays' are decoded again (both: their texels are dropped once taken).
    this.heightMap?.lost();
    this.splatMaps?.[0].lost();
    this.splatMaps?.[1].lost();
    const albedoLost = this.albedoMap?.lost() ?? false, normalLost = this.normalMap?.lost() ?? false;
    if ((albedoLost || normalLost) && this.layerKey !== "") void this.loadLayers(this.layerFiles, this.layerKey);
    const map = this.heightMap, bytes = this.heightBytes;
    if (map !== null && bytes !== null && this.heights !== null && this.sizeX > 0 && this.sizeZ > 0) {
      const n = this.samples;
      if (map.shape(n, n, 1)) this.materialStale = this.stale = true;
      if (this.dirtyLast >= this.dirtyFirst) {
        encodeHeightMap(n, this.heights, this.sizeX, this.sizeZ, this.heightRange, bytes, this.dirtyFirst, this.dirtyLast);
        this.dirtyFirst = 0;
        this.dirtyLast = -1;
        map.stale(0);
      }
      // new heights are new shadows: the row is written with them
      if (map.wants(0) && map.write(0, bytes)) {
        this.stale = true;
        this.heightsTaken++;
      }
      else if (map.refused) this.refuse("height map", n);
    }
    const splats = this.splatMaps;
    if (splats !== null) {
      for (let i = 0; i < 2 && i < this.splats.length; i++) {
        const splat = splats[i]!;
        if (splat.wants(0) && splat.write(0, this.splats[i]!)) {
          this.stale = true;
          this.colour = null;
        }
        else if (splat.refused) this.refuse("splat map", this.splatSize);
      }
    }
    const texels = this.texels;
    if (texels !== null && this.albedoMap !== null && this.normalMap !== null) {
      const albedo = this.offer(this.albedoMap, texels.albedo, texels.depth), normal = this.offer(this.normalMap, texels.normal, texels.depth);
      if (albedo !== this.hasAlbedo || normal !== this.hasNormal) this.stale = true;
      this.hasAlbedo = albedo;
      this.hasNormal = normal;
      const done = (map: CoreMap, of: Uint8Array | null): boolean => of === null || map.whole || map.refused;
      if (done(this.albedoMap, texels.albedo) && done(this.normalMap, texels.normal)) this.texels = null;
    }
  }

  /** Its two rows, where they changed (after every {@link upload}: the views taken here hold until the next call that may grow the memory). */
  write(): void {
    const host = this.store.host;
    if (this.row === 0 && (this.row = host.alloc(TERRAIN.id)) !== 0) this.stale = true;
    if (this.material === 0 && (this.material = host.alloc(MATERIAL.id)) !== 0) this.materialStale = this.stale = true;
    if (this.row === 0 || this.material === 0) {
      this.live = false;
      return;
    }
    if (this.materialStale) {
      this.materialStale = false;
      this.writeMaterial();
    }
    if (!this.stale) return;
    // A frame that moves the render origin writes every terrain's row, so the virtual shadow maps take a row of it as
    // moved and draw no page again (`virtual_shadows/terrain.rs`): new heights of that frame are said in the next as well.
    this.stale = this.live && this.placed && this.heightsSaid !== this.heightsTaken;
    this.heightsSaid = this.heightsTaken;
    this.placed = false;
    const row = host.meshes.markWritten(TERRAIN, this.row);
    if (row === 0) return;
    const t = host.table(TERRAIN);
    const splats = this.splatMaps;
    let drawn = this.visible && this.heightMap !== null && this.heightMap.whole && this.dirtyLast < this.dirtyFirst;
    for (let i = 0; i < 2 && i < this.splats.length; i++) drawn &&= splats![i]!.whole;
    this.live = drawn;
    if (fieldRowsOf(host).following) this.tellField(drawn);
    if (!drawn) {
      t.flags[row] = 0;
      return;
    }
    t.flags[row] = TERRAIN_FLAGS.LIVE | (this.casts ? TERRAIN_FLAGS.CASTS : 0) | (this.hasAlbedo ? TERRAIN_FLAGS.HAS_ALBEDO : 0) | (this.hasNormal ? TERRAIN_FLAGS.HAS_NORMAL : 0);
    t.world.set(this.world, row * 16);
    // the material row it draws with (the core searches no table for it)
    t.material[row] = this.material;
    // (retired at revision 13: `world` holds the place)
    for (let i = 0; i < 4; i++) t.origin[row * 4 + i] = 0;
    t.size[row * 4] = this.sizeX;
    t.size[row * 4 + 1] = this.sizeZ;
    t.size[row * 4 + 2] = this.heightRange;
    t.size[row * 4 + 3] = this.samples;
    t.height[row] = this.heightMap!.handle;
    t.splat[row * 2] = this.splats.length > 0 ? splats![0].handle : 0;
    t.splat[row * 2 + 1] = this.splats.length > 1 ? splats![1].handle : 0;
    t.albedo[row] = this.hasAlbedo ? this.albedoMap!.handle : 0;
    t.normal[row] = this.hasNormal ? this.normalMap!.handle : 0;
    t.layerCount[row] = this.layerCount;
    t.layers.set(this.layers, row * TERRAIN_LAYERS_MOST * 4);
    t.triplanar[row] = this.triplanar;
    t.owner[row] = 0; // the port is not told its node
  }

  /** Its row in the global distance field (task D8c1). (Of its own: a closure in {@link write} costs it a context a frame.) */
  private tellField(drawn: boolean): void {
    this.colour ??= terrainAlbedo(
      Array.from({ length: this.layerCount }, (_, i) => ({ tint: [this.layers[i * 4]!, this.layers[i * 4 + 1]!, this.layers[i * 4 + 2]!] as const, texels: this.colourTexels[i] ?? null })),
      this.splatSize > 0 ? { resolution: this.splatSize, maps: this.splats } : null,
      NO_LAYERS_COLOUR,
    );
    fieldRowsOf(this.store.host).terrain(this.row, drawn, this.heightsTaken, this.low, this.high, this.colour);
  }

  /** Its patches into rows `first` on of the frame's list, `most` at most; the rows written. */
  writePatches(t: PatchViews, first: number, most: number): number {
    const p = this.patches, skirt = this.skirt;
    if (!this.live || p === null || skirt === null) return 0;
    const count = Math.min(p.count, most, t.terrain.length - first);
    const cellX = this.sizeX / this.cells, cellZ = this.sizeZ / this.cells, handle = this.row;
    for (let i = 0; i < count; i++) {
      const at = first + i, level = p.level[i]!, span = this.cells >> level;
      t.terrain[at] = handle;
      // its corner in the terrain's own space: the terrain's matrix places it
      t.corner[at * 2] = p.ix[i]! * span * cellX;
      t.corner[at * 2 + 1] = p.iz[i]! * span * cellZ;
      // (retired at revision 13)
      t.origin[at * 2] = t.origin[at * 2 + 1] = 0;
      t.span[at] = span * cellX;
      t.skirt[at] = Math.max(skirt(level), 1e-3);
      t.range[at * 2] = p.low[i]!;
      t.range[at * 2 + 1] = p.high[i]!;
      t.level[at] = level;
      t.stitch[at] = p.stitch[i]! & 15;
    }
    return count;
  }

  /** The material row the core draws it with: a rough dielectric (as Babylon's path), and the three maps the kind reads. */
  private writeMaterial(): void {
    const host = this.store.host, handle = this.material, surface = this.store.surface;
    host.meshes.writeMaterial(handle, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, NO_UV_TRANSFORM, ++this.version);
    host.meshes.writeMaterialSurface(handle, surface);
    const row = handle & HANDLE_INDEX_MASK, t = host.table(MATERIAL);
    t.shadingModel[row] = 0;
    t.shader[row] = 0;
    for (let i = 0; i < 2; i++) t.keywords[row * 2 + i] = t.features[row * 2 + i] = 0;
    for (let i = 0; i < 4; i++) t.values[row * 4 + i] = 0;
    const at = row * OWN_SLOTS, splats = this.splatMaps;
    for (let i = 0; i < OWN_SLOTS; i++) t.textures[at + i] = 0;
    t.textures[at + SLOT_HEIGHT - OWN_SLOT_FIRST] = this.heightMap?.handle ?? 0;
    t.textures[at + SLOT_SPLAT - OWN_SLOT_FIRST] = this.splats.length > 0 ? (splats?.[0].handle ?? 0) : 0;
    t.textures[at + SLOT_SPLAT + 1 - OWN_SLOT_FIRST] = this.splats.length > 1 ? (splats?.[1].handle ?? 0) : 0;
    t.textureSamplers[row] = SAMPLERS;
  }

  /** Offers the layers of `map` not taken yet from `texels`; whether the device has the whole array. */
  private offer(map: CoreMap, texels: Uint8Array | null, depth: number): boolean {
    if (texels === null) return false;
    const size = LAYER_TEXTURE_SIZE, bytes = size * size * 4;
    map.shape(size, size, depth);
    for (let layer = 0; layer < depth; layer++) {
      if (map.wants(layer)) map.write(layer, texels.subarray(layer * bytes, (layer + 1) * bytes));
    }
    if (map.refused) this.refuse("layer array", size);
    return map.whole;
  }

  /** Reads `layers`' images and composes the two arrays' texels, for {@link upload} to offer. */
  private async loadLayers(layers: readonly TerrainDrawLayer[], key: string): Promise<void> {
    const size = LAYER_TEXTURE_SIZE, texels = size * size, images = this.store.images;
    const load = (ref: string): Promise<Uint8Array | null> => (ref ? images(ref, size).catch(() => null) : Promise.resolve(null));
    this.reading++;
    const [albedos, masks, normals] = await Promise.all([Promise.all(layers.map((l) => load(l.albedo))), Promise.all(layers.map((l) => load(l.mask))), Promise.all(layers.map((l) => load(l.normal)))]);
    this.reading--;
    if (this.disposed || key !== this.layerKey) return;
    const haveAlbedo = albedos.some((a) => a !== null), haveNormal = normals.some((n) => n !== null);
    const depth = Math.max(1, layers.length);
    const albedo = haveAlbedo ? new Uint8Array(texels * 4 * depth) : null, normal = haveNormal ? new Uint8Array(texels * 4 * depth) : null;
    for (let i = 0; i < depth; i++) {
      if (albedo) albedoLayer(texels, albedos[i] ?? null, masks[i] ?? null, albedo.subarray(i * texels * 4, (i + 1) * texels * 4));
      if (normal) normalLayer(texels, normals[i] ?? null, normal.subarray(i * texels * 4, (i + 1) * texels * 4));
    }
    // the arrays are written anew, whole: until they are, the layers draw their tints
    if (albedo) for (let i = 0; i < depth; i++) this.albedoMap?.stale(i);
    if (normal) for (let i = 0; i < depth; i++) this.normalMap?.stale(i);
    if (!albedo) this.albedoMap?.free();
    if (!normal) this.normalMap?.free();
    this.texels = { depth, albedo, normal };
    this.colourTexels = albedos.map((a) => a ?? null);
    this.colour = null;
    this.stale = true;
  }

  /** Says, once, that the device takes no `what` of this terrain. */
  private refuse(what: string, side: number): void {
    if (this.refusedSaid) return;
    this.refusedSaid = true;
    console.warn(`[myco] the terrain "${this.name}" is not drawn as it is: the device takes no ${what} of ${side} texels a side.`);
  }
}

/** The patch list's columns. */
type PatchViews = TableViews<typeof TERRAIN_PATCH>;

/** One core's terrains: what the drawer's half and the row writer share. */
class Terrains {
  readonly calls: TextureCalls | null;
  readonly list: CoreTerrain[] = [];
  readonly images: LayerImages = layerImages;
  /** `FieldRows.version` when the terrains were last told to the distance field. */
  private fieldVersion = 0;
  /** The surface every terrain's material row has (`babylon/terrain/terrainDrawing.ts`' PBR material: rough, no metal). */
  readonly surface: MaterialSurface = {
    baseColor: [1, 1, 1, 1],
    metallic: 0,
    roughness: 0.9,
    normalScale: 1,
    emissive: [0, 0, 0],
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
  /** The list's first row of this frame's patches (the count the writers before left), and how many `prepare` counted. */
  private first = 0;
  private counted = 0;
  /** The terrains' details (`terrainDetails.ts`), once the drawer's half was asked for its ports. */
  private details: TerrainDetailRows | null = null;

  constructor(readonly host: CoreHost) {
    this.calls = textureCalls(host);
    waitsFor(host, () => this.list.every((terrain) => terrain.layered()));
  }

  /**
   * The ports the plugin's feature draws through; `grass` is the clump its `builtin:grass` details draw. A details
   * port is told its terrain (`createDetails`' second argument): one that is no terrain of this store (another
   * backend's port) has no rows here, and its details draw nothing.
   */
  drawing(context: CoreFrameContext, grass: TerrainGrassGeometry): TerrainDrawingHost {
    const details = (this.details ??= new TerrainDetailRows(this.host, grass));
    return {
      create: (name) => {
        const terrain = new CoreTerrain(this, name, context.cannotDraw);
        this.list.push(terrain);
        // the terrain table has no row until it is asked for one
        this.host.reserve(TERRAIN.id, 1);
        return terrain;
      },
      createDetails: (name, terrain) => details.create(name, terrain instanceof CoreTerrain && this.list.includes(terrain) ? terrain : null),
      view: (out) => mainView(context, out),
    };
  }

  remove(terrain: CoreTerrain): void {
    const at = this.list.indexOf(terrain);
    if (at >= 0) this.list.splice(at, 1);
  }

  /**
   * Before `frame_begin`: the maps offered, then the rows that changed (a row table is written from the window's open,
   * R55), so the patches counted are those of the terrains whose rows are live in this frame; and room for the rows
   * and the list.
   */
  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const list = this.list;
    if (list.length === 0) return;
    // (D8c1) the global distance field has a use from now on: every terrain is told to it
    const field = fieldRowsOf(this.host).version;
    if (field !== this.fieldVersion) {
      this.fieldVersion = field;
      for (let i = 0; i < list.length; i++) list[i]!.tell();
    }
    for (let i = 0; i < list.length; i++) list[i]!.upload();
    for (let i = 0; i < list.length; i++) list[i]!.write();
    this.details?.prepare(capacities, settings);
    let patches = 0;
    for (let i = 0; i < list.length; i++) patches += list[i]!.patchCount;
    this.first = settings.terrainPatchCount ?? 0;
    this.counted = patches;
    settings.terrainPatchCount = this.first + patches;
    capacities.terrainPatches = Math.max(capacities.terrainPatches ?? 0, this.first + patches);
    capacities.terrains = Math.max(capacities.terrains ?? 0, list.length);
    capacities.materials += list.length;
  }

  /** Between `frame_begin` and `plan`: the frame's patches into the list, from the row the writers before left. */
  write(): void {
    const list = this.list;
    // (the details first: their rows name the terrains' rows as `prepare` wrote them)
    this.details?.write();
    if (this.counted === 0) return;
    const t = this.host.table(TERRAIN_PATCH), end = this.first + this.counted;
    let at = this.first;
    for (let i = 0; i < list.length && at < end; i++) at += list[i]!.writePatches(t, at, end - at);
    // (a terrain disposed between the two steps: its rows name no terrain, which the core leaves out)
    for (; at < end && at < t.terrain.length; at++) t.terrain[at] = 0;
    this.counted = 0;
  }
}

/** The main view as the terrain's patch selection reads it, in render space (the space of the matrices the ports are given). */
function mainView(context: CoreFrameContext, out: TerrainCameraInfo): boolean {
  const camera = context.renderHost.viewCamera();
  if (!camera) return false;
  const node = camera.gameObject;
  out.eye[0] = out.eye[1] = out.eye[2] = 0;
  if (node.transform) {
    const m = renderSpace(node.world).matrix(node.world, node.entity), o = node.entity * 16;
    out.eye[0] = m[o + 12]!;
    out.eye[1] = m[o + 13]!;
    out.eye[2] = m[o + 14]!;
  }
  const grid = context.pixelGrid();
  out.heightPx = Math.max(1, grid.height * grid.pixelRatio * camera.viewportSize.y);
  out.orthographic = camera.projection === "orthographic";
  out.fovY = (camera.fieldOfView * Math.PI) / 180;
  out.orthoHalfHeight = out.orthographic ? camera._effectiveOrthographicSize(Math.round(out.heightPx)) : 0;
  return true;
}

const stores = new WeakMap<CoreHost, Terrains>();
/** `host`'s terrains: one store a core, made on first use. */
function terrainsOf(host: CoreHost): Terrains {
  let store = stores.get(host);
  if (!store) stores.set(host, (store = new Terrains(host)));
  return store;
}

/** The `terrain` drawer's core half: the plugin's feature over the core's terrain rows. */
export const terrainDrawer: BuiltinDrawerFactory<"terrain"> = (context, options): RenderFeature => options.feature(terrainsOf(context.host).drawing(context, options.grass));

/** The row writer that sends the terrains the drawer holds: registered beside {@link terrainDrawer} (the file's header). */
export const terrainRows: RowWriterFactory = (context): RowWriter => {
  const store = terrainsOf(context.host);
  return {
    sync() {},
    prepare: (capacities, settings) => store.prepare(capacities, settings),
    write: () => store.write(),
  };
};
