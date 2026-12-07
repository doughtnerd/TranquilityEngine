import { GameBehavior, GameObject, LineRenderer, Vector3, behavior, field } from "myco";

/**
 * Keeps its node's `LineRenderer` (world-space, two points) stretched from a point on another node to a point on its
 * own: the drawn rope of a `RopeJoint` (the crane's hook and load, station 5). The joint and the line are prefab
 * data; this only moves the line's two ends each frame.
 */
@behavior("techdemo.RopeLine")
export class RopeLine extends GameBehavior {
  /** The node the rope hangs from. */
  @field(GameObject) from: GameObject | null = null;
  /** The point on `from`, in its local space. */
  @field(Vector3) fromOffset = new Vector3(0, 0, 0);
  /** The point on this node, in its local space. */
  @field(Vector3) toOffset = new Vector3(0, 0, 0);

  lateUpdate(): void {
    const line = this.node.getComponent(LineRenderer);
    const from = this.from?.transform;
    if (!line || !from) return;
    line.positions = [from.localToWorld.transformPoint(this.fromOffset), this.transform.localToWorld.transformPoint(this.toOffset)];
  }
}
