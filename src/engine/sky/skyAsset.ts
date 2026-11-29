/**
 * A sky asset's settings (ADR 0112), read by the renderer's sky and the Sky plugin's `Sky` component (ADR 0135).
 * Which asset the World uses is `worldSkyPath` in `engine/render/worldSky.ts`: render owns the Environment, and
 * `engine/sky` doesn't import render (ADR 0511).
 */
import { Assets } from "../scene/Assets";
import { defaultSky, parseSky, type SkySettings } from "./skyFormat";

/** A sky asset's settings as saved, parsed once per JSON object (`Assets.json` caches it); defaults if missing. */
const parsed = new WeakMap<object, SkySettings>();
/**
 * The default sky read for a missing, unreadable or non-object asset: one object, so readers that compare what they
 * read (the `Sky` component copies the asset again only when it changes) see no change until the asset arrives.
 */
let fallback: SkySettings | null = null;
const missing = (): SkySettings => (fallback ??= defaultSky());
/** @internal The settings are shared: copy them (`cloneSky`) before changing them. */
export function readSkyAsset(path: string): SkySettings {
  if (!path || !Assets.has(path)) return missing();
  let raw: unknown;
  try {
    raw = Assets.json(path);
  } catch {
    return missing();
  }
  if (!raw || typeof raw !== "object") return missing();
  let s = parsed.get(raw);
  if (!s) {
    const result = parseSky(raw, path);
    for (const p of result.problems) console.warn(`[myco] ${p.message}`);
    s = result.settings;
    parsed.set(raw, s);
  }
  return s;
}

/**
 * @internal What the renderer's sky reads from the World's live sky control (the Sky plugin's `Sky`
 * component, ADR 0114, 0135): its settings, time of day and rebake requests.
 */
export interface LiveSky {
  readonly settings: SkySettings;
  readonly currentTime: number;
  /** It sets the time of day or runs a day cycle: the clock places the sun, not a flagged sun Light (ADR 0539). */
  readonly _timed: boolean;
  readonly _rebakes: number;
}
