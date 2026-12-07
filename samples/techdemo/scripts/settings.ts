// The player's settings (plan §2.3 "Settings tabs", §1.21 Storage): what the Settings screen changes and how each
// change reaches the engine. Most settings persist through the engine module that owns them: the graphics tier
// (`Graphics.quality`), the language (`Locale`), subtitles (`Subtitles.set`) and reduced motion (`UIPreferences`). The
// rest (per-effect switches, bus volumes, the last station) is the demo's own and is saved with `Storage` under
// `techdemo.settings` in the `settings` namespace.
//
// The effect switches are per effect and default on. An effect runs when the tier allows it, the camera's authored
// PostProcessing (or Fog) asks for it, and its switch is on: switching one off writes `false` to that field on every
// camera; switching it back restores what the scene authored. A tier that doesn't allow an effect shows its switch
// greyed (its field in `Graphics.tier`).
import { Audio, Fog, GameObject, Graphics, Locale, PostProcessing, Storage, Subtitles, UIPreferences, type Component, type QualityTier } from "myco";

export const SETTINGS_KEY = "techdemo.settings";

/** An effect switch: its string key, whether the active tier allows it, and the component field it gates. */
export interface EffectSwitch {
  readonly key: EffectKey;
  readonly label: string;
  allowed(tier: Readonly<QualityTier>): boolean;
}
export type EffectKey = "bloom" | "ambientOcclusion" | "ssr" | "ssgi" | "depthOfField" | "motionBlur" | "volumetricFog";

export const EFFECTS: readonly EffectSwitch[] = [
  { key: "bloom", label: "ui.settings.effect.bloom", allowed: (t) => t.postProcessing && t.bloom },
  { key: "ambientOcclusion", label: "ui.settings.effect.ao", allowed: (t) => t.postProcessing && t.ambientOcclusion !== "off" },
  { key: "ssr", label: "ui.settings.effect.ssr", allowed: (t) => t.ssr !== "off" },
  { key: "ssgi", label: "ui.settings.effect.ssgi", allowed: (t) => t.ssgi !== "off" },
  { key: "depthOfField", label: "ui.settings.effect.dof", allowed: (t) => t.postProcessing && t.depthOfField },
  { key: "motionBlur", label: "ui.settings.effect.motionBlur", allowed: (t) => t.motionBlur },
  { key: "volumetricFog", label: "ui.settings.effect.volumetricFog", allowed: (t) => t.volumetricFog !== "off" },
];

/** The PostProcessing field each switch gates (volumetric fog is the Fog component's `volumetric`). */
const POST_FIELD: Partial<Record<EffectKey, keyof PostProcessing>> = {
  bloom: "bloom",
  ambientOcclusion: "ambientOcclusion",
  ssr: "screenSpaceReflections",
  ssgi: "screenSpaceGI",
  depthOfField: "depthOfField",
  motionBlur: "motionBlur",
};

/** The mixer buses the Audio tab has sliders for (`audio.json`). */
export const BUSES = ["Master", "Music", "Ambience", "SFX", "Voice", "UI"] as const;
export type BusName = (typeof BUSES)[number];

/** The demo's own saved settings. */
export interface DemoSettings {
  effects: Record<EffectKey, boolean>;
  /** Runtime bus volumes, 0 to 1 (a multiplier over the authored mix). */
  buses: Record<BusName, number>;
  /** The station the player last visited (its plan §2.2 index), -1 for none. */
  lastStation: number;
}

const defaultSettings = (): DemoSettings => ({
  effects: { bloom: true, ambientOcclusion: true, ssr: true, ssgi: true, depthOfField: true, motionBlur: true, volumetricFog: true },
  buses: { Master: 1, Music: 1, Ambience: 1, SFX: 1, Voice: 1, UI: 1 },
  lastStation: -1,
});

