/**
 * Material assets with a built-in shader (ADR 0043, 0052, 0399, 0694) on Babylon's PBR material: the settings every
 * built-in shader shares (colour, sides, alpha, and for the lit ones metalness, roughness and emission), then the
 * shader's own entry in {@link BUILTIN_SHADER_DRAWS}, which names the texture slots it samples and sets its own
 * settings. A new built-in shader (`BUILTIN_SHADERS` in `scene/material.ts`) is one more entry there; the record type
 * makes the compiler ask for it. Shared by the World renderer and the previews.
 */
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { normalizeAssetPath } from "../../scene/assetPath";
import { onceWarner } from "../../core/onceWarnings";
import { SKIN_DIFFUSION_PROFILE } from "../../scene/diffusionProfile";
import { defaultMaterialSettings, isUnlitShader, MATERIAL_MAPS, parallaxMode, takesDiffusionProfile, type BUILTIN_SHADERS, type MaterialMapKey, type MaterialSettings } from "../../scene/material";
import { resolveDiffusionProfile, type ResolvedDiffusionProfile } from "../diffusionProfiles";
import { readAsset } from "../materialResolution";
import { iorF0 } from "../subsurface";
import { eyeParams, setEye } from "./eyeMaterial";
import { setHair } from "./hairMaterial";
import { setSkin, skinParams } from "./skinMaterial";
import { setSubsurface } from "./subsurfaceMaterial";
import { linearColor3 } from "./linearColor";
import { setParallax } from "./parallax";
import { setMaterialMap, setPhysicalExtras, setPhysicalLayers } from "./pbrLayers";
import { cutoutUse, type TextureUse } from "../materialResolution";
import { setCutout } from "./cutout";
import { glassTransmission, setGlass } from "./glass";
import { stampSurface } from "./queues";
import { applySurface, setSurfaceRule } from "./surfaceState";
import { resolveSurface, surfaceRule, type SurfaceRule } from "../surfaceRules";

/** A built-in shader's name. */
type BuiltinShader = (typeof BUILTIN_SHADERS)[number];
/** The shader a `MATERIAL_MAPS` slot belongs to. */
type MapShader = (typeof MATERIAL_MAPS)[number]["shader"];

/** How one built-in shader draws on Babylon's PBR material, after the settings every built-in shader shares. */
interface BuiltinShaderDraw {
  /**
   * The `MATERIAL_MAPS` slots it samples (by their `shader`), after the base texture and the normal map. Unlit shaders
   * (`isUnlitShader`) sample only the base texture, so theirs is empty.
   */
  readonly maps: readonly MapShader[];
  /** Other shaders' slots it samples too, by key (skin's thickness map is the physical one). */
  readonly extraMaps?: readonly MaterialMapKey[];
  /** Its own settings on `m`, after the shared ones. */
  readonly apply?: (m: PBRMaterial, settings: MaterialSettings) => void;
}

/** The defaults the physical layers' optional values are compared with. */
const DEFAULTS = defaultMaterialSettings();

/** The physical shader's layers (ADR 0052, 0118): clearcoat, sheen, transmission, iridescence, anisotropy, specular, volume tint. */
function applyPhysical(m: PBRMaterial, settings: MaterialSettings): void {
  setPhysicalLayers(m, settings, linearColor3(settings.sheenColor), linearColor3(settings.specularColor));
  m.anisotropy.isEnabled = settings.anisotropy > 0;
  m.anisotropy.intensity = settings.anisotropy;
  m.anisotropy.angle = (settings.anisotropyRotation * Math.PI) / 180;
  const thicknessChanged = settings.iridescenceThicknessMin !== DEFAULTS.iridescenceThicknessMin || settings.iridescenceThicknessMax !== DEFAULTS.iridescenceThicknessMax;
  setPhysicalExtras(m, {
    attenuationColor: linearColor3(settings.attenuationColor),
    attenuationDistance: settings.attenuationDistance,
    iridescenceThickness: thicknessChanged ? [settings.iridescenceThicknessMin, settings.iridescenceThicknessMax] : null,
  });
}

