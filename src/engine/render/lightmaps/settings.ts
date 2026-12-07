/**
 * The scene's Lightmapping settings (ADR 0690 §5): `settings.lightmapping` in the scene file, beside `preload`. Every
 * key is optional; a missing or broken one takes its default, and a broken one is reported as a problem (lenient,
 * like every saved settings reader). `lightmapSettingsJson` writes back only what differs from the defaults, so a scene
 * that never touched the section keeps no key. Pure.
 */

/** How the runtime samples a lightmap: bilinear (smooth), or point (one texel, for a pixel-art look or debugging). */
export type LightmapFiltering = "bilinear" | "point";

export interface LightmapSettings {
  /** Lightmap texels per metre of surface (times each renderer's `lightmapScale`). */
  readonly texelsPerUnit: number;
  /** The largest atlas side, in texels: a power of two. */
  readonly maxAtlasSize: number;
  /** Paths per texel. */
  readonly samples: number;
  /** Reflections per path (0: direct light, emission and the sky only). */
  readonly bounces: number;
  /** Also bake each texel's dominant light direction (a second texture), so normal maps shade baked light. */
  readonly directional: boolean;
  /** Run the core's edge-aware denoiser. */
  readonly denoise: boolean;
  readonly filtering: LightmapFiltering;
}

export const DEFAULT_LIGHTMAP_SETTINGS: LightmapSettings = Object.freeze({
  texelsPerUnit: 20,
  maxAtlasSize: 2048,
  samples: 256,
  bounces: 3,
  directional: true,
  denoise: true,
  filtering: "bilinear",
});

/** Bounds each number is clamped to (inclusive). */
export const LIGHTMAP_SETTING_LIMITS = {
  texelsPerUnit: [0.01, 1000],
  maxAtlasSize: [32, 8192],
  samples: [1, 65536],
  bounces: [0, 16],
} as const;

const FILTERING: readonly LightmapFiltering[] = ["bilinear", "point"];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The power of two nearest `n` (ties up). */
function nearestPowerOfTwo(n: number): number {
  const lo = 2 ** Math.floor(Math.log2(n));
  return n - lo < lo * 2 - n ? lo : lo * 2;
}

/**
 * Lightmapping settings from a scene file's `settings.lightmapping` value (absent: every default). Problems name the
 * key and say which value was used instead.
 */
export function parseLightmapSettings(raw: unknown, problems: string[] = [], where = "settings.lightmapping"): LightmapSettings {
  if (raw === undefined || raw === null) return DEFAULT_LIGHTMAP_SETTINGS;
  if (!isRecord(raw)) {
    problems.push(`${where} must be an object; using the defaults.`);
    return DEFAULT_LIGHTMAP_SETTINGS;
  }
  const d = DEFAULT_LIGHTMAP_SETTINGS;
  const number = (key: keyof typeof LIGHTMAP_SETTING_LIMITS, integer: boolean): number => {
    const v = raw[key];
    if (v === undefined) return d[key];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      problems.push(`${where}.${key} must be a number; using ${d[key]}.`);
      return d[key];
    }
    const [lo, hi] = LIGHTMAP_SETTING_LIMITS[key];
    let out = Math.min(hi, Math.max(lo, integer ? Math.round(v) : v));
    if (key === "maxAtlasSize") out = Math.min(hi, Math.max(lo, nearestPowerOfTwo(out)));
    if (out !== v) problems.push(`${where}.${key} ${v} is out of range or not ${key === "maxAtlasSize" ? "a power of two" : integer ? "a whole number" : "allowed"}; using ${out}.`);
    return out;
  };
  const flag = (key: "directional" | "denoise"): boolean => {
    const v = raw[key];
    if (v === undefined) return d[key];
    if (typeof v !== "boolean") {
      problems.push(`${where}.${key} must be true or false; using ${d[key]}.`);
      return d[key];
    }
    return v;
  };
  let filtering = d.filtering;
  if (raw.filtering !== undefined) {
    if (FILTERING.includes(raw.filtering as LightmapFiltering)) filtering = raw.filtering as LightmapFiltering;
    else problems.push(`${where}.filtering must be one of ${FILTERING.join(", ")}; using ${d.filtering}.`);
  }
  return {
    texelsPerUnit: number("texelsPerUnit", false),
    maxAtlasSize: number("maxAtlasSize", true),
    samples: number("samples", true),
    bounces: number("bounces", true),
    directional: flag("directional"),
    denoise: flag("denoise"),
    filtering,
  };
}

/** The scene file's value for `settings.lightmapping`: only the keys that differ from the defaults; undefined when none does. */
export function lightmapSettingsJson(s: LightmapSettings): Partial<LightmapSettings> | undefined {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_LIGHTMAP_SETTINGS) as (keyof LightmapSettings)[]) if (s[key] !== DEFAULT_LIGHTMAP_SETTINGS[key]) out[key] = s[key];
  return Object.keys(out).length ? (out as Partial<LightmapSettings>) : undefined;
}

/** A scene file's Lightmapping settings, from its whole `settings` value (`SceneFile.settings`). */
export function sceneLightmapSettings(sceneSettings: unknown, problems: string[] = []): LightmapSettings {
  return parseLightmapSettings(isRecord(sceneSettings) ? sceneSettings.lightmapping : undefined, problems);
}

/** Whether two settings are the same (a bake's recorded settings against the scene's). */
export function sameLightmapSettings(a: LightmapSettings, b: LightmapSettings): boolean {
  return (Object.keys(DEFAULT_LIGHTMAP_SETTINGS) as (keyof LightmapSettings)[]).every((k) => a[k] === b[k]);
}
