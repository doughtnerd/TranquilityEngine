/**
 * @internal The core frame's resolver for the hair, skin and eye materials (ADR 0691, ADR 0834; task D18′,
 * `docs/design/0827-render-core/core-frame.md`): what `materialRows.ts` asks for the row of a material asset whose
 * `shader` is one of the three. It draws them with their **geometry halves** (`hairSkinEyeWgsl.ts`): a material shader
 * each, registered with the row's core the first time one is written, its keywords on for the maps the material has.
 * Their lights are the built-in surface's until CM4 brings the lobes; the row already holds the lobes' values.
 *
 * **What a row holds beyond the built-in surface's** (`MaterialColumns`):
 *
 * | | hair | skin | eye |
 * |---|---|---|---|
 * | `shader` | {@link HAIR_SHADER} | {@link SKIN_SHADER} | {@link EYE_SHADER} |
 * | `shadingParams` 0 to 3 | primary shift, secondary shift, primary roughness, secondary roughness | shape distance r, g, b (mm: the profile's, or the inline scattering's), secondary roughness | iris radius (UV), iris depth (mm), pupil scale, cornea index of refraction |
 * | `shadingParams` 4 to 7 | transmission, rim tint r, g, b (linear) | lobe mix, translucency, diffuse shading power, 0 | limbal ring r, g, b (linear), its half width (iris radii) |
 * | `block` | none | none | the same eight numbers ({@link EYE_VALUES}): the template's `Material` does not carry `shading_params` |
 * | textures | 5 flow (data) | 5 specular, 6 curvature (data) | 5 iris, 6 sclera (colour) |
 * | `f0Factor` | an override's, or 1 | `specularIntensity`, or its diffusion profile's index of refraction | as skin |
 *
 * Hair is a dielectric (metal 0) as rough as its primary highlight, and reads no metal-roughness and no emission map,
 * as on Babylon's path (`babylon/hairMaterial.ts` 563, `builtinMaterials.ts`' `BUILTIN_SHADER_DRAWS`). A renderer's
 * `metalness` and `roughness` overrides still win over both. Skin and the eye keep the lit maps.
 *
 * **The hashed cut.** Hair is always a cutout. Its test is hashed while the quality tier's anti-aliasing is TAA, which
 * averages the noise into a soft edge, and plain otherwise (ADR 0691 §3, 0760 §2; `alphaCutoff`'s documentation, "hashed
 * with TAA"): the row says so with `SURFACE_FLAGS.HASHED_ALPHA`, which selects the templates' hashed variant.
 *
 * **A map still loading** (or that fails to) leaves its keyword off: the surface draws as without that map, and the row
 * is written again when it arrives.
 *
 * **What moves {@link MaterialResolver.version}**, so that every row is written again: the tier starts or stops hashing;
 * a diffusion profile's file or a map's import settings a row was written from changed. A steady frame compares two
 * numbers.
 *
 * **The eyes' values** are registered with the eye's shader and written into the row's block, which the material rows
 * keep on the core's device and share with the plugins laid over the material (`MaterialColumns.blockNumbers`).
 *
 * In a core frame drawn in a worker nothing registers (`shaderRegistry.ts` says so once): the three draw as lit.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/`.
 */
