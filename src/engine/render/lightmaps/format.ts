/**
 * The baked lightmaps file, `myco.lightmaps@1` (ADR 0690 §6): `<scene>.lightmaps/lightmaps.json`, beside the atlas
 * textures it names. It holds the settings the bake used, a hash of what the bake read (`inputHash.ts`: a scene whose
 * inputs no longer match is out of date, but still loads), every atlas, and per renderer where its charts sit.
 *
 * - `atlases[i]`: `{ width, height, light, direction? }`, the file names relative to the folder (`light-0.png`, and
 *   `dir-0.png` when the bake was directional). `light` is RGBD-encoded 8-bit (`rgbd.ts`), `direction` the dominant
 *   direction (`directional.ts`). The PNG's first (top) row is v = 0, as the bake core lists texels. `scale` (default 1)
 *   multiplies the decoded RGBD: RGBD holds at most 255, and a scene lit in physical units (a sun in lux) bakes far
 *   brighter, so the bake divides each atlas by a power of two that fits its brightest texel (`rgbdScaleFor`).
 * - `renderers`: by node key (`lightmapNodeKey`: the node ids from just below its scene node down to it, joined by
 *   `/`), either one placement for every mesh the renderer draws, `{ atlas, scaleOffset }`, or one per model mesh,
 *   `{ meshes: [placement | null, …] }`. `scaleOffset` is `[sx, sy, ox, oy]`: the atlas UV of a vertex is
 *   `uv2 · (sx, sy) + (ox, oy)`.
 *
 * Reading is lenient (ADR 0500's readers): a broken entry is dropped with a problem, the rest loads. Pure.
 */
import { formatJson } from "../../core/jsonText";
import { lightmapsFolderOf } from "../../scene/scenePath";
import { DEFAULT_LIGHTMAP_SETTINGS, parseLightmapSettings, type LightmapSettings } from "./settings";

export const LIGHTMAPS_FORMAT = "myco.lightmaps@1";
/** The file's name in its folder. */
export const LIGHTMAPS_FILE = "lightmaps.json";

/** Where one chart sits: its atlas and the scale-offset from its UV2 into the atlas. */
export interface LightmapPlacement {
  readonly atlas: number;
  /** `[sx, sy, ox, oy]`. */
  readonly scaleOffset: readonly [number, number, number, number];
}

/** One renderer's charts: one placement for all its meshes, or one per model mesh (null: that mesh isn't lightmapped). */
export type LightmapEntry = LightmapPlacement | { readonly meshes: readonly (LightmapPlacement | null)[] };

export interface LightmapAtlasEntry {
  readonly width: number;
  readonly height: number;
  /** The RGBD irradiance texture's file name, relative to the folder. */
  readonly light: string;
  /** The direction texture's file name, when directional. */
  readonly direction?: string;
  /** What the decoded RGBD texels are multiplied by (absent: 1). */
  readonly scale?: number;
}

export interface LightmapsFile {
  /** The settings the bake ran with. */
  readonly settings: LightmapSettings;
  /** `inputHash.ts`'s hash of what the bake read. */
  readonly inputHash: string;
  readonly atlases: readonly LightmapAtlasEntry[];
  /** By node key. */
  readonly renderers: Readonly<Record<string, LightmapEntry>>;
}

/** `<scene>.lightmaps/lightmaps.json`. */
export function lightmapsFileOf(scene: string): string {
  return `${lightmapsFolderOf(scene)}/${LIGHTMAPS_FILE}`;
}

/** The irradiance texture's conventional name for atlas `i`. */
export const lightTextureName = (i: number): string => `light-${i}.png`;
/** The direction texture's conventional name for atlas `i`. */
export const directionTextureName = (i: number): string => `dir-${i}.png`;

