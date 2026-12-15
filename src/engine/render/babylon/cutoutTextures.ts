/**
 * Cut-out surfaces' colour textures with coverage-preserving mips (ADR 0760 §1), on Babylon; and blended surfaces'
 * colour textures, whose mips are only filtered (`cutoff` null). Both have the colour of their opaque texels dilated
 * into their transparent ones first (ADR 0766 §1), so filtering never blends in the colour under the alpha.
 *
 * `cutoutTexture` hands back a texture at once, empty (not ready, so what samples it waits as for any loading image),
 * and fills it when its levels arrive from `render/textures/coverageBuilder.ts` (built in a worker):
 *
 * - **Storage for every level, then each level uploaded.** `createRawTexture(null, w, h, RGBA, generateMipMaps: true…)`
 *   allocates the full chain on both backends: on WebGPU the GPU texture is created with
 *   `mipLevelCount = floor(log2(max(w, h))) + 1` (Babylon's `ComputeNumMipmapLevels`) and, with no data, nothing is
 *   generated; on WebGL2 `texImage2D(level 0, null)` then `generateMipmap` allocates every level, each `max(1, size >> n)`,
 *   the sizes `coverageMips` builds. Each level then goes in with `updateTextureData(texture, data, 0, 0, w, h, 0, lod)`:
 *   `queue.writeTexture` (or a buffer copy) at that mip level on WebGPU, `texSubImage2D` at that level on WebGL2. Not
 *   `_uploadDataToTextureDirectly`, which sizes a level as a power of two, wrong for other sizes; and not with data at
 *   creation, since WebGPU would then generate mips on the upload encoder, which runs after (and over) the uploaded levels.
 * - The levels come flipped already when the texture is (`invertY`), so they go up unflipped.
 * - **Copies share the levels.** A clone (a material copy's, a tiled copy) takes the same internal texture, with a
 *   reference of its own, now or when it arrives: Babylon's own clone loads the URL again, and this texture has none.
 * - **Fallback.** When the image can't be decoded here (no `createImageBitmap`: Node, Vitest) or the build fails, every
 *   texture sharing it loads the image as an ordinary texture instead (`updateURL`), with GPU-made mips.
 *
 * - **Context loss.** A raw texture keeps no copy of the levels, so on a restored context (Babylon's
 *   `_rebuildInternalTextures`, which rebuilds each texture as it was made) it would come back empty. The levels' texture
 *   rebuilds itself instead (`onRebuildCallback`): the image is read and the levels built again, as Babylon loads a URL
 *   texture's image again, and uploaded into a new texture that takes the old one's place (every copy shares it). Not
 *   ready meanwhile, so what samples it waits; where the levels can't be built again it loads the ordinary image.
 *   Holding the levels on the CPU instead would cost a third more than the image for every cut-out texture, for an event
 *   that seldom comes.
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { SerializationHelper } from "@babylonjs/core/Misc/decorators.serialization.js";
import type { Nullable } from "@babylonjs/core/types.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { coverageLevels, type CoverageSource } from "../textures/coverageBuilder";
import type { CoverageLevel } from "../textures/coverageMips";

/** How a cut-out colour texture loads. */
export interface CutoutLoad {
  /** The alpha test's cutoff (0..1) the levels keep coverage at; null for a blended surface's (filtered only). */
  readonly cutoff: number | null;
  /** The image to build the levels from: its encoded bytes, or a decoded image. */
  source(): Promise<CoverageSource>;
  /** What an ordinary texture would load, for the fallback: a URL, and the buffer and extension Babylon takes with it. */
  readonly fallback: { readonly url: string; readonly buffer?: unknown; readonly forcedExtension?: string };
  readonly invertY: boolean;
  readonly samplingMode: number;
  /** Store it in an sRGB buffer (the hardware decodes); otherwise the shader decodes (`gammaSpace`) or it is linear data. */
  readonly useSRGBBuffer?: boolean;
  readonly gammaSpace?: boolean;
  readonly name?: string;
}

/** What the texture `cutoutTexture` makes tells when it is filled, or when neither the levels nor the ordinary image load. */
export interface CutoutEvents {
  onLoad?(): void;
  onError?(message?: string): void;
}

/** The engine methods that create a raw texture and fill one of its levels (WebGL2's and WebGPU's raw texture extensions). */
interface LevelUploads {
  createRawTexture(data: Nullable<ArrayBufferView>, width: number, height: number, format: number, generateMipMaps: boolean, invertY: boolean, samplingMode: number, compression?: Nullable<string>, type?: number, creationFlags?: number, useSRGBBuffer?: boolean): InternalTexture;
  updateTextureData(texture: InternalTexture, imageData: ArrayBufferView, xOffset: number, yOffset: number, width: number, height: number, faceIndex?: number, lod?: number, generateMipMaps?: boolean): void;
}

/** A texture's levels on the GPU, made once and shared by the texture and its copies. */
function uploadLevels(scene: Scene, levels: CoverageLevel[], load: CutoutLoad): InternalTexture {
  const engine = scene.getEngine() as unknown as LevelUploads;
  const [top] = levels;
  const internal = engine.createRawTexture(null, top.width, top.height, Constants.TEXTUREFORMAT_RGBA, true, false, load.samplingMode, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 0, !!load.useSRGBBuffer);
  for (let lod = 0; lod < levels.length; lod++) {
    const l = levels[lod];
    engine.updateTextureData(internal, l.data, 0, 0, l.width, l.height, 0, lod);
  }
  return internal;
}