import type { Color } from "../../../core/math";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { defaultMaterialSettings, type MaterialSettings } from "../../../scene/material";
import { diffusionProfileFile, resolveDiffusionProfile } from "../../diffusionProfiles";
import { Graphics } from "../../Graphics";
import { readAsset } from "../../materialResolution";
import { SUBSURFACE_PROFILE_ROW_FLOATS, anonymousDiffusionProfile, iorF0, packDiffusionProfileRow, type DiffusionProfile } from "../../subsurface";
import { MATERIAL_SAMPLER, MATERIAL_SAMPLER_BITS, SURFACE_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import {
  EYE_CODE,
  EYE_IRIS_SLOT,
  EYE_SCLERA_SLOT,
  EYE_VALUES,
  HAIR_CODE,
  HAIR_FLOW_SLOT,
  SKIN_CODE,
  SKIN_CURVATURE_SLOT,
  SKIN_SPECULAR_SLOT,
} from "./hairSkinEyeWgsl";
import type { MaterialColumns, MaterialResolver, MaterialResolverTextures, MaterialSource } from "./materialResolvers";
import { slotNumber } from "./materialValues";
import { RowImages } from "./rowImages";
import { shaderRegistry, type MaterialShader } from "./shaderRegistry";
import { uniformLayout } from "./uniformBlock";

/** The shaders' ids: the letters of their names, the same in every session (`layouts.md` section 15 lists them). */
const HAIR_SHADER = 0x68616972;
const SKIN_SHADER = 0x736b696e;
const EYE_SHADER = 0x00657965;

/** The material shaders registered, by the settings' `shader`. */
const HAIR_SKIN_EYE_SHADERS: Readonly<Record<"hair" | "skin" | "eye", MaterialShader>> = {
  hair: { id: HAIR_SHADER, name: "hair", owner: "hair", model: "hair", keywords: ["KW_FLOW_MAP"], code: HAIR_CODE },
  skin: { id: SKIN_SHADER, name: "skin", owner: "skin", model: "skin", keywords: ["KW_SPECULAR_MAP", "KW_CURVATURE_MAP"], code: SKIN_CODE },
  eye: { id: EYE_SHADER, name: "eye", owner: "eye", model: "eye", keywords: ["KW_IRIS_MAP", "KW_SCLERA_MAP"], uniforms: EYE_VALUES, code: EYE_CODE },
};

const EYE_VALUES_BYTES = uniformLayout(EYE_VALUES).bytes;

/** Babylon's index of refraction (`PBRBaseMaterial.indexOfRefraction`), which the template's 0.04 stands for. */
const BASE_IOR = 1.5;

/** The power that makes an sRGB colour's channel linear, as the material rows do (`materialRows.ts`' `GAMMA`, Babylon's). */
const GAMMA = 2.2;

const said = new Set<string>();
function warnOnce(message: string): void {
  if (said.has(message)) return;
  said.add(message);
  console.warn(`[myco] ${message}`);
}

/** Moves with everything the rows were written from (the file's header). */
let version = 0;

// --- What the rows were written from ------------------------------------------------------------------------------------

/** What a diffusion profile's file gave when a row read it, and the profile each material's row took. */
const profileFiles = new Map<string, unknown>();
let profiles = new WeakMap<MaterialSource, TakenProfile>();
const images = new RowImages();
let assetsSeen = -1;
let hashed = false;

/** Whether a file a row was written from gives something else now; what was made from it is forgotten. */
function filesChanged(): boolean {
  let changed = images.changed();
  for (const [path, raw] of profileFiles) {
    if (readAsset(path) === raw) continue;
    profileFiles.clear();
    profiles = new WeakMap();
    changed = true;
    break;
  }
  return changed;
}

// --- The columns ------------------------------------------------------------------------------------------------------

/** A colour's r, g and b, linear, at `at`. (The power here and not in a function: one that is not inlined boxes the number it is handed.) */
function putColor(out: Float32Array, at: number, c: Color): void {
  out[at] = Math.pow(c.r, GAMMA);
  out[at + 1] = Math.pow(c.g, GAMMA);
  out[at + 2] = Math.pow(c.b, GAMMA);
}

/** Number `name` as the slot's override or the renderer's sets it, or `value`. */
function overridden(source: MaterialSource, name: string, value: number): number {
  const slot = source.slotValues === null ? undefined : slotNumber(source.slotValues, name);
  // (`+`: V8 boxes `value` where it joins one it does not know for a number)
  if (slot !== undefined) return +slot;
  const set = source.values?.[name];
  return typeof set === "number" ? +set : value;
}

/**
 * Takes map `ref` in own slot `slot` with its sampler and turns its keyword (number `keyword` of the shader's) on once
 * it is there; true while it is not.
 */
function takeMap(ref: string, slot: number, usage: "color" | "data", keyword: 0 | 1, tiled: boolean, out: MaterialColumns, textures: MaterialResolverTextures): boolean {
  const image = normalizeAssetPath(ref);
  if (!image) return false;
  const sampler = images.sampler(image); // (asked for now, so the row is written again when its settings change)
  if (textures.take(slot, image, usage) === 0) return true;
  // `materialRows.ts`' table: a tiled texture repeats
  const bits = tiled ? sampler & MATERIAL_SAMPLER.NEAREST : sampler;
  out.textureSamplers = (out.textureSamplers | (bits << ((slot - 4) * MATERIAL_SAMPLER_BITS))) >>> 0;
  out.keywords[0]! |= 1 << keyword;
  return false;
}

function writeHair(source: MaterialSource, s: MaterialSettings, out: MaterialColumns): void {
  out.metallic = overridden(source, "metalness", 0);
  out.roughness = overridden(source, "roughness", s.primaryRoughness);
  out.f0Factor = overridden(source, "specularIntensity", 1);
  out.metalRoughTexture = 0;
  out.emissiveTexture = 0;
  if (hashed) out.surfaceFlags |= SURFACE_FLAGS.HASHED_ALPHA;
  const p = out.shadingParams;
  p[0] = s.primaryShift;
  p[1] = s.secondaryShift;
  p[2] = s.primaryRoughness;
  p[3] = s.secondaryRoughness;
  // the one number of hair's own a slot's override sets (`materialOverrides.ts` 286 to 292)
  p[4] = overridden(source, "transmission", s.transmission);
  putColor(p, 5, s.rimTint);
}

/** The diffusion profile a material's row took. */
interface TakenProfile {
  /** The material's `diffusionProfile`. */
  readonly ref: string;
  /** Null: none, and skin and the sclera scatter by their inline values. */
  readonly profile: DiffusionProfile | null;
  /** The F0 its index of refraction gives, over the template's. */
  readonly f0: number;
}

/** The material's diffusion profile; read once a material, until a profile's file changes. */
function profileOf(source: MaterialSource, s: MaterialSettings): TakenProfile {
  const ref = s.diffusionProfile;
  let taken = profiles.get(source);
  if (taken === undefined || taken.ref !== ref) {
    const file = diffusionProfileFile(ref);
    if (file !== null) profileFiles.set(file, readAsset(file));
    const { resolved, problems } = resolveDiffusionProfile(ref, readAsset, source.path || "material");
    for (const problem of problems) warnOnce(problem);
    taken = { ref, profile: resolved === null ? null : resolved.profile, f0: resolved === null ? 1 : iorF0(resolved.asset.ior) / iorF0(BASE_IOR) };
    profiles.set(source, taken);
  }
  return taken;
}

/** The `specularIntensity` of a file that gives none. */
const SKIN_SPECULAR = defaultMaterialSettings("skin").specularIntensity;
const EYE_SPECULAR = defaultMaterialSettings("eye").specularIntensity;

/**
 * F0 of skin and the eye: a profile's index of refraction gives it, unless the material or an override sets
 * `specularIntensity` (ADR 0785 §5.1, `builtinMaterials.ts`' `applyProfileF0`).
 */
function putF0(source: MaterialSource, s: MaterialSettings, taken: TakenProfile, out: MaterialColumns): void {
  const own = s.specularIntensity !== (s.shader === "skin" ? SKIN_SPECULAR : EYE_SPECULAR);
  out.f0Factor = overridden(source, "specularIntensity", taken.profile !== null && !own ? taken.f0 : s.specularIntensity);
}

/** The inline scattering of the skin being written, as a profile, and the row of the profile it scatters by. */
const inlineColor: [number, number, number] = [0, 0, 0];
const inlineProfile: Omit<DiffusionProfile, "multiplier"> & { multiplier: number } = anonymousDiffusionProfile({ color: inlineColor, radius: 0 });
const profileRow = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);

