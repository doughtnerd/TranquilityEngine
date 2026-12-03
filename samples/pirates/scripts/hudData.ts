// The HUD's data (ADR 0681): what the game knows for ui/Hud.svelte and ui/LeaveDialog.svelte, as data components. The
// HUD's own facts sit on its node in prefabs/hud.prefab.json, split by how often they change (each is one store in the
// view: a component is the unit of change), and its UIView lists them in `dataProps`; its lists are nodes the view binds
// by query (`bind`): every ship's `ScoreCard` (the leaderboard), and every `ChartSpot` with the `Awareness` of ships (the
// minimap). Systems in hudSystems.ts write them; the view derives what it shows (hudFormat.ts). Nothing here is
// presentation but the strings the HUD shows as they are (names, the controls' labels) and the team colours.
import { bool, defineComponent, f32, i32, str16, str32, str64, type DataValues } from "myco";

/** This client's ship: changes while it reloads, sails under a power-up or takes hits. */
export const HudPlayer = defineComponent("pirates.HudPlayer", {
  /** False before this client's ship exists. */
  present: bool,
  /** Its team (-1 before it exists): the bit its chart reads in `Awareness`. */
  team: i32,
  hp: f32,
  maxHp: f32,
  /** Its team's colour ("" without a ship). */
  color: str16,
  /** Seconds until it's back, while sunk (0 afloat). */
  sunk: f32,
  /** "port" or "starboard". */
  battery: str16,
  reloadPort: f32,
  reloadStarboard: f32,
  /** Seconds a battery takes to reload. */
  reloadTime: f32,
  wind: f32,
  ghost: f32,
  /** It carries a fog cloud to drop. */
  cloud: bool,
});

/** The match: its phase, its winner, whose storm it is. Changes a few times a match. */
export const HudMatch = defineComponent("pirates.HudMatch", {
  /** "waiting", "playing" or "over". */
  phase: str16,
  /** The winning team once the match is over (-1 before). */
  winner: i32,
  /** The room's note under the results, instead of the countdown to the next match ("": none). */
  resultsNote: str64,
  stormIsMine: bool,
});

/** The match's clocks, in seconds: change every frame. */
export const HudTimers = defineComponent("pirates.HudTimers", {
  timeLeft: f32,
  /** Storm left (0: none). */
  storm: f32,
  /** After the match: until the next one. */
  resultsLeft: f32,
});

/** What this captain knows of the flag. */
export const HudScores = defineComponent("pirates.HudScores", {
  /** The team seen holding the flag (-1: none seen). */
  holder: i32,
  /** Where the flag shows on the chart: "loose", "held" (by `flagHolder`), "ghost" (held by a ghost ship) or "hidden" in fog. */
  flag: str16,
  flagHolder: str32,
});

/** A marker at the screen's edge: its top left corner in UI pixels, and its label. */
const Marker = { shown: bool, left: f32, top: f32, label: str16 };

/** Banners and markers over the sea: the arena-edge warning, hiding in fog, and the off-screen flag and way back. */
export const HudScreen = defineComponent("pirates.HudScreen", {
  /** "near" or "outside" the arena's edge ("": inside). */
  edge: str16,
  /** Which way back (a compass word). */
  way: str16,
  /** The warning's pulse (0..1). */
  pulse: f32,
  /** Inside a fog cloud: "own" or "other" ("": outside). */
  fog: str16,
  flagMarker: Marker,
  homeMarker: Marker,
});

/**
 * The names of the player's controls for the device they last used (controls.ts `controlLabels`): change when they
 * switch devices or rebind. The view words its battery boxes and help line around them.
 */
export const HudControls = defineComponent("pirates.HudControls", {
  /** "Mouse" unless they last used a gamepad. */
  steer: str16,
  port: str16,
  starboard: str16,
  fire: str16,
  drop: str16,
  leave: str16,
});

/** On the leave dialog's node: whether this match has a harbour to go back to (a lobby's match does). */
export const LeaveChoice = defineComponent("pirates.LeaveChoice", { canLeave: bool });

/** On a ship: the leaderboard's row, as this client sees it (its own ship is "You"). */
export const ScoreCard = defineComponent("pirates.ScoreCard", {
  team: i32,
  name: str32,
  color: str16,
  /** Whole points. */
  score: i32,
  kills: i32,
  sinks: i32,
  /** The ship this client steers. */
  mine: bool,
  sunk: bool,
});

/**
 * On a ship: which teams can tell it's there, as bit masks of viewers (`teamBit`, teams.ts), from awareness.ts's rules.
 * `seenBy`: on the water; `chartedBy`: on their minimap.
 */
export const Awareness = defineComponent("pirates.Awareness", { seenBy: i32, chartedBy: i32 });

/**
 * On anything the minimap shows (ships, land, fog clouds, power-ups, the flag): where, placed on the chart in UI pixels
 * from its top left, its size and colour. `kind` ("ship", "land", "cloud", "pickup", "flag") is authored on its prefab;
 * `shown` is false while it's off the chart for everyone (a sunk ship, a held flag).
 */
export const ChartSpot = defineComponent("pirates.ChartSpot", { kind: str16, x: f32, y: f32, size: f32, color: str16, shown: bool });

export type HudPlayerValues = DataValues<typeof HudPlayer.schema>;
export type HudMatchValues = DataValues<typeof HudMatch.schema>;
export type HudTimersValues = DataValues<typeof HudTimers.schema>;
export type HudScoresValues = DataValues<typeof HudScores.schema>;
export type HudScreenValues = DataValues<typeof HudScreen.schema>;
export type HudControlsValues = DataValues<typeof HudControls.schema>;
export type LeaveChoiceValues = DataValues<typeof LeaveChoice.schema>;
export type MarkerValues = HudScreenValues["flagMarker"];
export type ScoreCardValues = DataValues<typeof ScoreCard.schema>;

/** A row of the HUD's `captains` bind. */
export interface ScoreCardRow {
  readonly entity: number;
  readonly scoreCard: ScoreCardValues;
}

/** A row of the HUD's `chart` bind. */
export interface ChartRow {
  readonly entity: number;
  readonly chartSpot: DataValues<typeof ChartSpot.schema>;
}

/** A row of the HUD's `fleet` bind: a ship on the chart, with who can tell it's there. */
export interface FleetRow extends ChartRow {
  readonly awareness: DataValues<typeof Awareness.schema>;
  readonly scoreCard: ScoreCardValues;
}
