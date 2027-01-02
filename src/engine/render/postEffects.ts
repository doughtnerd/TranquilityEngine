/**
 * Which post-processing runs (ADR 0051): a camera's PostProcessing settings filtered by the
 * active quality tier. Pure, so the rules are unit-tested without WebGL.
 */
import { UPSCALE_MODES, type QualityTier, type UpscaleMode } from "../core/graphics";
import type { PostProcessing } from "./components";
import { FILM_GRAIN_DEFAULT_INTENSITY, FILM_GRAIN_DEFAULT_RESPONSE } from "./filmGrain";
import type { UpscaleRequest } from "./passPlan";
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
  /**
   * ADR 0780 §1.7: the upscaler's RCAS sharpening, 0–1 (`PostProcessing.sharpening`, default 0.25); 0 leaves the
   * upscaled image unsharpened. Absent reads as the default.
   */
  sharpening?: number;
  /**
   * ADR 0785 §4.4: Panini projection (HDRP's Distance and Crop to Fit, each 0–1), after the upscaler, DoF and motion blur.
   * Null or absent: off. The pass still skips itself below a 60° horizontal field of view (`paniniActive`).
   */
  panini?: { distance: number; cropToFit: number } | null;
  /**
   * ADR 0785 §4.5: film grain in the finish pass, after tone mapping: a procedural size or a custom tileable texture,
   * its intensity and response (each 0–1). Null or absent: off.
   */
  filmGrain?: FilmGrain | null;
  /** ADR 0785 §4.3: screen-space lens flare, from bloom's mip (so only with `bloom`). Null or absent: off. */
  sslf?: ScreenSpaceLensFlare | null;
}

/** ADR 0785 §4.5: the grain a camera adds (`PostEffects.filmGrain`), its values held to their ranges. */
export interface FilmGrain {
  /** A built-in size, or `custom` (`texture`). */
  type: "fine" | "medium" | "large" | "custom";
  /** `custom` only: the tileable greyscale texture (asset path). */
  texture: string;
  intensity: number;
  response: number;
}

/**
 * ADR 0785 §4.3: screen-space lens flare (HDRP's), its fields held to their ranges. `tint` is linear RGB. The advanced
 * settings keep HDRP's defaults inside the effect (`SSLF_DEFAULTS`).
 */
export interface ScreenSpaceLensFlare {
  intensity: number;
  tint: readonly [number, number, number];
  regular: number;
  reversed: number;
  warped: number;
  streaks: number;
  /** 0–1. */
  streakLength: number;
  /** Degrees, 0 horizontal. */
  streakAngle: number;
  /** 0–1. */
  streakThreshold: number;
  /** 0–1. */
  chromaticAberration: number;
}

/**
 * ADR 0785 §4.3: HDRP's Screen Space Lens Flare advanced settings, kept inside the effect: the bloom mip it reads (bias
 * 1: quarter of the output, bloom's second level), where the regular ghosts start and how much each further sample
 * scales, the samples per kind, and the vignette weight that fades samples near the screen's edge.
 */
export const SSLF_DEFAULTS = Object.freeze({ bloomMipBias: 1, startingPosition: 1.25, scale: 1.5, samples: 1, vignette: 1 });

/** ADR 0780 §1.7: the RCAS sharpening a camera's settings don't set (the ADR's default, an open question there). */
export const DEFAULT_SHARPENING = 0.25;

