/**
 * Which post-processing runs (ADR 0051): a camera's PostProcessing settings filtered by the
 * active quality tier. Pure, so the rules are unit-tested without WebGL.
 */
import type { QualityTier } from "../core/graphics";
import type { PostProcessing } from "./components";
import { ev100FromCamera, exposureFromEv100, type MeteringMode } from "./exposure";
import type { SSGIQuality } from "./ssgi";
import type { SSRQuality } from "./ssr";

export type ToneMappingName = PostProcessing["toneMapping"];
/** Ambient occlusion quality once the tier allows it (the tier's "off" leaves `ambientOcclusion` null). */
export type AOQuality = "low" | "medium" | "high" | "ultra";

/** The effects to run: the camera's PostProcessing component, already filtered by the quality tier. Null members are off. */
export interface PostEffects {
  toneMapping: ToneMappingName;
  /**
   * The exposure multiplier the finish pass applies (ADR 0686): `manual` mode's `exposure`, `physical` mode's camera
   * exposure with its compensation, or in `automatic` mode the compensation alone, on top of the adapted exposure.
   */
  exposure: number;
  /** Automatic exposure (ADR 0686); null or absent in `manual` and `physical` modes. Every tier allows it. */
  autoExposure?: AutoExposure | null;
  antialias: "off" | "msaa" | "smaa" | "fxaa" | "taa";
  /**
   * Bloom (ADR 0722): `intensity` scales the share of the light above `threshold` that is scattered (1: 30%), the
   * threshold compared with the exposed image (0: threshold-less), `radius` the scatter across the mip chain (0 to 1).
   */
  bloom: { intensity: number; threshold: number; radius: number } | null;
  ambientOcclusion: { intensity: number; radius: number; quality: AOQuality } | null;
  /**
   * Colour grading after exposure (ADR 0722): brightness in stops, contrast around mid grey, saturation, hue (degrees),
   * white balance temperature and tint (-100 to 100). All 0 is no grading (null).
   */
  colorGrading: { brightness: number; contrast: number; saturation: number; hue: number; temperature: number; tint: number } | null;
  /** A colour lookup table asset (`.cube`) and how much of it to apply (ADR 0111). */
  lut: { path: string; intensity: number } | null;
  vignette: { darkness: number; offset: number } | null;
  depthOfField: { focusDistance: number; focusRange: number; bokehScale: number } | null;
  chromaticAberration: { amount: number } | null;
  /** Object motion blur (ADR 0685): the shutter fraction (`intensity`) and the most samples along a pixel's motion. */
  motionBlur: { intensity: number; samples: number } | null;
  /** Screen-space reflections (ADR 0687): strength, the farthest a ray goes and the surfaces' assumed thickness (metres). */
  ssr: { intensity: number; maxDistance: number; thickness: number; quality: SSRQuality } | null;
  /** Screen-space global illumination (ADR 0687): strength and how far its rays go (metres). */
  ssgi: { intensity: number; radius: number; quality: SSGIQuality } | null;
}

/**
 * Automatic exposure's settings (ADR 0686), already made valid: EV100 range (`minEv` < `maxEv`), percentiles 0–100, speeds
 * in EV per second, and how pixels are weighted (ADR 0722).
 */
export interface AutoExposure {
  minEv: number;
  maxEv: number;
  lowPercent: number;
  highPercent: number;
  speedUp: number;
  speedDown: number;
  metering: MeteringMode;
}

/** The exposure fields of ADR 0686, optional: a settings object without them reads as `manual` mode. */
type ExposureSettings = Partial<
  Pick<
    PostProcessing,
    | "exposureMode"
    | "aperture"
    | "shutterSpeed"
    | "iso"
    | "exposureCompensation"
    | "autoExposureMin"
    | "autoExposureMax"
    | "autoExposureLowPercent"
    | "autoExposureHighPercent"
    | "autoExposureMetering"
    | "adaptationSpeedUp"
    | "adaptationSpeedDown"
  >
>;

/**
 * The PostProcessing component's fields `resolvePostEffects` reads, and `enabled`. Derived from the
 * component, so a renamed or retyped field fails to compile here, and the renderer hands over the live
 * component without copying it (ADR 0274).
 */
