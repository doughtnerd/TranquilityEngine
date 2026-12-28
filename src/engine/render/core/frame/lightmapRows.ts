/**
 * @internal The lightmap table's rows on the core frame's path (table 31; task D5a, ruling R99; ADR 0690 §7): one row a
 * lightmap atlas a batch of the World's draws with (`LightmapAtlas`, by identity), which the batch names in
 * `Batch.lightmap` under `BATCH_FLAGS.LIGHTMAP`. Owned by `worldRows.ts`. No Babylon.
 *
 * **Bound, not received.** The mesh kinds bind the row's two textures as their draws' own (slots 10 and 11,
 * `render-core`'s `Tables::lightmap_textures`), and each instance carries its rectangle (`VertexCtx.inst_st`). Nothing
 * reads them until the decode, a lighting slot of CM4, so the World scan still says lightmaps are not drawn.
 *
 * **The textures** are the core's, sent and re-fetched as a material's are (`materialTextures.ts`, a source of this
 * file's own), but as `lightmapPlugin.ts` 183 uploads them for Babylon: the PNG's top row first (v = 0, as the bake
 * lists texels), linear data, and level 0 alone (a chart must not bleed into its neighbour). They are decoded by the
 * engine's own PNG codec: a canvas holds colours multiplied by their alpha, and the RGBD divisor is in the alpha.
 *
 * **Until an atlas is whole** on the core's device (loading, lost with a device) its row names no texture: a draw that
 * names one that is not whole is left out, and a renderer must not vanish while its lightmap loads.
 *
 * **A new bake** (H7, Q11) of a scene drawn is taken up whole ({@link LightmapRows.follow}): the scene draws with the old
 * one, its file and its images, until every atlas of the new one is on the core's device, and goes on with it where one
 * of them could not be read or the core refused it (Q25: said, with why). Each scene's on its own: one that waits or is
 * refused holds no other back. When a folder holds a new bake: `render/bakeWrites.ts`. The table has 65,535 textures, so
 * the old atlases and the new stand in it side by side.
 *
 * **Counted:** a row and its textures go with the last batch that holds them. A steady frame compares a few numbers.
 */
import { decodePng } from "../../../core/png";
import { fetchAssetBytes } from "../../../scene/Assets";
import type { TextureInfo } from "../../../scene/models";
import type { ComingBake, LightmapAtlas, WorldLightmaps } from "../../lightmaps/worldLightmaps";
import { LIGHTMAP, LIGHTMAP_FLAGS } from "../abi";
import type { FrameCapacities } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import type { CoreFrameContext } from "./hooks";
import { MaterialTextures, type ImageDecoder } from "./materialTextures";

/** One atlas's row, as a batch holds it. */
export interface LightmapRow {
  readonly atlas: LightmapAtlas;
  /** The row's handle; 0 until made. */
  readonly handle: number;
}

interface Row extends LightmapRow {
  handle: number;
  /** The atlas's images (null: none; "" of a placeholder is none too). */
  readonly light: TextureInfo | null;
  readonly direction: TextureInfo | null;
  users: number;
  /** The row names every texture it has, whole on the core's device. */
  settled: boolean;
}

/** The decoder of an atlas's image: exact bytes, the top row first (see the file's header). */
const decodeAtlas: ImageDecoder = async (texture) => {
  const png = await decodePng(await fetchAssetBytes((texture as TextureInfo).src!));
  const { width, height, channels, depth, data } = png;
  if (channels !== 4 || depth !== 8) throw new Error("a lightmap atlas is an 8-bit RGBA PNG");
  return { width, height, data: data as Uint8Array };
};

/** See the file's header. */
export class LightmapRows {
  private readonly rows = new Map<LightmapAtlas, Row>();
  private readonly textures: MaterialTextures;
  /** Rows whose columns are not final: not made yet, or a texture of theirs is not whole. */
  private unsettled = 0;
  /** A row is to be looked at whatever the textures say: it is new, had no room, or its device went. */
  private stale = false;
  /** The most rows the table was reserved for (it has none until asked). */
  private reserved = 0;
  /** The textures' `taken` when the rows were last looked at. */
  private taken = 0;
  private attaches: number;
  /** The World's lightmaps whose new bakes are taken up here ({@link follow}), and the end of that. */
  private lightmaps: WorldLightmaps | null = null;
  private undefer: (() => void) | null = null;
  /** The bakes coming, as last asked, and the rows held of them until each is taken up or refused. */
  private next: readonly ComingBake[] = [];
  private readonly coming: Row[] = [];

  constructor(private readonly context: CoreFrameContext) {
    this.textures = new MaterialTextures(context, decodeAtlas, 1, (image) => this.coming.some((row) => row.light === image || row.direction === image));
    this.attaches = context.host.deviceAttaches;
  }

  /**
   * Once a frame, before the renderers' places are looked at: a new bake of a scene drawn is taken up in the frame that
   * finds its atlases whole, and its rows are held meanwhile. One with an atlas the core has given up on is refused.
   */
  follow(lightmaps: WorldLightmaps): void {
    if (lightmaps !== this.lightmaps) {
      this.unfollow();
      this.lightmaps = lightmaps;
      this.undefer = lightmaps.defer();
    }
    const next = lightmaps.coming(), coming = this.coming;
    if (next !== this.next) {
      // (after a take: the batches hold those they draw)
      const before = coming.splice(0);
      this.next = next;
      for (const { scene, atlases } of next) if (this.draws(scene)) for (const atlas of atlases) coming.push(this.hold(atlas) as Row);
      for (const row of before) this.drop(row);
    }
    for (let i = 0; i < next.length; i++) {
      const bake = next[i]!;
      let whole = true, why: string | null = null;
      for (let k = 0; k < coming.length; k++) {
        const row = coming[k]!;
        if (row.atlas.scene !== bake.scene) continue;
        whole &&= row.settled;
        why ??= this.failure(row.light) ?? this.failure(row.direction);
      }
      if (why !== null) lightmaps.refuse(bake, why);
      else if (whole) lightmaps.take(bake);
    }
  }

