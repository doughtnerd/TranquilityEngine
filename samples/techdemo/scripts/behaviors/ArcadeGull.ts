import { GameBehavior, Time, behavior, field } from "myco";

/**
 * A gull of Harbour Runner (station 8): glides back and forth between two x positions in its parent's frame, bobbing,
 * and faces the way it flies by mirroring its node (the skinned wings follow). Its wing beat is the Animator's clip.
 */
@behavior("techdemo.ArcadeGull")
export class ArcadeGull extends GameBehavior {
  /** One end of its beat, in the parent's units. */
  @field(Number) fromX = 0;
  /** The other end. */
  @field(Number) toX = 10;
  /** Units per second. */
  @field(Number) speed = 2.5;
  /** How far it rises and falls, in units. */
  @field(Number) bob = 0.5;

  private dir = 1;
  private baseY = 0;
  private clock = 0;

  start(): void {
    this.baseY = this.transform.position.y;
    this.clock = Math.random() * 10;
  }

  update(): void {
    const dt = Time.deltaTime;
    this.clock += dt;
    const lo = Math.min(this.fromX, this.toX), hi = Math.max(this.fromX, this.toX);
    const p = this.transform.position; // a live view: writing its components moves the node, nothing allocated
    let x = p.x + this.dir * this.speed * dt;
    if (x >= hi) { x = hi; this.dir = -1; }
    else if (x <= lo) { x = lo; this.dir = 1; }
    p.x = x;
    p.y = this.baseY + Math.sin(this.clock * 1.7) * this.bob;
    const s = this.transform.scale;
    if (Math.sign(s.x) !== this.dir) s.x = Math.abs(s.x) * this.dir;
  }
}
