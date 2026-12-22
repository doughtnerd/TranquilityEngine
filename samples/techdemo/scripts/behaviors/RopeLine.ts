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
    // Straight into the line's own two points (ADR 0822): the renderer sees a point that moved, and nothing is made each frame.
    const points = line.positions;
    if (points.length === 2 && points[0] && points[1]) {
      from.transformPoint(this.fromOffset, points[0]);
      this.transform.transformPoint(this.toOffset, points[1]);
    } else line.positions = [from.transformPoint(this.fromOffset), this.transform.transformPoint(this.toOffset)];
  }
}
