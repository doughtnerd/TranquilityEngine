/**
 * The renderer-neutral rules of ADR 0688's lights: which area lights get a slot per camera, and how a Light's shadow
 * settings become a shadow map's filter (PCSS where the tier allows soft shadows, PCF otherwise), kernel and
 * PCSS light size. The Babylon backend (`babylon/lighting.ts`, `babylon/frameGraph.ts`) applies them.
 */

/**
 * The nearest `max` of `count` candidates, nearest first, as indices written into `out` (whose length is set to the
 * number chosen, which it returns). `distanceSq[i]` is candidate i's squared distance to the camera; ties keep the
 * lower index first. Allocates nothing once `out` has grown.
 */
export function selectNearest(distanceSq: ArrayLike<number>, count: number, max: number, out: number[]): number {
  const limit = Math.max(0, Math.min(Math.floor(max), count));
  out.length = 0;
  if (limit === 0) return 0;
  for (let i = 0; i < count; i++) {
    const d = distanceSq[i];
    if (out.length === limit && d >= distanceSq[out[limit - 1]]) continue;
    // Insert i after every chosen candidate as near or nearer (so ties keep index order), dropping the farthest.
    let j = out.length < limit ? out.length : limit - 1;
    if (out.length < limit) out.push(i);
    while (j > 0 && distanceSq[out[j - 1]] > d) {
      out[j] = out[j - 1];
      j--;
    }
    out[j] = i;
  }
  return out.length;
}

/** How a Light filters its shadow map. */
export type ShadowFilter = "pcf" | "pcss";

/** A PCF kernel: Babylon's filtering quality (1, 3×3 and 5×5 taps for PCF). */
export type ShadowKernel = "low" | "medium" | "high";

/**
 * The filter a shadow map uses: PCSS when the Light asks for it, the tier has soft shadows, and the light is
 * directional or spot. Point lights' cube maps have no PCF or PCSS in Babylon (it samples them with Poisson
 * discs), so they stay PCF.
 */
export function shadowFilterFor(quality: ShadowFilter, type: string, softShadows: boolean): ShadowFilter {
  return quality === "pcss" && softShadows && (type === "directional" || type === "spot") ? "pcss" : "pcf";
}

/** A PCF shadow's kernel from the Light's `shadowSoftness`: 0 up to 0.15 low, up to 0.6 medium (the default 0.3), above high. */
export function shadowKernel(softness: number): ShadowKernel {
  return softness < 0.15 ? "low" : softness <= 0.6 ? "medium" : "high";
}

/** The `shadowSoftness` at which a PCSS penumbra matches the light's physical size. */
const PHYSICAL_SOFTNESS = 0.3;

/** What `pcssLightSizeUV` reads of a Light. */
export interface PcssLight {
  readonly type: string;
  /** Directional: the light's angular diameter in degrees (the sun is about 0.53). */
  readonly lightSize: number;
  /** Spot and point: the emitter's radius in metres. */
  readonly sourceRadius: number;
  readonly shadowSoftness: number;
  /** Spot: the cone's full angle in degrees. */
  readonly spotAngle: number;
  /** Spot and point: the reach in metres (0 = no limit). */
  readonly range: number;
}

/**
 * A PCSS shadow's light size as a share of the shadow map (Babylon's `contactHardeningLightSizeUVRatio`): the
 * penumbra the shader draws is this times the blocker-to-receiver depth (as a share of the map's depth range).
 *
 * Directional: the shadow box is twice as deep as it is wide (`fitShadowArea`), so a light `lightSize` degrees across
 * gives `4·tan(lightSize / 2)` whatever the box's size; cascades correct it per cascade themselves. Spot: similar
 * triangles at a reference distance of a quarter of the range (at least 1 m) give `r·R / (d²·tan(angle / 2))`.
 * `shadowSoftness` scales the result, 0.3 being the light's physical size (0 hard, 1 a little over three times).
 */
export function pcssLightSizeUV(l: PcssLight): number {
  const scale = Math.max(0, Math.min(1, l.shadowSoftness)) / PHYSICAL_SOFTNESS;
  if (l.type === "directional") {
    const half = (Math.max(0, Math.min(l.lightSize, 45)) * Math.PI) / 360;
    return 4 * Math.tan(half) * scale;
  }
  const range = l.range > 0 ? l.range : 10;
  const reference = Math.max(1, range / 4);
  const half = (Math.min(Math.max(l.spotAngle, 1), 179) * Math.PI) / 360;
  return ((Math.max(0, l.sourceRadius) * range) / (reference * reference * Math.tan(half))) * scale;
}
