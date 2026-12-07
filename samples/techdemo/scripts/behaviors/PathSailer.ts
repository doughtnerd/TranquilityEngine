import { GameBehavior, GameObject, ParticleSystem, Quaternion, Time, behavior, field } from "myco";

/**
 * Sails its node round an ellipse on the bay (station 2): the pinnace's gentle scripted course. It only moves the node
 * across the water and turns it to its heading; the prefab holds the rest (the `Buoyancy` in kinematic mode that sets
 * its height, pitch and roll on the waves, the `WaterWake` that measures its speed, the spray particles). The speed
 * breathes with a slow gust so the wake and the bow spray swell and fade.
 */
@behavior("techdemo.PathSailer")
export class PathSailer extends GameBehavior {
  /** The ellipse's centre on the water (x, z). */
  @field(Number) centerX = -180;
  @field(Number) centerZ = 0;
  /** Half its east-west and north-south extents, in metres. */
  @field(Number) radiusX = 70;
  @field(Number) radiusZ = 120;
  /** Mean speed, metres per second. */
  @field(Number) speed = 5;
  /** How much the gusts change the speed (0–1 of `speed`), and their period in seconds. */
  @field(Number) gust = 0.35;
  @field(Number) gustPeriod = 23;
  /** Sail anticlockwise seen from above (false: clockwise). */
  @field(Boolean) anticlockwise = true;
  /** Where on the ellipse it starts, 0–1 round it. */
  @field(Number) startAt = 0;
  /** Bow spray emitters whose emission follows the speed (0 at rest, 1 at `speed` × (1 + `gust`)). */
  @field([GameObject]) sprays: (GameObject | null)[] = [];

  private angle = 0;
  private yaw = 0;
  private clock = 0;

  awake(): void {
    this.angle = this.startAt * Math.PI * 2;
  }

  start(): void {
    const [x, z] = this.point(this.angle);
    const p = this.transform.position;
    this.transform.position = [x, p.y, z];
    this.yaw = this.heading(this.angle);
    this.transform.rotation = Quaternion.rotateY(this.yaw);
  }

  update(): void {
    const dt = Time.deltaTime;
    if (dt <= 0) return;
    this.clock += dt;
    const v = this.speed * (1 + this.gust * Math.sin((this.clock / this.gustPeriod) * Math.PI * 2));
    // Advance the angle so the distance travelled is v·dt: the ellipse's local speed is |dP/dθ|.
    const sign = this.anticlockwise ? 1 : -1;
    const s = Math.sin(this.angle), c = Math.cos(this.angle);
    const ds = Math.hypot(this.radiusX * c, this.radiusZ * s) || 1;
    this.angle += (sign * v * dt) / ds;
    const [x, z] = this.point(this.angle);
    const p = this.transform.position;
    this.transform.position = [x, p.y, z];
    // Turn by the heading's change only, so the tilt the buoyancy gave it stays.
    const yaw = this.heading(this.angle);
    let d = yaw - this.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw = yaw;
    this.transform.rotation = Quaternion.rotateY(d).multiply(this.transform.rotation).normalize();
    const spray = Math.max(0, Math.min(1, v / (this.speed * (1 + this.gust))));
    for (const node of this.sprays) {
      const ps = node?.getComponent(ParticleSystem);
      if (ps) ps.emissionScale = spray * spray;
    }
  }

  private point(angle: number): [number, number] {
    return [this.centerX + this.radiusX * Math.cos(angle), this.centerZ + this.radiusZ * Math.sin(angle)];
  }

  /** The yaw (about +Y, 0 facing +Z) of the path's tangent at `angle`, in the direction of travel. */
  private heading(angle: number): number {
    const sign = this.anticlockwise ? 1 : -1;
    const dx = -this.radiusX * Math.sin(angle) * sign, dz = this.radiusZ * Math.cos(angle) * sign;
    return Math.atan2(dx, dz);
  }
}
