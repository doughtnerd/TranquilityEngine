/**
 * @internal The engine's material texture source on the core frame's path (ADR 0834; `core-frame.md` §5.2, C15's
 * texture half): what {@link MaterialTextureSource} answers for `materialRows.ts`, the core's `TextureId` of an image a
 * material names, from the core's texture table (`render-core/src/gpu/textures.rs`, through `texture_alloc`,
 * `texture_stage`, `texture_write` and `texture_free`). No Babylon.
 *
 * **Decoded on the page** as Babylon's path decodes the same asset, with no new dependency: a material asset's image is
 * read through the engine's asset layer (`Assets.url`, `fetchAssetBytes`), a model's own texture from what the model
 * gives (its URL, its bytes or its decoded image, as `babylon/modelMaterials.ts` 34 to 42 reads them). The rows go bottom
 * first, as Babylon uploads an `invertY` texture (`materialTextures.ts` 116 and `modelMaterials.ts` 31: `invertY: true`),
 * so the UVs read the same texels. A compressed (KTX2) image has no pixels the page can read: it stays the fallback
 * (compressed formats are CM5's).
 *
 * **A texture's bytes are its file's**, alpha or not (a normal map may keep a height in its alpha, and an opaque surface
 * shows the colour under it). A 2D canvas can't give them back: it stores colour multiplied by its alpha in 8 bits, so
 * colour is rounded by a low alpha and gone under none. So:
 * - a PNG that can hold transparency (`pngHasAlpha`) is decoded by the engine's own codec (`core/png.ts`), as the
 *   lightmaps' atlases are, to 8 bits a channel (the high byte of 16);
 * - any other image is decoded by the platform's `createImageBitmap` with no premultiplied alpha and no colour-space
 *   conversion, and read back through a 2D canvas: exact where alpha is 255 everywhere, as in every PNG without
 *   transparency and every JPEG, and faster;
 * - an image that comes back that way with a texel not opaque (a WebP, an AVIF, a GIF, a PNG the codec refuses such as an
 *   interlaced one, a model's image given decoded) had its colour rounded there, which is said once by its name.
 *
 * Neither way converts colour: the codec ignores the file's profile and gamma, and `colorSpaceConversion: "none"` has
 * the platform ignore them.
 *
 * **Formats by use:** a colour texture (`"color"`: base colour, emissive) is the table's sRGB format, which the GPU
 * decodes when it samples, as Babylon's `gammaSpace` textures; a data texture (`"data"`: normals, metal and roughness)
 * is linear. **Mips:** the table makes the full chain on the GPU from level 0 (a 2 × 2 box filter in linear light, as
 * Babylon's WebGPU `generateMipmaps` does); nothing here builds levels. A material asset's image whose import settings
 * turn mips off is made with one level (`mips` 1), as Babylon makes it (`babylon/materialTextures.ts` 116: `noMipmap:
 * sampling.mipmaps === "none"`), so its sampler reads level 0 alone, bilinear or nearest (`materialRows.ts`' sampler
 * table). A model's own texture has its chain (Babylon's default, `babylon/modelMaterials.ts` 30).
 *
 * **Shared** by path and use, as Babylon's material textures are kept "once per path and use" (`materialTextures.ts`'s
 * header): two materials naming one image as colour read one texture; a model's own texture is shared by its project
 * path when it has one, else by the texture object. An image's import settings choose its sampler, which is a column of
 * the material row (`materialRows.ts`), not the texture. Sent once: the bytes are dropped after the upload.
 *
 * **Counted and freed with their last material:** each {@link MaterialTextureSource.textureId} is a reference, each
 * {@link MaterialTextures.release} gives one back, and the last frees the core's texture (`texture_free`; its slot is
 * reused with a new generation). A load still on its way when the last reference goes is dropped when it lands.
 *
 * **Until it arrives** a texture answers 0, which the template reads as the fallback; when it arrives the source's
 * `version` moves and `materialRows.ts` writes the rows still waiting again. A texture that fails to load, or that the
 * core refuses, stays 0 and warns once; {@link MaterialTextures.failure} answers why, for an owner that draws something
 * else meanwhile (a lightmap's) and says it itself.
 *
 * **A level the core did not take** (`texture_write` answers 0: no device yet, as when an image is decoded before the
 * surface's first device attaches) is kept, with its handle given out (the core binds the fallback until the texture
 * is whole), and offered again at each frame's step ({@link MaterialTextures.step}) until the core takes it; then the
 * decoded image is dropped. A texture released while its level waits is no longer offered. A frame with nothing
 * waiting does nothing and allocates nothing.
 *
 * **A level the device refuses for good** (`texture_write` answers 2: a texture past its largest side, which nothing
 * said of one decoded before there was a device, or made on another) is dropped, not offered again (Q30). The texture is
 * then as one that can't be read: said once, with why, the fallback, and {@link MaterialTextures.failure} answers it; or
 * as it was, where the device holds it from before its file changed. It is tried again when its file changes, and on
 * another device.
 *
 * **A texture a browser has no memory for** (task Q34) is known only after its level was taken: `texture_answer` is
 * asked of it once a frame until the device has said. When it had none, the level is gone; the core names the texture
 * and draws its fallback, and here its image is decoded again, as after a replaced device, and offered each frame until
 * the core takes it, which it now does only once the device has the memory. {@link MaterialTextures.gone} counts them.
 *
 * **A replaced device** (task F7): the core keeps every handle across an attach but not the texture (the fallback is
 * bound until its level 0 is written again), and no bytes. Every texture is declared in {@link MaterialTextures.assets}
 * (`assetsTextures.ts`) with a re-fetch key, and the source watches it for the core's own attaches: the frame's step
 * that finds the core on another device than the one the levels were written on (`CoreHost.deviceAttaches`, which moves
 * only once the replacement is attached) tells the assets of a loss and of its restore, and their re-fetch decodes each
 * image again ({@link MaterialTextures.refetch}) and offers its level 0 at each step until the core takes it, on the new
 * device: once a texture a replacement, however many come. An image still waiting to be taken is offered as it is, and
 * one being decoded is not decoded twice. A file saved at another size meanwhile makes a texture of that size, as a
 * change does (below). A texture comes back when its fetch does, with nothing said; one whose file can't be read any
 * more is said, and draws as the fallback until its file changes (V3).
 *
 * **A file that changes** (`Assets.onChanged`: edited on disk, imported again, another language's variant; H5) is
 * decoded again and written into the texture it has, so the rows that draw it need no write; the read asked for last
 * is the one that counts, whichever lands last. An image that could not be read before is made then. One of another size,
 * or whose import settings turned its mips on or off, is made another texture (the core's keep their size and levels):
 * the old one is freed when the new one is there, and {@link MaterialTextures.remade} moves, so `materialRows.ts`
 * writes the rows that hold it before the next frame draws (H6). An image that can't be read now leaves the texture as
 * it was, which is said each time. Listened for while a texture is held, so a source let go hears nothing.
 *
 * **Without a texture table** (a module whose export list has no `texture_stage` and `texture_free`: before layout
 * revision 9 lists them) every texture answers 0 and the first asked warns once.
 */