/** How strongly a camera's picture is sharpened, 0 to 1: its enabled settings' `sharpening`, the default without any. */
export function sharpeningOf(s: { sharpening?: number } | null | undefined): number {
  return Math.min(1, Math.max(0, finiteOr(s?.sharpening, DEFAULT_SHARPENING)));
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
  Partial<Pick<PostProcessing, "temperature" | "tint">> & // ADR 0722's white balance, optional as ADR 0686's fields
  { sharpening?: number } & // ADR 0780 §1.7, optional likewise
  Partial<Pick<PostProcessing, PostFeatureField>>; // ADR 0785 §4, optional likewise

/** ADR 0785 §4.3–4.5's `PostProcessing` fields: Panini, film grain and screen-space lens flare. */
type PostFeatureField =
  | "panini"
  | "paniniDistance"
  | "paniniCropToFit"
  | "filmGrain"
  | "filmGrainTexture"
  | "filmGrainIntensity"
  | "filmGrainResponse"
  | "screenSpaceLensFlare"
  | "sslfIntensity"
  | "sslfTint"
  | "sslfRegular"
  | "sslfReversed"
  | "sslfWarped"
  | "sslfStreaks"
  | "sslfStreakLength"
  | "sslfStreakAngle"
  | "sslfStreakThreshold"
  | "sslfChromaticAberration";

/**
 * ADR 0821 (a camera cut changes no pass): the passes a frame graph can hold for a view and switch off, as data, in the
 * frames whose camera has them off, with the image the camera would draw without them. Which of them a view's graph has
 * follows every camera that could draw the view (`addPlannedPasses` over their settings; `passPlan.ts`'s `planned`), not
 * the one drawing:
 * - the image-only post passes, which only read a camera's finished image and per-view data: depth of field, motion
 *   blur, bloom (and the screen-space lens flare inside it), chromatic aberration, automatic exposure's metering and the
 *   Panini projection;
 * - the passes that light the opaque image: ambient occlusion, screen-space GI and screen-space reflections, each at the
 *   tier's quality (the same for every camera, so a cut changes no target's size). Off, lit materials read "no
 *   occlusion" and nothing is written over the opaque image. They are held only on a tier that isn't multisampled: with
 *   MSAA, ambient occlusion takes the render pass's samples away and the other two write the resolved image back over
 *   them, so a camera without them would draw another image; there they stay each camera's own.
 */
export interface PlannedPasses {
  depthOfField: boolean;
  motionBlur: boolean;
  bloom: boolean;
  /** Only with `bloom`. */
  sslf: boolean;
  chromaticAberration: boolean;
  autoExposure: boolean;
  panini: boolean;
  /** The tier's quality, or null: no camera has it on (or the tier is multisampled). */
  ambientOcclusion: AOQuality | null;
  ssr: SSRQuality | null;
  ssgi: SSGIQuality | null;
}

/** A set with every pass off. */
export function noPlannedPasses(): PlannedPasses {
  return { depthOfField: false, motionBlur: false, bloom: false, sslf: false, chromaticAberration: false, autoExposure: false, panini: false, ambientOcclusion: null, ssr: null, ssgi: null };
}

/** Turns every pass of `set` off. */
export function clearPlannedPasses(set: PlannedPasses): void {
  set.depthOfField = set.motionBlur = set.bloom = set.sslf = set.chromaticAberration = set.autoExposure = set.panini = false;
  set.ambientOcclusion = set.ssr = set.ssgi = null;
}

/**
 * Turns on, in `set`, each pass these settings run on this tier (`resolvePostEffects`' own rules; null or a component
 * switched off: none). It never turns one off, so a set gathers several cameras' settings. Allocates nothing.
 */
export function addPlannedPasses(set: PlannedPasses, s: PostSettings | null, tier: QualityTier): void {
  if (!s?.enabled) return;
  if (runsDepthOfField(s, tier)) set.depthOfField = true;
  if (runsMotionBlur(s, tier)) set.motionBlur = true;
  if (runsBloom(s, tier)) set.bloom = true;
  if (runsSslf(s, tier)) set.sslf = true;
  if (runsChromaticAberration(s, tier)) set.chromaticAberration = true;
  if (runsAutoExposure(s)) set.autoExposure = true;
  if (tier.postProcessing && runsPanini(s)) set.panini = true;
  if (tier.antialias === "msaa") return;
  if (runsAmbientOcclusion(s, tier)) set.ambientOcclusion = tier.ambientOcclusion as AOQuality;
  if (runsSsr(s, tier)) set.ssr = tier.ssr as SSRQuality;
  if (runsSsgi(s, tier)) set.ssgi = tier.ssgi as SSGIQuality;
}

// Whether an enabled component's settings run each of those passes on a tier: one rule each, for `resolvePostEffects`
// (the camera's values) and `addPlannedPasses` (which passes a view's graph has).
const runsAutoExposure = (s: PostSettings): boolean => s.exposureMode === "automatic";
const runsBloom = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.bloom && s.bloom;
const runsDepthOfField = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.depthOfField && s.depthOfField;
const runsChromaticAberration = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && s.chromaticAberration;
const runsMotionBlur = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.motionBlur && s.motionBlur && s.motionBlurIntensity > 0;
export const runsAmbientOcclusion = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.ambientOcclusion !== "off" && s.ambientOcclusion;
const runsSsr = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.ssr !== "off" && s.screenSpaceReflections && s.ssrIntensity > 0;
const runsSsgi = (s: PostSettings, tier: QualityTier): boolean => tier.postProcessing && tier.ssgi !== "off" && s.screenSpaceGI && s.ssgiIntensity > 0;
/** ADR 0785 §4.4: Panini when asked with a distance above 0 (where the tier allows post-processing). */
const runsPanini = (s: PostSettings): boolean => !!s.panini && unit(s.paniniDistance, 1) > 0;
/** ADR 0785 §4.3: written into bloom, so only where bloom runs and the tier allows it; asked with an intensity above 0. */
const runsSslf = (s: PostSettings, tier: QualityTier): boolean => runsBloom(s, tier) && tier.screenSpaceLensFlare && !!s.screenSpaceLensFlare && multiplier(s.sslfIntensity, 1) > 0;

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
  const autoExposure = on && runsAutoExposure(s!) ? autoExposureOf(s!) : null;
  const exposure = finishExposure(s);
  const post = on && tier.postProcessing;
  const temperature = finiteOr(s?.temperature, 0), tint = finiteOr(s?.tint, 0);
  const grading = post && (s!.brightness !== 0 || s!.contrast !== 0 || s!.saturation !== 0 || s!.hue !== 0 || temperature !== 0 || tint !== 0);
  const effects: PostEffects = {
    toneMapping,
    exposure,
    autoExposure,
    antialias: orthographic && tier.antialias === "taa" ? "smaa" : tier.antialias,
    bloom: on && runsBloom(s!, tier) ? { intensity: s!.bloomIntensity, threshold: s!.bloomThreshold, radius: s!.bloomRadius } : null,
    ambientOcclusion: on && runsAmbientOcclusion(s!, tier) ? { intensity: s!.aoIntensity, radius: s!.aoRadius, quality: tier.ambientOcclusion as AOQuality } : null,
    colorGrading: grading ? { brightness: s!.brightness, contrast: s!.contrast, saturation: s!.saturation, hue: s!.hue, temperature, tint } : null,
    lut: post && s!.lut && s!.lutIntensity > 0 ? { path: s!.lut, intensity: Math.min(1, s!.lutIntensity) } : null,
    vignette: post && s!.vignette ? { darkness: s!.vignetteDarkness, offset: s!.vignetteOffset } : null,
    depthOfField: on && runsDepthOfField(s!, tier) ? { focusDistance: s!.focusDistance, focusRange: s!.focusRange, bokehScale: s!.bokehScale } : null,
    chromaticAberration: on && runsChromaticAberration(s!, tier) ? { amount: s!.chromaticAberrationAmount } : null,
    motionBlur: on && runsMotionBlur(s!, tier) ? { intensity: Math.min(1, s!.motionBlurIntensity), samples: motionBlurSamples(s!.motionBlurSamples) } : null,
    ssr: on && runsSsr(s!, tier) ? { intensity: s!.ssrIntensity, maxDistance: positive(s!.ssrMaxDistance, 50), thickness: positive(s!.ssrThickness, 0.5), quality: tier.ssr as SSRQuality } : null,
    ssgi: on && runsSsgi(s!, tier) ? { intensity: s!.ssgiIntensity, radius: positive(s!.ssgiRadius, 5), quality: tier.ssgi as SSGIQuality } : null,
    sharpening: sharpeningOf(on ? s : null),
    panini: post ? paniniOf(s!) : null,
    filmGrain: post ? filmGrainOf(s!) : null,
    sslf: null,
  };
  effects.sslf = on && runsSslf(s!, tier) ? sslfOf(s!) : null;
  const anyEffect = !!(effects.bloom || effects.ambientOcclusion || effects.colorGrading || effects.lut || effects.vignette || effects.depthOfField || effects.chromaticAberration || effects.motionBlur || effects.ssr || effects.ssgi || effects.panini || effects.filmGrain);
  const needsComposer = (post && anyEffect) || !!autoExposure || effects.antialias === "smaa" || effects.antialias === "fxaa" || effects.antialias === "taa";
  return { composer: needsComposer ? effects : null, toneMapping, exposure };
}

