// A model's materials as the engine sees them (ADR 0043, 0075, 0088, 0118): three.js loader materials converted to the
// engine's default lit material, and to renderer-neutral surfaces (`SurfaceInfo`) for the Babylon backend.
import type { Color as ThreeColor, Material, Side, Texture } from "three";
import { LAYER_MAP_KEYS, type LayerMapKey, type SurfaceInfo, type TextureInfo } from "../scene/models";
import { DOUBLE_SIDE, lib } from "./three";

/** three.js's MeshPhysicalMaterial property for each layer texture slot. */
const LAYER_MAP_THREE: Record<LayerMapKey, string> = {
  clearcoat: "clearcoatMap",
  clearcoatRoughness: "clearcoatRoughnessMap",
  clearcoatNormal: "clearcoatNormalMap",
  sheenColor: "sheenColorMap",
  sheenRoughness: "sheenRoughnessMap",
  transmission: "transmissionMap",
  thickness: "thicknessMap",
  specularIntensity: "specularIntensityMap",
  specularColor: "specularColorMap",
  iridescence: "iridescenceMap",
  iridescenceThickness: "iridescenceThicknessMap",
  anisotropy: "anisotropyMap",
};

type AnyTexture = Texture & { image?: { src?: string; currentSrc?: string } | null; channel?: number; userData: { mycoSource?: { src: string | null; bytes?: Uint8Array; path?: string; mimeType: string | null } | null } };

/** Project paths of the texture URLs models have used (ADR 0090: baked models refer to textures by path). */
export const texturePaths = new Map<string, string>();

/** A three.js texture as a renderer-neutral texture, or null. */
function textureInfo(t: AnyTexture | null | undefined): TextureInfo | null {
  if (!t) return null;
  const uvSet = t.channel ?? 0;
  const source = t.userData?.mycoSource;
  if (source !== undefined) {
    if (!source || (!source.src && !source.bytes)) return null;
    return { image: null, src: source.src, mimeType: source.mimeType, uvSet, ...(source.bytes ? { bytes: source.bytes } : {}), ...(source.path ? { path: source.path } : {}) };
  }
  const image = t.image ?? null;
  const src = image ? image.currentSrc || image.src || null : null;
  const path = src ? texturePaths.get(src) : undefined;
  return image ? { image, src, uvSet, ...(path ? { path } : {}) } : null;
}

const rgb = (c: ThreeColor, k = 1): [number, number, number] => [c.r * k, c.g * k, c.b * k];

/** One material as a renderer-neutral surface. */
function surfaceOf(source: Material): SurfaceInfo {
  const m = source as Material & {
    color?: ThreeColor;
    metalness?: number;
    roughness?: number;
    map?: AnyTexture | null;
    emissive?: ThreeColor;
    emissiveIntensity?: number;
    emissiveMap?: AnyTexture | null;
    normalMap?: AnyTexture | null;
    normalScale?: { x: number };
    roughnessMap?: AnyTexture | null;
    metalnessMap?: AnyTexture | null;
    aoMap?: AnyTexture | null;
    aoMapIntensity?: number;
    vertexColors?: boolean;
    isMeshPhysicalMaterial?: boolean;
  };
  const surface: { -readonly [K in keyof SurfaceInfo]: SurfaceInfo[K] } = {
    name: source.name,
    color: m.color ? [m.color.r, m.color.g, m.color.b] : [1, 1, 1],
    opacity: source.opacity,
    transparent: source.transparent,
    metalness: m.metalness ?? 0,
    roughness: m.roughness ?? 0.6,
    doubleSided: source.side === DOUBLE_SIDE,
    map: textureInfo(m.map),
  };
  if (m.emissive && (m.emissive.r || m.emissive.g || m.emissive.b)) surface.emissive = rgb(m.emissive, m.emissiveIntensity ?? 1);
  const emissiveMap = textureInfo(m.emissiveMap);
  if (emissiveMap) {
    surface.emissiveMap = emissiveMap;
    surface.emissive ??= m.emissive ? rgb(m.emissive, m.emissiveIntensity ?? 1) : [1, 1, 1];
  }
  const normalMap = textureInfo(m.normalMap);
  if (normalMap) {
    surface.normalMap = normalMap;
    surface.normalScale = m.normalScale?.x ?? 1;
  }
  const metalRough = textureInfo(m.roughnessMap ?? m.metalnessMap);
  if (metalRough) surface.metalRoughMap = metalRough;
  const occlusion = textureInfo(m.aoMap);
  if (occlusion) {
    surface.occlusionMap = occlusion;
    surface.occlusionStrength = m.aoMapIntensity ?? 1;
  }
  if (source.alphaTest > 0) {
    surface.alphaMode = "mask";
    surface.alphaCutoff = source.alphaTest;
  } else if (source.userData?.mycoGltf) surface.alphaMode = source.transparent ? "blend" : "opaque";
  if (source.userData?.mycoUnlit) surface.unlit = true;
  if (source.userData?.mycoAnimatedTextureTransform) surface.animatedTextureTransform = source.userData.mycoAnimatedTextureTransform as SurfaceInfo["animatedTextureTransform"];
  if (m.vertexColors) surface.vertexColors = true;
  if (m.isMeshPhysicalMaterial) {
    const p = source as Material & Record<string, number> & { sheenColor: ThreeColor; specularColor: ThreeColor };
    surface.physical = {
      clearcoat: p.clearcoat ?? 0,
      clearcoatRoughness: p.clearcoatRoughness ?? 0,
      sheen: p.sheen ?? 0,
      sheenColor: p.sheenColor ? rgb(p.sheenColor) : [1, 1, 1],
      sheenRoughness: p.sheenRoughness ?? 1,
      transmission: p.transmission ?? 0,
      thickness: p.thickness ?? 0,
      ior: p.ior ?? 1.5,
      specularIntensity: p.specularIntensity ?? 1,
      specularColor: p.specularColor ? rgb(p.specularColor) : [1, 1, 1],
      iridescence: p.iridescence ?? 0,
      iridescenceIOR: p.iridescenceIOR ?? 1.3,
      ...physicalExtras(source),
    };
    const maps: Partial<Record<LayerMapKey, TextureInfo>> = {};
    for (const key of LAYER_MAP_KEYS) {
      const t = textureInfo((source as unknown as Record<string, AnyTexture | null | undefined>)[LAYER_MAP_THREE[key]]);
      if (t) maps[key] = t;
    }
    if (Object.keys(maps).length) surface.layerMaps = maps;
    if (maps.clearcoatNormal) surface.clearcoatNormalScale = (source as unknown as { clearcoatNormalScale?: { x: number } }).clearcoatNormalScale?.x ?? 1;
  }
  return surface;
}

