// Teams as the rules and the HUD both read them: who's ahead, and a team's bit in a mask of teams (ADR 0681's
// `Awareness`). No imports, so the HUD's component can use it as it is.

/** A team's bit in a mask of viewers (`Awareness.seenBy`): bits 0 to 30 for teams 0 to 30, bit 31 for "no ship yet" (-1). */
export function teamBit(team: number): number {
  return team >= 0 && team < 31 ? 1 << team : 1 << 31;
}

/** What standings are ranked by. */
export interface Standing {
  readonly score: number;
  readonly kills: number;
  readonly sinks: number;
  readonly team: number;
}

/** Ranking order, best first: score, then enemy ships sunk (the tiebreaker), then fewest times sunk, then team. */
export function compareStanding(a: Standing, b: Standing): number {
  return b.score - a.score || b.kills - a.kills || a.sinks - b.sinks || a.team - b.team;
}
