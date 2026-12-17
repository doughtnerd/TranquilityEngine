/**
 * The cookie atlas on the GPU (ADR 0785 §2.2): one square `rgba8unorm-srgb` texture with mips, the tier's `cookieAtlas`
 * texels a side, that every cookie light samples (`cookieLights.ts`). The allocator (`render/lights/cookieAtlas.ts`) says
 * where each cookie goes; this module decodes cookies, builds each one's texels and mips with its border
 * (`render/lights/cookieTexels.ts`) and writes them into its rectangle, level by level.
 *
 * - **Keys.** A cookie is placed once per asset path and projection (a texture used by a spot and a directional light has
 *   two rectangles: their borders differ, clamped and wrapped).
 * - **Uploads.** When the cookie's image has been decoded and it has a rectangle, its levels are written once
 *   (`updateTextureData`, WebGL2's `texSubImage2D`, WebGPU's `writeTexture`). Decoded images are kept, so a new atlas
 *   size (a tier change) writes them again without reading the files.
 * - **Full atlas.** The allocator evicts the least recently used cookies (none used this frame); a cookie evicted is
 *   written again when it comes back. The renderer warns once; a cookie that can't fit even then draws without it.
 * - **Render textures** (ADR 0109) as cookies need a copy on the GPU each frame they change; not built yet: such a light
 *   draws without its cookie, with a warning once.
 * - **Size 0** (a tier written before cookies) is no atlas: no texture, every light draws without its cookie.
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { isRenderTexturePath } from "../renderTexture";
import { CookieAtlas } from "../lights/cookieAtlas";
import { cookieDecodeSize, cookieLevels, pointCookieSide, type CookieImage, type CookieProjection } from "../lights/cookieTexels";
import { COOKIE_MAX_SIZE, type CookieRect } from "../lights/cookies";

/** Reads a cookie asset into RGBA8 pixels (rows top to bottom, straight alpha, sRGB as stored). */
export type CookieDecoder = (path: string) => Promise<CookieImage>;

/** The engine method that writes one level of a texture (WebGL2's `texSubImage2D`, WebGPU's `writeTexture`). */
interface LevelUpload {
  updateTextureData(texture: InternalTexture, data: ArrayBufferView, x: number, y: number, width: number, height: number, face?: number, lod?: number): void;
}

/** A decoded image is scaled to at most this a side before its texels are built (twice the largest cookie: a box over 2 × 2). */
const DECODE_MAX = 2 * COOKIE_MAX_SIZE;

/** A 2D context to draw `width × height` pixels into and read them back. */
function context2d(width: number, height: number): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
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
  throw new Error("no canvas to decode the cookie with");
}

/** The browser's decode: the asset's bytes, decoded as stored (no premultiplying, no colour conversion), scaled to fit. */
export const decodeCookieImage: CookieDecoder = async (path) => {
  if (typeof createImageBitmap === "undefined") throw new Error("this platform can't decode images");
  const bytes = await Assets.bytes(path);
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    const size = [0, 0];
    cookieDecodeSize(bitmap.width, bitmap.height, DECODE_MAX, size);
    const width = size[0]!, height = size[1]!;
    const ctx = context2d(width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    return { width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) };
  } finally {
    bitmap.close();
  }
};

export interface CookieAtlasOptions {
  /** How cookie assets are read (default: the browser's, `decodeCookieImage`). */
  decode?: CookieDecoder;
  warn(key: string, message: string): void;
}

/** A cookie path's normalized file and its allocator key per projection. */
interface CookieKeys {
  readonly file: string;
  readonly spot: string;
  readonly directional: string;
  readonly point: string;
  readonly area: string;
}

/** @internal The cookie atlas texture of one Babylon scene (ADR 0785 §2.2). */
export class BabylonCookieAtlas {
  private allocator: CookieAtlas | null = null;
  private atlas: RawTexture | null = null;
  /** Decoded images by normalized path: null while loading, or after it failed. */
  private readonly images = new Map<string, CookieImage | null>();
  /** Keys whose levels the current texture holds. */
  private readonly written = new Set<string>();
  private readonly evicted: string[] = [];
  /** Each `cookie` path's normalized file and keys (null: a render texture). */
  private readonly keys = new Map<string, CookieKeys | null>();
  /** Keys warned as not fitting. */
  private readonly unfit = new Set<string>();
  private readonly decode: CookieDecoder;

  constructor(
    private readonly scene: Scene,
    private readonly options: CookieAtlasOptions,
  ) {
    this.decode = options.decode ?? decodeCookieImage;
  }

  /** The atlas's side in texels; 0 without one. */
  get size(): number {
    return this.allocator?.size ?? 0;
  }

  /** The atlas texture, or null without one. */
  get texture(): BaseTexture | null {
    return this.atlas;
  }

  /** Cookies placed. */
  get count(): number {
    return this.allocator?.count ?? 0;
  }