import { onceWarner } from "../../../core/onceWarnings";
import { decodePng, pngHasAlpha, type PngImage } from "../../../core/png";
import { Assets, fetchAssetBytes } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { isSidecarPath, sidecarAsset } from "../../../scene/importSettings";
import type { TextureInfo } from "../../../scene/models";
import type { TextureUsage } from "../../feature/services";
import { TextureAssets } from "../assetsTextures";
import type { CoreHost } from "../CoreHost";
import type { CoreFrameContext } from "./hooks";
import type { MaterialTextureRef, MaterialTextureSource, MaterialTextureSourceFactory } from "./materialRows";
import { waitsFor } from "./worldReady";

/** An image decoded: RGBA8 with straight alpha, `width × 4` bytes a row, rows bottom to top (Babylon's `invertY`). */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** Decodes the image of a material texture; rejects when it can't (no file, not an image, a compressed one). */
export type ImageDecoder = (texture: MaterialTextureRef) => Promise<DecodedImage>;

/**
 * `texture_alloc`'s formats (`render_core::gpu::texture_format`): sRGB colour and linear data. Mirrored here until layout
 * revision 9 generates them.
 */
const FORMAT_SRGB = 1;
const FORMAT_LINEAR = 2;
/** `texture_alloc`'s `mips` for the full chain, made by the core (`GENERATE_MIPS`). */
const GENERATE_MIPS = 0;
/** What {@link MaterialTextures} hears of a level written: `texture_write`'s answers, and that it could not be staged. */
const LATER = 0, TAKEN = 1, REFUSED_FOR_GOOD = 2, NOT_STAGED = -1;
/** `texture_answer`'s answers (`render_core::gpu::texture_answer`; 1: the device has the texture). */
const WAITING = 0, AGAIN = 2;

