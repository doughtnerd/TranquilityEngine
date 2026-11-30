// Where a model texture's image comes from (ADR 0088, 0090), recorded by the loaders that never decode it (glTF's
// texture plugin, the headless OBJ/FBX handler) and read by the surfaces the renderer and the baked file use.
//
// It's kept per image (three.js's `Texture.source`), not on the texture: three clones a texture for a texture transform
// or a second UV set, and a clone shares its image but copies `userData` through JSON, which turns an embedded
// image's bytes into a plain object.
import type { Texture } from "three";

/** A texture's image as the renderer loads it: a URL, or bytes stored in the model, and its type. */
export interface ImageSource {
  /** A URL the renderer can load (a project asset's URL or a `data:` URI), or null for `bytes`. */
  readonly src: string | null;
  /** The image's bytes, for an image stored in a buffer (GLB). */
  readonly bytes?: Uint8Array;
  /** The project path of an image that's a project file. */
  readonly path?: string;
  /** `image/png`, `image/jpeg`, `image/webp`, `image/ktx2`… when known. */
  readonly mimeType: string | null;
}

const sources = new WeakMap<object, ImageSource | null>();

/** Records where `texture`'s image comes from (null: nowhere, it draws white). Its clones share it. */
export function setImageSource(texture: Texture, source: ImageSource | null): void {
  sources.set(texture.source, source);
}

/** Where `texture`'s image comes from: null when it has none, undefined when no loader recorded one (a decoded image). */
export function imageSourceOf(texture: Texture): ImageSource | null | undefined {
  return sources.has(texture.source) ? sources.get(texture.source) : undefined;
}
