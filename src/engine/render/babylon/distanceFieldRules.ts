/**
 * Whether the global distance field runs this frame, and at what size (ADR 0784 §9, T19): only on WebGPU, when the
 * tier's `globalIllumination` isn't `off`, or when a debug view asks for the field (then at the smallest size GI or
 * many lights would use). 0783's many lights with GI off will need it too (its T31): until that wave the field doesn't
 * run for them alone. No Babylon. Internal: not public API.
 */
import type { QualityTier } from "../../core/graphics";
import { giRules, type FieldRules } from "../gi/giRules";

// The two contexts the field asks about (made once: this runs every frame).
const WITH_MANY_LIGHTS = { webgpu: true, manyLights: true, indirectLighting: "auto" } as const;
const WITHOUT_MANY_LIGHTS = { webgpu: true, manyLights: false, indirectLighting: "auto" } as const;

/** The field's rules this frame, or null: it doesn't run. */
export function distanceFieldRules(tier: Pick<QualityTier, "globalIllumination" | "tracedReflections" | "manyLights">, webgpu: boolean, fieldView: boolean): FieldRules | null {
  if (!webgpu) return null;
  const context = tier.manyLights !== "off" ? WITH_MANY_LIGHTS : WITHOUT_MANY_LIGHTS;
  const rules = giRules(tier.globalIllumination, tier.tracedReflections, context);
  if (rules.globalIllumination !== "off") return rules.field;
  if (!fieldView) return null;
  return rules.field ?? giRules("low", "off", context).field;
}
