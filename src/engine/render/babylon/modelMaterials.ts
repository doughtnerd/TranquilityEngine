/**
 * Imported models' own materials (ADR 0089, 0118, 0694): each model surface as a PBR material shared by every mesh
 * using it, its textures decoded from the model (KTX2 included, ADR 0088), and a model mesh's material with each slot
 * picked (a slot material asset, a glTF variant's surface, or the renderer's own copy). Geometry is
 * `modelVertices.ts`'s; the physical layers' Babylon setters are `pbrLayers.ts`'s.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { MaterialMapKey } from "../../scene/material";
import { DEFAULT_SLOT, type ModelMesh, type SurfaceInfo, type TextureInfo } from "../../scene/models";
import { pbr } from "./enginePbr";
import { flipInMatrix, keepTextureTransformLive } from "./liveTextureTransforms";
import { onOwnerDisposed } from "./materialClone";
import { isSrgbMap, setMaterialMap, setPhysicalExtras, setPhysicalLayers } from "./pbrLayers";
import { setGlass } from "./glass";
import { resolveSurface, surfaceRule, type SurfaceRule } from "../surfaceRules";
import { applySurface, setSurfaceRule } from "./surfaceState";
import { bitmapOf, imageBlob, type CoverageSource } from "../textures/coverageBuilder";
import { setCutout } from "./cutout";
import { cutoutTexture } from "./cutoutTextures";

let bufferTextures = 0;

/** A model texture (decoded image, bytes or URL) as a Babylon texture, or null. */
function surfaceTexture(scene: Scene, info: TextureInfo | null | undefined, linearData = false): Texture | null {
  if (!info) return null;
  const options = { invertY: true, gammaSpace: !linearData };
  const ktx2 = info.mimeType === "image/ktx2";
  let tex: Texture;
  if (info.src) {
    if (ktx2) ensureKtx2Loader();
    tex = new Texture(info.src, scene, { ...options, forcedExtension: ktx2 ? ".ktx2" : undefined });
  } else if (info.bytes) {
    if (ktx2) ensureKtx2Loader();
    // A unique name: Babylon caches textures by URL, and every buffer would share one.
    tex = new Texture(`data:myco-model-texture-${++bufferTextures}`, scene, { ...options, buffer: info.bytes, forcedExtension: ktx2 ? ".ktx2" : undefined });
  } else if (info.image) {
    tex = new Texture(`data:myco-model-texture-${++bufferTextures}`, scene, { ...options, buffer: info.image as HTMLImageElement });
  } else return null;
  // Compressed images can't be flipped on upload: flip them in the texture matrix instead.
  if (ktx2 && (info.src || info.bytes)) flipInMatrix(tex);
  if (info.uvSet) tex.coordinatesIndex = info.uvSet;
  return tex;
}

/**
 * A masked surface's colour texture (ADR 0760 §1): mips that keep its coverage at `cutoff`, built from the model's image
 * (its URL, its bytes or the decoded image); a blended surface's (`cutoff` null, ADR 0766): mips built from it, only
 * filtered. Both with the transparent texels' colour dilated from their neighbours (ADR 0766 §1). A KTX2 image comes
 * with its own mips and is left as it is.
 */
function cutoutSurfaceTexture(scene: Scene, info: TextureInfo | null | undefined, cutoff: number | null): Texture | null {
  if (!info || info.mimeType === "image/ktx2") return surfaceTexture(scene, info);
  let source: () => Promise<CoverageSource>;
  let fallback: { url: string; buffer?: unknown };
  if (info.src) {
    const src = info.src;
    source = () => imageBlob(src);
    fallback = { url: src };
  } else if (info.bytes) {
    const bytes = info.bytes;
    source = async () => new Blob([bytes as BlobPart], info.mimeType ? { type: info.mimeType } : {});
    fallback = { url: `data:myco-model-texture-${++bufferTextures}`, buffer: bytes };
  } else if (info.image) {
    const image = info.image;
    source = () => bitmapOf(image as ImageBitmapSource);
    fallback = { url: `data:myco-model-texture-${++bufferTextures}`, buffer: image };
  } else return null;
  const tex = cutoutTexture(scene, { cutoff, source, fallback, invertY: true, samplingMode: Texture.TRILINEAR_SAMPLINGMODE, gammaSpace: true });
  if (info.uvSet) tex.coordinatesIndex = info.uvSet;
  return tex;
}

let ktx2Registered: Promise<unknown> | null = null;
/** Babylon's KTX2 texture loader, registered on the first KTX2 texture (glTF KHR_texture_basisu, ADR 0088). */
function ensureKtx2Loader(): void {
  ktx2Registered ??= import("@babylonjs/core/Materials/Textures/Loaders/ktxTextureLoader.js");
}

