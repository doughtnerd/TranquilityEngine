/**
 * Which directional lights get cascaded shadow maps, and the tier's constants for them: the renderer-neutral rules both
 * the Babylon backend (`babylon/lighting.ts`, `babylon/shadowPasses.ts`) and the render core's frame
 * (`core/frame/lightRows.ts`, `core/CoreHost.ts`' frame settings) apply, so the two paths pick the same lights and write
 * the same numbers (ADR 0110, 0710, 0834). Imports nothing of any renderer.
 */
import type { ShadowQuality } from "../../core/graphics";

/** The cascades' split blend (Babylon's `CascadedShadowGenerator.lambda`): 1 logarithmic splits, towards 0 uniform. */
export const CASCADE_LAMBDA = 0.8;

/** The share of a cascade blended into the next at its far end (`cascadeBlendPercentage`). */
export const CASCADE_BLEND = 0.1;

/**
 * ADR 0710: the smallest radius over distance from the camera a caster needs to cast a sun shadow, per shadow quality:
 * Unreal's `r.Shadow.RadiusThreshold` at each of its shadow scalability levels (Low 0.06 to Epic 0.01).
 */
export const SMALL_CASTER: Record<ShadowQuality, number> = { off: 0, low: 0.06, medium: 0.04, high: 0.02, ultra: 0.01 };

/** WebGPU's guaranteed number of values between shader stages (`maxInterStageShaderVariables`). */
export const MIN_STAGE_VARIABLES = 16;

/** Most directional lights that may have cascades, and cascades a light may have. */
export const CASCADED_LIGHTS_MAX = 4;

/**
 * How many lights may have cascades: the tier's `cascadedLights` (1 to 4), but one on a device at WebGPU's minimum of
 * 16 values between shader stages (`maxStageVariables`; each cascaded light passes two more, and a material past the
 * device's limit fails to compile). A host that does not know its device's limit passes `Infinity`.
 */
export function cascadedLightLimit(wanted: number, maxStageVariables: number): number {
  return maxStageVariables <= MIN_STAGE_VARIABLES ? 1 : Math.max(1, Math.min(CASCADED_LIGHTS_MAX, wanted));
}

/** What the rule reads of a light. */
export interface CascadeCandidate {
  readonly type: string;
  readonly castShadows: boolean;
  readonly isActiveAndEnabled: boolean;
}

/**
 * The lights that get cascades: the first `limit` directional lights that cast shadows and are on, in the World's
 * order (`lights`), pushed into `out` (a `Refill` the caller has begun: `count` is how many it holds). Call only on a
 * tier with shadows and more than one cascade; otherwise no light has cascades. Allocates nothing.
 */
export function pickCascadedLights<T extends CascadeCandidate>(lights: readonly T[], limit: number, out: { push(item: T): unknown; readonly count: number }): void {
  for (let i = 0; i < lights.length; i++) {
    if (out.count >= limit) break;
    const l = lights[i]!;
    if (l.type === "directional" && l.castShadows && l.isActiveAndEnabled) out.push(l);
  }
}