/** Every use a file's texture may be held under. */
const USAGES: readonly TextureUsage[] = ["color", "data"];

/** The texture table's exports (`render-wasm/src/exports/textures.rs`). */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  /** 1 when the core took the level, 0 when not and it may yet (no device, no memory now), 2 when this device never does. */
  texture_write(texture: number, mip: number, ptr: number, length: number): number;
  texture_free(texture: number): number;
  /** What became of the levels taken: {@link WAITING} for the device's word, 1 it has them, {@link AGAIN} once when it had no memory (the page's module of a World drawn in a worker has none: the worker's core hears). */
  texture_answer?(texture: number): number;
}

/**
 * The table's calls on `host`, or null where its module has none. `texture_stage` and `texture_free` are not in the
 * generated export list until layout revision 9 (`render-abi`'s `EXPORTS`), so the host's calls are read as a partial
 * record here.
 */
function textureCalls(host: CoreHost): TextureCalls | null {
  const call = host.memory.call as unknown as Partial<TextureCalls>;
  return call.texture_alloc && call.texture_stage && call.texture_write && call.texture_free ? (call as TextureCalls) : null;
}

/** What a texture is shared by: its project path, or for a model's own texture with none, its object. */
type TextureKey = string | TextureInfo;

function keyOf(texture: MaterialTextureRef): TextureKey {
  if (typeof texture === "string") return normalizeAssetPath(texture);
  return texture.path ? normalizeAssetPath(texture.path) : texture;
}

/** One texture asked for: its image, its use, its core handle once sent, and who holds it. */
interface Entry {
  readonly key: TextureKey;
  /** What is decoded for it: its project path once its file changed (a model's own bytes are the file's of before). */
  texture: MaterialTextureRef;
  readonly usage: TextureUsage;
  /** Counts the times its image was asked for: a read that is not the last asked for is dropped when it lands. */
  read: number;
  /** The size of the core's texture (0 until made). */
  width: number;
  height: number;
  /** The core's `TextureId`; 0 until sent (and after a failure). */
  handle: number;
  /** The core's device its level 0 was taken on ({@link MaterialTextures.whole}); -1: none yet. */
  device: number;
  /** References given out by `textureId` and not given back. */
  refs: number;
  /** Its id in {@link MaterialTextures.assets} once sent, else 0. */
  asset: number;
  /** Its re-fetch key (the asset's re-fetch handle). */
  readonly refetch: number;
  /** Its image is a material asset's: its import settings say whether it has mips (a model's own texture has its chain). */
  readonly imported: boolean;
  /** `texture_alloc`'s `mips` it is to have: {@link GENERATE_MIPS}, or 1 for an image whose mips are off; and those its texture was made with. */
  mips: number;
  made: number;
  /** Its level 0 decoded and not yet taken by the core (offered again at each step), else null. */
  waiting: DecodedImage | null;
  /** Its re-fetch after a replaced device, while the image is being decoded again; else null. */
  refetching: Promise<number | null> | null;
  /** It is among those the device has yet to say it has the memory for. */
  unvouched: boolean;
  /** Why it could not be made, or made again on a new device; null while it may come. */
  failed: string | null;
}

/** A lost device as the textures' assets watch one (`TextureAssets.watch`): told by the source itself. */
type LossListener = (failure: { readonly kind: "lost"; readonly generation: number; readonly message: string }) => void;

/** GPU bytes of a `width` × `height` RGBA8 texture with its full chain, or level 0 alone for `mips` 1. */
function chainBytes(width: number, height: number, mips: number): number {
  if (mips === 1) return width * height * 4;
  let bytes = 0;
  for (;;) {
    bytes += width * height * 4;
    if (width === 1 && height === 1) return bytes;
    width = Math.max(1, width >> 1);
    height = Math.max(1, height >> 1);
  }
}

