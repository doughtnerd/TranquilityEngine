import { Camera, Environment, Fog, GameBehavior, GameObject, behavior, field } from "myco";

/**
 * Turns this node's sky or fog on while the camera faces one way, and off otherwise. A World has one Environment and one
 * Fog (its first enabled ones), and the harness turns the camera to its stations, so a station each shows its own. It
 * reads the direction alone, not the clock: a station draws the same whatever came before it, once its sky's light is
 * baked. The World is paused; this runs on its frames.
 */
@behavior("fixture.AtYaw")
export class AtYaw extends GameBehavior {
  /** The camera's directions this node is on for, as yaws in degrees; each is good for 45° either way. */
  @field([Number]) yaws: number[] = [];

  update(): void {
    // (a camera looking up faces the way its right side is square to)
    const right = GameObject.findObjectsOfType(Camera)[0]!.node.transform!.transformDirection([1, 0, 0]);
    const on = this.yaws.some((yaw) => right.x * Math.cos((yaw * Math.PI) / 180) - right.z * Math.sin((yaw * Math.PI) / 180) > Math.SQRT1_2);
    for (const type of [Environment, Fog]) {
      const part = this.node.getComponent(type);
      if (part) part.enabled = on;
    }
  }
}
