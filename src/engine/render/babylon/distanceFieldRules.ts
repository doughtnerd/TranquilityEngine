/**
 * Whether the global distance field runs this frame, and at what size (ADR 0784 §9, T19): only on WebGPU, when the
 * tier's `globalIllumination` isn't `off` for the scene, or when a debug view asks for the field (then at the smallest
 * size GI or many lights would use). A scene whose `Environment.indirectLighting` is `baked` turns GI off (§8). 0783's
 * many lights with GI off will need it too (its T31): until that wave the field doesn't run for them alone. No Babylon.
 * Internal: not public API.
 */
import type { QualityTier } from "../../core/graphics";
import type { World } from "../../core/World";
import { Environment, type IndirectLighting } from "../components";
import { giRules, type FieldRules, type GiContext, type GiRules } from "../gi/giRules";

// The contexts the field asks about (made once: this runs every frame), by many lights on or off and the scene's
// indirect lighting.
const CONTEXTS: readonly GiContext[] = [
  { webgpu: true, manyLights: false, indirectLighting: "auto" },
  { webgpu: true, manyLights: false, indirectLighting: "baked" },
  { webgpu: true, manyLights: true, indirectLighting: "auto" },
  { webgpu: true, manyLights: true, indirectLighting: "baked" },
];
const WEBGL2: GiContext = { webgpu: false, manyLights: false, indirectLighting: "auto" };

type GiTier = Pick<QualityTier, "globalIllumination" | "tracedReflections" | "manyLights">;

/** GI at `low`: the smallest field, for a field view with GI off. */
const LOW: GiTier = { globalIllumination: "low", tracedReflections: "off", manyLights: "off" };
const LOW_WITH_MANY_LIGHTS: GiTier = { globalIllumination: "low", tracedReflections: "off", manyLights: "medium" };

/** The tier's GI rules for a scene on this device (`indirectLighting`: its Environment's; `auto` without one). */
export function sceneGiRules(tier: GiTier, webgpu: boolean, indirectLighting: IndirectLighting = "auto"): GiRules {
  const context = webgpu ? CONTEXTS[(tier.manyLights !== "off" ? 2 : 0) + (indirectLighting === "baked" ? 1 : 0)]! : WEBGL2;
  return giRules(tier.globalIllumination, tier.tracedReflections, context);
}

/** The field's rules this frame, or null: it doesn't run. */
export function distanceFieldRules(tier: GiTier, webgpu: boolean, fieldView: boolean, indirectLighting: IndirectLighting = "auto"): FieldRules | null {
  if (!webgpu) return null;
  const rules = sceneGiRules(tier, true, indirectLighting);
  if (rules.globalIllumination !== "off") return rules.field;
  if (!fieldView) return null;
  return rules.field ?? sceneGiRules(tier.manyLights !== "off" ? LOW_WITH_MANY_LIGHTS : LOW, true).field;
}

/** The World's indirect lighting (`Environment.indirectLighting` of its first active Environment; `auto` without one). */
export function worldIndirectLighting(world: World): IndirectLighting {
  const all = world._componentsOfType(Environment);
  for (let i = 0; i < all.length; i++) if (all[i]!.isActiveAndEnabled) return all[i]!.indirectLighting === "baked" ? "baked" : "auto";
  return "auto";
}