/** See the file's header. One per surface, made by the material writer's factory. */
export class MaterialTextures implements MaterialTextureSource {
  version = 0;
  remade = 0;
  /** Every texture sent to the core, with its GPU bytes and re-fetch key (`assetsTextures.ts`). */
  readonly assets = new TextureAssets();
  /** The textures held, by use and then by {@link keyOf}. A row written again looks each up: no key is made for that. */
  private readonly byKey: Readonly<Record<TextureUsage, Map<TextureKey, Entry>>> = { color: new Map(), data: new Map() };
  private readonly byRefetch = new Map<number, Entry>();
  private nextRefetch = 1;
  private readonly calls: TextureCalls | null;
  /** The textures whose level 0 the core has not taken yet ({@link Entry.waiting}). */
  private readonly offering: Entry[] = [];
  /** The textures whose level 0 was taken and whose memory the device has yet to vouch for ({@link hear}). */
  private readonly unvouched: Entry[] = [];
  /** Whether the missing texture table was said (once a source). */
  private saidNoTable = false;
  /** The core's device the levels were written on (`CoreHost.deviceAttaches`). */
  private attaches: number;
  /** The assets' watch of the core's device: its loss listener and its restore step (`TextureAssets.watch`). */
  private readonly lossListeners: LossListener[] = [];
  private readonly restoreSteps: (() => unknown)[] = [];
  /** Ends the hearing of changed files, while a texture is held; else null. */
  private unheard: (() => void) | null = null;

  /** Levels the core has taken, one more each: while it stands, {@link whole} answers nothing new. */
  taken = 0;

  /** Levels taken and lost since for want of memory, one more each: a texture that was {@link whole} may not be. */
  gone = 0;

  /**
   * `levels`: every texture's `texture_alloc` `mips` (1: level 0 alone, a lightmap's), or absent, by the image's own
   * settings. `called`: what a warning calls a texture; null for one whose failure is its owner's to say ({@link failure}).
   */
  constructor(
    private readonly context: CoreFrameContext,
    private readonly decode: ImageDecoder,
    private readonly levels?: 1,
    private readonly called: (texture: MaterialTextureRef) => string | null = nameOf,
  ) {
    this.calls = textureCalls(context.host);
    this.attaches = context.host.deviceAttaches;
    waitsFor(context.host, () => this.landed());
    this.assets.watch(
      {
        onFailure: (listener) => (this.lossListeners.push(listener as LossListener), () => {}),
        addRestoreStep: (step) => (this.restoreSteps.push(step as () => unknown), () => {}),
      },
      this.refetch,
    );
  }

  textureId(texture: MaterialTextureRef, usage: TextureUsage): number {
    if (this.calls === null) {
      if (!this.saidNoTable) {
        this.saidNoTable = true;
        console.warn("[render] this render core module has no texture table; the core frame draws materials without their textures");
      }
      return 0;
    }
    const key = keyOf(texture);
    let entry = this.byKey[usage].get(key);
    if (entry === undefined) {
      const imported = typeof texture === "string", mips = imported ? this.mipsOf(normalizeAssetPath(texture)) : (this.levels ?? GENERATE_MIPS);
      entry = { key, texture: this.loadable(texture), usage, read: 0, width: 0, height: 0, handle: 0, device: -1, refs: 0, asset: 0, refetch: this.nextRefetch++, failed: null, imported, mips, made: mips, waiting: null, refetching: null, unvouched: false };
      this.byKey[usage].set(key, entry);
      this.byRefetch.set(entry.refetch, entry);
      this.unheard ??= Assets.onChanged(this.fileChanged);
      this.load(entry);
    }
    entry.refs++;
    return entry.handle;
  }

  /**
   * The handle of `texture` read as `usage` while the core holds its level 0 on the device it is on, else 0: a texture
   * loading, waiting to be taken, or lost with a device and not back. For a row whose draws a texture not whole leaves
   * out. Takes no reference; asks for nothing; allocates nothing.
   */
  whole(texture: MaterialTextureRef, usage: TextureUsage): number {
    const entry = this.byKey[usage].get(keyOf(texture));
    return entry !== undefined && entry.device === this.context.host.deviceAttaches ? entry.handle : 0;
  }