function writeSkin(source: MaterialSource, s: MaterialSettings, out: MaterialColumns): void {
  const taken = profileOf(source, s);
  putF0(source, s, taken, out);
  if (taken.profile === null) {
    const c = s.scatteringColor;
    inlineColor[0] = Math.pow(c.r, GAMMA);
    inlineColor[1] = Math.pow(c.g, GAMMA);
    inlineColor[2] = Math.pow(c.b, GAMMA);
    inlineProfile.multiplier = s.scatteringRadius;
  }
  const profile = taken.profile ?? inlineProfile;
  packDiffusionProfileRow(profile, profileRow, 0);
  const p = out.shadingParams;
  p[0] = profileRow[0]!;
  p[1] = profileRow[1]!;
  p[2] = profileRow[2]!;
  p[3] = s.secondaryRoughness;
  p[4] = s.lobeMix;
  p[5] = s.translucency;
  p[6] = profile.diffuseShadingPower;
  p[7] = 0;
}

function writeEye(source: MaterialSource, s: MaterialSettings, out: MaterialColumns): void {
  putF0(source, s, profileOf(source, s), out);
  const p = out.shadingParams;
  p[0] = s.irisRadius;
  p[1] = s.irisDepth;
  p[2] = s.pupilScale;
  p[3] = s.corneaIOR;
  putColor(p, 4, s.limbalRingColor);
  p[7] = s.limbalRingWidth;
}

