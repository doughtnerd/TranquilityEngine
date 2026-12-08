// How the HUD shows the game's facts (ADR 0667, 0681): pure functions from the HUD's data (hudData.ts: its components'
// values and its bound rows) to what ui/Hud.svelte draws: texts, widths, colours and the minimap's dots. No state and no
// engine calls, and only types and teams.ts imported, so the component can import it as it is (a copy of it in the UI's
// bundle would behave the same).
import type { ScoreCardRow, ScoreCardValues, ChartRow, FleetRow, HudControlsValues, HudMatchValues, HudPlayerValues, HudScoresValues, HudScreenValues, HudTimersValues } from "./hudData";
import { compareStanding, teamBit } from "./teams";

/** Rows the leaderboard and the results have at most. */
export const BOARD_ROWS = 8;
/** The minimap's sea, in UI pixels (inside its border). */
export const CHART = 160;
/** The minimap's layers of dots, bottom to top. */
export const LAYERS = ["land", "clouds", "pickups", "flag-dots", "ships"] as const;
export type Layer = (typeof LAYERS)[number];

/** A minimap dot: its place, size and colours (UI pixels, CSS colours). */
export interface Dot {
  readonly left: number;
  readonly top: number;
  readonly size: number;
  readonly round: number;
  readonly fill: string;
  readonly borderWidth: number;
  readonly border: string;
}

/** A captain on the board: a ship's score card and the ship's entity. */
export type Captain = ScoreCardValues & { readonly entity: number };

/** A leaderboard row. */
export interface BoardRow {
  /**
   * The ship's entity, the row's key. Not its team: a leaver's ship and the bot that takes its slot share the team while
   * the leaver's is still replicated.
   */
  readonly entity: number;
  readonly team: number;
  readonly rank: string;
  readonly name: string;
  readonly score: string;
  readonly swatch: string;
  readonly mine: boolean;
  readonly sunk: boolean;
  readonly holder: boolean;
}

/** A battery's box: its label, whether it's the chosen one, and its reload bar's width. */
export interface BatteryView {
  readonly label: string;
  readonly chosen: boolean;
  readonly reload: string;
}

/** The captains, best first (the HUD's `captains` rows). */
export function standings(rows: readonly ScoreCardRow[]): Captain[] {
  return rows.map((r) => ({ ...r.scoreCard, entity: r.entity })).sort(compareStanding);
}

