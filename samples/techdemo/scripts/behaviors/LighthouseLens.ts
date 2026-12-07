import { GameBehavior, behavior, field, tween, type Tween } from "myco";

/**
 * Turns the lighthouse's lens carriage (station 9): the lens (transmission and iridescence), the lamp and the two
 * volumetric spot beams are its children, so the beams sweep with the lens. A looping linear tween (ADR 0371) drives
 * `angle` from 0 to 360 degrees once per `turnSeconds`, and this sets the carriage's yaw from it each frame: a
 * quaternion tween can't turn a full circle (0° and 360° are the same rotation), but an angle can.
 */
@behavior("techdemo.LighthouseLens")
export class LighthouseLens extends GameBehavior {
  /** Seconds per turn. */
  @field(Number) turnSeconds = 12;
  /** The carriage's yaw in degrees (the tween drives it). */
  @field(Number) angle = 0;

  private spin: Tween | null = null;

  start(): void {
    this.spin = tween(this as LighthouseLens, "angle", 360, { from: 0, duration: this.turnSeconds, ease: "linear", loops: -1 });
  }

  update(): void {
    const half = (this.angle * Math.PI) / 360;
    this.transform.rotation.set(0, Math.sin(half), 0, Math.cos(half));
  }

  onDestroy(): void {
    this.spin?.stop();
    this.spin = null;
  }
}
