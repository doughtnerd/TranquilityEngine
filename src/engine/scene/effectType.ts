/**
 * Effect types (ADR 0671): shared `*.effecttype.json` assets (format `myco.effecttype@1`) saying how particle effects
 * of a kind are culled and scaled at each particle quality: the furthest they play from the camera, how many play at
 * once, a spawn scale, how long they may be out of every view, and what culling does to them. Renderer-neutral: the
 * format (parse, defaults, write), the built-in types (`builtin:effecttype/default|ambient|burst`), the level a quality
 * reads (a missing level uses the next higher one present), and which type an effect plays under. The decision each
 * frame is `render/particles/scalability.ts`'s. Nothing here throws.
 */
import { checkFormat } from "../core/formatHeader";
import { PARTICLE_QUALITIES, type ParticleQuality } from "../core/graphics";
import { formatJson } from "../core/jsonText";

export const EFFECT_TYPE_FORMAT = "myco.effecttype@1";

/**
 * What culling does to an effect: `pause` stops simulating and drawing and resumes where it was; `stop` stops emitting,
 * lets live particles finish and restarts when back; `kill` clears at once and restarts when back. A one-shot effect
 * culled with `stop` or `kill` stays finished.
 */
export type CullReaction = "pause" | "stop" | "kill";
export const CULL_REACTIONS: readonly CullReaction[] = ["pause", "stop", "kill"];

/** How instances of a type are ranked when over `maxInstances`: `distance` (closer ranks higher) is the only one now. */
export type EffectSignificance = "distance";
export const EFFECT_SIGNIFICANCES: readonly EffectSignificance[] = ["distance"];

/** One quality level's scalability settings. */
export interface EffectTypeLevel {
  /** Metres from the active camera beyond which the effect is culled; 0: no limit. */
  maxDistance: number;
  /** Most instances of the type playing at once (the least significant are culled); 0: no limit. */
  maxInstances: number;
  /** Multiplies emission on top of the tier's `PARTICLE_SCALE` and the component's `emissionScale`. */
  spawnScale: number;
  /** Seconds outside every view before the effect is culled; 0: never (effects without known bounds never are). */
  cullOffscreenAfter: number;
  cullReaction: CullReaction;
}

export interface EffectType {
  significance: EffectSignificance;
  /** Keyed by the tier's particle quality; a missing level reads the next higher one present (`effectTypeLevel`). */
  levels: Partial<Record<ParticleQuality, EffectTypeLevel>>;
}

/** A level that culls and scales nothing: what every effect did before effect types. */
export const NO_SCALABILITY: Readonly<EffectTypeLevel> = Object.freeze({ maxDistance: 0, maxInstances: 0, spawnScale: 1, cullOffscreenAfter: 0, cullReaction: "pause" });

export const DEFAULT_EFFECT_TYPE = "builtin:effecttype/default";
export const AMBIENT_EFFECT_TYPE = "builtin:effecttype/ambient";
export const BURST_EFFECT_TYPE = "builtin:effecttype/burst";

const level = (maxDistance: number, maxInstances: number, cullOffscreenAfter: number, cullReaction: CullReaction): EffectTypeLevel => ({ maxDistance, maxInstances, spawnScale: 1, cullOffscreenAfter, cullReaction });

const BUILTINS: Readonly<Record<string, EffectType>> = {
  // No culling: what every effect does without a type.
  [DEFAULT_EFFECT_TYPE]: { significance: "distance", levels: { low: { ...NO_SCALABILITY }, medium: { ...NO_SCALABILITY }, high: { ...NO_SCALABILITY } } },
  // Large looping environment effects (fog, smoke columns): distance and off-screen culling, paused.
  [AMBIENT_EFFECT_TYPE]: { significance: "distance", levels: { low: level(80, 0, 1, "pause"), medium: level(120, 0, 2, "pause"), high: level(200, 0, 3, "pause") } },
  // Short one-shots (splashes, impacts): distance culling at spawn and an instance cap, killed.
  [BURST_EFFECT_TYPE]: { significance: "distance", levels: { low: level(40, 8, 0, "kill"), medium: level(60, 16, 0, "kill"), high: level(100, 32, 0, "kill") } },
};

/** The built-in types' references, as asset pickers offer them. */
export const BUILTIN_EFFECT_TYPES: readonly string[] = Object.keys(BUILTINS);

/** A built-in type (a copy), or null when `ref` names none. */
export function builtinEffectType(ref: string): EffectType | null {
  const t = BUILTINS[ref];
  return t ? cloneType(t) : null;
}

/** What a new effect type asset holds: the ambient type's numbers, every level written out. */
export function defaultEffectType(): EffectType {
  return cloneType(BUILTINS[AMBIENT_EFFECT_TYPE]!);
}

const cloneType = (t: EffectType): EffectType => ({ significance: t.significance, levels: Object.fromEntries(Object.entries(t.levels).map(([k, v]) => [k, { ...v }])) });

/**
 * The settings a quality reads: its own level, else the next higher one present, else none (no scaling). So a type
 * that only writes `high` scales every quality the same, and one that writes only `low` leaves medium and high alone.
 */
export function effectTypeLevel(type: EffectType, quality: ParticleQuality): EffectTypeLevel {
  const from = PARTICLE_QUALITIES.indexOf(quality);
  for (let i = Math.max(0, from); i < PARTICLE_QUALITIES.length; i++) {
    const l = type.levels[PARTICLE_QUALITIES[i]!];
    if (l) return l;
  }
  return NO_SCALABILITY;
}

/**
 * The type an effect plays under: the component's override, else the effect's own (`settings.effectType`), else the
 * default type. Empty strings count as unset.
 */
