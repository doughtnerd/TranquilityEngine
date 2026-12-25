/**
 * @internal The render interface's textures on the Babylon backend (ADR 0827 §2.2, stage (a)): `TextureHost` over
 * Babylon textures, each named by a `TextureId` from a table this module owns (`hostHandles.ts`).
 *
 * - **An asset** (`kind: "asset"`) is the material library's texture for that path and use (ADR 0127): the same object
 *   every other draw of the asset samples. The library loads it; until it has, the id resolves to nothing.
 * - **A texture a feature fills** (`2d`, `3d`, `2darray`, `cube`) is a raw texture of that shape and format, filled by
 *   `upload`: texels (a layer of an array or a face of a cube at a time), an image or canvas, or a KTX2 or HDR file's
 *   bytes (decoded by Babylon's loader, which replaces the texture once it has).
 * - **A backend's own texture** (a reflection probe's cube, the sky's bake, the clouds' shadow map, a UI layer) is
 *   named with `adopt`, so `ProbeHit`, `ScreenLayer` and the lighting contribution carry handles: the same texture always
 *   gets the same id while it is named, and `free` only forgets it (the backend still owns it).
 *
 * Resolving an id (`get`) is an array index, as a per-frame path needs.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawCubeTexture } from "@babylonjs/core/Materials/Textures/rawCubeTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { RawTexture2DArray } from "@babylonjs/core/Materials/Textures/rawTexture2DArray.js";
import { RawTexture3D } from "@babylonjs/core/Materials/Textures/rawTexture3D.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { TextureId } from "../feature/ids";
import type { TextureDesc, TextureDimension, TextureHost, TextureSource } from "../feature/services";
import type { TextureUse } from "../materialResolution";
import { HandleTable } from "./hostHandles";

/** What the textures read of the material library (ADR 0127): a texture asset for a use, null until it has loaded. */
export interface TextureAssets {
  texture(path: string, use: TextureUse, onReady?: undefined, surface?: "surface" | "quad"): Texture | null;
}

/** A WebGPU format name as Babylon's format, texel type and bytes a texel. */
interface Format {
  readonly format: number;
  readonly type: number;
  readonly bytes: number;
  readonly srgb: boolean;
}

const FORMATS: Record<string, Format> = {
  r8unorm: { format: Constants.TEXTUREFORMAT_R, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, bytes: 1, srgb: false },
  rg8unorm: { format: Constants.TEXTUREFORMAT_RG, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, bytes: 2, srgb: false },
  rgba8unorm: { format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, bytes: 4, srgb: false },
  "rgba8unorm-srgb": { format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, bytes: 4, srgb: true },
  bgra8unorm: { format: Constants.TEXTUREFORMAT_BGRA, type: Constants.TEXTURETYPE_UNSIGNED_BYTE, bytes: 4, srgb: false },
  r16float: { format: Constants.TEXTUREFORMAT_R, type: Constants.TEXTURETYPE_HALF_FLOAT, bytes: 2, srgb: false },
  rg16float: { format: Constants.TEXTUREFORMAT_RG, type: Constants.TEXTURETYPE_HALF_FLOAT, bytes: 4, srgb: false },
  rgba16float: { format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_HALF_FLOAT, bytes: 8, srgb: false },
  r32float: { format: Constants.TEXTUREFORMAT_R, type: Constants.TEXTURETYPE_FLOAT, bytes: 4, srgb: false },
  rg32float: { format: Constants.TEXTUREFORMAT_RG, type: Constants.TEXTURETYPE_FLOAT, bytes: 8, srgb: false },
  rgba32float: { format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT, bytes: 16, srgb: false },
};

/** The formats `create` takes. */
export const TEXTURE_FORMATS: readonly string[] = Object.keys(FORMATS);

/** One row of the table. */
interface TextureEntry {
  /** The Babylon texture, or null: an asset not loaded yet, a KTX2 or HDR upload not decoded yet. */
  texture: BaseTexture | null;
  /** How it was made: freed by this module (`raw`, a decoded file), the library's (`asset`), or a backend's (`adopted`). */
  readonly kind: "asset" | "raw" | "adopted";
  /** An asset's path and use, asked again while it loads. */
  readonly path: string;
  readonly use: TextureUse;
  /** A raw texture's shape. */
  readonly dim: TextureDimension | null;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly format: Format | null;
  /** An array's or a cube's texels, kept so a layer or face is written alone (Babylon updates them whole). */
  layers: Uint8Array[] | null;
  /** Bumped by each KTX2 or HDR upload: a decode that finishes after a later one is dropped. */
  decodes: number;
}

