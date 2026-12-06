/**
 * Which post-processing runs (ADR 0051): a camera's PostProcessing settings filtered by the
 * active quality tier. Pure, so the rules are unit-tested without WebGL.
 */
import type { QualityTier } from "../core/graphics";
import type { PostProcessing } from "./components";
import type { SSGIQuality } from "./ssgi";
import type { SSRQuality } from "./ssr";

export type ToneMappingName = PostProcessing["toneMapping"];
/** Ambient occlusion quality once the tier allows it (the tier's "off" leaves `ambientOcclusion` null). */
export type AOQuality = "low" | "medium" | "high" | "ultra";

/** The effects to run: the camera's PostProcessing component, already filtered by the quality tier. Null members are off. */
export interface PostEffects {
  toneMapping: ToneMappingName;
  exposure: number;
  antialias: "off" | "msaa" | "smaa" | "fxaa" | "taa";
  bloom: { intensity: number; threshold: number; radius: number } | null;
  ambientOcclusion: { intensity: number; radius: number; quality: AOQuality } | null;
  colorGrading: { brightness: number; contrast: number; saturation: number; hue: number } | null; // hue in degrees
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
>;

export interface ResolvedPost {
  /** The composer's effects, or null to render directly (no composer). */
  composer: PostEffects | null;
  /** Tone mapping when rendering directly (the renderer's own), so a camera looks the same without the composer. */
  toneMapping: ToneMappingName;
  exposure: number;
}

/**
 * The effects to run for a camera with these settings (null: no PostProcessing component) on
 * this tier. The composer runs when the tier allows post-processing and the camera asks for any
 * effect, or when the tier's anti-aliasing needs it (SMAA, FXAA, and TAA: ADR 0685).
 */
export function resolvePostEffects(s: PostSettings | null, tier: QualityTier): ResolvedPost {
  const on = !!s?.enabled;
  const toneMapping: ToneMappingName = on ? s!.toneMapping : "none";
  // A negative exposure makes negative colours, which the tone curves (AgX's log) turn into NaN; non-finite reads as 1.
  const exposure = on && Number.isFinite(s!.exposure) ? Math.max(0, s!.exposure) : 1;
  const post = on && tier.postProcessing;
  const grading = post && (s!.brightness !== 0 || s!.contrast !== 0 || s!.saturation !== 0 || s!.hue !== 0);
  const effects: PostEffects = {
    toneMapping,
    exposure,
    antialias: tier.antialias,
    bloom: post && tier.bloom && s!.bloom ? { intensity: s!.bloomIntensity, threshold: s!.bloomThreshold, radius: s!.bloomRadius } : null,
    ambientOcclusion: post && tier.ambientOcclusion !== "off" && s!.ambientOcclusion ? { intensity: s!.aoIntensity, radius: s!.aoRadius, quality: tier.ambientOcclusion } : null,
    colorGrading: grading ? { brightness: s!.brightness, contrast: s!.contrast, saturation: s!.saturation, hue: s!.hue } : null,
    lut: post && s!.lut && s!.lutIntensity > 0 ? { path: s!.lut, intensity: Math.min(1, s!.lutIntensity) } : null,
    vignette: post && s!.vignette ? { darkness: s!.vignetteDarkness, offset: s!.vignetteOffset } : null,
    depthOfField: post && tier.depthOfField && s!.depthOfField ? { focusDistance: s!.focusDistance, focusRange: s!.focusRange, bokehScale: s!.bokehScale } : null,
    chromaticAberration: post && s!.chromaticAberration ? { amount: s!.chromaticAberrationAmount } : null,
    motionBlur: post && tier.motionBlur && s!.motionBlur && s!.motionBlurIntensity > 0 ? { intensity: Math.min(1, s!.motionBlurIntensity), samples: motionBlurSamples(s!.motionBlurSamples) } : null,
    ssr: post && tier.ssr !== "off" && s!.screenSpaceReflections && s!.ssrIntensity > 0 ? { intensity: s!.ssrIntensity, maxDistance: positive(s!.ssrMaxDistance, 50), thickness: positive(s!.ssrThickness, 0.5), quality: tier.ssr } : null,
    ssgi: post && tier.ssgi !== "off" && s!.screenSpaceGI && s!.ssgiIntensity > 0 ? { intensity: s!.ssgiIntensity, radius: positive(s!.ssgiRadius, 5), quality: tier.ssgi } : null,
  };
  const anyEffect = !!(effects.bloom || effects.ambientOcclusion || effects.colorGrading || effects.lut || effects.vignette || effects.depthOfField || effects.chromaticAberration || effects.motionBlur || effects.ssr || effects.ssgi);
  const needsComposer = (post && anyEffect) || tier.antialias === "smaa" || tier.antialias === "fxaa" || tier.antialias === "taa";
  return { composer: needsComposer ? effects : null, toneMapping, exposure };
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
 * runs at. Low and medium run at half resolution (a quarter of the pixels), then blur at full.
 */
export const AO_SETTINGS = {
  low: { samples: 8, ratio: 0.5 },
  medium: { samples: 16, ratio: 0.5 },
  high: { samples: 32, ratio: 1 },
  ultra: { samples: 48, ratio: 1 },
} as const;