  /** The tier's `cookieAtlas` (0, 1024, 2048 or 4096): a new size drops every cookie, which are written again as used. */
  setSize(size: number): void {
    const want = size > 0 ? size : 0;
    if (want === this.size) return;
    this.atlas?.dispose();
    this.atlas = null;
    this.allocator = null;
    this.written.clear();
    this.unfit.clear();
    if (!want) return;
    this.allocator = new CookieAtlas(want);
    // Mipmapped, sRGB, trilinear and clamped: the reads wrap inside each rectangle themselves (`mycoCookieAtlasUv`).
    const t = RawTexture.CreateRGBATexture(null, want, want, this.scene, true, false, Texture.TRILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE, 0, true);
    t.name = "myco.cookieAtlas";
    t.wrapU = Texture.CLAMP_ADDRESSMODE;
    t.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.atlas = t;
  }

  /**
   * Cookie `path`'s rectangle for a light of `projection`, used on `frame`: placed, and its texels written, the first time
   * it is asked for after its image is decoded. Null while it loads, without an atlas, for a render texture, or when it
   * can't fit (each warned once).
   */
  rect(path: string, projection: CookieProjection, frame: number): CookieRect | null {
    const allocator = this.allocator;
    if (!allocator || !path) return null;
    const cookie = this.cookieOf(path);
    if (!cookie) return null;
    const file = cookie.file;
    const image = this.image(file);
    if (!image) return null;
    const key = cookie[projection];
    // A point light's cube is one octahedral square (as tall as a panorama, twice a cube's face).
    const side = pointCookieSide(image.width, image.height);
    const w = projection === "point" ? side : image.width, h = projection === "point" ? side : image.height;
    const rect = allocator.place(key, w, h, frame, this.evicted);
    for (const gone of this.evicted) {
      this.written.delete(gone);
      this.options.warn(`cookie|full|${this.size}`, `the cookie atlas (${this.size}²) is full; the least recently seen cookies are dropped and drawn again when they come back. Use fewer or smaller cookies, or a tier with a larger atlas.`);
    }
    this.evicted.length = 0;
    if (!rect) {
      if (this.unfit.has(key)) return null; // warned (no message built each frame)
      this.unfit.add(key);
      this.options.warn(`cookie|nofit|${key}|${this.size}`, `the cookie "${file}" doesn't fit in the cookie atlas (${this.size}²) beside the cookies in view; its light draws without it.`);
      return null;
    }
    if (!this.written.has(key)) {
      this.write(image, projection, rect);
      this.written.add(key);
    }
    return rect;
  }

  /** The decoded image, starting its read on first use; null meanwhile and after a failure (warned once). */
  private image(file: string): CookieImage | null {
    if (this.images.has(file)) return this.images.get(file)!;
    this.images.set(file, null);
    this.decode(file).then(
      (img) => {
        if (this.images.has(file)) this.images.set(file, img);
      },
      (err: unknown) => this.options.warn(`cookie|load|${file}`, `the cookie "${file}" couldn't load: ${(err as Error)?.message ?? err}`),
    );
    return null;
  }

  /**
   * A light's `cookie` path, normalized, and its allocator keys per projection, made once a path (no string building per
   * frame); null for a render texture (warned once).
   */
  private cookieOf(path: string): CookieKeys | null {
    let c = this.keys.get(path);
    if (c === undefined) {
      const file = normalizeAssetPath(path);
      c = isRenderTexturePath(file) ? null : { file, spot: `spot|${file}`, directional: `directional|${file}`, point: `point|${file}`, area: `area|${file}` };
      this.keys.set(path, c);
    }
    if (!c) this.options.warn("cookie|rendertexture", "a light's cookie is a render texture; render-texture cookies aren't drawn yet, so its light draws without it.");
    return c;
  }

  /** Every level of the cookie into its rectangle's slot. */
  private write(image: CookieImage, projection: CookieProjection, rect: CookieRect): void {
    const internal = this.atlas?.getInternalTexture();
    if (!internal) return;
    const engine = this.scene.getEngine() as unknown as LevelUpload;
    // The levels come bottom row first, as the atlas's UVs have them: the engine mustn't flip them.
    const invertY = internal.invertY;
    internal.invertY = false;
    try {
      for (const l of cookieLevels(image, projection, rect)) engine.updateTextureData(internal, l.data, l.x, l.y, l.width, l.height, 0, l.level);
    } finally {
      internal.invertY = invertY;
    }
  }

  /** Forget a cookie asset (unloaded or changed on disk): its image is read again when next used. */
  forget(path: string): void {
    const file = normalizeAssetPath(path);
    this.images.delete(file);
    for (const projection of ["spot", "directional", "point", "area"] as const) {
      const key = `${projection}|${file}`;
      this.allocator?.evict(key);
      this.written.delete(key);
      this.unfit.delete(key);
    }
  }

  dispose(): void {
    this.setSize(0);
    this.images.clear();
  }
}
