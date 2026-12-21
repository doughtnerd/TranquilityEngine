/**
 * The World's Fog as the sky sees it (`SkyFrame.fog`, ADR 0071, 0701, 0729): its linear colour (lit by the light reaching
 * the fog for a lit Fog), how much of the sky it covers, and its height fog's density at the eye. One rule for the drawn
 * sky, the sky's environment bake and a lightmap bake's sky (ADR 0809), so all three fog it alike.
 */
import { srgbToLinear } from "../../core/colorSpace";
import type { Fog } from "../components";
import type { SkyFrame } from "./skyUniforms";

type SkyFogInput = Pick<Fog, "color" | "colorMode" | "affectsSkybox" | "skyboxFog" | "heightFog" | "heightFogDensity" | "heightFogBase" | "heightFogFalloff">;

/**
 * The sky's fog for `fog` (null: none), seen from `eyeHeight` metres (the World's y; null: the height fog's base).
 * `light` is the light reaching the fog (`fogLight`, linear rgb), which a lit Fog's colour tints; unused by a constant one.
 * `share` is how much of the height fog's density the view keeps (ADR 0814: a camera in an IndoorFog), 1 for a bake.
 */
export function skyFog(fog: SkyFogInput | null, light: ArrayLike<number> | null, eyeHeight: number | null, share = 1): SkyFrame["fog"] {
  if (!fog) return null;
  const lit = fog.colorMode === "lit" && light ? light : null;
  const above = (eyeHeight ?? fog.heightFogBase) - fog.heightFogBase;
  return {
    color: [srgbToLinear(fog.color.r) * (lit?.[0] ?? 1), srgbToLinear(fog.color.g) * (lit?.[1] ?? 1), srgbToLinear(fog.color.b) * (lit?.[2] ?? 1)],
    amount: fog.affectsSkybox ? Math.min(1, Math.max(0, fog.skyboxFog)) : 0,
    lit: !!lit,
    // ADR 0729: height fog fogs the sky by its optical depth from the eye.
    height: fog.heightFog ? { density: Math.max(0, fog.heightFogDensity) * share * Math.exp(-Math.max(0, fog.heightFogFalloff) * above), falloff: fog.heightFogFalloff } : null,
  };
}

/** Whether two sky fogs differ by more than `tolerance` (relative) in any number: a sky baked with one needs a rebake for the other. */
export function skyFogChanged(a: SkyFrame["fog"], b: SkyFrame["fog"], tolerance = 0.01): boolean {
  if (!a || !b) return a !== b;
  const far = (x: number, y: number) => Math.abs(x - y) > tolerance * Math.max(Math.abs(x), Math.abs(y), 1e-6);
  if (a.lit !== b.lit || far(a.amount, b.amount)) return true;
  for (let i = 0; i < 3; i++) if (far(a.color[i]!, b.color[i]!)) return true;
  const ha = a.height, hb = b.height;
  if (!ha || !hb) return !ha !== !hb;
  return far(ha.density, hb.density) || far(ha.falloff, hb.falloff);
}
