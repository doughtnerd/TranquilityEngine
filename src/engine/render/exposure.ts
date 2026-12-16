/**
 * The renderer-neutral rules of ADR 0686: exposure from a physical camera (EV100), the automatic-exposure histogram's
 * bins and percentile average, the eye-adaptation step, and physical light units turned into the shader's scale.
 * Pure and allocation-free, so the Babylon passes (`babylon/autoExposure.ts`, `babylon/lighting.ts`) only run them,
 * and every rule is unit-tested here. The GPU passes repeat the histogram and adaptation maths in their shaders.
 *
 * Scales: the shader's light scale is Babylon's photometric one (a directional light's intensity is lux, a point or
 * spot light's candela, an area light's nits), so `legacy` values read as those units and a scene's colour buffer is
 * luminance in nits. EV100 is the exposure value at ISO 100; Frostbite's formulation (Lagarde & de Rousiers 2014).
 */
import { areaShapeArea, type AreaShape } from "./lights/areaShapeArea";

/** The number of bins in automatic exposure's luminance histogram. */
export const EXPOSURE_HISTOGRAM_BINS = 64;

/** log2(100 / 12.5): luminance (nits) to EV100 with a reflected-light meter's calibration constant K = 12.5. */
export const LUMINANCE_EV100_OFFSET = 3;

/**
 * EV100 of a camera: log2(N² / t · 100 / S) for aperture `aperture` (f-number N), shutter `shutterSpeed` (t, seconds)
 * and sensitivity `iso` (S). f/16, 1/100 s, ISO 100 (the sunny 16 rule) is about 14.6. Non-positive or non-finite
 * inputs read as those defaults.
 */
export function ev100FromCamera(aperture: number, shutterSpeed: number, iso: number): number {
  const n = aperture > 0 && Number.isFinite(aperture) ? aperture : 16;
  const t = shutterSpeed > 0 && Number.isFinite(shutterSpeed) ? shutterSpeed : 0.01;
  const s = iso > 0 && Number.isFinite(iso) ? iso : 100;
  return Math.log2(((n * n) / t) * (100 / s));
}

/** The exposure multiplier for an EV100: 1 / (1.2 · 2^EV100), the luminance that saturates the sensor being 1.2 · 2^EV100. */
export function exposureFromEv100(ev100: number): number {
  return 1 / (1.2 * 2 ** ev100);
}

/** The EV100 a reflected-light meter reads for a luminance in nits (non-positive luminance reads as 1e-6 nits). */
export function ev100FromLuminance(luminance: number): number {
  return Math.log2(Math.max(luminance, 1e-6)) + LUMINANCE_EV100_OFFSET;
}

/** The histogram bin (0 to `bins` - 1) an EV100 falls in, the range `minEv`..`maxEv` split evenly (outside it: the end bins). */
export function histogramBin(ev100: number, minEv: number, maxEv: number, bins = EXPOSURE_HISTOGRAM_BINS): number {
  const span = maxEv - minEv;
  if (!(span > 0)) return 0;
  const b = Math.floor(((ev100 - minEv) / span) * bins);
  return b < 0 ? 0 : b >= bins ? bins - 1 : b;
}

/** The EV100 at the centre of a histogram bin. */
export function histogramBinEv(bin: number, minEv: number, maxEv: number, bins = EXPOSURE_HISTOGRAM_BINS): number {
  return minEv + ((bin + 0.5) / bins) * (maxEv - minEv);
}

/**
 * The scene's EV100 from a luminance histogram (`histogram[i]` pixels, or their metering weights, in bin i over `minEv`..`maxEv`): the average of
 * the bins between the `lowPercent` and `highPercent` percentiles (0 to 100), a bin cut by a percentile counting only
 * its share inside. A bright sky or a lamp above the high percentile, or deep shadow below the low one, leaves it alone.
 * An empty histogram (or an empty band) returns `fallback`.
 */
export function percentileAverageEv(histogram: ArrayLike<number>, minEv: number, maxEv: number, lowPercent: number, highPercent: number, fallback: number): number {
  const bins = histogram.length;
  let total = 0;
  for (let i = 0; i < bins; i++) total += Math.max(0, histogram[i]);
  if (!(total > 0)) return fallback;
  const lo = clampPercent(Math.min(lowPercent, highPercent)) * 0.01 * total;
  const hi = clampPercent(Math.max(lowPercent, highPercent)) * 0.01 * total;
  let below = 0, sum = 0, weight = 0;
  for (let i = 0; i < bins; i++) {
    const count = Math.max(0, histogram[i]);
    const start = below, end = below + count;
    below = end;
    const inside = Math.min(end, hi) - Math.max(start, lo);
    if (inside > 0) {
      sum += inside * histogramBinEv(i, minEv, maxEv, bins);
      weight += inside;
    }
  }
  return weight > 0 ? sum / weight : fallback;
}