/** The placement of model mesh `mesh` in an entry, or null. */
export function placementOf(entry: LightmapEntry | undefined, mesh: number): LightmapPlacement | null {
  if (!entry) return null;
  if ("meshes" in entry) return entry.meshes[mesh] ?? null;
  return entry;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isSize = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 16384;
/** A plain file name: no folders, nothing that climbs out of the lightmaps folder. */
const isFileName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && !/[\\/]/.test(v) && v !== "." && v !== "..";

function readPlacement(v: unknown, atlases: number, where: string, problems: string[]): LightmapPlacement | null {
  if (!isRecord(v)) {
    problems.push(`${where} must be an object with "atlas" and "scaleOffset"; skipped.`);
    return null;
  }
  const { atlas, scaleOffset: so } = v;
  if (typeof atlas !== "number" || !Number.isInteger(atlas) || atlas < 0 || atlas >= atlases) {
    problems.push(`${where}.atlas must name one of the ${atlases} atlases; skipped.`);
    return null;
  }
  if (!Array.isArray(so) || so.length !== 4 || !so.every((n) => typeof n === "number" && Number.isFinite(n))) {
    problems.push(`${where}.scaleOffset must be four numbers; skipped.`);
    return null;
  }
  return { atlas, scaleOffset: [so[0], so[1], so[2], so[3]] };
}

/** The file read from its JSON value, and what was wrong with it. `file` is null only when nothing usable is there. */
export function parseLightmaps(raw: unknown, where = LIGHTMAPS_FILE): { file: LightmapsFile | null; problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(raw) || raw.format !== LIGHTMAPS_FORMAT) {
    problems.push(`${where}: missing or unknown "format" (expected "${LIGHTMAPS_FORMAT}").`);
    return { file: null, problems };
  }
  const settings = parseLightmapSettings(raw.settings, problems, `${where}: settings`);
  const inputHash = typeof raw.inputHash === "string" ? raw.inputHash : "";
  if (typeof raw.inputHash !== "string") problems.push(`${where}: "inputHash" must be a string; the lighting reads as out of date.`);
  const atlases: LightmapAtlasEntry[] = [];
  const list = Array.isArray(raw.atlases) ? raw.atlases : [];
  if (!Array.isArray(raw.atlases)) problems.push(`${where}: "atlases" must be a list.`);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    // A broken atlas keeps its place (entries index atlases), drawn as nothing: its renderers fall back.
    if (!isRecord(a) || !isSize(a.width) || !isSize(a.height) || !isFileName(a.light)) {
      problems.push(`${where}: atlas ${i} needs a positive whole "width" and "height" and a "light" file name; its renderers aren't lightmapped.`);
      atlases.push({ width: 0, height: 0, light: "" });
      continue;
    }
    if (a.direction !== undefined && !isFileName(a.direction)) problems.push(`${where}: atlas ${i}'s "direction" must be a file name; it's drawn without direction.`);
    const scaled = typeof a.scale === "number" && a.scale > 0 && Number.isFinite(a.scale);
    if (a.scale !== undefined && !scaled) problems.push(`${where}: atlas ${i}'s "scale" must be a positive number; using 1.`);
    atlases.push({ width: a.width, height: a.height, light: a.light, ...(isFileName(a.direction) ? { direction: a.direction } : {}), ...(scaled && a.scale !== 1 ? { scale: a.scale as number } : {}) });
  }
  const renderers: Record<string, LightmapEntry> = {};
  const entries = isRecord(raw.renderers) ? raw.renderers : {};
  if (raw.renderers !== undefined && !isRecord(raw.renderers)) problems.push(`${where}: "renderers" must be an object keyed by node.`);
  for (const [key, v] of Object.entries(entries)) {
    const at = `${where}: renderers["${key}"]`;
    if (isRecord(v) && Array.isArray(v.meshes)) {
      const meshes = v.meshes.map((m, i) => (m === null ? null : readPlacement(m, atlases.length, `${at}.meshes[${i}]`, problems)));
      if (meshes.some(Boolean)) renderers[key] = { meshes };
      continue;
    }
    const p = readPlacement(v, atlases.length, at, problems);
    if (p) renderers[key] = p;
  }
  return { file: { settings, inputHash, atlases, renderers }, problems };
}

/** The file's text (ADR 0500: `formatJson`, number lists on one line), keys in a stable order. */
export function formatLightmaps(file: LightmapsFile): string {
  const renderers: Record<string, unknown> = {};
  for (const key of Object.keys(file.renderers).sort()) {
    const e = file.renderers[key]!;
    renderers[key] = "meshes" in e ? { meshes: e.meshes.map((m) => (m ? { atlas: m.atlas, scaleOffset: [...m.scaleOffset] } : null)) } : { atlas: e.atlas, scaleOffset: [...e.scaleOffset] };
  }
  const settings: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_LIGHTMAP_SETTINGS) as (keyof LightmapSettings)[]) settings[k] = file.settings[k];
  return formatJson(
    {
      format: LIGHTMAPS_FORMAT,
      settings,
      inputHash: file.inputHash,
      atlases: file.atlases.map((a) => ({ width: a.width, height: a.height, light: a.light, ...(a.direction ? { direction: a.direction } : {}), ...(a.scale !== undefined && a.scale !== 1 ? { scale: a.scale } : {}) })),
      renderers,
    },
    { inlineArrays: "numbers" },
  );
}
