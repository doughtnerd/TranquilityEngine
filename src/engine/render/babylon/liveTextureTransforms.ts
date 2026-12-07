/**
 * Texture transforms that stay live on a PBR material's textures (ADR 0371, T24; 0694): a model surface whose
 * `KHR_texture_transform` an animation drives keeps it on its textures instead of baked into the UVs, so a renderer's
 * copy of the surface can move it per slot. Also a material asset's tiling, as a texture of its own. The maths of the
 * transform is `textureTransform.ts`'s; this module owns which materials and textures carry one.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { babylonUv, type BabylonUv, type TextureTransform } from "./textureTransform";

/** The texture slots of a PBR material (ADR 0118's layers included): what a texture transform applies to. */
const TEXTURE_SLOTS: readonly ((m: PBRMaterial) => BaseTexture | null | undefined)[] = [
  (m) => m.albedoTexture,
  (m) => m.emissiveTexture,
  (m) => m.bumpTexture,
  (m) => m.metallicTexture,
  (m) => m.ambientTexture,
  (m) => m.metallicReflectanceTexture,
  (m) => m.reflectanceTexture,
  (m) => m.clearCoat.texture,
  (m) => m.clearCoat.textureRoughness,
  (m) => m.clearCoat.bumpTexture,
  (m) => m.sheen.texture,
  (m) => m.sheen.textureRoughness,
  (m) => m.subSurface.refractionIntensityTexture,
  (m) => m.subSurface.thicknessTexture,
  (m) => m.iridescence.texture,
  (m) => m.iridescence.thicknessTexture,
  (m) => m.anisotropy.texture,
];

/** Surface materials whose texture transform an animation drives (`SurfaceInfo.animatedTextureTransform`): its value as built. */
const liveTransforms = new WeakMap<BabylonMaterial, TextureTransform>();
/** Textures whose V flip is in their matrix (KTX2), so a transform composes with it. */
const matrixFlipped = new WeakSet<BaseTexture>();
const scratchUv: BabylonUv = { uOffset: 0, vOffset: 0, uScale: 1, vScale: 1, wAng: 0 };

/** Flip a texture's V in its matrix (`v → 1 − v`): compressed (KTX2) images can't flip on upload. */
export function flipInMatrix(tex: Texture): void {
  tex.vScale = -1;
  tex.vOffset = 1;
  matrixFlipped.add(tex);
}

/** `t` on a texture's own transform (unchanged values leave Babylon's cached matrix alone). */
function setTextureTransform(tex: BaseTexture, t: TextureTransform, flipped: boolean): void {
  if (!(tex instanceof Texture)) return;
  const uv = babylonUv(t, flipped, scratchUv);
  tex.homogeneousRotationInUVTransform = true; // rotate, scale, offset: the baked path's order (textureTransform.ts)
  tex.uRotationCenter = tex.vRotationCenter = tex.wRotationCenter = 0; // Babylon's default is the middle of the image; glTF's is the origin
  tex.uOffset = uv.uOffset;
  tex.vOffset = uv.vOffset;
  tex.uScale = uv.uScale;
  tex.vScale = uv.vScale;
  tex.wAng = uv.wAng;
}

/** Keep `t` live on every texture of a surface material `m` (an animation drives it), instead of baked into the UVs. */
export function keepTextureTransformLive(m: PBRMaterial, t: TextureTransform): void {
  liveTransforms.set(m, t);
  for (const slot of TEXTURE_SLOTS) {
    const tex = slot(m);
    if (tex) setTextureTransform(tex, t, matrixFlipped.has(tex));
  }
}

/** Whether a surface material keeps its texture transform live (an animation drives it): `applySlotOverrides` can move it. */
export function hasLiveTextureTransform(m: BabylonMaterial): boolean {
  return liveTransforms.has(m);
}

/** The live texture transform `m` was built with, or undefined for none. */
export function liveTextureTransform(m: BabylonMaterial): TextureTransform | undefined {
  return liveTransforms.get(m);
}

/** `t` on each texture of `copy` that is its own (not `base`'s), composed with the V flip of `base`'s texture in that slot. */
export function setCopyTextureTransform(copy: PBRMaterial, base: PBRMaterial, t: TextureTransform): void {
  for (const slot of TEXTURE_SLOTS) {
    const from = slot(base);
    const to = slot(copy);
    if (from && to && from !== to) setTextureTransform(to, t, matrixFlipped.has(from));
  }
}

/** A texture sharing `shared`'s image with its own tiling (a material's `tiling`); `shared` itself when it's 1×1. */
export function tiledTexture(shared: Texture, tiling: readonly [number, number]): { texture: Texture; owned: boolean } {
  const [tx, ty] = tiling;
  if (tx === 1 && ty === 1) return { texture: shared, owned: false };
  const tex = shared.clone(); // its own tiling; shares the image
  tex.uScale = tx;
  tex.vScale = ty;
  tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return { texture: tex, owned: true };
}