export type PostSettings = Pick<
  PostProcessing,
  | "enabled"
  | "toneMapping"
  | "exposure"
  | "bloom"
  | "bloomIntensity"
  | "bloomThreshold"
  | "bloomRadius"
  | "ambientOcclusion"
  | "aoIntensity"
  | "aoRadius"
  | "brightness"
  | "contrast"
  | "saturation"
  | "hue"
  | "lut"
  | "lutIntensity"
  | "vignette"
  | "vignetteDarkness"
  | "vignetteOffset"
  | "depthOfField"
  | "focusDistance"
  | "focusRange"
  | "bokehScale"
  | "chromaticAberration"
  | "chromaticAberrationAmount"
  | "motionBlur"
  | "motionBlurIntensity"
  | "motionBlurSamples"
  | "screenSpaceReflections"
  | "ssrIntensity"
  | "ssrMaxDistance"
  | "ssrThickness"
  | "screenSpaceGI"
  | "ssgiIntensity"
  | "ssgiRadius"
> &
  ExposureSettings &
  Partial<Pick<PostProcessing, "temperature" | "tint">>; // ADR 0722's white balance, optional as ADR 0686's fields

export interface ResolvedPost {
  /** The composer's effects, or null to render directly (no composer). Automatic exposure always has them (ADR 0686). */
  composer: PostEffects | null;
  /** Tone mapping when rendering directly (the renderer's own), so a camera looks the same without the composer. */
  toneMapping: ToneMappingName;
  exposure: number;
}

/**
 * The effects to run for a camera with these settings (null: no PostProcessing component) on
 * this tier. The composer runs when the tier allows post-processing and the camera asks for any
 * effect, or when the tier's anti-aliasing needs it (SMAA, FXAA, and TAA: ADR 0685), or for automatic exposure on any
 * tier (ADR 0686). An orthographic camera (2D, pixel art) takes SMAA where the tier says TAA: jittering a flat picture
 * only blurs it, and sprites have no motion vectors.
 */
export function resolvePostEffects(s: PostSettings | null, tier: QualityTier, orthographic = false): ResolvedPost {
  const on = !!s?.enabled;
  const toneMapping: ToneMappingName = on ? s!.toneMapping : "none";
  const mode = on ? (s!.exposureMode ?? "manual") : "manual";
  const autoExposure = mode === "automatic" ? autoExposureOf(s!) : null;
  const exposure = on ? exposureOf(s!, mode) : 1;
  const post = on && tier.postProcessing;
  const temperature = finiteOr(s?.temperature, 0), tint = finiteOr(s?.tint, 0);
  const grading = post && (s!.brightness !== 0 || s!.contrast !== 0 || s!.saturation !== 0 || s!.hue !== 0 || temperature !== 0 || tint !== 0);
  const effects: PostEffects = {
    toneMapping,
    exposure,
    autoExposure,
    antialias: orthographic && tier.antialias === "taa" ? "smaa" : tier.antialias,
    bloom: post && tier.bloom && s!.bloom ? { intensity: s!.bloomIntensity, threshold: s!.bloomThreshold, radius: s!.bloomRadius } : null,
    ambientOcclusion: post && tier.ambientOcclusion !== "off" && s!.ambientOcclusion ? { intensity: s!.aoIntensity, radius: s!.aoRadius, quality: tier.ambientOcclusion } : null,
    colorGrading: grading ? { brightness: s!.brightness, contrast: s!.contrast, saturation: s!.saturation, hue: s!.hue, temperature, tint } : null,
    lut: post && s!.lut && s!.lutIntensity > 0 ? { path: s!.lut, intensity: Math.min(1, s!.lutIntensity) } : null,
    vignette: post && s!.vignette ? { darkness: s!.vignetteDarkness, offset: s!.vignetteOffset } : null,
    depthOfField: post && tier.depthOfField && s!.depthOfField ? { focusDistance: s!.focusDistance, focusRange: s!.focusRange, bokehScale: s!.bokehScale } : null,
    chromaticAberration: post && s!.chromaticAberration ? { amount: s!.chromaticAberrationAmount } : null,
    motionBlur: post && tier.motionBlur && s!.motionBlur && s!.motionBlurIntensity > 0 ? { intensity: Math.min(1, s!.motionBlurIntensity), samples: motionBlurSamples(s!.motionBlurSamples) } : null,
    ssr: post && tier.ssr !== "off" && s!.screenSpaceReflections && s!.ssrIntensity > 0 ? { intensity: s!.ssrIntensity, maxDistance: positive(s!.ssrMaxDistance, 50), thickness: positive(s!.ssrThickness, 0.5), quality: tier.ssr } : null,
    ssgi: post && tier.ssgi !== "off" && s!.screenSpaceGI && s!.ssgiIntensity > 0 ? { intensity: s!.ssgiIntensity, radius: positive(s!.ssgiRadius, 5), quality: tier.ssgi } : null,
  };
  const anyEffect = !!(effects.bloom || effects.ambientOcclusion || effects.colorGrading || effects.lut || effects.vignette || effects.depthOfField || effects.chromaticAberration || effects.motionBlur || effects.ssr || effects.ssgi);
  const needsComposer = (post && anyEffect) || !!autoExposure || effects.antialias === "smaa" || effects.antialias === "fxaa" || effects.antialias === "taa";
  return { composer: needsComposer ? effects : null, toneMapping, exposure };
}