/** Rows the table holds (the core's texture table reserves as many). */
const CAPACITY = 1 << 16;

let decoders: Promise<unknown> | null = null;

/** Babylon's KTX2 and HDR loaders, registered once on first need (as `modelMaterials.ts` registers KTX2). */
function registerDecoders(): Promise<unknown> {
  decoders ??= Promise.all([import("@babylonjs/core/Materials/Textures/Loaders/ktxTextureLoader.js"), import("@babylonjs/core/Materials/Textures/Loaders/hdrTextureLoader.js")]);
  return decoders;
}

/** See the file's header. */
export class BabylonTextures implements TextureHost {
  private readonly table = new HandleTable<TextureEntry>(CAPACITY);
  /** The ids of adopted textures, so one texture keeps one id. */
  private readonly adopted = new WeakMap<BaseTexture, TextureId>();

  constructor(
    private readonly scene: Scene,
    private readonly assets: TextureAssets,
    private readonly warnOnce: (key: string, message: string) => void,
  ) {}

  /** Stale ids refused so far (`Diagnostics.staleWrites` once the core counts them). */
  get stale(): number {
    return this.table.stale;
  }

  create(desc: TextureDesc): TextureId {
    if (desc.kind === "asset") {
      const use: TextureUse = desc.usage === "data" ? "graphData" : "color";
      const texture = this.assets.texture(desc.path, use, undefined, "surface");
      return this.add({ texture, kind: "asset", path: desc.path, use, dim: null, width: 0, height: 0, depth: 1, format: null, layers: null, decodes: 0 });
    }
    const format = FORMATS[desc.format];
    if (!format) throw new Error(`[myco] textures.create: the format "${desc.format}" isn't one this backend makes (${TEXTURE_FORMATS.join(", ")})`);
    const depth = Math.max(1, desc.depth ?? 1);
    const mips = (desc.mips ?? 1) > 1;
    const srgb = format.srgb || (desc.usage === "color" && format.type === Constants.TEXTURETYPE_UNSIGNED_BYTE && format.format === Constants.TEXTUREFORMAT_RGBA);
    const sampling = mips ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
    let texture: BaseTexture;
    let layers: Uint8Array[] | null = null;
    const layerBytes = desc.width * desc.height * format.bytes;
    switch (desc.kind) {
      case "2d":
        texture = new RawTexture(null, desc.width, desc.height, format.format, this.scene, mips, false, sampling, format.type, undefined, srgb);
        break;
      case "3d":
        texture = new RawTexture3D(null, desc.width, desc.height, depth, format.format, this.scene, mips, false, sampling, format.type);
        break;
      case "2darray":
        texture = new RawTexture2DArray(null, desc.width, desc.height, depth, format.format, this.scene, mips, false, sampling, format.type);
        layers = Array.from({ length: depth }, () => new Uint8Array(layerBytes));
        break;
      case "cube":
        texture = new RawCubeTexture(this.scene, null, desc.width, format.format, format.type, mips, false, sampling);
        layers = Array.from({ length: 6 }, () => new Uint8Array(layerBytes));
        break;
    }
    if (desc.label) texture.name = desc.label;
    return this.add({ texture, kind: "raw", path: "", use: "color", dim: desc.kind, width: desc.width, height: desc.height, depth, format, layers, decodes: 0 });
  }