/** The physical layers' values beyond 0088's factors (ADR 0118), only where they differ from glTF's defaults. */
function physicalExtras(source: Material): Partial<NonNullable<SurfaceInfo["physical"]>> {
  const p = source as Material & { iridescenceThicknessMinimum?: number; iridescenceThicknessMaximum?: number; attenuationColor?: ThreeColor; attenuationDistance?: number; anisotropy?: number; anisotropyRotation?: number; anisotropyMap?: unknown };
  const out: { -readonly [K in keyof NonNullable<SurfaceInfo["physical"]>]?: NonNullable<SurfaceInfo["physical"]>[K] } = {};
  const thin = p.iridescenceThicknessMinimum ?? 100, thick = p.iridescenceThicknessMaximum ?? 400;
  if (thin !== 100 || thick !== 400) out.iridescenceThickness = [thin, thick];
  if (p.attenuationDistance !== undefined && Number.isFinite(p.attenuationDistance)) {
    out.attenuationDistance = p.attenuationDistance;
    out.attenuationColor = p.attenuationColor ? rgb(p.attenuationColor) : [1, 1, 1];
  }
  if (p.anisotropy || p.anisotropyMap) {
    out.anisotropy = p.anisotropy ?? 0;
    out.anisotropyRotation = p.anisotropyRotation ?? 0;
  }
  return out;
}

/** One surface per source material, so meshes sharing a material share its slot (ADR 0089) and its renderer material. */
const surfaces = new WeakMap<Material, SurfaceInfo>();
export function sharedSurface(material: Material): SurfaceInfo {
  let s = surfaces.get(material);
  if (!s) surfaces.set(material, (s = surfaceOf(material)));
  return s;
}

/** A loader's material (Phong, Lambert, Basic…) as the engine's default lit material (ADR 0043). */
export function standardMaterial(source: Material): Material {
  const m = source as Material & {
    color?: ThreeColor;
    map?: Texture | null;
    normalMap?: Texture | null;
    emissive?: ThreeColor;
    emissiveIntensity?: number;
    emissiveMap?: Texture | null;
    aoMap?: Texture | null;
    aoMapIntensity?: number;
    alphaMap?: Texture | null;
    shininess?: number;
    vertexColors?: boolean;
  };
  const { MeshStandardMaterial, DoubleSide, FrontSide } = lib();
  if (source instanceof MeshStandardMaterial) return source;
  // glTF's unlit materials (MeshBasicMaterial) keep their look; they're drawn unlit (ADR 0088).
  if (source.userData?.mycoUnlit) return source;
  const out = new MeshStandardMaterial({
    name: source.name,
    color: m.color ? m.color.clone() : 0xffffff,
    map: m.map ?? null,
    normalMap: m.normalMap ?? null,
    emissive: m.emissive ? m.emissive.clone() : 0x000000,
    // FBX's EmissiveFactor and Maya's ambient occlusion map (FBXLoader sets them on its Phong materials).
    emissiveIntensity: m.emissiveIntensity ?? 1,
    emissiveMap: m.emissiveMap ?? null,
    aoMap: m.aoMap ?? null,
    aoMapIntensity: m.aoMapIntensity ?? 1,
    alphaMap: m.alphaMap ?? null,
    // Phong shininess (0..~1000) to roughness: shinier is smoother.
    roughness: typeof m.shininess === "number" ? Math.min(1, Math.max(0.05, Math.sqrt(2 / (m.shininess + 2)))) : 0.6,
    metalness: 0,
    transparent: source.transparent,
    opacity: source.opacity,
    side: (source.side === DoubleSide ? DoubleSide : FrontSide) as Side,
    vertexColors: !!m.vertexColors,
  });
  source.dispose();
  return out;
}
