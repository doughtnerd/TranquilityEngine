import { Animator, DEG2RAD, GameBehavior, Quaternion, behavior, field } from "myco";
import { cityClock } from "../cityClock";

/**
 * A pedestrian walking round a block on its sidewalk: a square loop of half-size `half` about (`centerX`, `centerZ`),
 * at `speed` metres a second from `phase` metres along it. Its place is a function of the city's clock only
 * (`cityClock`), so a benchmark run that steps the clock by frame sees every walker in the same place on the same
 * frame. The prefab holds the rest: the skeleton, and the Animator whose graph blends idle, walk and brisk walk by
 * the `speed` parameter, which this sets once.
 */
@behavior("nightcity.SidewalkWalker")
export class SidewalkWalker extends GameBehavior {
  @field(Number) centerX = 0;
  @field(Number) centerZ = 0;
  /** Half the loop's side, in metres. */
  @field(Number) half = 27;
  /** Metres per second. */
  @field(Number) speed = 1.3;
  /** Where on the loop it starts, in metres. */
  @field(Number) phase = 0;
  /** Walk the loop clockwise seen from above (the default is counter-clockwise). */
  @field(Boolean) clockwise = false;

  private side = -1;
  private y = 0;
  private readonly headings: Quaternion[] = [];

  start(): void {
    this.y = this.transform.position.y;
    // The four sides' headings: +X, +Z, -X, -Z (counter-clockwise seen from above), turned round for clockwise.
    for (const yaw of [90, 0, -90, 180]) this.headings.push(Quaternion.euler(0, (yaw + (this.clockwise ? 180 : 0)) * DEG2RAD, 0));
    this.node.getComponent(Animator)?.set("speed", this.speed);
    this.update();
  }

  update(): void {
    const h = this.half, perimeter = 8 * h;
    let s = (this.phase + this.speed * cityClock.time) % perimeter;
    if (this.clockwise) s = perimeter - s;
    const side = Math.min(3, Math.floor(s / (2 * h)));
    const u = s - side * 2 * h - h; // -h .. h along the side
    let x: number, z: number;
    if (side === 0) (x = u), (z = -h);
    else if (side === 1) (x = h), (z = u);
    else if (side === 2) (x = -u), (z = h);
    else (x = -h), (z = -u);
    const p = this.transform.position;
    p.set(this.centerX + x, this.y, this.centerZ + z);
    this.transform.position = p;
    if (side !== this.side) {
      this.side = side;
      this.transform.rotation = this.headings[side]!; // clockwise walkers' headings are already turned round
    }
  }
}