/**
 * The hair shader (ADR 0691 §3): the hair plugin (`hairMaterial.ts`) with the material's lobes; always alpha tested
 * (hashed with TAA) at `alphaCutoff`, whatever `alphaMode` says.
 */
function applyHair(m: PBRMaterial, settings: MaterialSettings): void {
  const rim = linearColor3(settings.rimTint);
  setHair(m, {
    primaryShift: settings.primaryShift,
    secondaryShift: settings.secondaryShift,
    primaryRoughness: settings.primaryRoughness,
    secondaryRoughness: settings.secondaryRoughness,
    transmission: settings.transmission,
    alphaCutoff: settings.alphaCutoff,
    rimTint: [rim.r, rim.g, rim.b],
  });
}

/**
 * The skin shader (ADR 0691 §2): the skin plugin (`skinMaterial.ts`) with the material's scattering profile, second
 * lobe and translucency; `specularIntensity` is Babylon's F0 factor (skin's default 0.7: F0 0.028).
 */
function applySkin(m: PBRMaterial, settings: MaterialSettings): void {
  const resolved = materialProfile(settings, false);
  setSkin(m, skinParams(settings, resolved?.profile ?? null));
  applyProfileF0(m, settings, resolved);
}

/** Problems with materials' diffusion profiles, shown once each. */
const warnProfile = onceWarner({ prefix: "[myco] " });

/**
 * A material's diffusion profile (ADR 0785 §5.2), resolved from its `diffusionProfile` through the project's files;
 * with `fallback`, a material that names none (or one that can't be used) takes the built-in Skin profile (the
 * `subsurface` shader, as HDRP's default profile), else null (skin and the sclera keep their inline scattering).
 */
function materialProfile(settings: MaterialSettings, fallback: boolean): ResolvedDiffusionProfile | null {
  const { resolved, problems } = resolveDiffusionProfile(settings.diffusionProfile, readAsset, "material");
  for (const p of problems) warnProfile(p, p);
  return resolved ?? (fallback ? resolveDiffusionProfile(SKIN_DIFFUSION_PROFILE, readAsset).resolved : null);
}

/**
 * ADR 0785 §5.1: a profile's `ior` sets the dielectric F0 of the material using it, unless the material sets
 * `specularIntensity` away from its shader's default; that is Babylon's F0 factor (0.04 × it at Babylon's IOR 1.5)
 * otherwise, as before profiles (skin's default 0.7: F0 0.028).
 */
function applyProfileF0(m: PBRMaterial, settings: MaterialSettings, resolved: ResolvedDiffusionProfile | null): void {
  const own = settings.specularIntensity !== defaultMaterialSettings(settings.shader).specularIntensity;
  m.metallicF0Factor = resolved && !own ? iorF0(resolved.asset.ior) / iorF0(m.indexOfRefraction) : settings.specularIntensity;
}

/**
 * The `subsurface` shader (ADR 0785 §5.2, `subsurfaceMaterial.ts`): the skin plugin without the dual lobe, with the
 * material's profile (the built-in Skin profile when it names none), mask and mode.
 */
function applySubsurface(m: PBRMaterial, settings: MaterialSettings): void {
  const resolved = materialProfile(settings, true)!;
  setSubsurface(m, { profile: resolved.profile, mask: settings.subsurfaceMask, mode: settings.subsurfaceMode });
  applyProfileF0(m, settings, resolved);
}

/**
 * The eye shader (ADR 0691 §4): the skin plugin with the sclera's profile (so the eye joins the subsurface pass), the
 * eye plugin (`eyeMaterial.ts`) with the iris and cornea, and the cornea as Babylon's clear coat.
 */
function applyEye(m: PBRMaterial, settings: MaterialSettings): void {
  applySkin(m, settings);
  setEye(m, eyeParams(settings));
}

