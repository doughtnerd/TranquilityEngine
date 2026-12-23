// The Stats view's list of GPU passes (ADR 0825): `Graphics.frameStats.passMs` as rows, largest first.
import type { PassMs } from "../engine/render/passTimes";

/** One pass of the list: its name and GPU time (ms). */
export interface PassRow {
  readonly name: string;
  readonly ms: number;
}

/** The list the Stats view shows: the `limit` slowest passes, and what the rest add up to. */
export interface PassList {
  readonly rows: readonly PassRow[];
  /** Passes past `limit` that ran (ms over 0), and their summed time. */
  readonly more: { readonly count: number; readonly ms: number } | null;
}

/** Passes the Stats view lists before folding the rest into one line. */
export const PASS_LIST_LIMIT = 10;

/** Passes that ran this frame (over 0 ms), largest first, the first `limit` and the rest folded. Null without timings. */
export function passList(passMs: PassMs | null, limit = PASS_LIST_LIMIT): PassList | null {
  if (!passMs) return null;
  const ran: PassRow[] = [];
  for (const name of Object.keys(passMs)) {
    const ms = passMs[name]!;
    if (ms > 0) ran.push({ name, ms });
  }
  ran.sort((a, b) => b.ms - a.ms || (a.name < b.name ? -1 : 1));
  const rest = ran.slice(limit);
  return { rows: ran.slice(0, limit), more: rest.length ? { count: rest.length, ms: rest.reduce((sum, r) => sum + r.ms, 0) } : null };
}
