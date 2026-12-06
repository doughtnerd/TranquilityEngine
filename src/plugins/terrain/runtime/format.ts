/**
 * The terrain asset format (ADR 0689 §2): `*.terrain.json` (`myco.terrain@1`). Plain data, renderer-neutral: the
 * terrain's world size, its height range, the 16-bit heightmap png, up to eight splat layers and the RGBA splat pngs
 * that weigh them (four layers per png).
 *
 * Parsing is lenient like the other JSON assets: a bad or missing value reads as its default and is reported as a
 * problem, never thrown; only a file that isn't a terrain at all (a wrong header) is an error.
 */
import { parseHex } from "../../../engine/core/colorSpace";
import { checkFormat } from "../../../engine/core/formatHeader";
import { formatJson } from "../../../engine/core/jsonText";

export const TERRAIN_FORMAT = "myco.terrain@1";

/** The most splat layers a terrain blends (two RGBA splat maps). */
export const MAX_TERRAIN_LAYERS = 8;
/** Layers per splat png (its R, G, B and A). */
export const LAYERS_PER_SPLAT = 4;
/** The smallest and largest heightmap resolution a terrain takes: 2ⁿ+1 samples a side (ADR 0689: 513–4097; smaller ones for tests and sketches). */
export const MIN_HEIGHTMAP_RESOLUTION = 33;
export const MAX_HEIGHTMAP_RESOLUTION = 4097;
/** A new terrain's heightmap and splat resolution. */
export const DEFAULT_HEIGHTMAP_RESOLUTION = 513;

/** One splat layer: a material's maps and how often they repeat. */
export interface TerrainLayer {
  /** Its colour texture (`asset:` reference), or "" for the tint alone. */
  albedo: string;
  /** Its tangent-space normal map, or "" for none. */
  normal: string;
  /** Its height mask (greyscale: higher shows through where layers meet, ADR 0689 "height-blended"), or "" for none. */
  mask: string;
  /** Metres one repeat of its textures covers. */
  tiling: number;
  /** `#rrggbb` sRGB: multiplies the albedo (the whole colour without one). */
  tint: string;
}

export interface TerrainSettings {
  /** The terrain's extent in metres along its node's x and z. */
  size: [number, number];
  /** Metres between the heightmap's lowest (0) and highest (65535) value. */
  height: number;
  /** The 16-bit greyscale heightmap png (`asset:` reference); "" draws flat ground until one is painted or imported. */
  heightmap: string;
  /** Splat pngs (RGBA8), four layers each; missing ones weigh nothing (the first layer covers what nothing else does). */
  splat: string[];
  layers: TerrainLayer[];
  /** Degrees: slopes steeper than this sample their layers triplanar (no stretching on cliffs). */
  triplanarAngle: number;
}

export interface TerrainProblem {
  severity: "error" | "warning";
  message: string;
}

/** Whether `n` is a heightmap resolution a terrain takes: 2ⁿ+1 between the limits. */
export function isTerrainResolution(n: number): boolean {
  if (!Number.isInteger(n) || n < MIN_HEIGHTMAP_RESOLUTION || n > MAX_HEIGHTMAP_RESOLUTION) return false;
  const cells = n - 1;
  return (cells & (cells - 1)) === 0;
}

/** A layer as a new one reads. */
export function defaultTerrainLayer(): TerrainLayer {
  return { albedo: "", normal: "", mask: "", tiling: 10, tint: "#7f8f5a" };
}