/** Whether each core took each shader: asked once, as the registry says a refusal. */
const registrations = new WeakMap<CoreHost, Map<MaterialShader, boolean>>();

function isRegistered(shader: MaterialShader, host: CoreHost): boolean {
  let taken = registrations.get(host);
  if (taken === undefined) registrations.set(host, (taken = new Map()));
  let registered = taken.get(shader);
  if (registered === undefined) taken.set(shader, (registered = shaderRegistry(host).registerShader(shader)));
  return registered;
}

/** The resolver for `hair`, `skin` and `eye` materials (registered in `parts.ts`). */
export const hairSkinEyeResolver: MaterialResolver = {
  name: "hair, skin and eye (D18′)",
  get version(): number {
    const taa = Graphics.tier.antialias === "taa";
    if (taa !== hashed) {
      hashed = taa;
      version++;
    }
    const assets = Assets._version;
    if (assets !== assetsSeen) {
      assetsSeen = assets;
      if (filesChanged()) version++; // the rows written again say what they read
    }
    return version;
  },
  claims: (source) => {
    const shader = source.kind === "asset" ? source.settings?.shader : undefined;
    return shader === "hair" || shader === "skin" || shader === "eye";
  },
  write(source, _surface, out, textures, host) {
    const s = source.settings!, model = s.shader as "hair" | "skin" | "eye";
    const shader = HAIR_SKIN_EYE_SHADERS[model];
    // Without its shader (a core in a worker) the row keeps the built-in surface, with the model's values.
    const registered = isRegistered(shader, host);
    if (registered) out.shader = shader.id;
    const tiled = s.tiling[0] !== 1 || s.tiling[1] !== 1;
    if (model === "hair") writeHair(source, s, out);
    else if (model === "skin") writeSkin(source, s, out);
    else writeEye(source, s, out);
    if (!registered) return false;
    if (model === "hair") return takeMap(s.flowMap, HAIR_FLOW_SLOT, "data", 0, tiled, out, textures);
    if (model === "skin") {
      const specular = takeMap(s.specularMap, SKIN_SPECULAR_SLOT, "data", 0, tiled, out, textures);
      return takeMap(s.curvatureMap, SKIN_CURVATURE_SLOT, "data", 1, tiled, out, textures) || specular;
    }
    out.blockNumbers.set(out.shadingParams);
    out.blockBytes = EYE_VALUES_BYTES;
    // read at the mesh's own UV, whatever the tiling
    const iris = takeMap(s.irisTexture, EYE_IRIS_SLOT, "color", 0, false, out, textures);
    return takeMap(s.scleraTexture, EYE_SCLERA_SLOT, "color", 1, false, out, textures) || iris;
  },
};
