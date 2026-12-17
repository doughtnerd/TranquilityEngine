/**
 * A renderer's own copy of a material, set in place from its property overrides (ADR 0049, 0371 T24, 0694): a
 * built-in material asset's copy from `MeshRenderer` / script `Material` values (sRGB colours, degrees), and a model
 * slot's copy from its slot overrides (linear colours, radians, glTF's extras and a live texture transform). Both put
 * every property back to the base material's value first, so only uniforms change and an override can change every
 * frame.
 */
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { parseHex } from "../../core/colorSpace";
import { Color as EngineColor } from "../../core/math";
import type { GraphValue } from "../../scene/shaderGraph";
import { MATERIAL_PARALLAX_MODES, type MaterialParallax } from "../../scene/material";
import type { MaterialPropertyValue } from "../components";
import { hairPlugin, type HairParams, type MycoHairPlugin } from "./hairMaterial";
import { linearColor3, setLinearColor3 } from "./linearColor";
import { skinPlugin, type MycoSkinPlugin, type SkinParams } from "./skinMaterial";
import { eyePlugin, type EyeParams, type MycoEyePlugin } from "./eyeMaterial";
import { glassTransmission, setGlass, unglazed } from "./glass";
import { resolveSurface } from "../surfaceRules";
import { stampSurface } from "./queues";
import { applySurface, setSurfaceRule, surfaceRuleOf } from "./surfaceState";
import { liveTextureTransform, setCopyTextureTransform } from "./liveTextureTransforms";
import { parallaxPlugin, setParallax } from "./parallax";

/** An override's colour value (a hex string or an [r, g, b, a] array), or null. */
function overrideColor(v: GraphValue | undefined): EngineColor | null {
  if (Array.isArray(v)) return EngineColor.from(v as number[]);
  return typeof v === "string" && parseHex(v) ? EngineColor.from(v) : null;
}

/**
 * The numeric overrides both a built-in copy and a model slot's copy take in the same units, each with its setter
 * (a layer switches on above 0). The single list of them: `applySlotOverrides` hands exactly these on.
 */
const NUMBER_OVERRIDES: readonly (readonly [string, (m: PBRMaterial, v: number) => void])[] = [
  ["metalness", (m, v) => (m.metallic = v)],
  ["roughness", (m, v) => (m.roughness = v)],
  ["clearcoat", (m, v) => ((m.clearCoat.isEnabled = v > 0), (m.clearCoat.intensity = v))],
  ["clearcoatRoughness", (m, v) => (m.clearCoat.roughness = v)],
  ["sheen", (m, v) => ((m.sheen.isEnabled = v > 0), (m.sheen.intensity = v))],
  ["sheenRoughness", (m, v) => (m.sheen.roughness = v)],
  ["transmission", () => undefined], // thin glass (ADR 0764), set last by `setGlass` over the alpha
  ["thickness", (m, v) => (m.subSurface.maximumThickness = Math.max(v, 0.001))],
  ["ior", (m, v) => (m.indexOfRefraction = v)],
  ["iridescence", (m, v) => ((m.iridescence.isEnabled = v > 0), (m.iridescence.intensity = v))],
  ["iridescenceIOR", (m, v) => (m.iridescence.indexOfRefraction = v)],
  ["anisotropy", (m, v) => ((m.anisotropy.isEnabled = v > 0), (m.anisotropy.intensity = v))],
  ["specularIntensity", (m, v) => (m.metallicF0Factor = v)],
];

/**
 * A renderer's copy of a built-in material set in place (ADR 0049): every property an override can
 * touch back to `base`'s value, then `values`' overrides (all but `texture`). Done in place so the copy
 * (and the meshes drawing it, and its compiled effect) live as long as the renderer: changing an
 * override every frame, as a fade does, only changes uniforms. `base` may be `m` itself (a script's Material).
 */
export function applyBuiltinOverrides(m: PBRMaterial, base: PBRMaterial, values: Record<string, GraphValue>): void {
  setGlass(m, overrideBuiltin(m, base, values), own.alpha, own.transparencyMode);
  stampCopy(m, base);
}