const color3 = (c: readonly number[]): Color3 => new Color3(c[0], c[1], c[2]);

/**
 * The surface rule a model surface authors (ADR 0779 §3): glTF's alpha mode as it is; without one (OBJ, FBX), blended
 * when the model calls it transparent and it has something to see through (an opacity below 1, or a texture whose
 * alpha it then uses), else `auto`, so a renderer's colour override can still fade it.
 */
function modelSurfaceRule(surface: SurfaceInfo): SurfaceRule {
  const mode = surface.alphaMode ?? (surface.transparent && (surface.opacity < 1 || !!surface.map) ? "blend" : "auto");
  return surfaceRule(mode, "alpha", false, 0, surface.backThenFront ?? false);
}

/** One model surface as a PBR material, shared by every mesh using it (`cache` is the owner's, per scene). */
function surfaceMaterial(scene: Scene, cache: WeakMap<object, BabylonMaterial>, surface: SurfaceInfo, meshName: string): BabylonMaterial {
  const cached = cache.get(surface);
  if (cached) return cached;
  const made = pbr(`model:${meshName}:${surface.name}`, scene);
  made.albedoColor = color3(surface.color); // already linear
  made.metallic = surface.metalness;
  made.roughness = surface.roughness;
  made.backFaceCulling = !surface.doubleSided;
  if (surface.doubleSided) made.twoSidedLighting = true;
  // The surface (ADR 0779 §3): glTF's alpha mode (MASK is `cutout`); an OBJ or FBX surface the model calls transparent
  // blends, with its texture's alpha (audit #11: it used to blend by its opacity only), and is `auto` otherwise.
  const rule = modelSurfaceRule(surface);
  setSurfaceRule(made, rule);
  const resolved = resolveSurface(rule, { alpha: surface.opacity });
  const cut = resolved.kind === "cutout";
  made.albedoTexture =
    resolved.kind !== "opaque" ? cutoutSurfaceTexture(scene, surface.map, cut ? (surface.alphaCutoff ?? 0.5) : null) : surfaceTexture(scene, surface.map);
  setCutout(made, cut); // ADR 0760 §2: the edge follows the anti-aliasing mode
  made.alpha = resolved.kind === "transparent" ? surface.opacity : 1;
  made.alphaCutOff = surface.alphaCutoff ?? 0.5;
  made.useAlphaFromAlbedoTexture = resolved.kind !== "opaque" && !!made.albedoTexture;
  applySurface(made, resolved);
  // Babylon reads a texture's alpha only when told it has one (it can't tell from a WebP or a JPEG): without it a
  // blended surface drew opaque (glass as a dark mirror) and a masked one cut nothing.
  if (made.useAlphaFromAlbedoTexture && made.albedoTexture) made.albedoTexture.hasAlpha = true;
  if (surface.unlit) made.unlit = true;
  if (surface.emissive) made.emissiveColor = color3(surface.emissive);
  setMaterialMap(made, "emissionMap", surfaceTexture(scene, surface.emissiveMap));
  const normal = surfaceTexture(scene, surface.normalMap, true);
  if (normal) {
    made.bumpTexture = normal;
    normal.level = surface.normalScale ?? 1;
  }
  setMaterialMap(made, "metalRoughMap", surfaceTexture(scene, surface.metalRoughMap, true));
  setMaterialMap(made, "occlusionMap", surfaceTexture(scene, surface.occlusionMap, true), { occlusionStrength: surface.occlusionStrength });
  const p = surface.physical;
  if (p) {
    setPhysicalLayers(made, p, color3(p.sheenColor), color3(p.specularColor));
    applyLayerExtras(scene, made, surface);
    setGlass(made, p.transmission); // ADR 0764: KHR_materials_transmission as thin glass, over the surface's alpha (stamps it)
  }
  // An animated texture transform stays live on the textures (ADR 0371, T24) instead of baked into the UVs.
  if (surface.animatedTextureTransform) keepTextureTransformLive(made, surface.animatedTextureTransform);
  cache.set(surface, made);
  return made;
}

/**
 * The physical layers' textures, volume attenuation, iridescence thickness and anisotropy of a glTF
 * surface (ADR 0118), with glTF's channels, as Babylon's own glTF loader sets them.
 */