/**
 * How automatic exposure weights the pixels it meters (ADR 0722): `average` counts every pixel the same;
 * `centerWeighted` (the default, as HDRP's) counts a pixel less the farther it is from the centre of the screen, so a
 * bright sky at the top or a dark frame edge sways the exposure less than what the camera looks at.
 */
export type MeteringMode = "average" | "centerWeighted";

/** The `exposureRange.z` / shader code of a metering mode. */
export const METERING_MODE_CODE: Readonly<Record<MeteringMode, number>> = Object.freeze({ average: 0, centerWeighted: 1 });

/**
 * A pixel's weight in the metering (ADR 0722), at screen position `u`, `v` (0 to 1) on a screen `aspect` (width /
 * height) wide. `average`: 1 everywhere. `centerWeighted` (HDRP's): 1 at the centre, falling off linearly with the
 * distance in pixels over half the screen's width plus height, to about 0.28 in a 16:9 screen's corners.
 */
export function meteringWeight(u: number, v: number, aspect: number, mode: MeteringMode): number {
  if (mode !== "centerWeighted") return 1;
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const d = Math.hypot((u - 0.5) * a, v - 0.5) / (0.5 * (a + 1));
  return 1 - Math.min(1, Math.max(0, d));
}

/**
 * One step of eye adaptation: from the adapted EV100 `current` toward `target` over `dt` seconds, at most `speedUp`
 * EV per second toward a brighter scene (a higher EV) and `speedDown` toward a darker one; never past the target. A
 * non-positive speed (or a non-finite current value) jumps straight there.
 */
export function adaptEv(current: number, target: number, dt: number, speedUp: number, speedDown: number): number {
  if (!Number.isFinite(current)) return target;
  const diff = target - current;
  const speed = diff > 0 ? speedUp : speedDown;
  if (!(speed > 0)) return target;
  const step = speed * Math.max(0, dt);
  return Math.abs(diff) <= step ? target : current + Math.sign(diff) * step;
}

/** A Light's unit (ADR 0686). */
export type LightUnit = "legacy" | "lux" | "lumen" | "candela" | "nits";

/** The Light types a unit applies to; any other pairing reads as `legacy`. */
const UNIT_TYPES: Record<Exclude<LightUnit, "legacy">, readonly string[]> = {
  lux: ["directional"],
  lumen: ["point", "spot", "area"],
  candela: ["point", "spot"],
  nits: ["area"],
};

/** The unit a light of `type` is drawn in: `unit` where it applies to the type (lux: directional; lumen or candela: point and spot; lumen or nits: area), else `legacy`. */
export function effectiveLightUnit(type: string, unit: LightUnit): LightUnit {
  return unit !== "legacy" && UNIT_TYPES[unit]?.includes(type) ? unit : "legacy";
}

/**
 * The factor that turns a Light's `intensity` in `unit` into the shader's scale (Babylon's photometric scale: lux,
 * candela, nits). Lux, candela and nits are that scale already (1); lumen spreads a point or spot light's power over
 * the whole sphere (1 / 4π, as Babylon's luminous-power mode and Unreal do) and an area light's over its rectangle as a
 * Lambertian emitter (1 / (π · width · height)). `legacy`, and a unit that doesn't apply to the type, is 1.
 */
export function lightIntensityScale(type: string, unit: LightUnit, width = 1, height = 1, shape: AreaShape = "rectangle"): number {
  if (effectiveLightUnit(type, unit) !== "lumen") return 1;
  if (type !== "area") return 1 / (4 * Math.PI);
  // ADR 0785 §3: lumens spread over the shape's own emitting area (a disc is π/4 of its box; a tube is its side and ends).
  const area = Math.abs(areaShapeArea(shape, width, height));
  return area > 0 && Number.isFinite(area) ? 1 / (Math.PI * area) : 1;
}

/**
 * Whether a set of lights mixes `legacy` lights with lights in physical units (each by its effective unit; ambient
 * lights are always legacy and don't count): such a World is easy to misbalance, so the Inspector warns.
 */
export function mixesLightUnits(lights: Iterable<{ readonly type: string; readonly unit: LightUnit }>): boolean {
  let legacy = false, physical = false;
  for (const l of lights) {
    if (l.type === "ambient") continue;
    if (effectiveLightUnit(l.type, l.unit) === "legacy") legacy = true;
    else physical = true;
    if (legacy && physical) return true;
  }
  return false;
}

function clampPercent(p: number): number {
  return Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : 0;
}