  /**
   * Why `texture` read as `usage` is not {@link whole} and will not be until its file changes: its image can't be read,
   * or the core refused it. Null while it may come. As {@link whole}, it takes, asks for and allocates nothing.
   */
  failure(texture: MaterialTextureRef, usage: TextureUsage): string | null {
    const entry = this.byKey[usage].get(keyOf(texture));
    return entry === undefined || entry.device === this.context.host.deviceAttaches ? null : entry.failed;
  }

  /** Whether every texture held is {@link whole}, or can't be: what a reflection probe's picture waits for (task D13b). */
  private landed(): boolean {
    const attaches = this.context.host.deviceAttaches;
    for (const usage of USAGES) for (const entry of this.byKey[usage].values()) if (entry.device !== attaches && entry.failed === null) return false;
    return true;
  }

  /** Gives back one reference to `texture` read as `usage`; the last frees the core's texture. */
  release(texture: MaterialTextureRef, usage: TextureUsage): void {
    const entry = this.byKey[usage].get(keyOf(texture));
    if (entry === undefined || --entry.refs > 0) return;
    if (entry.waiting !== null) this.stopOffering(entry);
    this.byKey[usage].delete(entry.key);
    this.byRefetch.delete(entry.refetch);
    if (this.byRefetch.size === 0) {
      this.unheard?.();
      this.unheard = null;
    }
    if (entry.asset !== 0) this.assets.free(entry.asset);
    if (entry.handle !== 0) {
      this.calls?.texture_free(entry.handle);
      entry.handle = 0;
      this.version++;
    }
  }

  /**
   * The re-fetch of a texture after a replaced device (`TextureAssets.watch`'s `Refetch`; the file's header): its image
   * decoded again and offered at each step until the core takes it into its handle, which the core kept. An image still
   * offered is offered as it is; one being decoded is not decoded again. Resolves to the handle, or null when it can't.
   */
  readonly refetch = (key: number): Promise<number | null> => {
    const entry = this.byRefetch.get(key);
    if (entry === undefined || entry.handle === 0) return Promise.resolve(null);
    if (entry.waiting !== null) return Promise.resolve(entry.handle);
    if (entry.refetching !== null) return entry.refetching;
    return this.readAgain(entry, false);
  };

  /** Decodes made texture `entry`'s image again and offers it to its handle; `changed`: its file did, so why not is said. */
  private readAgain(entry: Entry, changed: boolean): Promise<number | null> {
    const handle = entry.handle, read = ++entry.read;
    entry.failed = null;
    const kept = (why: string): null => {
      if (this.lost(entry)) {
        entry.failed = why;
        const name = this.called(entry.texture);
        // (-1: no device was lost; this one had no memory for it)
        const how = entry.device === -1 ? "isn't on the device and couldn't be made again" : "went with the lost device and couldn't be made on the new device";
        if (name !== null) console.warn(`[render] the texture ${name} ${how} (${why}); it draws as the fallback until its file changes`);
      } else if (changed) this.sayAsItWas(entry, why);
      return null;
    };
    const done: Promise<number | null> = (entry.refetching = this.decode(entry.texture).then(
      (image) => {
        if (entry.read !== read) {
          // asked for again since; while the device holds nothing of it, this one will do until that lands (which may
          // be never: a file changed to one that can't be read)
          if (entry.handle === handle && image.width === entry.width && image.height === entry.height && this.lost(entry) && this.byRefetch.get(entry.refetch) === entry) {
            entry.waiting = image;
            this.offering.push(entry);
          }
          return entry.refetching ?? handle;
        }
        entry.refetching = null;
        if (this.byRefetch.get(entry.refetch) !== entry || entry.handle !== handle) return null;
        if (image.width !== entry.width || image.height !== entry.height || entry.mips !== entry.made) {
          // the core's textures keep their size and levels: another takes its place, and the rows are told
          const { asset } = entry;
          if (!this.make(entry, image)) return kept(`the core refused it at ${image.width} × ${image.height}`);
          this.assets.free(asset);
          this.calls!.texture_free(handle);
          this.remade++;
          return entry.handle;
        }
        if (entry.waiting === null) this.offering.push(entry);
        entry.waiting = image;
        return handle;
      },
      (err: unknown) => {
        if (entry.read !== read) return entry.refetching ?? handle;
        entry.refetching = null;
        return this.byRefetch.get(entry.refetch) === entry ? kept((err as Error)?.message ?? String(err)) : null;
      },
    ));
    return done;
  }

