/**
 * Colour textures' mean colours for dynamic GI's material rows (ADR 0784 §4; ADR 0821 gap 15): what
 * `babylon/giMaterialFeed.ts` multiplies a material's colour by. One set for the session, whichever World asks; no
 * Babylon. Internal: not public API.
 *
 * **The calculation** is the one the rows always used: the image decoded (`createImageBitmap`, its defaults), drawn at
 * 16 × 16 into a 2D canvas and those 256 texels averaged in linear light with their alpha (`materialColors.ts`'s
 * `textureMean`). A texture whose mean isn't known counts as white (null here): while it is worked out, where the image
 * doesn't decode, and for a compressed (KTX2) texture, which has no pixels the page can read.
 *
 * **Why the image is decoded apart from the texture.** The renderer's texture loader decodes an image inside its own
 * load and hands the decoded image straight to the GPU; nothing outside it sees the pixels. So a mean costs a second
 * decode of the image, and this module's job is to pay it as seldom as the image's content allows:
 *
 * - **Once a session.** Means are kept by the URL the image is served at, not per World: a playtest, a scene loaded
 *   again and a second view find them at their first frame and decode nothing. A project's file served at a new URL, or
 *   another project's file at the same path, is another image (`Assets._version` says when to look again).
 * - **Once per content, where a cache is installed** (`setTextureMeanCache`: the editor's import cache, in the project's
 *   `.myco/` or the editor's own storage). The image's bytes are read and hashed (SHA-256), and a kept mean is used
 *   without decoding; a miss decodes and keeps the mean. So a later session reads 16 bytes a texture instead of
 *   decoding it.
 * - **Never, in a game build.** The export works the means out (`imageMean` here in the editor; the Node exporter's own
 *   decoder over every texel, `export/textureMeansNode.ts`) and writes them into the build: `game.json`'s table for the
 *   project's images, which the player installs before its first scene (`installTextureMeans`), and each baked model's
 *   own images' means in its file (`TextureInfo.mean`). Those answer at once: nothing is read, hashed or decoded, and no
 *   mean arrives later. An image the build has no mean for (a file only a script names, a language's variant, a model
 *   that isn't baked) is worked out as above, once a session; so is every image of a game run from files without a
 *   table.
 * - **Only what changed.** An asset change makes the images at that path be worked out again, their old mean standing
 *   in until the new one is known; every other mean stays.
 *
 * `version` grows when a mean arrives (or a stand-in is withdrawn), so a reader knows to look again. A lookup of a
 * known texture allocates nothing.
 */
import { sha256Hex } from "../../core/hash";
import { Assets, fetchAssetBytes } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { TextureInfo } from "../../scene/models";
import { textureMean } from "./materialColors";

/** The side images are drawn at to average them. */
const MEAN_SIZE = 16;
/** Bumped when the same image would give another mean (the size, the decode's options, the averaging). */
const MEAN_VERSION = 1;

/** Means kept between sessions, by key (`<the image bytes' SHA-256>:<how it was averaged>`). `get` resolves undefined for a miss. */
export interface TextureMeanCache {
  get(key: string): Promise<Float32Array | undefined>;
  /** Keep `mean`: linear red, green, blue and alpha. */
  set(key: string, mean: Float32Array): Promise<void>;
}

let installed: TextureMeanCache | null = null;

/** @internal Installs where means are kept between sessions (the editor); null removes it. */
export function setTextureMeanCache(cache: TextureMeanCache | null): void {
  installed = cache;
}

/** A cache in memory, for this session. */
export function memoryTextureMeanCache(): TextureMeanCache {
  const entries = new Map<string, Float32Array>();
  return {
    get: async (key) => entries.get(key),
    set: async (key, mean) => void entries.set(key, mean),
  };
}

/** One image's mean: null until it is known (and for good where it can't be). */
interface Entry {
  mean: Float32Array | null;
}

/** A path as it was last resolved: the `Assets._version` then, the URL it was served at and that image's entry. */
interface PathEntry {
  seen: number;
  readonly normalized: string;
  url: string | null;
  entry: Entry | null;
  /** A change was reported for the path since: its image is worked out again, the old mean standing in. */
  changed: boolean;
}

const NONE: Entry = { mean: null };
const byPath = new Map<string, PathEntry>();
const byUrl = new Map<string, Entry>();
const byInfo = new WeakMap<TextureInfo, Entry>();
const scratch: [number, number, number, number] = [1, 1, 1, 1];
let version = 0;
let listening = false;

const canDecode = (): boolean => typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function";

/** The mean of an encoded image's texels, or null where there is no 2D canvas to read them through. Rejects for bytes that don't decode. */
async function decodedMean(bytes: Uint8Array): Promise<Float32Array | null> {
  const image = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  const context = new OffscreenCanvas(MEAN_SIZE, MEAN_SIZE).getContext("2d");
  if (context) context.drawImage(image, 0, 0, MEAN_SIZE, MEAN_SIZE);
  image.close();
  return context ? Float32Array.from(textureMean(context.getImageData(0, 0, MEAN_SIZE, MEAN_SIZE).data, true, scratch)) : null;
}

const usable = (mean: Float32Array | undefined): mean is Float32Array => !!mean && mean.length >= 4 && Number.isFinite(mean[0]! + mean[1]! + mean[2]! + mean[3]!);

/** The key a cache keeps the mean of an image file's `bytes` under: their SHA-256 and how they are averaged. */
export async function textureMeanKey(bytes: Uint8Array): Promise<string> {
  return `${await sha256Hex(bytes)}:${MEAN_SIZE}:${MEAN_VERSION}`;
}

