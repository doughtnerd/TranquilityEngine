// The HUD's view model (ADR 0667): what the game knows, in Svelte stores split by how often it changes, with no
// presentation in it. The Hud script makes one model per client World (never a module-level singleton: a page runs
// several match Worlds), hands its stores to the component once, and sets each store when its facts change. The
// component (ui/HudScreen.svelte) derives what it shows from them with `$derived` (hudFormat.ts formats): a store that
// didn't change wakes nothing, and a derived text that comes out the same changes nothing on screen.
import { writable, type Readable, type Writable } from "svelte/store";
import { RELOAD, SHIP_HP } from "./data";

/** This client's ship: changes while it reloads, sails under a power-up or takes hits. */
export interface PlayerFacts {
  /** False before this client's ship exists. */
  readonly present: boolean;
  readonly hp: number;
  readonly maxHp: number;
  /** Its team's colour, or null without a ship. */
  readonly color: string | null;
  /** Seconds until it's back, while sunk (0 afloat). */
  readonly sunk: number;
  readonly battery: "port" | "starboard";
  readonly reloadPort: number;
  readonly reloadStarboard: number;
  /** Seconds a battery takes to reload. */
  readonly reloadTime: number;
  readonly wind: number;
  readonly ghost: number;
  /** It carries a fog cloud to drop. */
  readonly cloud: boolean;
}

/** The match: its phase, its winner, whose storm it is. Changes a few times a match. */
export interface MatchFacts {
  readonly phase: "waiting" | "playing" | "over";
  /** The winning team once the match is over (-1 before). */
  readonly winner: number;
  /** The room's note under the results, instead of the countdown to the next match. */
  readonly resultsNote: string | null;
  readonly stormIsMine: boolean;
}

/** The match's clocks, in seconds: change every frame. */
export interface TimerFacts {
  readonly timeLeft: number;
  /** Storm left (0: none). */
  readonly storm: number;
  /** After the match: until the next one. */
  readonly resultsLeft: number;
}

/** A captain on the scoreboard. */
export interface CaptainFacts {
  readonly team: number;
  readonly name: string;
  readonly color: string;
  readonly score: number;
  readonly kills: number;
  readonly mine: boolean;
  readonly sunk: boolean;
}

/** The scoreboard, best first, and what this captain knows of the flag. */
export interface ScoreFacts {
  readonly order: readonly CaptainFacts[];
  /** The team seen holding the flag (-1: none seen). */
  readonly holder: number;
  /** Where the flag shows on the chart: loose, held by a captain, held by a ghost ship, or hidden in fog. */
  readonly flag: { readonly state: "loose" | "held" | "ghost" | "hidden"; readonly holderName: string };
}

/** A mark on the minimap, already placed on the chart (UI pixels from its top left). */
export type ChartMark =
  | { readonly kind: "land"; readonly x: number; readonly y: number; readonly size: number }
  | { readonly kind: "cloud"; readonly x: number; readonly y: number; readonly size: number }
  | { readonly kind: "pickup"; readonly x: number; readonly y: number; readonly color: string }
  | { readonly kind: "flag"; readonly x: number; readonly y: number }
  | { readonly kind: "ship"; readonly x: number; readonly y: number; readonly color: string; readonly mine: boolean; readonly holder: boolean };

/** What the minimap shows this captain: moves every frame. */
export interface ChartFacts {
  readonly marks: readonly ChartMark[];
}

/** A marker at the screen's edge: its top left corner in UI pixels, and its label. */
export interface MarkerView {
  readonly left: number;
  readonly top: number;
  readonly label: string;
}

/** Markers at the screen's edge, for the flag and the way back: move every frame while shown. */
export interface MarkerFacts {
  readonly flag: MarkerView | null;
  readonly home: MarkerView | null;
}

/** Banners over the sea: the arena-edge warning and hiding in fog. */
export interface ScreenFacts {
  /** Near or past the arena's edge (null inside): which way back, and the warning's pulse (0..1). */
  readonly edge: { readonly state: "near" | "outside"; readonly way: string; readonly pulse: number } | null;
  /** Inside a fog cloud: this captain's own, or another's (null outside). */
  readonly fog: "own" | "other" | null;
}

/** The player's controls for the device they last used: changes when they switch devices. */
export interface ControlFacts {
  readonly port: string;
  readonly starboard: string;
  readonly help: string;
}

export interface HudFacts {
  player: PlayerFacts;
  match: MatchFacts;
  timers: TimerFacts;
  scores: ScoreFacts;
  chart: ChartFacts;
  markers: MarkerFacts;
  screen: ScreenFacts;
  controls: ControlFacts;
}

/** What the component reads: each group of facts as a store. */
export type HudModel = { readonly [K in keyof HudFacts]: Readable<HudFacts[K]> };

/** The model's stores, which the script writes. */
export type HudStores = { readonly [K in keyof HudFacts]: Writable<HudFacts[K]> };

/** A new model holding `initial`. */
export function createHudModel(initial: HudFacts): HudStores {
  return {
    player: writable(initial.player),
    match: writable(initial.match),
    timers: writable(initial.timers),
    scores: writable(initial.scores),
    chart: writable(initial.chart),
    markers: writable(initial.markers),
    screen: writable(initial.screen),
    controls: writable(initial.controls),
  };
}

/**
 * Before this World's HUD script and player exist: nothing to show yet. Also what the component shows in edit mode,
 * where no UI service runs and it mounts without a `model` (ADR 0668).
 */
export function emptyHudFacts(): HudFacts {
  return {
    player: { present: false, hp: SHIP_HP, maxHp: SHIP_HP, color: null, sunk: 0, battery: "starboard", reloadPort: 0, reloadStarboard: 0, reloadTime: RELOAD, wind: 0, ghost: 0, cloud: false },
    match: { phase: "waiting", winner: -1, resultsNote: null, stormIsMine: false },
    timers: { timeLeft: 0, storm: 0, resultsLeft: 0 },
    scores: { order: [], holder: -1, flag: { state: "hidden", holderName: "" } },
    chart: { marks: [] },
    markers: { flag: null, home: null },
    screen: { edge: null, fog: null },
    controls: { port: "", starboard: "", help: "" },
  };
}