  /** Whether the core's device holds nothing of made texture `entry`, and no image of it waits to be taken. */
  private lost(entry: Entry): boolean {
    return entry.waiting === null && entry.device !== this.context.host.deviceAttaches;
  }

  /** The project file at `path` changed: each texture read from it is decoded again (the file's header). */
  private readonly fileChanged = (changed: string): void => {
    const settings = isSidecarPath(changed), path = settings ? sidecarAsset(changed) : changed;
    for (const usage of USAGES) {
      const entry = this.byKey[usage].get(path);
      if (entry === undefined) continue;
      if (settings) {
        const mips = entry.imported ? this.mipsOf(path) : entry.mips;
        if (mips === entry.mips) continue; // its sampler is the material row's
        entry.mips = mips;
        if (entry.handle === 0) continue; // made with it when its image lands
      }
      entry.texture = path;
      entry.failed = null;
      if (entry.handle !== 0) void this.readAgain(entry, true);
      else this.load(entry);
    }
  };

  /** `texture_alloc`'s `mips` for the project's image at `path`, by its import settings. */
  private mipsOf(path: string): number {
    return this.levels ?? (Assets.importSettings(path).mipmaps ? GENERATE_MIPS : 1);
  }

  /**
   * The frame's step (`materialRows.ts`' `write`): after a replaced device, every texture fetched again (the file's
   * header); then offers the core again each level it has not taken, and drops the image of each it takes. Nothing
   * waiting and the same device: nothing done.
   */
  step(): void {
    const attaches = this.context.host.deviceAttaches;
    if (attaches !== this.attaches) {
      this.attaches = attaches;
      this.deviceReplaced();
    }
    if (this.unvouched.length > 0) this.hear();
    const offering = this.offering;
    for (let i = offering.length - 1; i >= 0; i--) {
      const entry = offering[i]!, image = entry.waiting!;
      const taken = this.write(entry.handle, image);
      if (taken !== TAKEN && taken !== REFUSED_FOR_GOOD) continue;
      this.stopOffering(entry);
      if (taken === TAKEN) {
        this.wasTaken(entry);
        continue;
      }
      const why = `the device refused it at ${image.width} × ${image.height}`;
      if (entry.device === attaches) this.sayAsItWas(entry, why);
      else this.fail(entry, why);
    }
  }

  /** The core took `entry`'s level 0. */
  private wasTaken(entry: Entry): void {
    entry.device = this.context.host.deviceAttaches;
    this.taken++;
    if (entry.unvouched || this.calls!.texture_answer === undefined) return;
    entry.unvouched = true;
    this.unvouched.push(entry);
  }

