/**
 * @internal The shader half of the render interface (ADR 0827, `api-and-models.md` §2.4, §6.2, §6.3): a plugin's shader
 * code as data, one contribution per plugin, each targeting named slots of the engine's templates. Only strings and
 * plain data live here: a backend composes them (the Babylon adapter over `pbrInjection.ts` today, the core's composer
 * in stage (d)), and `slotRegistry.ts` checks them.
 *
 * Every slot has a **half** (§6.3): `vertex` (runs in the vertex stage), `surface` (what the base pass computes: it
 * writes the surface), `lighting` (wherever lighting is evaluated: the colour pass today, a resolve pass if the owner
 * chooses deferred) or `output` (what a pass writes besides colour). Code in a lighting slot reads only what a G-buffer
 * could hold plus the slot's own context, and says so in `reads`; the registry refuses one that names anything else, so
 * a hair, skin or eye contribution runs forward today and in a resolve pass later with no change.
 */

/** A slot's half (§6.3). */
export type SlotHalf = "vertex" | "surface" | "lighting" | "output";

/** The shader stage a slot is in. */
export type SlotStage = "vertex" | "fragment";

/** A slot of the engine's templates: where it is, its half, and what code there may read (lighting slots). */
export interface SlotInfo {
  readonly stage: SlotStage;
  readonly half: SlotHalf;
  /** Lighting slots: the context the slot gives its code besides the G-buffer's (`GBUFFER_READS`). */
  readonly context?: readonly string[];
}

/**
 * What lighting-slot code may read of the surface: the fields of `GBufferCtx` (§6.3), what a G-buffer could hold
 * (`params` is the material's `shadingParams`, two vec4s).
 */
export const GBUFFER_READS = ["albedo", "normal_w", "roughness", "metallic", "reflectivity", "occlusion", "emissive", "pos_w", "view_dir", "shading_model", "params"] as const;

/** One light's context, `LightCtx` (§6.3): its index in the view's light list, direction, colour, attenuation, shadow, N·L. */
const LIGHT = ["index", "dir", "color", "atten", "shadow", "ndl"] as const;
/** The accumulators, `TotalsCtx`: the summed direct diffuse and specular. */
const TOTALS = ["diffuse", "specular"] as const;
/** The environment's terms. */
const ENV = ["env_irradiance", "env_radiance"] as const;
/** The clear coat's. */
const COAT = ["coat_normal", "coat_roughness", "coat_radiance"] as const;
/** An area light's linearly transformed cosines: diffuse and specular form factors, LTC2's Fresnel terms. */
const AREA = ["area_diffuse", "area_specular", "area_fresnel"] as const;
/** Babylon's translucency: the share of the environment's diffuse kept on the front, and what comes through. */
const TRANSLUCENCY = ["translucency", "transmitted"] as const;

const vertex = (): SlotInfo => ({ stage: "vertex", half: "vertex" });
const surface = (): SlotInfo => ({ stage: "fragment", half: "surface" });
const output = (): SlotInfo => ({ stage: "fragment", half: "output" });
/**
 * The pixel's coordinate, which every lighting slot gives too: the colour pass and a resolve pass both know the pixel
 * they shade (screen-space results such as dynamic GI's gather are read by it). Not in the design's `GBufferCtx`.
 */
const PIXEL = ["frag_coord"] as const;
const lighting = (...context: (readonly string[])[]): SlotInfo => ({ stage: "fragment", half: "lighting", context: [...PIXEL, ...context.flat()] });

/**
 * Every slot (§6.3): the 33 named points of `pbrInjection.ts` (`PBR_POINTS`, by the same names) and the template's
 * whole-stage points (Babylon's `CUSTOM_*`), 47 in all. The design counts 43 (ten `CUSTOM_*` points); the engine's
 * plugins use four more of Babylon's (`fragment.metallicRoughness`, `fragment.beforeFinalColor`, `fragment.beforeFog`,
 * `fragment.top`), so they are slots too. Exact context sets are task D2's (§6.3); these are the design's.
 */