export function clockText(match: HudMatchValues, timers: HudTimersValues): string {
  const s = Math.max(0, Math.ceil(match.phase === "playing" ? timers.timeLeft : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** `#rrggbb` with an alpha (0 to 1) as `#rrggbbaa`; opaque stays `#rrggbb`. */
export function withAlpha(hex: string, alpha: number): string {
  const rgb = hex.slice(0, 7);
  return alpha >= 1 ? rgb : rgb + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

/** The line in the middle: raising the sails, sunk, or who won. */
export function statusText(player: HudPlayerValues, match: HudMatchValues, order: readonly ScoreCardValues[]): string {
  if (!player.present) return "Raising the sails...";
  if (match.phase === "over") {
    const winner = order.find((s) => s.team === match.winner);
    return winner?.mine ? "You are the King of Pirates!" : `${winner ? winner.name : "Nobody"} is the King of Pirates`;
  }
  return player.sunk > 0 ? `Sunk! Back in ${Math.ceil(player.sunk)}` : "";
}

/** The results once the match is over: always eight lines, so the view keeps its elements (empty ones take no room). */
export function resultLines(match: HudMatchValues, order: readonly ScoreCardValues[]): string[] {
  const lines = match.phase === "over" ? order.map((s, i) => `${i + 1}.  ${s.name}   ${s.score} pts   ${s.kills} sunk`) : [];
  return Array.from({ length: BOARD_ROWS }, (_, i) => lines[i] ?? "");
}

/** Under the results: the room's note, or the countdown to the next match. */
export function nextText(match: HudMatchValues, timers: HudTimersValues): string {
  if (match.phase !== "over") return "";
  const left = Math.max(0, Math.ceil(timers.resultsLeft));
  return match.resultsNote || (left > 0 ? `Next match in ${left}` : "");
}

/** The middle's background: shown under the results. */
export function middleBackground(match: HudMatchValues, order: readonly ScoreCardValues[]): string {
  return withAlpha("#0d1219", match.phase === "over" && order.length ? 0.85 : 0);
}

/** The power-ups in effect. */
export function powersText(player: HudPlayerValues, match: HudMatchValues, timers: HudTimersValues): string {
  const powers: string[] = [];
  if (player.present && player.wind > 0) powers.push(`Wind in your sails ${Math.ceil(player.wind)}s`);
  if (player.present && player.ghost > 0) powers.push(`Ghost ship ${Math.ceil(player.ghost)}s - off enemy charts${player.cloud ? " - F: drop a fog cloud" : ""}`);
  if (timers.storm > 0) powers.push(match.stormIsMine ? `Your storm ${Math.ceil(timers.storm)}s` : `Stormy seas ${Math.ceil(timers.storm)}s - beware lightning!`);
  return powers.join("   |   ");
}

export function hullOf(player: HudPlayerValues): { label: string; width: string; fill: string; swatch: string | null } {
  const hp = player.hp;
  return { label: `Hull ${Math.ceil(hp)}`, width: `${Math.round((hp / player.maxHp) * 100)}%`, fill: hp > 50 ? "#59cc4d" : hp > 25 ? "#e6a63d" : "#e6403d", swatch: player.color || null };
}

export function batteryOf(player: HudPlayerValues, controls: HudControlsValues, side: "port" | "starboard"): BatteryView {
  const reload = side === "port" ? player.reloadPort : player.reloadStarboard;
  // "[A] Port", "Starboard [D]": the player's binding for it.
  const label = side === "port" ? `[${controls.port}] Port` : `Starboard [${controls.starboard}]`;
  return { label: reload > 0 ? `${label}  ${reload.toFixed(1)}s` : `${label}  ready`, chosen: player.battery === side, reload: `${Math.round((1 - reload / player.reloadTime) * 100)}%` };
}

/** The help line, naming the player's own bindings for the device they last used. */
export function helpText(controls: HudControlsValues): string {
  return [`${controls.steer}: steer`, `${controls.port} / ${controls.starboard}: battery`, `${controls.fire}: fire`, `${controls.drop}: fog cloud (ghost ship)`, `${controls.leave}: leave the match`].join("   |   ");
}

/** The leaderboard: a row per captain, best first, with the flag on its holder's row and this captain's row lit. */
export function boardOf(order: readonly Captain[], scores: HudScoresValues): BoardRow[] {
  return order.slice(0, BOARD_ROWS).map((s, i) => ({ entity: s.entity, team: s.team, rank: `${i + 1}.`, name: s.name, score: String(s.score), swatch: s.color, mine: s.mine, sunk: s.sunk, holder: s.team === scores.holder }));
}

export function legendOf(scores: HudScoresValues): string {
  if (scores.flag === "loose") return "Flag: loose";
  if (scores.flag === "held") return `Flag: ${scores.flagHolder}`;
  if (scores.flag === "ghost") return `Flag: ${scores.flagHolder}, a ghost`;
  return "Flag: hidden in the fog";
}

/**
 * The minimap's dots by layer: land, fog clouds, power-ups and the loose flag (`chart`, every ChartSpot but ships'), and
 * the ships afloat that `viewer`'s chart shows (`fleet`, by their `Awareness`), the flag's holder ringed.
 */
export function dotsOf(chart: readonly ChartRow[], fleet: readonly FleetRow[], viewer: number, holder: number): Record<Layer, Dot[]> {
  const dots: Record<Layer, Dot[]> = { land: [], clouds: [], pickups: [], "flag-dots": [], ships: [] };
  for (const { chartSpot: m } of chart) {
    if (!m.shown) continue;
    switch (m.kind) {
      case "land":
        dots.land.push(dot(m.x, m.y, Math.max(3, m.size), "#c9b47a", 1));
        break;
      case "cloud":
        dots.clouds.push(dot(m.x, m.y, m.size, "#dfe5ea", 0.55));
        break;
      case "pickup":
        dots.pickups.push(dot(m.x, m.y, 6, m.color, 1));
        break;
      case "flag":
        dots["flag-dots"].push(dot(m.x, m.y, 9, "#ffd966", 1, "#3a2a00", 2));
        break;
    }
  }
  const bit = teamBit(viewer);
  for (const { chartSpot: m, awareness, scoreCard } of fleet) {
    if (!m.shown || (awareness.chartedBy & bit) === 0) continue;
    const ringed = scoreCard.team === holder;
    dots.ships.push(dot(m.x, m.y, scoreCard.mine ? 12 : 9, m.color, 1, ringed ? "#ffd966" : scoreCard.mine ? "#ffffff" : "#10161d", ringed || scoreCard.mine ? 2 : 1));
  }
  return dots;
}

/** A minimap dot centred at (x, y) on the chart, `size` UI pixels across, in a CSS colour with `alpha`. */
function dot(x: number, y: number, size: number, fill: string, alpha: number, border = "#000000", borderWidth = 0): Dot {
  const s = Math.round(size * 2) / 2;
  return { left: Math.round((x - s / 2) * 2) / 2, top: Math.round((y - s / 2) * 2) / 2, size: s, round: s / 2, fill: withAlpha(fill, alpha), borderWidth, border };
}

/** The banner near and past the arena's edge, or null inside. */
export function edgeOf(screen: HudScreenValues): { title: string; detail: string; background: string; opacity: number } | null {
  if (screen.edge === "outside") return { title: "Return to the battle!", detail: `You're taking damage - steer ${screen.way}`, background: withAlpha("#bf1f14", 0.88), opacity: screen.pulse };
  if (screen.edge === "near") return { title: "The edge of the arena", detail: `Turn back ${screen.way} - beyond it your hull takes damage`, background: withAlpha("#b3730f", 0.85), opacity: 1 };
  return null;
}

/** The note while this ship hides in a fog cloud, or null. */
export function fogText(screen: HudScreenValues): string | null {
  if (!screen.fog) return null;
  return screen.fog === "own" ? "Your enemies can't see you" : "Hidden from all but the cloud's captain";
}
