/**
 * What Rapier 2D and Rapier 3D configure the same way (ADR 0137): a hinge's or slider's limits and motor, and a
 * character controller's settings. Written against the calls both packages share, so it imports neither: each
 * backend passes its own Rapier objects and its package's `MotorModel.ForceBased`.
 */
import type { CharacterSettings, JointSettings } from "../../physics/runtime";

/**
 * Whether `object` (a body, collider or joint this backend made) is still in its Rapier world, given what the world's
 * lookup by its handle answers. Rapier's lookups go by the handle's slot alone, not its generation: once Rapier has removed
 * an object (a collider or joint goes with its body) and reused the slot, the lookup answers the newer object, and removing
 * through the stale one would take the newer one's wrapper (or, for a collider passed back, the newer collider itself) out.
 * The wrappers are the ones Rapier keeps per slot, so the same object means the same, live, thing.
 */
export function isLive<T>(found: T | null | undefined, object: T): boolean {
  return found === object;
}

/** How hard a joint motor drives towards its target velocity, before its `force` limit. */
const MOTOR_GAIN = 1e4;

/** The calls of a Rapier joint with one free axis (a revolute or prismatic `UnitImpulseJoint`), in either package. */
export interface RapierUnitJoint {
  setLimits(min: number, max: number): void;
  configureMotorModel(model: number): void;
  configureMotorVelocity(targetVelocity: number, factor: number): void;
  configureMotorPosition(target: number, stiffness: number, damping: number): void;
  setMotorMaxForce(maxForce: number): void;
}

/** A hinge's or slider's limits, and its motor or spring (or neither: the motor off). */
export function configureUnitJoint(unit: RapierUnitJoint, s: JointSettings, forceBased: number): void {
  if (s.limits) unit.setLimits(s.limits[0], s.limits[1]);
  if (s.motor || s.spring) unit.configureMotorModel(forceBased);
  if (s.motor) {
    unit.configureMotorVelocity(s.motor.targetVelocity, MOTOR_GAIN);
    unit.setMotorMaxForce(s.motor.maxForce);
  } else if (s.spring) {
    unit.configureMotorPosition(s.spring.target, s.spring.stiffness, s.spring.damping);
    unit.setMotorMaxForce(Number.MAX_VALUE);
  } else {
    unit.setMotorMaxForce(0); // off (configuring an idle motor instead would lock the axis)
  }
}

/** The calls of Rapier's `KinematicCharacterController` that configure it, in either package. */
export interface RapierCharacterController {
  setOffset(offset: number): void;
  setSlideEnabled(on: boolean): void;
  setMaxSlopeClimbAngle(angle: number): void;
  setMinSlopeSlideAngle(angle: number): void;
  enableAutostep(maxHeight: number, minWidth: number, includeDynamicBodies: boolean): void;
  disableAutostep(): void;
  enableSnapToGround(distance: number): void;
  disableSnapToGround(): void;
  setApplyImpulsesToDynamicBodies(on: boolean): void;
  setCharacterMass(mass: number | null): void;
}

/** A character controller's settings (ADR 0091). */
export function configureCharacter(kcc: RapierCharacterController, s: CharacterSettings): void {
  kcc.setOffset(s.offset);
  kcc.setSlideEnabled(true);
  kcc.setMaxSlopeClimbAngle(s.slopeLimit);
  kcc.setMinSlopeSlideAngle(s.slopeLimit);
  if (s.autostep) kcc.enableAutostep(s.autostep.height, s.autostep.minWidth, true);
  else kcc.disableAutostep();
  if (s.snapToGround !== null) kcc.enableSnapToGround(s.snapToGround);
  else kcc.disableSnapToGround();
  kcc.setApplyImpulsesToDynamicBodies(s.pushBodies);
  kcc.setCharacterMass(s.mass);
}
