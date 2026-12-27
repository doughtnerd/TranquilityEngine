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
 * | `values` | none | none | the same eight numbers (`MycoEyeValues`): the template's `Material` does not carry `shading_params` |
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
 * a diffusion profile's file or a map's import settings a row was written from changed; a core got a new device, which
 * forgets the eyes' values. A steady frame compares two numbers.
 *
 * **The eyes' values** are slices of host buffers of the row's core (`coreBuffers`), {@link SLICE_BYTES} each, one a
 * material source, given back once the source is collected (the resolver port does not say when a row is freed).
 *
 * In a core frame drawn in a worker nothing registers (`shaderRegistry.ts` says so once): the three draw as lit.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/`.
 */
import type { Color } from "../../../core/math";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { defaultMaterialSettings, type MaterialSettings } from "../../../scene/material";
import { diffusionProfileFile, resolveDiffusionProfile, type ResolvedDiffusionProfile } from "../../diffusionProfiles";
import { Graphics } from "../../Graphics";
import { readAsset, samplingOf, samplingSource } from "../../materialResolution";
import { SUBSURFACE_PROFILE_ROW_FLOATS, anonymousDiffusionProfile, iorF0, packDiffusionProfileRow } from "../../subsurface";
import { MATERIAL_SAMPLER, MATERIAL_SAMPLER_BITS, STATUS_OK, SURFACE_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { coreBuffers } from "../coreBuffers";
import { BUFFER_USAGE } from "../HostBuffers";
import {
  EYE_CODE,
  EYE_IRIS_SLOT,
  EYE_SCLERA_SLOT,
  EYE_VALUES_BYTES,
  HAIR_CODE,
  HAIR_FLOW_SLOT,
  SKIN_CODE,
  SKIN_CURVATURE_SLOT,
  SKIN_SPECULAR_SLOT,
} from "./hairSkinEyeWgsl";
import type { MaterialColumns, MaterialResolver, MaterialResolverTextures, MaterialSource } from "./materialResolvers";
import { slotNumber } from "./materialValues";
import { shaderRegistry, type MaterialShader } from "./shaderRegistry";

/** The shaders' ids: the letters of their names, the same in every session (`layouts.md` section 15 lists them). */
const HAIR_SHADER = 0x68616972;
const SKIN_SHADER = 0x736b696e;
const EYE_SHADER = 0x00657965;

/** The material shaders registered, by the settings' `shader`. */
const HAIR_SKIN_EYE_SHADERS:Readonly<Record<"hair" | "skin" | "eye", MaterialShader>> = {
  hair: { id: HAIR_SHADER, name: "hair", owner: "hair", model: "hair", keywords: ["KW_FLOW_MAP"], code: HAIR_CODE },
  skin: { id: SKIN_SHADER, name: "skin", owner: "skin", model: "skin", keywords: ["KW_SPECULAR_MAP", "KW_CURVATURE_MAP"], code: SKIN_CODE },
  eye: { id: EYE_SHADER, name: "eye", owner: "eye", model: "eye", keywords: ["KW_IRIS_MAP", "KW_SCLERA_MAP"], code: EYE_CODE },
};

/** A block's place in a buffer: a multiple of the device's uniform offset alignment. */
const SLICE_BYTES = 256;
const SLICES = 64;

/** Babylon's index of refraction (`PBRBaseMaterial.indexOfRefraction`), which the template's 0.04 stands for. */
const BASE_IOR = 1.5;

/** An sRGB colour's channel as the material rows make it linear (`materialRows.ts`' `linear`, Babylon's 2.2 power). */
const linear = (c: number): number => Math.pow(c, 2.2);

const said = new Set<string>();
function warnOnce(message: string): void {
  if (said.has(message)) return;
  said.add(message);
  console.warn(`[myco] ${message}`);
}

/** Moves with everything the rows were written from (the file's header). */
let version = 0;

// --- What the rows were written from ------------------------------------------------------------------------------------

/** What a file's part gave when a row read it: a profile's parsed file, an image's import settings. */
const profileFiles = new Map<string, unknown>();
const images = new Map<string, unknown>();
let assetsSeen = -1;
let hashed = false;

/** Whether a file a row was written from gives something else now. */
function filesChanged(): boolean {
  for (const [path, raw] of profileFiles) if (readAsset(path) !== raw) return true;
  for (const [path, settings] of images) if (samplingSource(path) !== settings) return true;
  return false;
}

// --- The eyes' values -------------------------------------------------------------------------------------------------

/** One eye's values in a buffer of a core's. */
interface Slice {
  /** The buffer, and the slice's place in it. */
  readonly buffer: number;
  readonly offset: number;
  /** The device the buffer is on (`EyeValues.device`): a slice of one before is dead. */
  readonly device: number;
  /** What it holds. */
  readonly held: Float32Array;
}

/** The eyes' values of one core. */
class EyeValues {
  private slices = new WeakMap<MaterialSource, Slice>();
  private free: Slice[] = [];
  /** Counts the core's devices: the buffers of one before went with it. */
  private device = 0;
  private readonly collected = new FinalizationRegistry<Slice>((slice) => {
    if (slice.device === this.device) this.free.push(slice);
  });

  constructor(private readonly host: CoreHost) {
    host.onDeviceAttached(() => {
      this.device++;
      this.slices = new WeakMap();
      this.free = [];
      version++;
    });
  }

  /** `values` in `source`'s slice, its place set in `out` (`MaterialColumns.values`); false when the core has no room (or no device). */
  put(source: MaterialSource, values: Float32Array, out: Uint32Array): boolean {
    const buffers = coreBuffers(this.host);
    let slice = this.slices.get(source);
    if (slice === undefined) {
      slice = this.free.pop() ?? this.more();
      if (slice === undefined) return false;
      slice.held.fill(NaN); // whatever it held was another eye's
      this.slices.set(source, slice);
      this.collected.register(source, slice);
    }
    if (values.some((v, i) => v !== slice.held[i])) {
      if (buffers.write(slice.buffer, slice.offset, new Uint8Array(values.buffer, values.byteOffset, EYE_VALUES_BYTES)) !== STATUS_OK) return false;
      slice.held.set(values);
    }
    out[0] = slice.buffer;
    out[1] = slice.offset;
    out[2] = EYE_VALUES_BYTES;
    out[3] = 0;
    return true;
  }

  /** A slice of a new buffer, whose others are free; undefined when the core gives none. */
  private more(): Slice | undefined {
    const buffer = coreBuffers(this.host).alloc(SLICE_BYTES * SLICES, BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST);
    if (buffer === 0) return undefined;
    for (let i = SLICES - 1; i >= 0; i--) this.free.push({ buffer, offset: i * SLICE_BYTES, device: this.device, held: new Float32Array(EYE_VALUES_BYTES / 4) });
    return this.free.pop();
  }
}

const eyeValues = new WeakMap<CoreHost, EyeValues>();

function eyeValuesOf(host: CoreHost): EyeValues {
  let values = eyeValues.get(host);
  if (values === undefined) eyeValues.set(host, (values = new EyeValues(host)));
  return values;
}

// --- The columns ------------------------------------------------------------------------------------------------------

/** A colour's r, g and b, linear, at `at`. */
function putColor(out: Float32Array, at: number, c: Color): void {
  out[at] = linear(c.r);
  out[at + 1] = linear(c.g);
  out[at + 2] = linear(c.b);
}

/** Whether a script Material or the renderer set `name` on the material (whatever it was set to). */
const isSet = (source: MaterialSource, name: string): boolean => typeof source.values?.[name] === "number";

/** Number `name` as the slot's override or the renderer's sets it, or `value`. */
function overridden(source: MaterialSource, name: string, value: number): number {
  const slot = source.slotValues === null ? undefined : slotNumber(source.slotValues, name);
  const set = source.values?.[name];
  return slot ?? (typeof set === "number" ? set : value);
}

/** Takes map `ref` in own slot `slot` with its sampler and turns `keyword` on once it is there; true while it is not. */
function takeMap(ref: string, slot: number, usage: "color" | "data", keyword: string, tiled: boolean, out: MaterialColumns, textures: MaterialResolverTextures, host: CoreHost): boolean {
  const image = normalizeAssetPath(ref);
  if (!image) return false;
  images.set(image, samplingSource(image));
  if (textures.take(slot, image, usage) === 0) return true;
  // `materialRows.ts`' table: a tiled texture repeats
  const sampling = samplingOf(Assets.importSettings(image), "surface");
  let bits = 0;
  if (sampling.wrap === "clamp" && !tiled) bits |= MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
  if (sampling.wrap === "mirror" && !tiled) bits |= MATERIAL_SAMPLER.MIRROR;
  if (sampling.filter === "nearest") bits |= MATERIAL_SAMPLER.NEAREST;
  out.textureSamplers = (out.textureSamplers | (bits << ((slot - 4) * MATERIAL_SAMPLER_BITS))) >>> 0;
  const bit = shaderRegistry(host).keywordBit(out.shader, keyword);
  if (bit >= 0) out.keywords[bit >> 5]! |= 1 << (bit & 31);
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

/** The material's diffusion profile, or null (skin and the sclera then scatter by their inline values). */
function profileOf(source: MaterialSource, s: MaterialSettings): ResolvedDiffusionProfile | null {
  const file = diffusionProfileFile(s.diffusionProfile);
  if (file !== null) profileFiles.set(file, readAsset(file));
  const { resolved, problems } = resolveDiffusionProfile(s.diffusionProfile, readAsset, source.path || "material");
  for (const problem of problems) warnOnce(problem);
  return resolved;
}

/**
 * F0 of skin and the eye: a profile's index of refraction gives it, unless the material or an override sets
 * `specularIntensity` (ADR 0785 §5.1, `builtinMaterials.ts`' `applyProfileF0`).
 */
function putF0(source: MaterialSource, s: MaterialSettings, profile: ResolvedDiffusionProfile | null, out: MaterialColumns): void {
  const own = isSet(source, "specularIntensity") || s.specularIntensity !== defaultMaterialSettings(s.shader).specularIntensity;
  out.f0Factor = overridden(source, "specularIntensity", profile !== null && !own ? iorF0(profile.asset.ior) / iorF0(BASE_IOR) : s.specularIntensity);
}

const profileRow = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);

function writeSkin(source: MaterialSource, s: MaterialSettings, out: MaterialColumns): void {
  const resolved = profileOf(source, s);
  putF0(source, s, resolved, out);
  const c = s.scatteringColor;
  const profile = resolved?.profile ?? anonymousDiffusionProfile({ color: [linear(c.r), linear(c.g), linear(c.b)], radius: s.scatteringRadius });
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
      if (filesChanged()) {
        // the rows written again say what they read
        profileFiles.clear();
        images.clear();
        version++;
      }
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
    const registered = shaderRegistry(host).registerShader(shader);
    if (registered) out.shader = shader.id;
    const tiled = s.tiling[0] !== 1 || s.tiling[1] !== 1;
    let waiting = false;
    const map = (ref: string, slot: number, usage: "color" | "data", keyword: string, repeats: boolean): void => {
      if (registered && takeMap(ref, slot, usage, keyword, repeats, out, textures, host)) waiting = true;
    };
    if (model === "hair") {
      writeHair(source, s, out);
      map(s.flowMap, HAIR_FLOW_SLOT, "data", "KW_FLOW_MAP", tiled);
    } else if (model === "skin") {
      writeSkin(source, s, out);
      map(s.specularMap, SKIN_SPECULAR_SLOT, "data", "KW_SPECULAR_MAP", tiled);
      map(s.curvatureMap, SKIN_CURVATURE_SLOT, "data", "KW_CURVATURE_MAP", tiled);
    } else {
      writeEye(source, s, out);
      // With no device yet the row is written again once there is one (`version`).
      if (registered && !eyeValuesOf(host).put(source, out.shadingParams, out.values) && host.deviceAttaches > 0)
        warnOnce(`${source.path || "an eye material"}: the render core has no buffer left for the eye's values; it draws without its iris`);
      // read at the mesh's own UV, whatever the tiling
      map(s.irisTexture, EYE_IRIS_SLOT, "color", "KW_IRIS_MAP", false);
      map(s.scleraTexture, EYE_SCLERA_SLOT, "color", "KW_SCLERA_MAP", false);
    }
    return waiting;
  },
};
