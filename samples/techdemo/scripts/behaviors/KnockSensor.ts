import { type Collider, GameBehavior, GameObject, Ragdoll, RigidBody, Time, Vector3, behavior, field } from "myco";

/**
 * The yard villager's sensor (station 5): a trigger box round the figure (prefab data). Something heavy and fast
 * entering it (a thrown crate, the crane's swinging load) knocks the villager down: the script switches the prefab's
 * `Ragdoll` to `"ragdoll"` and gives the pelvis the hit's push, then after `lieTime` back to `"off"`, which gets up
 * through the graph's get-up states (`autoGetUp`).
 */
@behavior("techdemo.KnockSensor")
export class KnockSensor extends GameBehavior {
  /** The node with the Ragdoll (the villager's root). */
  @field(GameObject) villager: GameObject | null = null;
  /** The slowest hit (m/s) that knocks the villager down. */
  @field(Number) minSpeed = 3;
  /** Seconds lying down before getting up. */
  @field(Number) lieTime = 4;
  /** The bone that takes the push. */
  @field(String) pelvis = "torso_joint_1";

  private down = -1;
  private push: Vector3 | null = null;

  onTriggerEnter(other: Collider): void {
    const ragdoll = this.villager?.getComponent(Ragdoll);
    if (!ragdoll || ragdoll.mode !== "off" || this.down >= 0) return;
    const body = other.node.getComponent(RigidBody);
    if (!body || body.bodyType !== "dynamic") return;
    const v = body.velocity;
    if (v.length < this.minSpeed) return;
    ragdoll.mode = "ragdoll";
    this.down = 0;
    this.push = Vector3.scale(v, 0.6);
  }

  update(): void {
    if (this.down < 0) return;
    this.down += Time.deltaTime;
    const ragdoll = this.villager?.getComponent(Ragdoll);
    if (!ragdoll) return;
    // The bodies exist a step after the ragdoll turns on: push the pelvis once they do.
    if (this.push) {
      const pelvis = ragdoll.body(this.pelvis)?.getComponent(RigidBody);
      if (pelvis) {
        pelvis.velocity = this.push;
        this.push = null;
      }
    }
    if (this.down >= this.lieTime) {
      ragdoll.mode = "off";
      this.down = -1;
      this.push = null;
    }
  }
}
