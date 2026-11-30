// The zone manager's active set (ADR 0162 step 3; architecture §2.2, §3.3; ADR 0560), re-planned every few frames:
// zones with send energy, a usable IR and `wet` > 0 are ranked by `priority`, then energy; the best `maxActive` are
// winners. A free place is taken at once; to replace a winner of the same priority a challenger needs 1.5× its energy
// for 500 ms of game time; a higher priority replaces it at once. A zone left out while the places are full is faded.
// Pure: it reads and marks the zones it is given and nothing else.

/** @internal [ARCH §2.2]: a challenger needs this many times the weakest active zone's energy… */
export const ZONE_SWAP_RATIO = 1.5;
/** @internal …for this long (game seconds). */
export const ZONE_SWAP_SECONDS = 0.5;

/** @internal What planning reads of a zone, and what it marks. */
export interface PlannedZone {
  readonly comp: { readonly priority: number; readonly wet: number };
  readonly kernel: { readonly state: string; readonly message: string } | null;
  /** This frame's send energy. */
  readonly energy: number;
  /** In the active set. */
  winner: boolean;
  /** Game seconds the best challenger has beaten this (weakest) winner. */
  challenge: number;
  /** 1 for the best eligible zone, 0 for an ineligible one. */
  rank: number;
  /** Why it is out of the active set ("" eligible). */
  why: string;
}

/**
 * Re-plans the active set of `zones` for at most `maxActive` winners, `dt` game seconds after the last plan, marking
 * each zone's `winner`, `rank`, `challenge` and `why`. Returns the zones faded: eligible but left out while the places
 * are full, best first.
 */
export function planZones<Z extends PlannedZone>(zones: readonly Z[], maxActive: number, dt: number): Z[] {
  for (const z of zones) {
    const k = z.kernel;
    if (k && k.state === "failed") z.why = `IR failed: ${k.message}`;
    else if (!(z.comp.wet > 0)) z.why = "wet 0";
    else if (z.energy <= 0) z.why = "no sources inside";
    else z.why = "";
  }
  const eligible = (z: Z) => z.why === "";
  // Winners that lost their energy or their IR drop out.
  for (const z of zones) if (z.winner && !eligible(z)) z.winner = false;
  const better = (a: Z, b: Z) => (a.comp.priority !== b.comp.priority ? a.comp.priority - b.comp.priority : a.energy - b.energy);
  const ranked = zones.filter(eligible).sort((a, b) => better(b, a));
  ranked.forEach((z, r) => (z.rank = r + 1));
  for (const z of zones) if (!eligible(z)) z.rank = 0;
  let winners = ranked.filter((z) => z.winner).length;
  // Free places are taken at once, best first.
  for (const z of ranked) {
    if (winners >= maxActive) break;
    if (!z.winner) {
      z.winner = true;
      z.challenge = 0;
      winners++;
    }
  }
  while (winners > maxActive) {
    const weakest = ranked.filter((z) => z.winner).pop()!;
    weakest.winner = false;
    winners--;
  }
  // One challenge per replan: the best loser against the weakest winner.
  const challenger = ranked.find((z) => !z.winner);
  const actives = ranked.filter((z) => z.winner);
  const weakest = actives[actives.length - 1];
  if (challenger && weakest) {
    const p = challenger.comp.priority - weakest.comp.priority;
    if (p > 0) swap(challenger, weakest);
    else if (p === 0 && challenger.energy > ZONE_SWAP_RATIO * weakest.energy) {
      weakest.challenge += dt;
      if (weakest.challenge >= ZONE_SWAP_SECONDS) swap(challenger, weakest);
    } else weakest.challenge = 0;
  } else if (weakest) weakest.challenge = 0;
  // Faded: eligible but left out while the places are full.
  const faded = ranked.filter((z) => !z.winner);
  for (const z of faded) z.why = `faded: preset has ${maxActive} reverb${maxActive === 1 ? "" : "s"}`;
  return faded;
}

function swap(win: PlannedZone, lose: PlannedZone): void {
  win.winner = true;
  win.challenge = 0;
  lose.winner = false;
  lose.challenge = 0;
}
