import type { Audio } from "myco";

/** The stress mix's leaf buses (`Bus00`..`Bus26`), which the storm plays on and the churn fades and mutes. */
export const LEAVES = 27;
export const leaf = (i: number): string => `Bus${String(i % LEAVES).padStart(2, "0")}`;

/** What the churn needs of `Audio`: its buses' levels and mutes. */
export type ChurnAudio = { bus(name: string): Pick<ReturnType<typeof Audio.bus>, "mute" | "fadeTo" | "authoredVolume"> };

/**
 * The stress test's bus churn (`Stress.ts`): a bus fades to a new level every 0.2 s, a leaf bus mutes for 0.75 s every
 * 1.5 s, and the snapshot toggles every 9 s. `stop` hears the muted bus again, so turning the churn off (key 3) never
 * leaves a bus silent.
 */
export class Churn {
  private churnClock = 0;
  private muteClock = 0;
  private snapshotClock = 0;
  private muted: { bus: string; until: number } | null = null;

  constructor(
    private readonly audio: ChurnAudio,
    private readonly rand: () => number,
    private readonly toggleSnapshot: () => void,
  ) {}

  /** `dt` seconds on, at `now` on the storm's clock. */
  step(dt: number, now: number): void {
    this.churnClock -= dt;
    if (this.churnClock <= 0) {
      this.churnClock = 0.2;
      const name = this.rand() < 0.2 ? `Mix${Math.floor(this.rand() * 4)}` : leaf(Math.floor(this.rand() * LEAVES));
      const target = 0.3 + this.rand() * 0.9;
      // `fadeTo` sets the multiplier on the authored volume (leaves 0.8, Mix buses 1): divide so the heard level is `target`, as before.
      const bus = this.audio.bus(name);
      bus.fadeTo(bus.authoredVolume > 0 ? target / bus.authoredVolume : target, 0.25);
    }
    this.muteClock -= dt;
    if (this.muted && now >= this.muted.until) this.unmute();
    if (this.muteClock <= 0) {
      this.muteClock = 1.5;
      if (!this.muted) {
        const bus = leaf(Math.floor(this.rand() * LEAVES));
        this.audio.bus(bus).mute = true;
        this.muted = { bus, until: now + 0.75 };
      }
    }
    this.snapshotClock -= dt;
    if (this.snapshotClock <= 0) {
      this.snapshotClock = 9;
      this.toggleSnapshot();
    }
  }

  /** The churn pauses: the bus it muted is heard again. */
  stop(): void {
    this.unmute();
  }

  private unmute(): void {
    if (!this.muted) return;
    this.audio.bus(this.muted.bus).mute = false;
    this.muted = null;
  }
}