  /** Its World goes: nothing is taken up for it any more, and what was coming is let go. */
  unfollow(): void {
    for (const row of this.coming.splice(0)) this.drop(row);
    this.undefer?.();
    this.undefer = this.lightmaps = null;
    this.next = [];
  }

  /** Whether a batch draws with an atlas of `scene`. */
  private draws(scene: string): boolean {
    for (const atlas of this.rows.keys()) if (atlas.scene === scene) return true;
    return false;
  }

  /** Why `image` will not come, or null while it may (and for none). */
  private failure(image: TextureInfo | null): string | null {
    return image === null ? null : this.textures.failure(image, "data");
  }

  /** The row of `atlas`, held once more; made (and its textures asked for) when nothing holds it. */
  hold(atlas: LightmapAtlas): LightmapRow {
    let row = this.rows.get(atlas);
    if (row === undefined) {
      row = { atlas, handle: 0, light: image(atlas.lightUrl), direction: image(atlas.directionUrl), users: 0, settled: false };
      this.rows.set(atlas, row);
      this.unsettled++;
      this.stale = true;
      if (row.light !== null) this.textures.textureId(row.light, "data");
      if (row.direction !== null) this.textures.textureId(row.direction, "data");
    }
    row.users++;
    return row;
  }

  /** Lets go of a row {@link hold} gave: with its last user its row and textures are freed. */
  drop(held: LightmapRow): void {
    const row = held as Row;
    if (--row.users > 0 || this.rows.get(row.atlas) !== row) return;
    this.rows.delete(row.atlas);
    if (!row.settled) this.unsettled--;
    if (row.light !== null) this.textures.release(row.light, "data");
    if (row.direction !== null) this.textures.release(row.direction, "data");
    if (row.handle !== 0) this.context.host.free(LIGHTMAP.id, row.handle);
    row.handle = 0;
  }

  /** Before `frame_begin`: the table's rows. None held: nothing asked, the table has no row. */
  prepare(capacities: FrameCapacities): void {
    const n = this.rows.size;
    if (n === 0) return;
    capacities.lightmaps = Math.max(capacities.lightmaps ?? 0, n);
    if (n > this.reserved && this.context.host.reserve(LIGHTMAP.id, n - this.reserved)) this.reserved = n;
  }

  /** Between `frame_begin` and `plan`, before the batches that name them are written: the rows made and written. */
  write(): void {
    if (this.rows.size === 0) return;
    this.textures.step();
    const host = this.context.host, attaches = host.deviceAttaches;
    if (attaches !== this.attaches) {
      // the textures went with the device: every row again, without them until they are back
      this.attaches = attaches;
      this.unsettled = this.rows.size;
      this.stale = true;
      for (const row of this.rows.values()) row.settled = false;
    }
    // (an image that never comes leaves its row unsettled: looked at again when the core takes another, not each frame)
    if (this.unsettled === 0 || (!this.stale && this.textures.taken === this.taken)) return;
    this.taken = this.textures.taken;
    this.stale = false;
    for (const row of this.rows.values()) if (!row.settled && this.settle(row)) this.unsettled--;
  }

  /**
   * The surface's host goes, and the rows with it. The textures are given back first: an image still being read would
   * otherwise be sent when it lands, to a core that may be another surface's by then (H3).
   */
  forget(): void {
    this.unfollow();
    for (const row of this.rows.values()) {
      if (row.light !== null) this.textures.release(row.light, "data");
      if (row.direction !== null) this.textures.release(row.direction, "data");
    }
    this.rows.clear();
    this.unsettled = 0;
  }

  /** Writes `row` with the textures it has now, when they are not what it holds. True once it has them all. */
  private settle(row: Row): boolean {
    const host = this.context.host, made = row.handle === 0;
    if (made && (row.handle = host.alloc(LIGHTMAP.id)) === 0) {
      this.stale = true; // no room yet: the next frame's
      return false;
    }
    const light = row.light === null ? 0 : this.textures.whole(row.light, "data");
    const direction = row.direction === null ? 0 : this.textures.whole(row.direction, "data");
    const at = row.handle & HANDLE_INDEX_MASK, before = host.table(LIGHTMAP);
    if (made || before.light[at] !== light || before.direction[at] !== direction) {
      const written = host.meshes.markWritten(LIGHTMAP, row.handle), t = host.table(LIGHTMAP);
      let flags: number = LIGHTMAP_FLAGS.LIVE;
      // directional once the direction is there: its decode divides by what it reads
      if (direction !== 0) flags |= LIGHTMAP_FLAGS.DIRECTIONAL;
      if (row.atlas.filtering === "point") flags |= LIGHTMAP_FLAGS.POINT;
      t.flags[written] = flags;
      t.light[written] = light;
      t.direction[written] = direction;
      t.scale[written] = row.atlas.scale;
    }
    return (row.settled = (row.light === null || light !== 0) && (row.direction === null || direction !== 0));
  }
}

/** The image at `url` as a texture source takes one, or null for none and for a placeholder's "". */
function image(url: string | null): TextureInfo | null {
  return url ? { image: null, src: url, mimeType: "image/png" } : null;
}