  /** What the device said since of the textures taken: one it had no memory for is decoded again (the file's header). */
  private hear(): void {
    const list = this.unvouched;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      const answer = entry.handle === 0 ? 1 : this.calls!.texture_answer!(entry.handle) >>> 0;
      if (answer === WAITING) {
        list[kept++] = entry;
        continue;
      }
      entry.unvouched = false;
      if (answer !== AGAIN) continue;
      entry.device = -1;
      this.gone++;
      void this.refetch(entry.refetch);
    }
    list.length = kept;
  }

  /** The core is on another device: the assets hear of a loss and of its restore, which re-fetches every texture. */
  private deviceReplaced(): void {
    const failure = { kind: "lost", generation: this.attaches, message: "" } as const;
    for (const listener of this.lossListeners) listener(failure);
    for (const step of this.restoreSteps) step();
  }

  /** Drops `entry`'s waiting level and takes it off the list offered. */
  private stopOffering(entry: Entry): void {
    entry.waiting = null;
    const offering = this.offering;
    const at = offering.indexOf(entry);
    if (at < 0) return;
    offering[at] = offering[offering.length - 1]!;
    offering.pop();
  }

  /** What to decode for `texture`: a model texture with a project path is read as that path. */
  private loadable(texture: MaterialTextureRef): MaterialTextureRef {
    return typeof texture !== "string" && texture.path && !texture.src && !texture.bytes && !texture.image ? texture.path : texture;
  }

  /** Decodes `entry`'s image and sends it; the rows waiting are written again when it lands. */
  private load(entry: Entry): void {
    const read = ++entry.read;
    this.decode(entry.texture).then(
      (image) => {
        if (this.byRefetch.get(entry.refetch) !== entry || entry.read !== read) return; // released, or its file changed, meanwhile
        if (!this.make(entry, image)) this.fail(entry, `the core refused it at ${image.width} × ${image.height}`);
      },
      (err: unknown) => {
        if (this.byRefetch.get(entry.refetch) === entry && entry.read === read) this.fail(entry, (err as Error)?.message ?? String(err));
      },
    );
  }

  /** Makes `entry` a texture of `image`'s size with its level 0, and moves `version`; false, with `entry` as it was, when the core refused it. */
  private make(entry: Entry, image: DecodedImage): boolean {
    const calls = this.calls!;
    const handle = calls.texture_alloc(image.width, image.height, 1, entry.usage === "color" ? FORMAT_SRGB : FORMAT_LINEAR, entry.mips) >>> 0;
    const taken = handle === 0 ? NOT_STAGED : this.write(handle, image);
    if (taken === NOT_STAGED || taken === REFUSED_FOR_GOOD) {
      if (handle !== 0) calls.texture_free(handle);
      return false;
    }
    if (entry.waiting !== null) this.stopOffering(entry); // (the level of the texture it had)
    entry.handle = handle;
    // not taken (no device yet): offered again at each step until it is
    if (taken !== TAKEN) {
      entry.device = -1;
      entry.waiting = image;
      this.offering.push(entry);
    } else this.wasTaken(entry);
    entry.width = image.width;
    entry.height = image.height;
    entry.made = entry.mips;
    entry.asset = this.assets.declare(handle, chainBytes(image.width, image.height, entry.mips), entry.refetch);
    this.version++;
    return true;
  }

  /**
   * Stages `image` in the core's memory and writes it into level 0 of `handle`: {@link TAKEN}, {@link LATER} (no device
   * yet, no memory now), {@link REFUSED_FOR_GOOD}, or {@link NOT_STAGED} (the image's bytes are not its size, or the core
   * gave no room).
   */
  private write(handle: number, image: DecodedImage): number {
    const calls = this.calls!;
    const length = image.width * image.height * 4;
    if (image.data.length !== length) return NOT_STAGED;
    const at = calls.texture_stage(length) >>> 0;
    if (at === 0) return NOT_STAGED;
    // the staging call may grow the memory: its buffer is read after it
    new Uint8Array(this.context.host.memory.memory.buffer, at, length).set(image.data);
    const answer = calls.texture_write(handle, 0, at, length) >>> 0;
    return answer === TAKEN || answer === REFUSED_FOR_GOOD ? answer : LATER;
  }

  private fail(entry: Entry, why: string): void {
    if (entry.failed !== null) return;
    entry.failed = why;
    const name = this.called(entry.texture);
    if (name !== null) console.warn(`[render] couldn't load the texture ${name} for the core frame (${why}); it draws as the fallback`);
  }

  private sayAsItWas(entry: Entry, why: string): void {
    console.warn(`[render] the texture ${this.called(entry.texture) ?? nameOf(entry.texture)} changed, and the core frame draws it as it was (${why})`);
  }
}

/** The engine's source with images decoded by `decode`. */
export function materialTexturesWith(decode: ImageDecoder): MaterialTextureSourceFactory {
  return (context) => new MaterialTextures(context, decode);
}

const BITMAP_OPTIONS: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };

/** What a warning calls `texture`. */
const nameOf = (texture: MaterialTextureRef): string => (typeof texture === "string" ? texture : (texture.path ?? texture.src ?? "a model's texture"));

/** The encoded image of `texture`: its file's bytes, or null when the model gives it decoded alone. */
async function encodedBytes(texture: MaterialTextureRef): Promise<Uint8Array | null> {
  if (typeof texture === "string") return fetchAssetBytes(Assets.url(normalizeAssetPath(texture)));
  if (texture.mimeType === "image/ktx2") throw new Error("a compressed image (CM5)");
  if (texture.src) return fetchAssetBytes(texture.src);
  if (texture.bytes) return texture.bytes;
  if (texture.image) return null;
  throw new Error("the model gives no image");
}