/** A new terrain's settings: 512 m square, 200 m high, flat, one grassy layer. */
export function defaultTerrainSettings(): TerrainSettings {
  return { size: [512, 512], height: 200, heightmap: "", splat: [], layers: [defaultTerrainLayer()], triplanarAngle: 45 };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** A terrain file's JSON to settings, with what was wrong in it. */
export function parseTerrain(input: unknown, path = "terrain"): { settings: TerrainSettings; problems: TerrainProblem[] } {
  const settings = defaultTerrainSettings();
  const problems: TerrainProblem[] = [];
  const warn = (key: string, why: string) => problems.push({ severity: "warning", message: `${path}: ${key} ${why}; using the default.` });
  const header = checkFormat(input, TERRAIN_FORMAT, path);
  if (!header.ok) {
    problems.push({ severity: "error", message: header.message });
    return { settings, problems };
  }
  if (header.warning) problems.push({ severity: "warning", message: header.warning });
  const raw = header.fields;

  if (raw.size !== undefined) {
    const s = raw.size;
    if (positive(s)) settings.size = [s, s];
    else if (Array.isArray(s) && s.length === 2 && positive(s[0]) && positive(s[1])) settings.size = [s[0], s[1]];
    else warn("size", "should be two positive numbers of metres");
  }
  if (raw.height !== undefined) {
    if (positive(raw.height)) settings.height = raw.height;
    else warn("height", "should be a positive number of metres");
  }
  if (raw.heightmap !== undefined) {
    if (typeof raw.heightmap === "string") settings.heightmap = raw.heightmap;
    else warn("heightmap", "should be a png reference");
  }
  if (raw.splat !== undefined) {
    if (Array.isArray(raw.splat) && raw.splat.every((s) => typeof s === "string")) {
      settings.splat = (raw.splat as string[]).slice(0, MAX_TERRAIN_LAYERS / LAYERS_PER_SPLAT);
      if (raw.splat.length > settings.splat.length) problems.push({ severity: "warning", message: `${path}: only the first ${settings.splat.length} splat maps are read.` });
    } else warn("splat", "should be a list of png references");
  }
  if (raw.layers !== undefined) {
    if (Array.isArray(raw.layers)) {
      settings.layers = raw.layers.slice(0, MAX_TERRAIN_LAYERS).map((l, i) => parseLayer(l, `layers[${i}]`, warn));
      if (raw.layers.length > MAX_TERRAIN_LAYERS) problems.push({ severity: "warning", message: `${path}: only the first ${MAX_TERRAIN_LAYERS} layers are drawn.` });
    } else warn("layers", "should be a list");
  }
  if (raw.triplanarAngle !== undefined) {
    const a = raw.triplanarAngle;
    if (typeof a === "number" && a >= 0 && a <= 90) settings.triplanarAngle = a;
    else warn("triplanarAngle", "should be degrees between 0 and 90");
  }
  return { settings, problems };
}

function parseLayer(raw: unknown, where: string, warn: (key: string, why: string) => void): TerrainLayer {
  const layer = defaultTerrainLayer();
  if (!isRecord(raw)) {
    warn(where, "should be an object");
    return layer;
  }
  for (const key of ["albedo", "normal", "mask"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "string") layer[key] = v;
    else warn(`${where}.${key}`, "should be a texture reference");
  }
  if (raw.tiling !== undefined) {
    if (positive(raw.tiling)) layer.tiling = raw.tiling;
    else warn(`${where}.tiling`, "should be a positive number of metres");
  }
  if (raw.tint !== undefined) {
    if (typeof raw.tint === "string" && parseHex(raw.tint)) layer.tint = raw.tint;
    else warn(`${where}.tint`, "should be a #rrggbb colour");
  }
  return layer;
}

/** The file text for terrain settings: the header first, stable key order, through `formatJson`. */
export function formatTerrain(settings: TerrainSettings): string {
  return formatJson(
    {
      format: TERRAIN_FORMAT,
      size: settings.size,
      height: settings.height,
      heightmap: settings.heightmap,
      splat: settings.splat,
      layers: settings.layers.map((l) => ({ albedo: l.albedo, normal: l.normal, mask: l.mask, tiling: l.tiling, tint: l.tint })),
      triplanarAngle: settings.triplanarAngle,
    },
    { inlineArrays: "scalars" },
  );
}
