// ADR 0362 §1; ADR 0525: the bookkeeping of stamped pauses and resumes on the core voices. A stamped SET_PAUSED lands on
// the core at a frame; until then the mirror keeps the old state (main must not force the voice virtual before the core
// holds it, nor promote it before the core resumes it: the core drops a promote while paused). And while a voice is held
// the core keeps its stamped records, landing them as many frames later as it was held, so the table's stamped log moves
// the same way at the resume. `CoreVoices.setPaused` (`voices.ts`) decides and sends; this remembers what lands when.
import type { VoiceTable } from "./voiceTable";

const FLIP_NONE = 0;
const FLIP_PAUSE = 1;
const FLIP_RESUME = 2;

/** @internal Per slot: a pending stamped pause or resume, and where a held voice's hold began. */
export class PauseFlips {
  /** Per slot, the stamped change (`FLIP_*`) the mirror takes at `flipAt` (where the voice holds, or where it continues). */
  private readonly flipTo: Uint8Array;
  private readonly flipAt: Float64Array;
  /** Slots with a pending change. */
  private count = 0;
  /** Per slot, the frame a pause's hold begins on the core (NaN: not held). */
  private readonly holdFrom: Float64Array;

  constructor(private readonly table: Pick<VoiceTable, "capacity" | "shiftStamped">) {
    this.flipTo = new Uint8Array(table.capacity);
    this.flipAt = new Float64Array(table.capacity);
    this.holdFrom = new Float64Array(table.capacity).fill(Number.NaN);
  }

  /** Whether any slot has a pending change (`land` has work). */
  get pending(): boolean {
    return this.count > 0;
  }

  /** Slot `i`'s pause (`paused`) or resume lands on the core at context frame `at`; the mirror takes it then (`land`). */
  schedule(i: number, paused: boolean, at: number): void {
    if (this.flipTo[i] === FLIP_NONE) this.count++;
    this.flipTo[i] = paused ? FLIP_PAUSE : FLIP_RESUME;
    this.flipAt[i] = at;
  }

  /** Whether slot `i` has a stamped pause or resume on its way. */
  has(i: number): boolean {
    return this.flipTo[i] !== FLIP_NONE;
  }

  /** The context frame slot `i`'s stamped resume lands at, or null when no resume is on its way. */
  resumeAt(i: number): number | null {
    return this.flipTo[i] === FLIP_RESUME ? this.flipAt[i]! : null;
  }

  /** Slot `i`'s pending change, if any, is dropped (a newer pause or resume replaces it). */
  drop(i: number): void {
    if (this.flipTo[i] === FLIP_NONE) return;
    this.flipTo[i] = FLIP_NONE;
    this.count--;
  }

  /** Every pending change whose frame is at or before `now` is dropped and handed to `apply(i, paused, frame)`, in slot order. */
  land(now: number, apply: (i: number, paused: boolean, frame: number) => void): void {
    for (let i = 0; i < this.flipTo.length && this.count > 0; i++) {
      const to = this.flipTo[i]!;
      if (to === FLIP_NONE || this.flipAt[i]! > now) continue;
      const frame = this.flipAt[i]!;
      this.drop(i);
      apply(i, to === FLIP_PAUSE, frame);
    }
  }

  /** A pause's hold begins at `frame` on the core, or a resume continues there: the stamped log follows the core. */
  heldFrom(i: number, paused: boolean, frame: number): void {
    if (paused) {
      if (Number.isNaN(this.holdFrom[i]!)) this.holdFrom[i] = frame;
      return;
    }
    const from = this.holdFrom[i]!;
    this.holdFrom[i] = Number.NaN;
    if (!Number.isNaN(from)) this.table.shiftStamped(i, from, frame - from);
  }

  /** Slot `i` was freed: its pending change and hold go. */
  forget(i: number): void {
    this.drop(i);
    this.holdFrom[i] = Number.NaN;
  }
}
