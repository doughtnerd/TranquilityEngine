/**
 * A gain lane's ramp on the heard clock (ADR 0172 §1.3, 0344; ADR 0529): the one record the mixer keeps per lane it
 * writes, and the maths the mixer, the core's lane writer and the editor's views read it with. A fade is one record,
 * not one step per display frame.
 *
 * Pure; no plugin, no DOM.
 */

/** How a ramp moves: linear in gain, or linear in dB (ADR 0344 snapshot fades; a ramp to or from 0 is linear). */
export type RampLaw = "linear" | "db";

/**
 * One lane's ramp on the heard clock: `from` at `start`, `to` at `start + seconds`, linear between (§3.1; in dB with law
 * `db`, when both ends are above 0). `seconds` 0 is an asap write: main reads `to` at once and the lane writer ramps it
 * over `BUS_MIN_RAMP_MS` (never an unramped step). `seq` grows on every write, so a writer can tell which lanes moved
 * since it last looked.
 */
export interface Ramp {
  from: number;
  to: number;
  /** Heard seconds (`Audio.time`'s base). */
  start: number;
  seconds: number;
  law: RampLaw;
  seq: number;
}

/** A ramp's value at heard time `now` (law `db` with both ends above 0: geometric, as the core's `Decibel` law). */
export function rampAt(r: Ramp, now: number): number {
  if (!(r.seconds > 0) || now >= r.start + r.seconds) return r.to;
  if (now <= r.start) return r.from;
  const u = (now - r.start) / r.seconds;
  if (r.law === "db" && r.from > 0 && r.to > 0) return r.from * Math.pow(r.to / r.from, u);
  return r.from + (r.to - r.from) * u;
}

/** Whether `r` changes value somewhere in (`a`, `b`]: a frame that spans any of it must re-send the mix. */
export function rampMoves(r: Ramp, a: number, b: number): boolean {
  return r.from !== r.to && r.seconds > 0 && r.start < b && r.start + r.seconds > a;
}

/**
 * Move `r`'s anchor from clock reading `now` to `at` (a clock swap), keeping its value now, what is left of it and, for
 * a ramp stamped to start later (the backend's lookahead), the wait before it starts: the whole record shifts.
 */
export function rebaseRamp(r: Ramp, now: number, at: number): void {
  if (Number.isFinite(at - now)) r.start += at - now;
}
