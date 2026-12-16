/**
 * The physical layers (ADR 0052, 0118) on Babylon's PBR material, shared by material assets (`builtinMaterials.ts`)
 * and model surfaces (`modelMaterials.ts`, ADR 0694): each texture slot with glTF's channel layout, the layers'
 * values, the volume tint and the iridescence thickness range. Which slots hold colour comes from `MATERIAL_MAPS`.
 */
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { MATERIAL_MAPS, type MaterialMapKey } from "../../scene/material";
import { setEyeIrisTexture, setEyeScleraTexture } from "./eyeMaterial";
import { setHairFlowMap } from "./hairMaterial";
import { setSkinCurvatureMap, setSkinSpecularMap } from "./skinMaterial";
import { setSubsurfaceMaskMap } from "./subsurfaceMaterial";

/** The colour (sRGB) texture slots; the others are data. */
const SRGB_MAPS: ReadonlySet<string> = new Set(MATERIAL_MAPS.filter((m) => m.srgb).map((m) => m.key));

/** True for a texture slot holding colours (sRGB) rather than data. */
export const isSrgbMap = (key: MaterialMapKey): boolean => SRGB_MAPS.has(key);

/**
 * A built-in texture slot (ADR 0118) on Babylon's PBR material, with glTF's channel layout, as Babylon's
 * own glTF loader sets them: emission (RGB), metal/rough (G roughness, B metalness), occlusion (R),
 * clearcoat (R) and its roughness (G) and normal, sheen colour (RGB) and roughness (A), transmission (R)
 * and thickness (G), iridescence (R) and its thickness (G), anisotropy (RG direction, B strength),
 * specular strength (A) and colour (RGB). Shared by material assets and model surfaces.
 */
export function setMaterialMap(m: PBRMaterial, key: MaterialMapKey, tex: BaseTexture | null, scales: { occlusionStrength?: number; clearcoatNormalScale?: number } = {}): void {
  if (!tex) return;
  switch (key) {
    case "emissionMap":
      m.emissiveTexture = tex;
      break;
    case "flowMap":
      setHairFlowMap(m, tex); // ADR 0691: the hair plugin's
      break;
    case "specularMap":
      setSkinSpecularMap(m, tex); // ADR 0691: the skin plugin's
      break;
    case "curvatureMap":
      setSkinCurvatureMap(m, tex);
      break;
    case "irisTexture":
      setEyeIrisTexture(m, tex); // ADR 0691 §4: the eye plugin's
      break;
    case "scleraTexture":
      setEyeScleraTexture(m, tex);
      break;
    case "subsurfaceMaskMap":
      setSubsurfaceMaskMap(m, tex); // ADR 0785 §5.2: the subsurface shader's mask
      break;
    case "metalRoughMap":
      m.metallicTexture = tex;
      m.useRoughnessFromMetallicTextureAlpha = false;
      m.useRoughnessFromMetallicTextureGreen = true;
      m.useMetallnessFromMetallicTextureBlue = true;
      break;
    case "occlusionMap":
      m.ambientTexture = tex;
      m.useAmbientInGrayScale = true;
      m.ambientTextureStrength = scales.occlusionStrength ?? 1;
      break;
    case "clearcoatMap":
      m.clearCoat.remapF0OnInterfaceChange = false;
      m.clearCoat.texture = tex;
      break;
    case "clearcoatRoughnessMap":
      m.clearCoat.textureRoughness = tex;
      m.clearCoat.useRoughnessFromMainTexture = false;
      break;
    case "clearcoatNormalMap":
      tex.level = scales.clearcoatNormalScale ?? 1;
      m.clearCoat.bumpTexture = tex;
      break;
    case "sheenColorMap":
      m.sheen.albedoScaling = true;
      m.sheen.texture = tex;
      break;
    case "sheenRoughnessMap":
      m.sheen.albedoScaling = true;
      m.sheen.textureRoughness = tex;
      m.sheen.useRoughnessFromMainTexture = false;
      break;
    case "transmissionMap":
      m.subSurface.useGltfStyleTextures = true;
      m.subSurface.refractionIntensityTexture = tex;
      break;
    case "thicknessMap":
      m.subSurface.useGltfStyleTextures = true;
      m.subSurface.thicknessTexture = tex;
      break;
    case "iridescenceMap":
      m.iridescence.texture = tex;
      break;
    case "iridescenceThicknessMap":
      m.iridescence.thicknessTexture = tex;
      break;
    case "anisotropyMap":
      m.anisotropy.legacy = false;
      m.anisotropy.texture = tex;
      break;
    case "specularIntensityMap":
      m.metallicReflectanceTexture = tex;
      m.useOnlyMetallicFromMetallicReflectanceTexture = true;
      break;
    case "specularColorMap":
      m.reflectanceTexture = tex;
      break;
  }
}

/** The physical layers' numbers (ADR 0052, 0118), as a material asset's settings and a model surface hold them. */
export interface PhysicalLayerNumbers {
  readonly clearcoat: number;
  readonly clearcoatRoughness: number;
  readonly sheen: number;
  readonly sheenRoughness: number;
  readonly transmission: number;
  readonly thickness: number;
  readonly ior: number;
  readonly iridescence: number;
  readonly iridescenceIOR: number;
  readonly specularIntensity: number;
}

/**
 * Clearcoat, sheen, the glass's thickness, IOR, iridescence and specular on a PBR material, each layer on above 0; colours
 * linear. Transmission itself is `setGlass` (ADR 0764), after `setPhysicalExtras`.
 */
export function setPhysicalLayers(m: PBRMaterial, p: PhysicalLayerNumbers, sheenColor: Color3, specularColor: Color3): void {
  m.clearCoat.isEnabled = p.clearcoat > 0;
  m.clearCoat.intensity = p.clearcoat;
  m.clearCoat.roughness = p.clearcoatRoughness;
  m.sheen.isEnabled = p.sheen > 0;
  m.sheen.intensity = p.sheen;
  m.sheen.color = sheenColor;
  m.sheen.roughness = p.sheenRoughness;
  // Transmission is thin glass (ADR 0764, `glass.ts`), which the caller sets once the volume tint is on too.
  m.subSurface.maximumThickness = Math.max(p.thickness, 0.001);
  m.indexOfRefraction = p.ior;
  m.iridescence.isEnabled = p.iridescence > 0;
  m.iridescence.intensity = p.iridescence;
  m.iridescence.indexOfRefraction = p.iridescenceIOR;
  m.metallicF0Factor = p.specularIntensity;
  m.metallicReflectanceColor = specularColor;
}

/** Volume tint and iridescence thickness range (ADR 0118), shared by material assets and model surfaces. */
export function setPhysicalExtras(m: PBRMaterial, x: { attenuationColor: Color3 | null; attenuationDistance: number; iridescenceThickness: readonly [number, number] | null }): void {
  if (x.attenuationColor && x.attenuationDistance > 0) {
    m.subSurface.tintColor = x.attenuationColor;
    m.subSurface.tintColorAtDistance = x.attenuationDistance;
  }
  if (x.iridescenceThickness) {
    m.iridescence.minimumThickness = x.iridescenceThickness[0];
    m.iridescence.maximumThickness = x.iridescenceThickness[1];
  }
}