/**
 * The copy's own opacity and blend while its overrides are worked out (the base's, then a colour's alpha), set on it once
 * by `setGlass`, over which the glass goes. Setting them on the copy as they were worked out set them back and forth
 * every time (the base's, then the glass's), and each change marks every submesh drawn with the copy dirty: Babylon
 * walks the scene's every mesh for it, and the draws work out their defines again. One record, so a frame allocates nothing.
 */
const own = { alpha: 1, transparencyMode: null as number | null };

/**
 * Whether runtime alpha below 1 makes `base`'s copies blend (ADR 0779 §3, the slot rule; audit #4): only a surface
 * authored `auto`. A material without a kept rule counts as `auto` when it has no transparency mode of its own.
 */
function followsAlpha(base: PBRMaterial, ownMode: number | null): boolean {
  const rule = surfaceRuleOf(base);
  return rule ? rule.mode === "auto" : ownMode === null;
}

/**
 * The surface a copy of `base` draws with now (ADR 0779 §3), put on it and stamped last, over the glass: `base`'s rule
 * with the copy's own alpha (before the glass), so only an `auto` surface follows a colour override. Resolving takes
 * shared surfaces, so a fade every frame allocates nothing. A base without a rule (nothing authored it) is left as its
 * Babylon state says.
 */
function stampCopy(copy: PBRMaterial, base: PBRMaterial): void {
  const rule = surfaceRuleOf(base);
  if (!rule) return;
  if (copy !== base) setSurfaceRule(copy, rule);
  const glass = glassTransmission(copy) > 0;
  SURFACE_INPUTS.alpha = unglazed(copy).alpha;
  SURFACE_INPUTS.glass = glass;
  const surface = resolveSurface(rule, SURFACE_INPUTS);
  if (glass) stampSurface(copy, surface);
  else applySurface(copy, surface);
}

/** What `stampCopy` resolves a surface from, set in place (resolving reads it at once). */
const SURFACE_INPUTS = { alpha: 0.5, glass: false };

/** `applyBuiltinOverrides` but the glass (ADR 0764), which goes on last, over the alpha: returns its transmission. */
function overrideBuiltin(m: PBRMaterial, base: PBRMaterial, values: Record<string, GraphValue>): number {
  // Read before anything changes: `base` may be `m`. Its own alpha and blend go on `m` with the glass (`own`).
  const unglazedBase = unglazed(base);
  own.alpha = unglazedBase.alpha;
  own.transparencyMode = unglazedBase.transparencyMode;
  const baseMode = own.transparencyMode;
  let transmission = glassTransmission(base);
  m.albedoColor.copyFrom(base.albedoColor);
  m.emissiveColor.copyFrom(base.emissiveColor);
  m.metallic = base.metallic;
  m.roughness = base.roughness;
  m.clearCoat.isEnabled = base.clearCoat.isEnabled;
  m.clearCoat.intensity = base.clearCoat.intensity;
  m.clearCoat.roughness = base.clearCoat.roughness;
  m.sheen.isEnabled = base.sheen.isEnabled;
  m.sheen.intensity = base.sheen.intensity;
  m.sheen.roughness = base.sheen.roughness;
  m.sheen.color.copyFrom(base.sheen.color);
  m.subSurface.maximumThickness = base.subSurface.maximumThickness;
  m.indexOfRefraction = base.indexOfRefraction;
  m.iridescence.isEnabled = base.iridescence.isEnabled;
  m.iridescence.intensity = base.iridescence.intensity;
  m.iridescence.indexOfRefraction = base.iridescence.indexOfRefraction;
  m.anisotropy.isEnabled = base.anisotropy.isEnabled;
  m.anisotropy.intensity = base.anisotropy.intensity;
  m.anisotropy.angle = base.anisotropy.angle;
  m.metallicF0Factor = base.metallicF0Factor;
  m.metallicReflectanceColor.copyFrom(base.metallicReflectanceColor);

  const hair = hairPlugin(m);
  if (hair) applyHairOverrides(hair, hairPlugin(base) ?? hair, values);
  const skin = skinPlugin(m);
  if (skin) applySkinOverrides(skin, skinPlugin(base) ?? skin, values);
  const eye = eyePlugin(m);
  if (eye) applyEyeOverrides(eye, eyePlugin(base) ?? eye, values);
  applyParallaxOverrides(m, base, values);

  const color = overrideColor(values.color);
  if (color) {
    setLinearColor3(m.albedoColor, color);
    own.alpha = color.a;
    // The slot rule (audit #4): an explicitly opaque or cut-out surface doesn't start blending with its colour's alpha.
    own.transparencyMode = color.a < 1 && followsAlpha(base, baseMode) ? PBRMaterial.PBRMATERIAL_ALPHABLEND : baseMode;
  }
  const emission = overrideColor(values.emission);
  if (emission) setLinearColor3(m.emissiveColor, emission);
  for (let i = 0; i < NUMBER_OVERRIDES.length; i++) {
    const key = NUMBER_OVERRIDES[i][0];
    const v = values[key];
    if (typeof v === "number" && !(hair && key === "transmission")) NUMBER_OVERRIDES[i][1](m, v); // hair's transmission is its glow (TT), not glass
  }
  const t = values.transmission;
  if (typeof t === "number" && !hair) transmission = t;
  const rotation = values.anisotropyRotation;
  if (typeof rotation === "number") m.anisotropy.angle = (rotation * Math.PI) / 180;
  const sheenColor = overrideColor(values.sheenColor);
  if (sheenColor) setLinearColor3(m.sheen.color, sheenColor);
  const specular = overrideColor(values.specularColor);
  if (specular) setLinearColor3(m.metallicReflectanceColor, specular);
  return transmission;
}

