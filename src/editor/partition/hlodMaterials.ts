/**
 * The editor's side of the HLOD bake's material sampler (ADR 0786 §2.2 step 3): what each source material of an HLOD
 * cell gives the bake, gathered on the editor's thread and sent with the import worker's `hlod` request as an
 * `HlodMaterialTable` (`models/hlod/materialSampler.ts` samples it in the worker).
 *
 * - **Built-in materials** (`*.material.json` with a built-in shader): colour and emission as the GI rule reads them
 *   (`render/gi/materialColors.ts`: sRGB-decoded, emission × intensity), roughness, metalness, tiling, and the albedo,
 *   metal/rough, occlusion and emission textures decoded. Unlit ones emit their colour and reflect nothing, as GI has it.
 * - **Shader-graph and shader-asset materials**: their GI colour only (`materialColors` of the asset's fixed fields, the
 *   constant colour 0784 lights them with): a graph's look can't be sampled per texel outside the renderer.
 * - **A model's own materials** (a MeshRenderer slot left empty): the surface the model file gives (`SurfaceInfo`, linear
 *   already), its textures decoded. Named `modelSurfaceRef(mesh, meshIndex, surface)` in the HLOD sources.
 *
 * Textures are decoded through a port (`HlodImageDecoder`); the default reads PNGs anywhere (`core/png.ts`) and other
 * images where the browser decodes them (`createImageBitmap`), shrinking each to at most `HLOD_TEXTURE_MAX` a side so a
 * cell's request stays small. One that can't be decoded is left out (its material's constant colour stands). Internal to
 * the editor.
 */
import { decodePng } from "../../engine/core/png";
import { materialColors } from "../../engine/render/gi/materialColors";
import { Assets } from "../../engine/scene/Assets";
import { normalizeAssetPath } from "../../engine/scene/assetPath";
import { isUnlitShader, materialGraph, parseMaterial } from "../../engine/scene/material";
import { loadMeshes, type ModelMesh, type SurfaceInfo, type TextureInfo } from "../../engine/scene/models";
import type { HlodMaterialData, HlodMaterialTable, HlodTexture } from "../../engine/models/hlod/materialSampler";

/** The largest side a texture is sent to the bake at (an HLOD texel is 0.25 m or coarser). */
export const HLOD_TEXTURE_MAX = 256;

/** Where an image's bytes are: a project path, bytes held in a model, or a URL. */
export interface HlodImageSource {
  readonly path?: string;
  readonly bytes?: Uint8Array;
  readonly src?: string | null;
}

/** Decodes an image to RGBA8 (row 0 at the top), or null when it can't. */
export type HlodImageDecoder = (image: HlodImageSource) => Promise<HlodTexture | null>;

const MODEL_PREFIX = "model:";

/** The name of a model's own material in the HLOD sources: surface `surface` of mesh `meshIndex` of `mesh`. */
export const modelSurfaceRef = (mesh: string, meshIndex: number, surface: number): string => `${MODEL_PREFIX}${meshIndex}:${surface}:${mesh}`;

/** The material data of every reference in `refs` (see the module comment). Each texture is decoded once. */
export async function hlodMaterialTable(refs: Iterable<string>, decode: HlodImageDecoder = decodeHlodImage, meshes: (ref: string) => Promise<readonly ModelMesh[]> = loadMeshes): Promise<HlodMaterialTable> {
  const out: Record<string, HlodMaterialData> = {};
  const images = new Map<string | Uint8Array, Promise<HlodTexture | null>>();
  const image = (source: HlodImageSource | null): Promise<HlodTexture | null> => {
    if (!source) return Promise.resolve(null);
    const key = source.path ?? source.bytes ?? source.src ?? null;
    if (key === null) return Promise.resolve(null);
    let p = images.get(key);
    if (!p) images.set(key, (p = decode(source).catch(() => null)));
    return p;
  };
  for (const ref of new Set(refs)) {
    const data = ref.startsWith(MODEL_PREFIX) ? await surfaceData(ref, image, meshes) : await assetData(ref, image);
    if (data) out[ref] = data;
  }
  return out;
}

