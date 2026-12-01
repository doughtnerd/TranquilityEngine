import type { NetworkTime } from "./networkTime";
import { World } from "./World";

/** Frame timing for the current World (ADR 0011, 0032): each World has its own clock. */
export class Time {
  /** Scaled seconds since the last frame (0 while paused). */
  static get deltaTime(): number { return World.require().time.deltaTime; }
  /** Real seconds since the last frame, clamped to `maxFrameTime`. */
  static get unscaledDeltaTime(): number { return World.require().time.unscaledDeltaTime; }
  /** Seconds per fixed step (default 1/60). */
  static get fixedDeltaTime(): number { return World.require().time.fixedDeltaTime; }
  /** Throws a RangeError for 0, a negative or a non-finite step (ADR 0635): fixed steps need time to pass. */
  static set fixedDeltaTime(value: number) {
    if (!(Number.isFinite(value) && value > 0)) throw new RangeError(`Time.fixedDeltaTime must be a finite number of seconds above 0 (got ${value}).`);
    World.require().time.fixedDeltaTime = value;
  }
  /** Scaled seconds since the world started. */
  static get time(): number { return World.require().time.time; }
  static get fixedTime(): number { return World.require().time.fixedTime; }
  /** 0..1 progress between fixed steps. */
  static get fixedAlpha(): number { return World.require().time.fixedAlpha; }
  /** 1 = normal speed, 0 = paused (fixed steps stop; update keeps running with deltaTime 0). */
  static get timeScale(): number { return World.require().time.timeScale; }
  /** Negative values count as 0; NaN and Infinity throw a RangeError (ADR 0635): they'd make game time NaN. */
  static set timeScale(value: number) {
    if (Number.isNaN(value) || value === Infinity) throw new RangeError(`Time.timeScale must be a finite number (got ${value}).`);
    World.require().time.timeScale = Math.max(0, value);
  }
  static get frameCount(): number { return World.require().time.frameCount; }
  static get realtimeSinceStartup(): number { return World.require().time.realtimeSinceStartup; }
  /** Network ticks and round-trip time on a World linked by a transport (ADR 0033); undefined otherwise. */
  static get network(): NetworkTime | undefined { return World.require().time.network; }
}