/** The hair shader's numeric overrides (ADR 0691 §3), as `MeshRenderer.setMaterialProperty` names them. */
const HAIR_NUMBERS = ["primaryShift", "secondaryShift", "primaryRoughness", "secondaryRoughness", "transmission"] as const;

/** A hair copy's values: the base's, then `values`' hair overrides (`rimTint` an sRGB colour, made linear). */
function applyHairOverrides(hair: MycoHairPlugin, base: MycoHairPlugin, values: Record<string, GraphValue>): void {
  const next: HairParams = { ...base.values, rimTint: [...base.values.rimTint] };
  for (const key of HAIR_NUMBERS) {
    const v = values[key];
    if (typeof v === "number") next[key] = v;
  }
  const rim = overrideColor(values.rimTint);
  if (rim) {
    const linear = linearColor3(rim);
    next.rimTint = [linear.r, linear.g, linear.b];
  }
  hair.values = next;
}

/** The skin shader's own numeric overrides (ADR 0691 §2); `specularIntensity` is Babylon's F0 factor, set above. */
const SKIN_NUMBERS = ["scatteringRadius", "translucency", "secondaryRoughness", "lobeMix"] as const;

/** A skin copy's values: the base's, then `values`' skin overrides (`scatteringColor` an sRGB colour, made linear). */
function applySkinOverrides(skin: MycoSkinPlugin, base: MycoSkinPlugin, values: Record<string, GraphValue>): void {
  const next: SkinParams = { ...base.values, scatteringColor: [...base.values.scatteringColor] };
  for (const key of SKIN_NUMBERS) {
    const v = values[key];
    if (typeof v === "number") next[key] = v;
  }
  const scatter = overrideColor(values.scatteringColor);
  if (scatter) {
    const linear = linearColor3(scatter);
    next.scatteringColor = [linear.r, linear.g, linear.b];
  }
  skin.values = next;
}

/**
 * Parallax (ADR 0691 §1): `heightScale` (UV units) always, `parallax` ("off", "offset", "occlusion") on a material whose
 * asset draws parallax (its normal map then holds the height): either back to the base's value without one.
 */
function applyParallaxOverrides(m: PBRMaterial, base: PBRMaterial, values: Record<string, GraphValue>): void {
  const scale = typeof values.heightScale === "number" ? values.heightScale : base.parallaxScaleBias;
  const drawn = parallaxPlugin(base)?.mode ?? "off";
  if (drawn === "off") {
    m.parallaxScaleBias = scale;
    return;
  }
  const asked = values.parallax;
  setParallax(m, (MATERIAL_PARALLAX_MODES as readonly unknown[]).includes(asked) ? (asked as MaterialParallax) : drawn, scale);
}