/** Each built-in shader's draw: one entry per name in `BUILTIN_SHADERS`. */
const BUILTIN_SHADER_DRAWS: Readonly<Record<BuiltinShader, BuiltinShaderDraw>> = {
  lit: { maps: ["lit"] },
  unlit: { maps: [] },
  physical: { maps: ["lit", "physical"], apply: applyPhysical },
  hair: { maps: ["hair"], apply: applyHair },
  skin: { maps: ["lit", "skin"], extraMaps: ["thicknessMap"], apply: applySkin },
  eye: { maps: ["lit", "eye"], apply: applyEye },
  subsurface: { maps: ["lit", "subsurface"], extraMaps: ["thicknessMap"], apply: applySubsurface },
  "sprite-lit": { maps: [] },
  "sprite-unlit": { maps: [] },
};

/** The draw of a material's shader: a shader that isn't built in draws as `lit` does. */
const shaderDraw = (shader: string): BuiltinShaderDraw => BUILTIN_SHADER_DRAWS[shader as BuiltinShader] ?? BUILTIN_SHADER_DRAWS.lit;

/** A built-in material asset's settings (all but its textures) on a PBR material (ADR 0043, 0052). */
export function applyBuiltinSettings(m: PBRMaterial, settings: MaterialSettings): void {
  m.albedoColor = linearColor3(settings.color);
  m.backFaceCulling = !settings.doubleSided;
  m.twoSidedLighting = settings.doubleSided;
  // The surface (ADR 0779 §3, 0118): "auto" blends when the colour's alpha is below 1 (ADR 0043); hair is always cut out.
  const rule = builtinSurfaceRule(settings);
  setSurfaceRule(m, rule);
  const surface = resolveSurface(rule, { alpha: settings.color.a });
  const blended = surface.kind === "transparent";
  m.alpha = blended ? settings.color.a : 1;
  // A blended or cut-out surface reads its texture's alpha, an "auto" one that blends too (audit #11: it used to ignore it).
  m.useAlphaFromAlbedoTexture = surface.kind !== "opaque";
  m.alphaCutOff = settings.alphaCutoff; // the cutout's test, and a blended surface's depth prepass threshold
  applySurface(m, surface);
  // ADR 0760 §2: a cutout's edge follows the anti-aliasing mode (hair has its own test).
  setCutout(m, surface.kind === "cutout" && settings.shader !== "hair");
  if (isUnlitShader(settings.shader)) {
    m.unlit = true;
  } else {
    m.metallic = settings.metalness;
    m.roughness = settings.roughness;
    m.emissiveColor = linearColor3(settings.emission).scale(settings.emissionIntensity);
  }
  if (settings.shader !== "hair") setHair(m, null); // a material that was hair (a script's Material) stops being it
  if (!takesDiffusionProfile(settings.shader)) setSkin(m, null); // likewise skin (an eye's sclera and subsurface are skin's plugin)
  if (settings.shader !== "eye") setEye(m, null); // and the eye
  setParallax(m, parallaxMode(settings), settings.heightScale); // ADR 0691 §1: lit and physical with a height map
  shaderDraw(settings.shader).apply?.(m, settings);
  // ADR 0764: the physical shader's transmission is thin glass, over the alpha set above (hair's is its glow).
  setGlass(m, settings.shader === "physical" ? settings.transmission : 0);
  // Hair's own setup stamps a plain cutout; glass, a blended surface: the material's priority and glass go on last.
  stampSurface(m, resolveSurface(rule, { alpha: settings.color.a, glass: glassTransmission(m) > 0 }));
}

/**
 * The surface rule a built-in material asset authors (ADR 0779 §3): its `alphaMode` with its blend, depth prepass,
 * priority and reactive value (ADR 0780 §1.4); hair is always `cutout` (ADR 0691 §3), whatever `alphaMode` says.
 */