function applyLayerExtras(scene: Scene, made: PBRMaterial, surface: SurfaceInfo): void {
  const p = surface.physical!;
  const maps = surface.layerMaps ?? {};
  const scales = { clearcoatNormalScale: surface.clearcoatNormalScale ?? 1 };
  for (const [key, info] of Object.entries(maps) as [keyof typeof maps, TextureInfo][]) {
    const mapKey = `${key}Map` as MaterialMapKey;
    setMaterialMap(made, mapKey, surfaceTexture(scene, info, !isSrgbMap(mapKey)), scales);
  }
  setPhysicalExtras(made, {
    attenuationColor: p.attenuationColor && p.attenuationDistance !== undefined ? color3(p.attenuationColor) : null,
    attenuationDistance: p.attenuationDistance ?? 0,
    iridescenceThickness: p.iridescenceThickness ?? null,
  });
  // Anisotropy (KHR_materials_anisotropy): direction in RG, strength in B of its texture.
  if (p.anisotropy !== undefined) {
    made.anisotropy.isEnabled = true;
    made.anisotropy.legacy = false;
    made.anisotropy.intensity = p.anisotropy;
    made.anisotropy.angle = p.anisotropyRotation ?? 0;
  }
}

/**
 * The surface slot `i` of a model mesh draws with `variant` picked (ADR 0118): the variant's surface
 * where it maps that slot, else the default. `pick` is still asked with the default surface, so slot
 * material assets (keyed by the default slots, ADR 0089) win over the variant.
 */
function variantSurface(src: ModelMesh, i: number, variant: string | undefined): SurfaceInfo {
  return (variant && src.variantSurfaces?.[variant]?.[i]) || src.surfaces[i] || src.surfaces[0];
}

/** @internal What `modelBaseMaterial` asks for a slot's renderer-own copy (T24). */
export interface SlotAdjust {
  /** The material to draw for the slot whose default surface is `surface`, drawing `m` unless the renderer overrides it. */
  material(surface: SurfaceInfo, m: BabylonMaterial): BabylonMaterial;
  /** The renderer's multi-materials made of its copies, by model mesh. */
  readonly multis: Pick<Map<object, Map<string, MultiMaterial>>, "get" | "set">;
}

/**
 * A model mesh's material with each slot picked (ADR 0089), without a mesh: one material, or a
 * `MultiMaterial` shared by every caller with the same sub-materials (cached in `multis` by model
 * mesh and their ids), so identical renderers draw in one instanced batch (ADR 0108). A
 * `MultiMaterial` needs `modelSubMeshes` on the mesh drawing it.
 *
 * `adjust` (T24) swaps a picked slot's material for the renderer's own copy of it (a slot's property
 * overrides, ADR 0371), given the slot's default surface; a multi-material with such a copy goes in
 * `adjust.multis` (the renderer's, freed with its copies) instead of the shared cache.
 */
export function modelBaseMaterial(
  scene: Scene,
  cache: WeakMap<object, BabylonMaterial>,
  src: ModelMesh,
  pick: (surface: SurfaceInfo) => BabylonMaterial | null = () => null,
  multis: WeakMap<object, Map<string, MultiMaterial>> = new WeakMap(),
  variant?: string,
  adjust?: SlotAdjust,
): BabylonMaterial | null {
  if (!src.surfaces.length) {
    const m = pick(DEFAULT_SLOT);
    return m && adjust ? adjust.material(DEFAULT_SLOT, m) : m;
  }
  let adjusted = false;
  const one = (i: number) => {
    const surface = src.surfaces[i] ?? src.surfaces[0];
    const m = pick(surface) ?? surfaceMaterial(scene, cache, variantSurface(src, i, variant), src.name);
    const own = adjust ? adjust.material(surface, m) : m;
    if (own !== m) adjusted = true;
    return own;
  };
  if (src.surfaces.length < 2 || src.data.groups.length < 2) return one(0);
  const subs = src.surfaces.map((_, i) => one(i));
  if (subs.every((m) => m === subs[0])) return subs[0];
  const store = adjusted && adjust ? adjust.multis : multis;
  let byTuple = store.get(src);
  if (!byTuple) store.set(src, (byTuple = new Map()));
  const key = subs.map((m) => m.uniqueId).join(",");
  let multi = byTuple.get(key);
  if (!multi) {
    const made = (multi = new MultiMaterial(`model:${src.name}`, scene));
    made.subMaterials = subs;
    byTuple.set(key, made);
    // A slot material disposed (an asset rebuilt, a copy freed): no renderer draws this tuple again, so free it.
    const tuples = byTuple;
    made.onDisposeObservable.addOnce(() => tuples.get(key) === made && tuples.delete(key));
    onOwnerDisposed(made, subs, () => made.dispose());
  }
  return multi;
}