/** The eye shader's own numeric overrides (ADR 0691 §4); its sclera takes skin's. */
const EYE_NUMBERS = ["irisRadius", "irisDepth", "pupilScale", "corneaIOR", "corneaRoughness", "limbalRingWidth"] as const;

/** An eye copy's values: the base's, then `values`' eye overrides (`limbalRingColor` an sRGB colour, made linear). */
function applyEyeOverrides(eye: MycoEyePlugin, base: MycoEyePlugin, values: Record<string, GraphValue>): void {
  const next: EyeParams = { ...base.values, limbalRingColor: [...base.values.limbalRingColor] };
  for (const key of EYE_NUMBERS) {
    const v = values[key];
    if (typeof v === "number") next[key] = v;
  }
  const ring = overrideColor(values.limbalRingColor);
  if (ring) {
    const linear = linearColor3(ring);
    next.limbalRingColor = [linear.r, linear.g, linear.b];
  }
  eye.values = next;
}

/** The first four numbers of the slot override `components` read last. */
const PARTS = new Float64Array(4);

/**
 * How many numbers a slot override has (a vector, colour or list of numbers), its first four written to `PARTS`; 0 for
 * a number or string. Written in place so a slot animated every frame allocates nothing.
 */
function components(v: MaterialPropertyValue | undefined): number {
  if (v === undefined || typeof v === "number" || typeof v === "string") return 0;
  if (v instanceof EngineColor) {
    PARTS[0] = v.r;
    PARTS[1] = v.g;
    PARTS[2] = v.b;
    PARTS[3] = v.a;
    return 4;
  }
  if (Array.isArray(v)) {
    const list = v as readonly number[];
    for (let i = 0; i < 4 && i < list.length; i++) PARTS[i] = list[i];
    return list.length;
  }
  const x = v as { x: number; y: number; z?: number };
  PARTS[0] = x.x;
  PARTS[1] = x.y;
  if (x.z === undefined) return 2;
  PARTS[2] = x.z;
  return 3;
}

/** A slot override that is a number, else undefined. */
function slotNumber(values: ReadonlyMap<string, MaterialPropertyValue>, key: string): number | undefined {
  const v = values.get(key);
  return typeof v === "number" ? v : undefined;
}

/** The numeric properties of a slot that `applyBuiltinOverrides` drives; the other names of a slot are handled in {@link applySlotOverrides}. */
const SLOT_NUMBERS: ReadonlySet<string> = new Set(NUMBER_OVERRIDES.map(([key]) => key));

const NO_VALUES: Record<string, GraphValue> = Object.freeze({});

/** The live texture transform a slot copy gets, set in place (`setCopyTextureTransform` reads it at once). */
const LIVE: { offset: [number, number]; scale: [number, number]; rotation: number } = { offset: [0.5, 0.5], scale: [0.5, 0.5], rotation: 0.5 };

/**
 * One material slot of a renderer's copy of a model's material (`copy`, a clone of `base` with its own textures), set
 * in place from the renderer's slot overrides (`MeshRenderer.setMaterialProperty(name, value, slot)`, ADR 0371's
 * `materials[slot].<name>` tracks), back to `base`'s value for every property without one. Colours are linear, as
 * a model surface holds them; `anisotropyRotation` and the glTF extras are radians and glTF's units. Only uniforms
 * change, so an animation can change a slot every frame (`clearcoat`, `sheen`, `transmission`, `iridescence`,
 * `anisotropy` and `dispersion` switch their layer on above 0, which compiles the shader once).
 */
