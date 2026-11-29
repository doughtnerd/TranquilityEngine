/**
 * A playlist instance's own clock across pauses (ADR 0362 §1): the heard clock less the time the playback has been held.
 * While paused it holds at one heard time; what the instance would have done meanwhile waits here (its timers, the
 * parameters that changed, the voices that started held) until the resume moves it on by the time held.
 *
 * It owns the time arithmetic only: the instance asks the playlist host for the earliest stampable time and applies a
 * pause or a resume to its voices and its system's timers.
 */

/** A timer set aside while paused: the heard time it was due at and what it runs. */
export interface HeldTimer {
  readonly at: number;
  readonly run: () => void;
}

/** What a resume hands back: how long the playback was held, and what waited for it. */
export interface Resumed {
  /** Heard seconds between the hold and the continue. */
  readonly held: number;
  /** The timers that waited, their heard times moved on by `held`. */
  readonly timers: readonly HeldTimer[];
  /** The parameters that changed while paused, in the order they first changed. */
  readonly parameters: readonly string[];
}

export class PauseClock {
  /** Heard seconds the instance has been held: its clock runs this far behind the heard clock. */
  private heldFor = 0;
  /** While paused: the heard time its voices hold at; null while it plays. */
  private holdAt: number | null = null;
  /** The heard time the last resume continues at: the instance's clock holds until the heard clock reaches it. */
  private continueAt = Number.NEGATIVE_INFINITY;
  private heldTimers: HeldTimer[] = [];
  private readonly heldParameters = new Set<string>();
  /** Voices started while paused (they start held, and their voice time counts from their own start). */
  private readonly bornHeld = new WeakSet<object>();

  get paused(): boolean { return this.holdAt !== null; }

  /** While paused: the heard time the playback holds at; null while it plays. */
  get hold(): number | null { return this.holdAt; }

  /** Heard seconds held so far (instance time `t` is heard at `t + offset`). */
  get offset(): number { return this.heldFor; }

  /** The instance's time at heard time `t`: held from the pause's hold until the resume continues, then on. */
  localTime(t: number): number {
    return (this.holdAt !== null ? Math.min(t, this.holdAt) : Math.max(t, this.continueAt)) - this.heldFor;
  }

  /** The heard time of instance time `t` (what a stamp is sent with, and what the public API reports). */
  heard(t: number): number {
    return t + this.heldFor;
  }

  /** Holds at the earliest stampable heard time `earliest` (never before the last continue); returns the hold. */
  pause(earliest: number, timers: HeldTimer[]): number {
    const at = Math.max(earliest, this.continueAt);
    this.holdAt = at;
    this.heldTimers = timers;
    return at;
  }

  /** The heard time a resume asked at `earliest` continues at (never before the hold); null while it plays. */
  continueTime(earliest: number): number | null {
    return this.holdAt === null ? null : Math.max(earliest, this.holdAt);
  }

  /** Continues at heard time `at` (from `continueTime`): the clock moves on by the time held, and what waited is handed back. */
  resume(at: number): Resumed {
    const held = at - this.holdAt!;
    this.heldFor += held;
    this.holdAt = null;
    this.continueAt = at;
    const timers = this.heldTimers.map((t) => ({ at: t.at + held, run: t.run }));
    this.heldTimers = [];
    const parameters = [...this.heldParameters];
    this.heldParameters.clear();
    return { held, timers, parameters };
  }

  /** The instance stopped: the hold ends and what waited is dropped; returns the hold it had (null: it wasn't paused). */
  drop(): number | null {
    const hold = this.holdAt;
    this.holdAt = null;
    this.heldTimers = [];
    this.heldParameters.clear();
    return hold;
  }

  /** While paused: a timer due at instance time `at` waits with the others. */
  holdTimer(at: number, run: () => void): void {
    this.heldTimers.push({ at: at + this.heldFor, run });
  }

  /** While paused: parameter `name` changed (the tree hears it at the resume). */
  holdParameter(name: string): void {
    this.heldParameters.add(name);
  }

  /** A voice started while paused: it holds until the resume, and its voice time counts from its own start. */
  noteBornHeld(voice: object): void {
    this.bornHeld.add(voice);
  }

  isBornHeld(voice: object): boolean {
    return this.bornHeld.has(voice);
  }
}