export const SLOTS = {
  // The template's whole-stage points.
  "vertex.definitions": vertex(),
  "vertex.position": vertex(),
  "vertex.world": vertex(),
  "vertex.end": vertex(),
  /** The fragment shader's first lines, before its precision statements (Babylon's `CUSTOM_FRAGMENT_BEGIN`). */
  "fragment.top": surface(),
  "fragment.definitions": surface(),
  "fragment.begin": surface(),
  "fragment.metallicRoughness": surface(),
  "fragment.beforeLights": surface(),
  "fragment.alpha": surface(),
  "fragment.beforeFinalColor": lighting(TOTALS, ENV),
  "fragment.beforeFog": output(),
  "fragment.beforeOutput": output(),
  "fragment.end": output(),
  // The named points (`PBR_POINTS`), each with the half §6.3 gives it.
  worldPosition: vertex(),
  previousPosition: vertex(),
  albedoBlock: surface(),
  surfaceNormal: surface(),
  reflectivity: surface(),
  clearcoatNormal: surface(),
  reflectanceFactors: surface(),
  probeReflection: lighting(ENV),
  clearcoatRadiance: lighting(ENV, COAT),
  lightShadow: lighting(LIGHT),
  lightSkip: lighting(LIGHT),
  lightTotals: lighting(TOTALS),
  areaLighting: lighting(LIGHT, AREA),
  areaSpecularFresnel: lighting(LIGHT, AREA),
  geometryNormalAlpha: output(),
  linearVelocityBlue: output(),
  irradiance: lighting(ENV),
  translucencyFront: lighting(ENV, TRANSLUCENCY),
  translucencyIrradiance: lighting(ENV, TRANSLUCENCY),
  directDiffuse: lighting(LIGHT, TOTALS),
  directSpecular: lighting(LIGHT, TOTALS),
  finalDiffuse: lighting(TOTALS, ENV),
  alphaTestCutoff: surface(),
  parallaxMaxSamples: surface(),
  parallaxIterations: surface(),
  clearcoatParams: surface(),
  sheenColor: surface(),
  sheenRoughness: surface(),
  subSurfaceIntensity: surface(),
  thicknessParam: surface(),
  refractionInfos: surface(),
  iridescenceParams: surface(),
  anisotropy: surface(),
} as const satisfies Record<string, SlotInfo>;

/** A slot of a template (§6.3): `worldPosition`, `albedoBlock`, `lightShadow`, `fragment.definitions`, … */
export type SlotName = keyof typeof SLOTS;

/** A vertex-stage whole-stage slot (Babylon's four vertex `CUSTOM_*` points). */
export type VertexSlot = "vertex.definitions" | "vertex.position" | "vertex.world" | "vertex.end";

/**
 * The material table's shading models (R8, §6.3), in id order (the id is the index, a u8): the lighting half reads it.
 * The nine built-in shaders map onto them.
 */
export const SHADING_MODELS = ["default", "unlit", "hair", "skin", "eye", "subsurface", "sprite"] as const;

/** A shading model's name. */
export type ShadingModel = (typeof SHADING_MODELS)[number];

/** A WGSL type a contribution's uniform or view value has. */
export type UniformType = "f32" | "i32" | "u32" | "vec2f" | "vec3f" | "vec4f" | "vec2i" | "vec4i" | "vec4u" | "mat3x3f" | "mat4x4f";

/**
 * A slot's code in one language: the text, or for a slot that restates a statement of the template (`worldPosition`,
 * the whole-stage points don't) text before it and text after it.
 */
export type SlotText = string | { readonly before?: string; readonly after?: string };

/** One slot's code in a contribution. */
export interface SlotCode {
  readonly slot: SlotName;
  /** The WGSL text; null when the contribution has none for WebGPU. */
  readonly wgsl: SlotText | null;
  /**
   * The GLSL text, for WebGL2 (which stays until the floor record, §6.5): left out when it is the same text as `wgsl`,
   * null when the contribution has none for WebGL2.
   */
  readonly glsl?: SlotText | null;
  /**
   * What the code reads of the G-buffer (`GBUFFER_READS`) and of the slot's own context (`SLOTS[slot].context`).
   * Required in a lighting slot, where the registry refuses a name outside those.
   */
  readonly reads?: readonly string[];
  /**
   * Where two contributions share a slot that restates a template statement once (a lighting slot, or one that
   * restates a declaration), the place of this one: layer n runs after layer n − 1, whatever the owners' order
   * (ADR 0691 §4). 0 when left out.
   */
  readonly layer?: number;
}

/** One plugin's shader contribution. */
export interface SlotContribution {
  /** Plugin name; also the sort key (plugin order, ADR 0130 `after`). */
  readonly owner: string;
  /** Its code, slot by slot, in the order the composer puts it in (a slot may appear more than once, at different layers). */
  readonly slots: readonly SlotCode[];
  /** The shading models it applies to (R8); every model when left out. */
  readonly shadingModel?: readonly ShadingModel[];
  /** Feature-mask names it turns on (§3.4). */
  readonly features?: readonly string[];
  /** Appear in the `plugin.<owner>` struct, bind group 1. */
  readonly uniforms?: readonly { readonly name: string; readonly type: UniformType }[];
  readonly textures?: readonly { readonly name: string; readonly dim: "2d" | "3d" | "cube" | "2darray" }[];
  /** Written once a view (today's view values, `viewValues.ts`). */
  readonly viewValues?: readonly { readonly name: string; readonly type: UniformType }[];
}

/** Where plugins register their shader contributions. */
export interface SlotRegistry {
  /** Returns what takes the contribution back out. Throws when the contribution fails the composer's lint. */
  register(contribution: SlotContribution): () => void;
}
