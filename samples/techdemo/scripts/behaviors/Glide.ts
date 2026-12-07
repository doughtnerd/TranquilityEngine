import { GameBehavior, Quaternion, Time, behavior, field } from "myco";

/**
 * Glides its node round a circle with a slow rise and fall, banking into the turn: the gulls over the pier (station 3).
 * It only moves the node; the gull prefab holds its body and the `TrailRenderer` that draws the wake in the air.
 */
@behavior("techdemo.Glide")
export class Glide extends GameBehavior {
  /** The circle's centre (x, y, z), its radius and the angular speed (degrees per second; negative turns clockwise). */
  @field(Number) centerX = 0;
  @field(Number) centerY = 20;
  @field(Number) centerZ = 0;
  @field(Number) radius = 25;
  @field(Number) degreesPerSecond = 12;
  /** The rise and fall: metres and seconds. */
  @field(Number) bob = 2.5;
  @field(Number) bobPeriod = 9;
  /** Where on the circle it starts, in degrees. */
  @field(Number) phase = 0;
  /** Bank angle in degrees. */
  @field(Number) bank = 18;

  private clock = 0;

  update(): void {
    this.clock += Time.deltaTime;
    const a = ((this.phase + this.degreesPerSecond * this.clock) * Math.PI) / 180;
    const y = this.centerY + this.bob * Math.sin((this.clock / this.bobPeriod) * Math.PI * 2 + a);
    this.transform.position = [this.centerX + this.radius * Math.cos(a), y, this.centerZ + this.radius * Math.sin(a)];
    // Heading along the tangent (+Z forward), banked toward the centre.
    const s = Math.sign(this.degreesPerSecond) || 1;
    const yaw = Math.atan2(-Math.sin(a) * s, Math.cos(a) * s);
    this.transform.rotation = Quaternion.euler(0, yaw, (-s * this.bank * Math.PI) / 180);
  }
}
