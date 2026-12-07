/**
 * The renderer-neutral rules of ADR 0688's lights: which area lights get a slot per camera, which lights get a
 * contact-shadow channel, and how a Light's shadow settings become a shadow map's filter (PCSS where the tier allows
 * soft shadows, PCF otherwise), kernel and PCSS light size. The Babylon backend (`babylon/lighting.ts`, `babylon/shadowPasses.ts`) applies them.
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

/** Shadow texels a cascade's normal bias spans, by PCF kernel: its taps reach further from the pixel's own texel. */
const NORMAL_BIAS_TEXELS: Record<ShadowKernel, number> = { low: 1, medium: 1.5, high: 2 };

/**
 * A shadow cascade's normal bias in metres: the Light's own `shadowNormalBias` plus a share of the cascade's texel, so
 * the bias grows with the texel (a far cascade's texel can span ten centimetres, which no fixed bias covers: lit ground
 * shadowed itself in diagonal bands) and stays small where texels are small. `projectionScaleX` is the cascade's
 * orthographic projection's x scale (2 / width in metres); `mapSize` the shadow map's size in texels.
 */
export function cascadeNormalBias(normalBias: number, projectionScaleX: number, mapSize: number, kernel: ShadowKernel): number {
  const scale = Math.abs(projectionScaleX);
  if (!(scale > 0) || !(mapSize > 0)) return normalBias;
  return normalBias + (NORMAL_BIAS_TEXELS[kernel] * 2) / (scale * mapSize);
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

/** Most lights with contact shadows per camera (ADR 0688): one channel each of the RGBA8 mask. */
export const CONTACT_SHADOW_CHANNELS = 4;

/** Work arrays for `contactShadowChannels`, reused across frames. */
export interface ContactShadowScratch {
  readonly index: number[];
  readonly distance: number[];
  readonly chosen: number[];
}

/**
 * ADR 0688: which lights get a contact-shadow channel this frame. The candidates are the lit lights with
 * `contactShadows` on: `types[i]` and `distanceSq[i]` (to the camera) for the first `count`. `sun` is the index of the
 * World's sun among them (-1: it isn't one): it takes channel 0. The nearest point, spot and area lights take the rest,
 * up to `CONTACT_SHADOW_CHANNELS` in all, nearest first; other directional lights get none. With the tier's
 * `contactShadows` off (`enabled` false) no light gets one. Writes channel → candidate index into `out` (its length set
 * to the number of channels used, which it returns). Allocates nothing once the arrays have grown.
 */
export function contactShadowChannels(types: ArrayLike<string>, distanceSq: ArrayLike<number>, count: number, sun: number, enabled: boolean, out: number[], scratch: ContactShadowScratch): number {
  out.length = 0;
  if (!enabled) return 0;
  if (sun >= 0 && sun < count && types[sun] === "directional") out.push(sun);
  const { index, distance, chosen } = scratch;
  index.length = distance.length = 0;
  for (let i = 0; i < count; i++) {
    const t = types[i];
    if (t !== "point" && t !== "spot" && t !== "area") continue;
    index.push(i);
    distance.push(distanceSq[i]);
  }
  selectNearest(distance, index.length, CONTACT_SHADOW_CHANNELS - out.length, chosen);
  for (const c of chosen) out.push(index[c]);
  return out.length;
}
