/**
 * The surface a built-in material asset draws with (ADR 0779 §3, 0764), renderer-neutrally: one rule for the renderer
 * that builds the material (`babylon/builtinMaterials.ts`) and for the parts that only need to know its queue, such as
 * occlusion culling's opacity test (`visibility/occlusion/occluders.ts`). Not public API.
 */
import type { MaterialSettings } from "../scene/material";
import type { Surface } from "./renderQueue";
import { resolveSurface, surfaceRule, type SurfaceRule } from "./surfaceRules";

/**
 * The surface rule a built-in material asset authors: its `alphaMode` with its blend, depth prepass, priority and
 * reactive value (ADR 0780 §1.4); hair is always `cutout` (ADR 0691 §3), whatever `alphaMode` says.
 */
export function materialAssetRule(settings: MaterialSettings): SurfaceRule {
  return surfaceRule(settings.shader === "hair" ? "cutout" : settings.alphaMode, settings.blendMode, settings.depthPrepass, settings.renderPriority, settings.backThenFront, settings.reactive);
}

/** Whether a material asset is thin glass (ADR 0764): the physical shader with some transmission (hair's is its glow). */
export const materialAssetIsGlass = (settings: MaterialSettings): boolean => settings.shader === "physical" && settings.transmission > 0;

/** The surface a built-in material asset resolves to as authored: glass blends and is transmissive whatever its rule says. */
export function materialAssetSurface(settings: MaterialSettings): Surface {
  return resolveSurface(materialAssetRule(settings), { alpha: settings.color.a, glass: materialAssetIsGlass(settings) });
}