/**
 * The finish pass's exposure multiplier for a mode (ADR 0686). A negative exposure makes negative colours, which the tone
 * curves (AgX's log) turn into NaN, so it's at least 0; non-finite reads as 1 (manual) or no compensation.
 */
function exposureOf(s: PostSettings, mode: NonNullable<PostSettings["exposureMode"]>): number {
  if (mode !== "physical" && mode !== "automatic") return Number.isFinite(s.exposure) ? Math.max(0, s.exposure) : 1;
  const ec = s.exposureCompensation ?? 0;
  const compensation = Number.isFinite(ec) ? 2 ** Math.min(16, Math.max(-16, ec)) : 1;
  if (mode === "automatic") return compensation;
  return compensation * exposureFromEv100(ev100FromCamera(s.aperture ?? 16, s.shutterSpeed ?? 0.01, s.iso ?? 100));
}

/** Automatic exposure's settings made valid: a range at least one stop wide, percentiles 0–100 in order, speeds at least 0. */
function autoExposureOf(s: PostSettings): AutoExposure {
  const num = (v: number | undefined, d: number) => (v !== undefined && Number.isFinite(v) ? v : d);
  const a = num(s.autoExposureMin, -4), b = num(s.autoExposureMax, 16);
  const minEv = Math.min(a, b);
  const maxEv = Math.max(Math.max(a, b), minEv + 1);
  const pct = (v: number) => Math.min(100, Math.max(0, v));
  const lo = pct(num(s.autoExposureLowPercent, 50)), hi = pct(num(s.autoExposureHighPercent, 95));
  return {
    minEv,
    maxEv,
    lowPercent: Math.min(lo, hi),
    highPercent: Math.max(lo, hi),
    speedUp: Math.max(0, num(s.adaptationSpeedUp, 3)),
    speedDown: Math.max(0, num(s.adaptationSpeedDown, 1)),
    metering: s.autoExposureMetering === "average" ? "average" : "centerWeighted",
  };
}

/** A finite number, else `fallback` (a settings object from before a field existed has it undefined). */
function finiteOr(n: number | undefined, fallback: number): number {
  return n !== undefined && Number.isFinite(n) ? n : fallback;
}

/** Motion blur's sample count (ADR 0685): a whole number from 2 to 64 (non-finite: the default 16). Each count is a shader variant. */
function motionBlurSamples(n: number): number {
  return Number.isFinite(n) ? Math.min(64, Math.max(2, Math.round(n))) : 16;
}

/** A distance that must be positive and finite (ADR 0687's SSR and SSGI distances), else `fallback`. */
function positive(n: number, fallback: number): number {
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Ambient occlusion per quality (ADR 0111): sample count and the share of the camera's resolution it
 * runs at. Every quality runs and blurs at half resolution (a quarter of the pixels), as Unreal's and HDRP's AO do (ADR
 * 0730): at full resolution, 32 and 48 samples took 7.6 ms of a 3-megapixel frame. Quality comes from the sample count.
 */
export const AO_SETTINGS = {
  low: { samples: 8, ratio: 0.5 },
  medium: { samples: 16, ratio: 0.5 },
  high: { samples: 32, ratio: 0.5 },
  ultra: { samples: 48, ratio: 0.5 },
} as const;