/** A decoded PNG as a texture's level 0. An 8-bit RGBA one is turned where it is; any other is written out once. */
function pngTexels(png: PngImage): DecodedImage {
  const { width, height, channels, depth, data, transparent } = png;
  const row = width * 4;
  if (channels === 4 && depth === 8) {
    const texels = data as Uint8Array, held = new Uint8Array(row);
    for (let top = 0, bottom = (height - 1) * row; top < bottom; top += row, bottom -= row) {
      held.set(texels.subarray(top, top + row));
      texels.copyWithin(top, bottom, bottom + row);
      texels.set(held, bottom);
    }
    return { width, height, data: texels };
  }
  const out = new Uint8Array(row * height);
  const shift = depth === 16 ? 8 : 0;
  // where each of red, green, blue and alpha is among the file's channels (grey is all three colours)
  const g = channels > 2 ? 1 : 0, b = channels > 2 ? 2 : 0, a = channels === 2 ? 1 : channels === 4 ? 3 : -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let o = (height - 1 - y) * row, end = o + row; o < end; o += 4, i += channels) {
      out[o] = data[i]! >> shift;
      out[o + 1] = data[i + g]! >> shift;
      out[o + 2] = data[i + b]! >> shift;
      // the transparent colour is compared at the file's own depth
      if (a >= 0) out[o + 3] = data[i + a]! >> shift;
      else out[o + 3] = transparent && data[i] === transparent[0] && data[i + g] === transparent[g] && data[i + b] === transparent[b] ? 0 : 255;
    }
  }
  return { width, height, data: out };
}

/** A 2D context of `width` × `height` to read pixels back through: an OffscreenCanvas's, else a document canvas's. */
function readback(width: number, height: number): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  const settings: CanvasRenderingContext2DSettings = { willReadFrequently: true };
  if (typeof OffscreenCanvas !== "undefined") {
    const ctx = new OffscreenCanvas(width, height).getContext("2d", settings);
    if (ctx) return ctx;
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", settings);
    if (ctx) return ctx;
  }
  throw new Error("no canvas to decode the image with");
}

/** `source` decoded by the platform and read back through a canvas: exact where it is opaque (see the file's header). */
async function decodeBitmap(source: ImageBitmapSource): Promise<DecodedImage> {
  const bitmap = await createImageBitmap(source, BITMAP_OPTIONS);
  try {
    const { width, height } = bitmap;
    if (!width || !height) throw new Error("the image is empty");
    const ctx = readback(width, height);
    // bottom row first: Babylon's `invertY`
    ctx.translate(0, height);
    ctx.scale(1, -1);
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    return { width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) };
  } finally {
    bitmap.close();
  }
}

function opaque(texels: Uint8Array): boolean {
  for (let i = 3; i < texels.length; i += 4) if (texels[i] !== 255) return false;
  return true;
}

/** Says once a texture, however often it is decoded (as colour and as data, after a lost device). */
const warnRounded = onceWarner({ prefix: "[render] " });

/** The page's decoder (see the file's header). */
export const decodeOnPage: ImageDecoder = async (texture) => {
  if (typeof createImageBitmap === "undefined") throw new Error("this platform can't decode images (no createImageBitmap)");
  const bytes = await encodedBytes(texture);
  let refused = "";
  if (bytes !== null && pngHasAlpha(bytes)) {
    try {
      return pngTexels(await decodePng(bytes));
    } catch (err) {
      refused = (err as Error)?.message ?? String(err); // the platform may still read it
    }
  }
  const image = await decodeBitmap(bytes !== null ? new Blob([bytes as BlobPart], { type: (typeof texture !== "string" && texture.mimeType) || "" }) : ((texture as TextureInfo).image as ImageBitmapSource));
  if (!opaque(image.data)) {
    const name = nameOf(texture);
    warnRounded(name, `the texture ${name} has transparency, and its colour there was rounded by its alpha for the core frame: ${refused ? `its PNG couldn't be read as it is (${refused}); a PNG saved again without interlacing keeps it` : "a PNG keeps it"}`);
  }
  return image;
};

/** The engine's texture source (`materialRows.ts`'s): images decoded on the page. */
export const materialTextures: MaterialTextureSourceFactory = materialTexturesWith(decodeOnPage);