/** The engine method that loads an image as an ordinary texture (for a rebuild that can't build the levels). */
interface ImageUploads {
  createTexture(url: string, noMipmap: boolean, invertY: boolean, scene: Scene, samplingMode: number, onLoad: (texture: InternalTexture) => void, onError: (message: string) => void, buffer: unknown, fallback: null, format: null, forcedExtension: string | undefined, mimeType: undefined, loaderOptions: undefined, creationFlags: undefined, useSRGBBuffer: boolean): InternalTexture;
}

/** The image as an ordinary texture, with GPU-made mips, once it has loaded. */
function ordinaryTexture(scene: Scene, load: CutoutLoad): Promise<InternalTexture> {
  const engine = scene.getEngine() as unknown as ImageUploads;
  const { url, buffer, forcedExtension } = load.fallback;
  return new Promise((resolve, reject) => {
    engine.createTexture(url, false, load.invertY, scene, load.samplingMode, resolve, (message) => reject(new Error(message)), buffer ?? null, null, null, forcedExtension, undefined, undefined, undefined, !!load.useSRGBBuffer);
  });
}

/** One image's levels, for the texture made from it and every copy of it. */
class CutoutImage {
  private internal: InternalTexture | null = null;
  private failed: string | null = null;
  private readonly waiting = new Set<CutoutTexture>();

  constructor(
    private readonly scene: Scene,
    readonly load: CutoutLoad,
  ) {
    load
      .source()
      .then((source) => coverageLevels(source, load.cutoff, load.invertY))
      .then(
        (levels) => this.arrive(levels),
        (err: unknown) => this.fail((err as Error)?.message ?? String(err)),
      );
  }

  /** `t` takes the levels now, or when they arrive (or loads the ordinary image if they can't be built). */
  attach(t: CutoutTexture): void {
    if (this.internal) {
      this.internal.incrementReferences();
      t.take(this.internal);
    } else if (this.failed !== null) t.fallBack();
    else this.waiting.add(t);
  }

  detach(t: CutoutTexture): void {
    this.waiting.delete(t);
  }

  private arrive(levels: CoverageLevel[]): void {
    const users = [...this.waiting];
    this.waiting.clear();
    if (!users.length) return; // every texture waiting was disposed
    let internal: InternalTexture;
    try {
      internal = uploadLevels(this.scene, levels, this.load);
    } catch (err) {
      this.failed = (err as Error)?.message ?? String(err);
      for (const u of users) u.fallBack();
      return;
    }
    this.internal = internal;
    internal.onRebuildCallback = () => ({ proxy: this.rebuild(), isReady: true, isAsync: true });
    users.forEach((u, i) => {
      if (i > 0) internal.incrementReferences(); // the first holds the reference it was made with
      u.take(internal);
    });
  }

  /**
   * The levels again on a restored context: built from the image, else the ordinary image, else (neither loads) an empty
   * texture as Babylon would have restored, so the rebuild always ends.
   */
  private rebuild(): Promise<InternalTexture> {
    const { scene, load } = this;
    return load
      .source()
      .then((source) => coverageLevels(source, load.cutoff, load.invertY))
      .then((levels) => uploadLevels(scene, levels, load))
      .catch(() => ordinaryTexture(scene, load))
      .catch((err: unknown) => {
        console.warn(`[myco] cut-out texture "${load.name ?? load.fallback.url}" couldn't be restored after the graphics context was lost:`, err);
        return uploadLevels(scene, [{ width: 1, height: 1, data: new Uint8Array(4) }], load);
      });
  }

  private fail(message: string): void {
    this.failed = message;
    const users = [...this.waiting];
    this.waiting.clear();
    for (const u of users) u.fallBack();
  }
}

/** A texture whose levels come from a `CutoutImage`. */
class CutoutTexture extends Texture {
  constructor(
    scene: Scene,
    private readonly image: CutoutImage,
    private readonly events: CutoutEvents = {},
  ) {
    const load = image.load;
    super(null, scene, {
      noMipmap: false,
      invertY: false, // the levels come flipped already
      samplingMode: load.samplingMode,
      useSRGBBuffer: !!load.useSRGBBuffer,
      gammaSpace: load.gammaSpace ?? true,
      onLoad: events.onLoad,
      onError: events.onError,
    });
    this.name = load.name ?? load.fallback.url;
    image.attach(this);
  }

  /** The levels arrived: sample them, and tell what waits on this texture. */
  take(internal: InternalTexture): void {
    if (this._texture) return; // it fell back meanwhile, or was disposed
    this._texture = internal;
    this.getScene()?.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag, (m) => m.hasTexture(this));
    this.onLoadObservable.notifyObservers(this);
    this.events.onLoad?.();
  }

  /** The levels can't be built: load the image as an ordinary texture, flipped on upload as one is. */
  fallBack(): void {
    if (this._texture || !this.getScene()) return;
    const { url, buffer, forcedExtension } = this.image.load.fallback;
    this._invertY = this.image.load.invertY;
    this.updateURL(url, (buffer ?? null) as never, undefined, forcedExtension);
  }

  override getClassName(): string {
    return "CutoutTexture";
  }

  /** A copy sharing the levels (Babylon's clone would load the URL again, and there is none). */
  override clone(): Texture {
    const scene = this.getScene();
    if (!scene) return super.clone();
    return SerializationHelper.Clone(() => new CutoutTexture(scene, this.image), this);
  }

  override dispose(): void {
    this.image.detach(this);
    super.dispose();
  }
}

/**
 * A cut-out surface's colour texture (ADR 0760 §1): returned empty at once, filled with coverage-preserving levels once
 * they are built (or with the ordinary image when they can't be). `events.onLoad` runs once it is filled (not for copies).
 */
export function cutoutTexture(scene: Scene, load: CutoutLoad, events: CutoutEvents = {}): Texture {
  return new CutoutTexture(scene, new CutoutImage(scene, load), events);
}