/**
 * @internal The mean of an image file's `bytes`, as a texture of them gets it: the installed cache's where it keeps one,
 * else decoded here (and kept). Null where it can't be worked out: bytes that don't decode, or nothing to decode with.
 * What an export in the editor writes into a build.
 */
export async function imageMean(bytes: Uint8Array): Promise<Float32Array | null> {
  try {
    const cache = installed;
    const key = cache ? await textureMeanKey(bytes) : "";
    if (cache) {
      const kept = await cache.get(key).catch(() => undefined);
      if (usable(kept)) return kept;
    }
    if (!canDecode()) return null;
    const mean = await decodedMean(bytes);
    if (mean && cache) void cache.set(key, mean).catch(() => undefined);
    return mean;
  } catch {
    return null;
  }
}

/** Work `entry`'s mean out from the image's bytes (`imageMean`). */
async function derive(entry: Entry, read: () => Promise<Uint8Array>): Promise<void> {
  let mean: Float32Array | null = null;
  try {
    mean = await imageMean(await read());
  } catch {
    mean = null; // an image that can't be read counts as white, like one that can't be decoded
  }
  if (!mean && !entry.mean) return;
  entry.mean = mean; // a stand-in goes when the new image has no mean
  version++;
}

/** An entry for the image `read` gives, worked out off the frame; `standIn` is its mean until then. */
function begin(read: () => Promise<Uint8Array>, standIn: Float32Array | null = null): Entry {
  const entry: Entry = { mean: standIn };
  // Nothing to work a mean out with (tests, a worker without `createImageBitmap`) and none kept: nothing is read.
  if (installed || canDecode()) void derive(entry, read);
  return entry;
}

/** The entry of the image served at `url`, begun when it is first asked for. */
function entryOfUrl(url: string, standIn: Float32Array | null = null): Entry {
  let entry = byUrl.get(url);
  if (!entry) byUrl.set(url, (entry = begin(() => fetchAssetBytes(url), standIn)));
  return entry;
}

/**
 * @internal Installs a game build's table of means (`game.json`'s `textureMeans`: project path → linear red, green,
 * blue and alpha), before the first scene loads. `url` gives the URL a project file of the build is served at, as the
 * game's assets give it: a texture loaded from there has its mean at once, with nothing read or decoded. An entry that
 * isn't four finite numbers is left out (that image is worked out as without a table); so is a `table` that isn't one.
 */
export function installTextureMeans(table: unknown, url: (path: string) => string): void {
  if (typeof table !== "object" || table === null || Array.isArray(table)) return;
  for (const [path, value] of Object.entries(table)) {
    if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === "number")) continue;
    const mean = Float32Array.from(value as number[]);
    if (usable(mean)) byUrl.set(url(path), { mean });
  }
  version++;
}

/** A change reported for `changed`: the images at that path are worked out again when next asked for. */
function onAssetChanged(changed: string): void {
  for (const p of byPath.values()) {
    if (p.normalized !== changed) continue;
    p.changed = true;
    if (p.url !== null && byUrl.get(p.url) === p.entry) byUrl.delete(p.url);
  }
}

/** The URL a project file is served at, or null when the path names none. */
function urlOf(normalized: string): string | null {
  try {
    return Assets.has(normalized) ? Assets.url(normalized) : null;
  } catch {
    return null;
  }
}

/** `p` resolved against the assets as they are now. */
function resolve(p: PathEntry, seen: number): void {
  p.seen = seen;
  const url = urlOf(p.normalized);
  if (url === p.url && !p.changed) return;
  const standIn = p.changed && p.entry ? p.entry.mean : null;
  p.url = url;
  p.changed = false;
  p.entry = url === null ? null : entryOfUrl(url, standIn);
}

/** The session's texture means. */
export const textureMeans = {
  /** Grows when a mean becomes known or stops being so: what was read as white (or as a stand-in) should be read again. */
  get version(): number {
    return version;
  },

  /** The mean of a project image (`asset:` path), linear RGB and alpha: null while it is worked out, or without one. */
  ofPath(path: string): ArrayLike<number> | null {
    if (!path) return null;
    const seen = Assets._version;
    let p = byPath.get(path);
    if (p && p.seen === seen) return p.entry ? p.entry.mean : null;
    if (!p) {
      if (!listening) {
        listening = true;
        Assets.onChanged(onAssetChanged);
      }
      byPath.set(path, (p = { seen, normalized: normalizeAssetPath(path), url: null, entry: null, changed: false }));
    }
    resolve(p, seen);
    return p.entry ? p.entry.mean : null;
  },

  /** The mean of a model's own texture: null while it is worked out, or without one. */
  ofTexture(info: TextureInfo | null | undefined): ArrayLike<number> | null {
    // A compressed texture (KTX2) has no pixels to average here: white.
    if (!info || info.mimeType === "image/ktx2") return null;
    // A baked model's file gives its own images' means (a game build): nothing to work out.
    if (info.mean) return info.mean;
    if (info.path) return textureMeans.ofPath(info.path);
    let entry = byInfo.get(info);
    if (!entry) {
      const { bytes, src } = info;
      if (bytes) entry = begin(() => Promise.resolve(bytes));
      // An image inside its URL (a glTF's `data:` URI) is kept with the model's record, not by a key megabytes long.
      else if (src) entry = src.startsWith("data:") ? begin(() => fetchAssetBytes(src)) : entryOfUrl(src);
      else entry = NONE;
      byInfo.set(info, entry);
    }
    return entry.mean;
  },
};