/**
 * The finish pass's exposure multiplier for a camera with these settings (null: no PostProcessing component, or one
 * not enabled): {@link resolvePostEffects}' `exposure`, without its allocations, for a writer that reads it every frame
 * (the core frame's view rows). 1 without settings.
 */
export function finishExposure(s: PostSettings | null): number {
  return s?.enabled ? exposureOf(s, s.exposureMode ?? "manual") : 1;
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

/** A finite number held to 0–1, else `fallback`. */
function unit(n: number | undefined, fallback: number): number {
  return Math.min(1, Math.max(0, finiteOr(n, fallback)));
}

/** A finite multiplier of at least 0, else `fallback`. */
function multiplier(n: number | undefined, fallback: number): number {
  return Math.max(0, finiteOr(n, fallback));
}

/** ADR 0785 §4.4: Panini when asked, with a strength above 0 (HDRP's Distance; 0 is no change). */
function paniniOf(s: PostSettings): PostEffects["panini"] {
  return runsPanini(s) ? { distance: unit(s.paniniDistance, 1), cropToFit: unit(s.paniniCropToFit, 1) } : null;
}

/** ADR 0785 §4.5: grain when a type is picked with an intensity above 0; `custom` also needs its texture. */
function filmGrainOf(s: PostSettings): PostEffects["filmGrain"] {
  const type = s.filmGrain;
  if (type !== "fine" && type !== "medium" && type !== "large" && type !== "custom") return null;
  const texture = s.filmGrainTexture ?? "";
  if (type === "custom" && !texture) return null;
  const intensity = unit(s.filmGrainIntensity, FILM_GRAIN_DEFAULT_INTENSITY);
  if (intensity <= 0) return null;
  return { type, texture: type === "custom" ? texture : "", intensity, response: unit(s.filmGrainResponse, FILM_GRAIN_DEFAULT_RESPONSE) };
}

/** sRGB (0–1) to linear by the backend's 2.2 gamma (Babylon's `ToLinearSpace`, as the materials' colours). */
const toLinear = (c: number | undefined): number => Math.pow(Math.max(0, finiteOr(c, 1)), 2.2);

/** ADR 0785 §4.3: screen-space lens flare when asked with an intensity above 0. */
function sslfOf(s: PostSettings): PostEffects["sslf"] {
  if (!s.screenSpaceLensFlare) return null;
  const intensity = multiplier(s.sslfIntensity, 1);
  if (intensity <= 0) return null;
  const t = s.sslfTint;
  return {
    intensity,
    tint: [toLinear(t?.r), toLinear(t?.g), toLinear(t?.b)],
    regular: multiplier(s.sslfRegular, 1),
    reversed: multiplier(s.sslfReversed, 1),
    warped: multiplier(s.sslfWarped, 1),
    streaks: multiplier(s.sslfStreaks, 1),
    streakLength: unit(s.sslfStreakLength, 0.5),
    streakAngle: finiteOr(s.sslfStreakAngle, 0),
    streakThreshold: unit(s.sslfStreakThreshold, 0.25),
    chromaticAberration: unit(s.sslfChromaticAberration, 0),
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

/** Which camera asks for upscaling (ADR 0780 §1.7): what decides it besides its effects and the tier. */
export interface UpscaleCamera {
  /** The editor's scene view (moved by hand: its history resets every navigation step). */
  readonly sceneView: boolean;
  /** A render-texture camera (ADR 0109): its texture is the output. */
  readonly renderTexture: boolean;
  /**
   * The camera's image is composited by its alpha (drawn over the cameras before it without a clear, or over the scene
   * view's backdrop). The upscaler's output alpha is 1, so such a camera keeps the TAA resolve, which carries alpha.
   */
  readonly composited: boolean;
}

/** Every request there is, made once: resolving one each frame allocates nothing. */
const REQUESTS = new Map<string, UpscaleRequest>(UPSCALE_MODES.flatMap((mode) => [false, true].map((dynamic) => [`${mode}/${dynamic}`, Object.freeze({ mode, dynamic })] as const)));
const request = (mode: UpscaleMode, dynamic: boolean): UpscaleRequest => REQUESTS.get(`${mode}/${dynamic}`)!;

/**
 * What a camera asks of the temporal upscaler (ADR 0780 §1.7), or null: its effects don't resolve with TAA, or it keeps
 * TAA's resolve because its alpha is composited. A `taa` camera upscales at Native AA at least:
 * - the editor's scene view and render-texture cameras: Native AA, without dynamic resolution;
 * - every other camera: the player's override (`Graphics.upscaling`; null follows the tier) or the tier's mode, with the
 *   tier's dynamic resolution.
 *
 * Pure and allocation-free (the requests are shared constants).
 */
export function resolveUpscale(effects: PostEffects | null, tier: QualityTier, override: UpscaleMode | null, camera: UpscaleCamera): UpscaleRequest | null {
  if (effects?.antialias !== "taa" || camera.composited) return null;
  if (camera.sceneView || camera.renderTexture) return request("nativeAA", false);
  return request(upscaleModeOf(tier, override), !!tier.dynamicResolution);
}

/** The upscaling a tier draws with: the player's choice (`override`) where there is one, else the tier's own. */
export function upscaleModeOf(tier: QualityTier, override: UpscaleMode | null): UpscaleMode {
  return override !== null && UPSCALE_MODES.includes(override) ? override : UPSCALE_MODES.includes(tier.upscaling) ? tier.upscaling : "nativeAA";
}
