import { DEG2RAD, GameBehavior, Quaternion, behavior, field } from "myco";
import { cityClock } from "../cityClock";

/**
 * A ceiling fan's light (ADR 0785 §8): turns its node about its own forward axis by the city's clock, so the spot
 * light's fan-blade cookie sweeps round on the sidewalk below. The angle comes from the clock, so a benchmark that steps
 * the clock by frame sees the same blades on the same frame.
 */
@behavior("nightcity.FanLight")
export class FanLight extends GameBehavior {
  /** Degrees a second. */
  @field(Number) speed = 120;
  /** Degrees at the clock's start, so neighbouring fans differ. */
  @field(Number) phase = 0;

  /** The node's rotation as placed, which the turn is applied on top of. */
  private readonly base = new Quaternion();
  private readonly turn = new Quaternion();

  start(): void {
    this.base.copy(this.transform.rotation);
  }

  update(): void {
    const half = ((this.phase + this.speed * cityClock.time) * DEG2RAD) / 2;
    this.turn.set(0, 0, Math.sin(half), Math.cos(half));
    this.transform.rotation.copy(this.base).multiply(this.turn);
  }
}
