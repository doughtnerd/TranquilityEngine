/**
 * How much water interaction a World gets (ADR 0657 §4): a surface's `interaction` setting, read against the active
 * graphics tier's `water` quality. Plain data, no World or renderer: the water's render feature asks it once a frame.
 */
import { WATER_QUALITIES, WATER_QUALITY, type WaterQuality, type WaterQualityLimits } from "../../core/graphics";

/** A `WaterSurface`'s `interaction`: the tier's water quality ("auto"), none, or a fixed quality. */
export type WaterInteraction = "auto" | "off" | WaterQuality;
export const WATER_INTERACTIONS: readonly WaterInteraction[] = ["auto", "off", "low", "medium", "high"];

/** Each quality's limits without far wakes (a surface with `farWakes` off), made once so callers get the same object each frame. */
const WITHOUT_FAR = Object.fromEntries(WATER_QUALITIES.map((q) => [q, Object.freeze({ ...WATER_QUALITY[q], farWakes: 0 })])) as Record<WaterQuality, WaterQualityLimits>;

/**
 * The limits a surface's `interaction` gives on a tier whose water quality is `tierWater`: null for "off" (no field,
 * trails, spray or contact foam), the tier's for "auto", else the named quality's. A value that isn't one of the
 * choices (old scene data, a script) counts as "auto". `farWakes` false (the surface's setting) sets `farWakes` to 0.
 * The same inputs always give the same object.
 */
export function waterLimits(interaction: WaterInteraction | string, tierWater: WaterQuality, farWakes = true): WaterQualityLimits | null {
  if (interaction === "off") return null;
  const named: WaterQuality = interaction === "low" || interaction === "medium" || interaction === "high" ? interaction : WATER_QUALITY[tierWater] ? tierWater : "high";
  return farWakes ? WATER_QUALITY[named] : WITHOUT_FAR[named];
}
