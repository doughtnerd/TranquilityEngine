import { AssetRef, Camera, GameBehavior, GameObject, HingeJoint, InputPlayers, RigidBody, Time, Vector3, behavior, field } from "myco";

/**
 * The cargo yard's interaction (station 5), read through the input plugin: the `techdemo.Actions` set
 * (`input/techdemo.actions.json`) bound by the yard's context (`input/yard.input.json`, switched on by the yard's
 * `InputContext`). F throws a crate from the camera, G swings the crane's jib the other way. The crate is a prefab
 * (rigid body, collider and the `ShakeImpulseSource` that shakes the camera when it lands); the jib's hinge and motor
 * are scene data, and this script only flips the motor's direction.
 */
@behavior("techdemo.CargoYard")
export class CargoYard extends GameBehavior {
  /** The prefab thrown with F. */
  @field(AssetRef, { kind: "prefab" }) crate = "prefabs/yard/thrown_crate.prefab.json";
  /** Metres per second the crate leaves the camera at. */
  @field(Number) throwSpeed = 16;
  /** The most thrown crates kept; the oldest goes when another is thrown. */
  @field(Number) keep = 12;
  /** The crane (its jib is the HingeJoint under it). */
  @field(GameObject) crane: GameObject | null = null;

  private readonly thrown: GameObject[] = [];
  private cooldown = 0;

  update(): void {
    this.cooldown -= Time.deltaTime;
    const input = InputPlayers.get(0);
    if (!input) return;
    if (input.performed("throwCrate") && this.cooldown <= 0) this.throwCrate();
    if (input.performed("swingCrane")) this.swingCrane();
  }

  /** Throw a crate from the main camera along its view. */
  throwCrate(): GameObject | null {
    const camera = Camera.main;
    if (!camera) return null;
    this.cooldown = 0.25;
    const t = camera.node.transform!;
    const forward = t.localToWorld.forward.normalize();
    const from = Vector3.add(t.worldPosition, Vector3.scale(forward, 2));
    const crate = GameObject.instantiate(this.crate, { parent: this.node, name: "Thrown Crate" });
    crate.transform!.worldPosition = from;
    const body = crate.getComponent(RigidBody);
    if (body) body.velocity = Vector3.add(Vector3.scale(forward, this.throwSpeed), new Vector3(0, 2, 0));
    this.thrown.push(crate);
    while (this.thrown.length > this.keep) {
      const old = this.thrown.shift()!;
      if (old.isValid) GameObject.destroy(old);
    }
    return crate;
  }

  /** Reverse the jib's motor so the crane swings back. */
  swingCrane(): void {
    const hinge = this.crane?.getComponentInChildren(HingeJoint);
    if (!hinge) return;
    hinge.motor = { ...hinge.motor, targetVelocity: -hinge.motor.targetVelocity };
  }
}
