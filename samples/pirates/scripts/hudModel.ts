// The HUD's view model (ADR 0667): one Svelte store per part of what ui/Hud.svelte shows. The Hud script makes one per
// client World (never a module-level singleton: a page runs several match Worlds) and hands it to the component once, as a
// prop; each frame it sets only the parts whose values changed, and the component's bindings that read those stores, and
// no others, run again. Plain data, no proxies: nothing walks the whole model each frame to find what changed.
import { writable, type Readable, type Writable } from "svelte/store";

/** The minimap's layers of dots, bottom to top, as ui/Hud.svelte draws them on its canvas. */
export const LAYERS = ["land", "clouds", "pickups", "flag-dots", "ships"] as const;
export type Layer = (typeof LAYERS)[number];

/** A minimap dot: its place, size and colours (UI pixels, CSS colours). */
export interface Dot {
  left: number;
  top: number;
  size: number;
  round: number;
  fill: string;
  borderWidth: number;
  border: string;
}

/** A leaderboard row. */
export interface BoardRow {
  team: number;
  rank: string;
  name: string;
  score: string;
  swatch: string;
  mine: boolean;
  sunk: boolean;
  holder: boolean;
}

/** A battery's box: its label, whether it's the chosen one, and its reload bar's width. */
export interface BatteryView {
  label: string;
  chosen: boolean;
  reload: string;
}

/** A marker at the screen's edge: its top left corner in UI pixels, and its label. */
export interface MarkerView {
  left: number;
  top: number;
  label: string;
}

/** What the HUD's component (ui/Hud.svelte) draws: its `hud` prop. */
export interface HudState {
  clock: string;
  status: string;
  lines: string[];
  next: string;
  middle: string;
  powers: string;
  hull: { label: string; width: string; fill: string; swatch: string | null };
  port: BatteryView;
  starboard: BatteryView;
  /** The controls, with the player's own bindings for the device they last used. */
  help: string;
  board: BoardRow[];
  legend: string;
  dots: Record<Layer, Dot[]>;
  flagMarker: MarkerView | null;
  homeMarker: MarkerView | null;
  edge: { title: string; detail: string; background: string; opacity: number } | null;
  fog: string | null;
  leave: { open: boolean; canLeave: boolean; detail: string };
}

/** What the component reads: each part of the HUD as a store. */
export type HudModel = { readonly [K in keyof HudState]: Readable<HudState[K]> };

/** The stores the script writes, beside the values it last set. */
export interface HudModelWriter {
  readonly model: HudModel;
  /** Set each part of `state` whose value differs from the one last set (by value, through nested objects and arrays). */
  publish(state: HudState): void;
}

/** A new model holding `initial`. */
export function createHudModel(initial: HudState): HudModelWriter {
  const stores = {} as { [K in keyof HudState]: Writable<HudState[K]> };
  const last = { ...initial };
  for (const key of Object.keys(initial) as (keyof HudState)[]) (stores as Record<string, Writable<unknown>>)[key] = writable(initial[key]);
  return {
    model: stores,
    publish(state) {
      for (const key of Object.keys(state) as (keyof HudState)[]) {
        const value = state[key];
        if (same(last[key], value)) continue;
        (last as Record<string, unknown>)[key] = value;
        (stores[key] as Writable<unknown>).set(value);
      }
    },
  };
}

/** Plain data equal by value: primitives, arrays and objects of them. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}