function builtinSurfaceRule(settings: MaterialSettings): SurfaceRule {
  return surfaceRule(settings.shader === "hair" ? "cutout" : settings.alphaMode, settings.blendMode, settings.depthPrepass, settings.renderPriority, settings.backThenFront, settings.reactive);
}

/**
 * One texture slot of a built-in material asset: its image path (no `asset:`), whether it holds colour, how a loaded
 * texture goes in, and the use to load it for (`color` unless said: an alpha-tested colour texture's is `cutout`, ADR 0760).
 */
export interface BuiltinTextureSlot {
  readonly image: string;
  readonly srgb: boolean;
  readonly use?: TextureUse;
  apply(tex: Texture): void;
}

/**
 * Every texture slot of a built-in material asset (ADR 0043, 0118) that its shader uses, with its
 * image path (no `asset:`): the base texture, the normal map, then the shader's `MATERIAL_MAPS`. `apply` puts a
 * loaded texture in its slot. Shared by the World renderer and the previews.
 */
export function builtinTextureSlots(m: PBRMaterial, settings: MaterialSettings): BuiltinTextureSlot[] {
  const out: BuiltinTextureSlot[] = [];
  const add = (ref: string, srgb: boolean, apply: (tex: Texture) => void, use?: TextureUse) => {
    const image = normalizeAssetPath(ref);
    if (image) out.push({ image, srgb, apply, ...(use ? { use } : {}) });
  };
  // An alpha-tested colour texture (a mask, or hair, always tested) gets mips that keep its coverage (ADR 0760 §1); a
  // blended one, mips built from it and only filtered (ADR 0766). Both have their transparent texels' colour dilated.
  const alpha = m.useAlphaFromAlbedoTexture;
  const cutout = alpha && m.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHATEST;
  const blended = alpha && (m.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHABLEND || m.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHATESTANDBLEND);
  const baseUse: TextureUse | undefined = cutout ? cutoutUse(m.alphaCutOff) : blended ? "blend" : undefined;
  add(settings.texture, true, (tex) => {
    // Babylon reads a texture's alpha only when told it has one (`hasAlpha`; it can't tell from a WebP or a JPEG):
    // without it a masked or hair material's alpha test never cut anything and its cards drew whole.
    if (m.useAlphaFromAlbedoTexture) tex.hasAlpha = true;
    m.albedoTexture = tex;
  }, baseUse);
  if (isUnlitShader(settings.shader)) return out;
  // With parallax, the normal map arrives composed with the height map instead (`builtinParallaxMap`).
  if (parallaxMode(settings) === "off") {
    add(settings.normalMap, false, (tex) => {
      tex.level = settings.normalScale;
      m.bumpTexture = tex;
    });
  }
  const { maps, extraMaps } = shaderDraw(settings.shader);
  for (const slot of MATERIAL_MAPS) {
    if (!maps.includes(slot.shader) && !extraMaps?.includes(slot.key)) continue;
    if (slot.key === "heightMap") continue; // the height map goes in the normal map's alpha
    add(settings[slot.key], slot.srgb, (tex) => setMaterialMap(m, slot.key, tex, settings));
  }
  return out;
}

/**
 * A built-in material asset's parallax map (ADR 0691 §1), when it draws parallax: the normal map's and the height map's
 * image paths (no `asset:`; `normal` "" for none, a flat one), and how the composed map (`ParallaxMaps`) goes in: as
 * the bump texture, at the normal map's strength. Null without parallax.
 */
export function builtinParallaxMap(m: PBRMaterial, settings: MaterialSettings): { normal: string; height: string; apply(tex: Texture): void } | null {
  const height = parallaxMode(settings) === "off" ? "" : normalizeAssetPath(settings.heightMap);
  if (!height) return null;
  return {
    normal: normalizeAssetPath(settings.normalMap),
    height,
    apply: (tex) => {
      tex.level = settings.normalMap ? settings.normalScale : 1;
      m.bumpTexture = tex;
    },
  };
}
