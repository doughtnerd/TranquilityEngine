// How the HUD shows the game's facts (ADR 0667): pure functions from the view model's facts (hudModel.ts) to what
// ui/HudScreen.svelte draws: texts, widths, colours and the minimap's dots. No state and no engine calls, so the component
// can import it as it is (a copy of it in the UI's bundle would behave the same).
import type { CaptainFacts, ChartMark, ControlFacts, MatchFacts, PlayerFacts, ScoreFacts, ScreenFacts, TimerFacts } from "./hudModel";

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

/** A leaderboard row. */
export interface BoardRow {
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

export function clockText(match: MatchFacts, timers: TimerFacts): string {
  const s = Math.max(0, Math.ceil(match.phase === "playing" ? timers.timeLeft : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** `#rrggbb` with an alpha (0 to 1) as `#rrggbbaa`; opaque stays `#rrggbb`. */
export function withAlpha(hex: string, alpha: number): string {
  const rgb = hex.slice(0, 7);
  return alpha >= 1 ? rgb : rgb + Math.round(alpha * 255).toString(16).padStart(2, "0");
}

/** The line in the middle: raising the sails, sunk, or who won. */
export function statusText(player: PlayerFacts, match: MatchFacts, scores: ScoreFacts): string {
  if (!player.present) return "Raising the sails...";
  if (match.phase === "over") {
    const winner = scores.order.find((s) => s.team === match.winner);
    return winner?.mine ? "You are the King of Pirates!" : `${winner ? winner.name : "Nobody"} is the King of Pirates`;
  }
  return player.sunk > 0 ? `Sunk! Back in ${Math.ceil(player.sunk)}` : "";
}

/** The results once the match is over: always eight lines, so the view keeps its elements (empty ones take no room). */
export function resultLines(match: MatchFacts, scores: ScoreFacts): string[] {
  const lines = match.phase === "over" ? scores.order.map((s, i) => `${i + 1}.  ${s.name}   ${s.score} pts   ${s.kills} sunk`) : [];
  return Array.from({ length: BOARD_ROWS }, (_, i) => lines[i] ?? "");
}

/** Under the results: the room's note, or the countdown to the next match. */
export function nextText(match: MatchFacts, timers: TimerFacts): string {
  if (match.phase !== "over") return "";
  const left = Math.max(0, Math.ceil(timers.resultsLeft));
  return match.resultsNote ?? (left > 0 ? `Next match in ${left}` : "");
}

/** The middle's background: shown under the results. */
export function middleBackground(match: MatchFacts, scores: ScoreFacts): string {
  return withAlpha("#0d1219", match.phase === "over" && scores.order.length ? 0.85 : 0);
}

/** The power-ups in effect. */
export function powersText(player: PlayerFacts, match: MatchFacts, timers: TimerFacts): string {
  const powers: string[] = [];
  if (player.present && player.wind > 0) powers.push(`Wind in your sails ${Math.ceil(player.wind)}s`);
  if (player.present && player.ghost > 0) powers.push(`Ghost ship ${Math.ceil(player.ghost)}s - off enemy charts${player.cloud ? " - F: drop a fog cloud" : ""}`);
  if (timers.storm > 0) powers.push(match.stormIsMine ? `Your storm ${Math.ceil(timers.storm)}s` : `Stormy seas ${Math.ceil(timers.storm)}s - beware lightning!`);
  return powers.join("   |   ");
}

export function hullOf(player: PlayerFacts): { label: string; width: string; fill: string; swatch: string | null } {
  const hp = player.hp;
  return { label: `Hull ${Math.ceil(hp)}`, width: `${Math.round((hp / player.maxHp) * 100)}%`, fill: hp > 50 ? "#59cc4d" : hp > 25 ? "#e6a63d" : "#e6403d", swatch: player.color };
}

export function batteryOf(player: PlayerFacts, controls: ControlFacts, side: "port" | "starboard"): BatteryView {
  const reload = side === "port" ? player.reloadPort : player.reloadStarboard;
  const label = side === "port" ? controls.port : controls.starboard;
  return { label: reload > 0 ? `${label}  ${reload.toFixed(1)}s` : `${label}  ready`, chosen: player.battery === side, reload: `${Math.round((1 - reload / player.reloadTime) * 100)}%` };
}

/** The leaderboard: a row per captain, best first, with the flag on its holder's row and this captain's row lit. */
export function boardOf(scores: ScoreFacts): BoardRow[] {
  return scores.order.slice(0, BOARD_ROWS).map((s: CaptainFacts, i) => ({ team: s.team, rank: `${i + 1}.`, name: s.name, score: String(s.score), swatch: s.color, mine: s.mine, sunk: s.sunk, holder: s.team === scores.holder }));
}

export function legendOf(scores: ScoreFacts): string {
  const f = scores.flag;
  if (f.state === "loose") return "Flag: loose";
  if (f.state === "held") return `Flag: ${f.holderName}`;
  if (f.state === "ghost") return `Flag: ${f.holderName}, a ghost`;
  return "Flag: hidden in the fog";
}

/** The minimap's dots by layer, from the chart's marks. */
export function dotsOf(marks: readonly ChartMark[]): Record<Layer, Dot[]> {
  const dots: Record<Layer, Dot[]> = { land: [], clouds: [], pickups: [], "flag-dots": [], ships: [] };
  for (const m of marks) {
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
      case "ship":
        dots.ships.push(dot(m.x, m.y, m.mine ? 12 : 9, m.color, 1, m.holder ? "#ffd966" : m.mine ? "#ffffff" : "#10161d", m.holder || m.mine ? 2 : 1));
        break;
    }
  }
  return dots;
}

/** A minimap dot centred at (x, y) on the chart, `size` UI pixels across, in a CSS colour with `alpha`. */
function dot(x: number, y: number, size: number, fill: string, alpha: number, border = "#000000", borderWidth = 0): Dot {
  const s = Math.round(size * 2) / 2;
  return { left: Math.round((x - s / 2) * 2) / 2, top: Math.round((y - s / 2) * 2) / 2, size: s, round: s / 2, fill: withAlpha(fill, alpha), borderWidth, border };
}

/** The banner near and past the arena's edge, or null inside. */
export function edgeOf(screen: ScreenFacts): { title: string; detail: string; background: string; opacity: number } | null {
  const e = screen.edge;
  if (!e) return null;
  if (e.state === "outside") return { title: "Return to the battle!", detail: `You're taking damage - steer ${e.way}`, background: withAlpha("#bf1f14", 0.88), opacity: e.pulse };
  return { title: "The edge of the arena", detail: `Turn back ${e.way} - beyond it your hull takes damage`, background: withAlpha("#b3730f", 0.85), opacity: 1 };
}

/** The note while this ship hides in a fog cloud, or null. */
export function fogText(screen: ScreenFacts): string | null {
  if (!screen.fog) return null;
  return screen.fog === "own" ? "Your enemies can't see you" : "Hidden from all but the cloud's captain";
}