export function applySlotOverrides(copy: PBRMaterial, base: PBRMaterial, values: ReadonlyMap<string, MaterialPropertyValue>): void {
  const ownBlend = unglazed(base).transparencyMode;
  let transmission: number;
  if (hairPlugin(copy)) {
    // Hair reads `transmission` as its glow (TT) too: hand the numbers on as a record (a hair slot is rare).
    const numbers: Record<string, GraphValue> = {};
    values.forEach((v, k) => {
      if (typeof v === "number" && SLOT_NUMBERS.has(k)) numbers[k] = v;
    });
    transmission = overrideBuiltin(copy, base, numbers);
  } else {
    // Back to the base, then the numbers straight from the map: no record of them each frame.
    transmission = overrideBuiltin(copy, base, NO_VALUES);
    for (let i = 0; i < NUMBER_OVERRIDES.length; i++) {
      const v = values.get(NUMBER_OVERRIDES[i][0]);
      if (typeof v === "number") NUMBER_OVERRIDES[i][1](copy, v);
    }
    const t = values.get("transmission");
    if (typeof t === "number") transmission = t;
  }
  let n: number | undefined;
  let c: number;
  if ((c = components(values.get("color"))) >= 3) {
    copy.albedoColor.set(PARTS[0], PARTS[1], PARTS[2]);
    if (c > 3) {
      own.alpha = PARTS[3];
      if (PARTS[3] < 1 && followsAlpha(base, ownBlend)) own.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    }
  }
  if (components(values.get("emission")) >= 3) copy.emissiveColor.set(PARTS[0], PARTS[1], PARTS[2]);
  if (components(values.get("sheenColor")) >= 3) copy.sheen.color.set(PARTS[0], PARTS[1], PARTS[2]);
  if (components(values.get("specularColor")) >= 3) copy.metallicReflectanceColor.set(PARTS[0], PARTS[1], PARTS[2]);
  copy.subSurface.tintColor.copyFrom(base.subSurface.tintColor);
  if (components(values.get("attenuationColor")) >= 3) copy.subSurface.tintColor.set(PARTS[0], PARTS[1], PARTS[2]);
  copy.subSurface.tintColorAtDistance = (n = slotNumber(values, "attenuationDistance")) !== undefined ? n : base.subSurface.tintColorAtDistance;
  copy.alphaCutOff = (n = slotNumber(values, "alphaCutoff")) !== undefined ? n : base.alphaCutOff;
  copy.ambientTextureStrength = (n = slotNumber(values, "occlusionStrength")) !== undefined ? n : base.ambientTextureStrength;
  if (copy.bumpTexture && base.bumpTexture) copy.bumpTexture.level = (n = slotNumber(values, "normalScale")) !== undefined ? n : base.bumpTexture.level;
  if (copy.clearCoat.bumpTexture && base.clearCoat.bumpTexture) copy.clearCoat.bumpTexture.level = (n = slotNumber(values, "clearcoatNormalScale")) !== undefined ? n : base.clearCoat.bumpTexture.level;
  if ((n = slotNumber(values, "anisotropyRotation")) !== undefined) copy.anisotropy.angle = n;
  copy.iridescence.minimumThickness = (n = slotNumber(values, "iridescenceThicknessMinimum")) !== undefined ? n : base.iridescence.minimumThickness;
  copy.iridescence.maximumThickness = (n = slotNumber(values, "iridescenceThicknessMaximum")) !== undefined ? n : base.iridescence.maximumThickness;
  if ((n = slotNumber(values, "dispersion")) !== undefined) {
    copy.subSurface.isDispersionEnabled = n > 0;
    copy.subSurface.dispersion = n;
  } else {
    copy.subSurface.isDispersionEnabled = base.subSurface.isDispersionEnabled;
    copy.subSurface.dispersion = base.subSurface.dispersion;
  }
  const live = liveTextureTransform(base);
  if (live) {
    const offset = components(values.get("textureTransform.offset")) >= 2;
    LIVE.offset[0] = offset ? PARTS[0] : live.offset[0];
    LIVE.offset[1] = offset ? PARTS[1] : live.offset[1];
    const scaled = components(values.get("textureTransform.scale")) >= 2;
    LIVE.scale[0] = scaled ? PARTS[0] : live.scale[0];
    LIVE.scale[1] = scaled ? PARTS[1] : live.scale[1];
    const rotation = slotNumber(values, "textureTransform.rotation");
    LIVE.rotation = rotation ?? live.rotation;
    setCopyTextureTransform(copy, base, LIVE);
  }
  setGlass(copy, transmission, own.alpha, own.transparencyMode); // ADR 0764: last, over the alpha and the volume tint
  stampCopy(copy, base);
}