  upload(t: TextureId, source: TextureSource): void {
    const e = this.table.get(t);
    if (!e) return;
    if (e.kind !== "raw") {
      this.warnOnce("textures.upload.notRaw", `[myco] textures.upload: a texture asset or a backend's texture can't be written (${e.path || "adopted"})`);
      return;
    }
    const texture = e.texture;
    if (source.kind === "image" || source.kind === "canvas") {
      const internal = texture?.getInternalTexture();
      const image = source.kind === "image" ? source.image : source.canvas;
      if (internal) this.scene.getEngine().updateDynamicTexture(internal, image as HTMLCanvasElement, false);
      return;
    }
    if (source.kind !== "pixels") {
      this.decode(t, e, source.kind, source.bytes);
      return;
    }
    if (!texture) return;
    const f = e.format!;
    const rowBytes = source.width * f.bytes;
    const bytes = packed(source.data, rowBytes, source.bytesPerRow, source.height);
    if (e.layers) {
      const layer = source.layer ?? 0;
      const into = e.layers[layer];
      if (!into) return;
      into.set(bytes.subarray(0, into.length));
      if (texture instanceof RawCubeTexture) texture.update(e.layers.map((l) => typed(l, f)), f.format, f.type, false);
      else (texture as RawTexture2DArray).update(typed(concat(e.layers), f));
      return;
    }
    (texture as RawTexture | RawTexture3D).update(typed(bytes, f));
  }

  free(t: TextureId): void {
    const e = this.table.free(t);
    if (!e) return;
    if (e.kind === "adopted") {
      if (e.texture) this.adopted.delete(e.texture);
    } else if (e.kind === "raw") e.texture?.dispose();
  }

  /** A backend's own texture named by a handle (the same one while it stays named); the backend keeps owning it. */
  adopt(texture: BaseTexture): TextureId {
    const known = this.adopted.get(texture);
    if (known !== undefined && this.table.get(known)) return known;
    const id = this.add({ texture, kind: "adopted", path: "", use: "color", dim: null, width: 0, height: 0, depth: 1, format: null, layers: null, decodes: 0 });
    this.adopted.set(texture, id);
    return id;
  }

  /** The Babylon texture `t` names, or null (stale, an asset still loading, a file still decoding). */
  get(t: TextureId): BaseTexture | null {
    const e = this.table.get(t);
    if (!e) return null;
    if (!e.texture && e.kind === "asset") e.texture = this.assets.texture(e.path, e.use, undefined, "surface");
    return e.texture;
  }

  /** Free every texture it made (adopted and library textures are left to their owners). */
  dispose(): void {
    this.table.forEach((e, id) => this.free(id as TextureId));
  }

  private add(e: TextureEntry): TextureId {
    const id = this.table.alloc(e);
    if (id === 0) throw new Error(`[myco] textures.create: more than ${CAPACITY} textures at once`);
    return id as TextureId;
  }

  /** A KTX2 or HDR file decoded by Babylon's loader into a new texture, which replaces `e`'s once it has loaded. */
  private decode(t: TextureId, e: TextureEntry, kind: "ktx2" | "hdr", bytes: Uint8Array): void {
    const decode = ++e.decodes;
    void registerDecoders().then(() => {
      if (this.table.get(t) !== e || e.decodes !== decode) return;
      const made = new Texture(`myco-upload-${t}.${kind}`, this.scene, {
        buffer: bytes,
        forcedExtension: `.${kind}`,
        noMipmap: false,
        onLoad: () => {
          if (this.table.get(t) !== e || e.decodes !== decode) return void made.dispose();
          e.texture?.dispose();
          e.texture = made;
        },
        onError: (message) => {
          made.dispose();
          this.warnOnce(`textures.decode.${kind}`, `[myco] textures.upload: a ${kind.toUpperCase()} file couldn't be decoded: ${message ?? "unknown error"}`);
        },
      });
    });
  }
}

/** `data` with rows of `rowBytes` bytes and no padding: itself when already so, else a packed copy (an upload, not a frame path). */
function packed(data: ArrayBufferView, rowBytes: number, bytesPerRow: number, height: number): Uint8Array {
  const src = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytesPerRow === rowBytes || height <= 1) return src;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) out.set(src.subarray(y * bytesPerRow, y * bytesPerRow + rowBytes), y * rowBytes);
  return out;
}

/** Bytes as the array type Babylon wants for the texel type. */
function typed(bytes: Uint8Array, f: Format): ArrayBufferView {
  if (f.type === Constants.TEXTURETYPE_FLOAT) return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
  if (f.type === Constants.TEXTURETYPE_HALF_FLOAT) return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  return bytes;
}

function concat(layers: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(layers.reduce((n, l) => n + l.length, 0));
  let at = 0;
  for (const l of layers) {
    out.set(l, at);
    at += l.length;
  }
  return out;
}