export function effectTypeRef(override: string | undefined, effects: string | undefined): string {
  return override || effects || DEFAULT_EFFECT_TYPE;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Read an effect type document. A file that can't be read at all is the default type with an error (`ok` false). */
export function parseEffectType(raw: unknown, where = "effect type"): { type: EffectType; problems: string[]; ok: boolean } {
  const problems: string[] = [];
  const header = checkFormat(raw, EFFECT_TYPE_FORMAT, where);
  if (!header.ok) return { type: builtinEffectType(DEFAULT_EFFECT_TYPE)!, problems: [header.message], ok: false };
  const o = header.fields;
  let significance: EffectSignificance = "distance";
  if (o.significance !== undefined) {
    if (EFFECT_SIGNIFICANCES.includes(o.significance as EffectSignificance)) significance = o.significance as EffectSignificance;
    else problems.push(`${where}: unknown significance ${JSON.stringify(o.significance)}; using "distance".`);
  }
  const levels: EffectType["levels"] = {};
  if (o.levels !== undefined && !isObj(o.levels)) problems.push(`${where}: "levels" should be an object keyed low, medium and high.`);
  const rawLevels = isObj(o.levels) ? o.levels : {};
  for (const key of Object.keys(rawLevels)) if (!PARTICLE_QUALITIES.includes(key as ParticleQuality)) problems.push(`${where}: unknown level "${key}" (levels are low, medium and high); it's ignored.`);
  for (const q of PARTICLE_QUALITIES) {
    const l = rawLevels[q];
    if (l === undefined) continue;
    if (!isObj(l)) {
      problems.push(`${where}: level "${q}" should be an object; it's ignored.`);
      continue;
    }
    levels[q] = parseLevel(l, `${where} (${q})`, problems);
  }
  return { type: { significance, levels }, problems, ok: true };
}

function parseLevel(l: Record<string, unknown>, where: string, problems: string[]): EffectTypeLevel {
  const num = (key: keyof EffectTypeLevel, fallback: number, integer = false): number => {
    const v = l[key];
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      problems.push(`${where}: "${key}" should be a number of 0 or more; using ${fallback}.`);
      return fallback;
    }
    return integer ? Math.floor(v) : v;
  };
  let cullReaction: CullReaction = "pause";
  if (l.cullReaction !== undefined) {
    if (CULL_REACTIONS.includes(l.cullReaction as CullReaction)) cullReaction = l.cullReaction as CullReaction;
    else problems.push(`${where}: unknown cullReaction ${JSON.stringify(l.cullReaction)}; using "pause".`);
  }
  return {
    maxDistance: num("maxDistance", 0),
    maxInstances: num("maxInstances", 0, true),
    spawnScale: num("spawnScale", 1),
    cullOffscreenAfter: num("cullOffscreenAfter", 0),
    cullReaction,
  };
}

/** The type as its file's JSON object (format first, levels low to high). */
export function effectTypeJSON(type: EffectType): Record<string, unknown> {
  const levels: Record<string, unknown> = {};
  for (const q of PARTICLE_QUALITIES) {
    const l = type.levels[q];
    if (l) levels[q] = { maxDistance: l.maxDistance, maxInstances: l.maxInstances, spawnScale: l.spawnScale, cullOffscreenAfter: l.cullOffscreenAfter, cullReaction: l.cullReaction };
  }
  return { format: EFFECT_TYPE_FORMAT, significance: type.significance, levels };
}

/** The type as file text. */
export function formatEffectType(type: EffectType): string {
  return formatJson(effectTypeJSON(type));
}

/**
 * `type` with quality `quality`'s level changed by `patch` (a missing level starts from the settings it read), or with
 * that level removed (`null`: it then reads the next higher one). The editor's form edits through it.
 */
export function withEffectTypeLevel(type: EffectType, quality: ParticleQuality, patch: Partial<EffectTypeLevel> | null): EffectType {
  const levels = { ...type.levels };
  if (patch === null) delete levels[quality];
  else levels[quality] = { ...effectTypeLevel(type, quality), ...patch };
  return { ...type, levels };
}

/**
 * A resolver of effect type references over a project's JSON (`read`, which may throw or return undefined for a file
 * it doesn't have): built-ins by name; assets parsed once per JSON value (a changed file reads again). A missing or
 * unreadable asset reads as the default type, reported through `warn` once per reference and problem.
 */
export function effectTypeResolver(read: (ref: string) => unknown, warn: (key: string, message: string) => void): (ref: string) => EffectType {
  const parsed = new WeakMap<object, EffectType>();
  const fallback = builtinEffectType(DEFAULT_EFFECT_TYPE)!;
  return (ref) => {
    if (ref.startsWith("builtin:")) {
      const t = BUILTINS[ref];
      if (t) return t;
      warn(`effecttype|missing|${ref}`, `effect type "${ref}" isn't a built-in type; the effect isn't culled.`);
      return fallback;
    }
    let raw: unknown;
    try {
      raw = read(ref);
    } catch {
      raw = undefined;
    }
    if (!isObj(raw)) {
      warn(`effecttype|missing|${ref}`, raw === undefined ? `effect type "${ref}" isn't in the project; the effect isn't culled.` : `effect type "${ref}" isn't an effect type; the effect isn't culled.`);
      return fallback;
    }
    let type = parsed.get(raw);
    if (!type) {
      const r = parseEffectType(raw, ref);
      for (const p of r.problems) warn(`effecttype|${p}`, p);
      type = r.type;
      parsed.set(raw, type);
    }
    return type;
  };
}