/** Saved settings read leniently over the defaults: unknown keys and bad values are dropped. */
function readSettings(raw: unknown): DemoSettings {
  const out = defaultSettings();
  if (typeof raw !== "object" || raw === null) return out;
  const r = raw as Record<string, unknown>;
  const effects = r.effects as Record<string, unknown> | undefined;
  if (effects && typeof effects === "object") for (const e of EFFECTS) if (typeof effects[e.key] === "boolean") out.effects[e.key] = effects[e.key] as boolean;
  const buses = r.buses as Record<string, unknown> | undefined;
  if (buses && typeof buses === "object") for (const b of BUSES) if (typeof buses[b] === "number" && Number.isFinite(buses[b])) out.buses[b] = Math.min(1, Math.max(0, buses[b] as number));
  if (typeof r.lastStation === "number" && Number.isInteger(r.lastStation)) out.lastStation = r.lastStation;
  return out;
}

let current = defaultSettings();
/** What the scene authored per component and field, before a switch turned it off. */
const authored = new WeakMap<Component, Map<string, boolean>>();

/** The settings in force. */
export function settings(): Readonly<DemoSettings> {
  return current;
}

/** Load the saved settings and apply them (the game's start). */
export async function loadSettings(): Promise<DemoSettings> {
  let raw: unknown;
  try {
    raw = await Storage.load(SETTINGS_KEY, "settings");
  } catch (err) {
    console.warn("[techdemo] couldn't read the saved settings:", err);
  }
  current = readSettings(raw);
  applyAll();
  return current;
}

function save(): void {
  Storage.save(SETTINGS_KEY, { effects: { ...current.effects }, buses: { ...current.buses }, lastStation: current.lastStation }, "settings").catch((err: unknown) => console.warn("[techdemo] couldn't save the settings:", err));
}

/** Apply every setting the demo owns: effect switches on every camera and the fog, bus volumes. */
export function applyAll(): void {
  for (const e of EFFECTS) applyEffect(e.key);
  for (const b of BUSES) Audio.bus(b).volume = current.buses[b];
}

function gate(component: Component, field: string, on: boolean): void {
  let fields = authored.get(component);
  if (!fields) authored.set(component, (fields = new Map()));
  const record = component as unknown as Record<string, boolean>;
  if (!fields.has(field)) fields.set(field, record[field] === true);
  record[field] = on && fields.get(field)!;
}

function applyEffect(key: EffectKey): void {
  const on = current.effects[key];
  if (key === "volumetricFog") {
    for (const fog of GameObject.findObjectsOfType(Fog)) gate(fog, "volumetric", on);
    return;
  }
  const field = POST_FIELD[key]!;
  for (const post of GameObject.findObjectsOfType(PostProcessing)) gate(post, field, on);
}

/** Apply the effect switches to one camera node's post-processing, on or off (the cinematic cameras wait off until their shot). */
export function applyToCamera(node: GameObject): void {
  const post = node.getComponent(PostProcessing);
  if (!post) return;
  for (const e of EFFECTS) {
    const field = POST_FIELD[e.key];
    if (field) gate(post, field, current.effects[e.key]);
  }
}

export function setEffect(key: EffectKey, on: boolean): void {
  if (current.effects[key] === on) return;
  current.effects[key] = on;
  applyEffect(key);
  save();
}

export function setBusVolume(bus: BusName, volume: number): void {
  const v = Math.min(1, Math.max(0, volume));
  current.buses[bus] = v;
  Audio.bus(bus).volume = v;
  save();
}

export function setLastStation(index: number): void {
  if (current.lastStation === index) return;
  current.lastStation = index;
  save();
}

/** The graphics tier (saved by `Graphics` itself). */
export function setTier(name: string): void {
  if (Graphics.tiers.includes(name)) Graphics.quality = name;
}

/** The language (remembered by `Locale` itself). */
export function setLanguage(code: string): Promise<void> {
  return Locale.setLanguage(code);
}

/** Subtitle size and box opacity (saved by `Subtitles` itself). */
export function setSubtitles(patch: { size?: "small" | "medium" | "large" | "extraLarge"; background?: number }): void {
  Subtitles.set(patch);
}

/** Reduced motion (saved by `UIPreferences` itself); null follows the system. */
export function setReducedMotion(on: boolean | null): void {
  UIPreferences.reducedMotion = on;
}