/** A material asset's data (null when it isn't one). */
async function assetData(ref: string, image: (s: HlodImageSource | null) => Promise<HlodTexture | null>): Promise<HlodMaterialData | null> {
  if (!ref) return null;
  const path = normalizeAssetPath(ref);
  if (!Assets.has(path)) return null;
  let settings;
  try {
    settings = parseMaterial(Assets.json(path), path).settings;
  } catch {
    return null;
  }
  const { albedo, emission } = materialColors(settings);
  if (materialGraph(settings) !== null) return { color: albedo, roughness: 1, metalness: 0, emissive: emission };
  if (isUnlitShader(settings.shader)) {
    return { color: [0, 0, 0, albedo[3]], roughness: 1, metalness: 0, emissive: [albedo[0], albedo[1], albedo[2]], tiling: settings.tiling, emission: await image(texturePath(settings.texture)) };
  }
  return {
    color: albedo,
    roughness: settings.roughness,
    metalness: settings.metalness,
    emissive: emission,
    occlusionStrength: settings.occlusionStrength,
    tiling: settings.tiling,
    albedo: await image(texturePath(settings.texture)),
    metalRough: await image(texturePath(settings.metalRoughMap)),
    occlusion: await image(texturePath(settings.occlusionMap)),
    emission: await image(texturePath(settings.emissionMap)),
  };
}

const texturePath = (ref: string): HlodImageSource | null => (ref ? { path: normalizeAssetPath(ref) } : null);

/** A model's own surface's data (null when the model or surface isn't there). */
async function surfaceData(ref: string, image: (s: HlodImageSource | null) => Promise<HlodTexture | null>, meshes: (ref: string) => Promise<readonly ModelMesh[]>): Promise<HlodMaterialData | null> {
  const m = /^model:(\d+):(\d+):(.*)$/.exec(ref);
  if (!m) return null;
  const list = await meshes(m[3]!).catch(() => [] as readonly ModelMesh[]);
  const s: SurfaceInfo | undefined = list[Number(m[1])]?.surfaces[Number(m[2])];
  if (!s) return null;
  const tex = (t: TextureInfo | null | undefined): HlodImageSource | null => (t ? { ...(t.path ? { path: t.path } : {}), ...(t.bytes ? { bytes: t.bytes } : {}), src: t.src } : null);
  return {
    color: [s.color[0], s.color[1], s.color[2], s.opacity],
    roughness: s.roughness,
    metalness: s.metalness,
    emissive: s.emissive ?? [0, 0, 0],
    occlusionStrength: s.occlusionStrength ?? 1,
    albedo: await image(tex(s.map)),
    metalRough: await image(tex(s.metalRoughMap)),
    occlusion: await image(tex(s.occlusionMap)),
    emission: await image(tex(s.emissiveMap)),
  };
}

// --- decoding -----------------------------------------------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

/** The default decoder (see the module comment). */
export async function decodeHlodImage(source: HlodImageSource): Promise<HlodTexture | null> {
  const bytes = source.bytes ?? (source.path ? await Assets.bytes(source.path).catch(() => null) : await fetchBytes(source.src));
  if (!bytes) return null;
  if (PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    const png = await decodePng(bytes);
    return shrink(rgba8(png.width, png.height, png.channels, png.depth, png.data));
  }
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const bitmap = await createImageBitmap(new Blob([bytes.slice()]));
  const scale = Math.min(1, HLOD_TEXTURE_MAX / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (!context) return null;
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return { width, height, data: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer) };
}

async function fetchBytes(url: string | null | undefined): Promise<Uint8Array | null> {
  if (!url) return null;
  try {
    const response = await fetch(url);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Any PNG's samples as RGBA8 (grey spread to RGB, no alpha opaque, 16 bits to their high byte). */
function rgba8(width: number, height: number, channels: number, depth: number, data: Uint8Array | Uint16Array): HlodTexture {
  const out = new Uint8Array(width * height * 4);
  const at = (i: number): number => (depth === 16 ? data[i]! >> 8 : data[i]!);
  for (let p = 0; p < width * height; p++) {
    const i = p * channels, o = p * 4;
    if (channels <= 2) out[o] = out[o + 1] = out[o + 2] = at(i);
    else (out[o] = at(i)), (out[o + 1] = at(i + 1)), (out[o + 2] = at(i + 2));
    out[o + 3] = channels === 2 ? at(i + 1) : channels === 4 ? at(i + 3) : 255;
  }
  return { width, height, data: out };
}

/** `t` halved (2 × 2 box) until neither side is over `HLOD_TEXTURE_MAX`. */
function shrink(t: HlodTexture): HlodTexture {
  let cur = t;
  while (cur.width > HLOD_TEXTURE_MAX || cur.height > HLOD_TEXTURE_MAX) {
    const w = Math.max(1, cur.width >> 1), h = Math.max(1, cur.height >> 1);
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 4; c++) {
          let sum = 0;
          for (let k = 0; k < 4; k++) sum += cur.data[(Math.min(cur.height - 1, y * 2 + (k >> 1)) * cur.width + Math.min(cur.width - 1, x * 2 + (k & 1))) * 4 + c]!;
          out[(y * w + x) * 4 + c] = Math.round(sum / 4);
        }
    cur = { width: w, height: h, data: out };
  }
  return cur;
}
