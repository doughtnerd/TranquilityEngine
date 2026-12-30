import { Camera, Fog, FogVolume, GameBehavior, GameObject, IndoorFog, behavior, field } from "myco";

/**
 * Turns this node's fog on while the camera faces one way, and off otherwise. A World has one Fog (its first enabled
 * one), and the harness turns the camera to its stations, so a station each shows a kind of fog. It reads the direction
 * alone, not the clock: a station draws the same whatever came before it. The World is paused; this runs on its frames.
 */
@behavior("fixture.AtYaw")
export class AtYaw extends GameBehavior {
  /** The camera's directions this node is on for, as yaws in degrees; each is good for 45° either way. */
  @field([Number]) yaws: number[] = [];

  update(): void {
    const camera = GameObject.findObjectsOfType(Camera)[0]!.node.transform!, forward = camera.transformDirection([0, 0, 1]);
    const on = this.yaws.some((yaw) => forward.x * Math.sin((yaw * Math.PI) / 180) + forward.z * Math.cos((yaw * Math.PI) / 180) > Math.SQRT1_2);
    for (const type of [Fog, FogVolume, IndoorFog]) {
      const fog = this.node.getComponent(type);
      if (fog) fog.enabled = on;
    }
  }
}
