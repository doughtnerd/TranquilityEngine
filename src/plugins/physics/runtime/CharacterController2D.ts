import { physics2DOf } from "./systems2d";
import { Vector2, type Vec2Like } from "../../../engine/core/math";
import { component, field } from "../../../engine/core/registry";
import type { GameObject } from "../../../engine/core/GameObject";
import type { ShapeFields2D } from "../../../engine/physics/shape2d";
import type { CollisionFlags } from "../../../engine/physics/types";
import { Collider2D } from "./Collider2D";
import { refusesMove } from "./characterMoveGate";
import type { RigidBody2D } from "./RigidBody2D";

/** Passed to `onControllerColliderHit` for each collider a CharacterController2D's `move` ran into. */
export interface ControllerColliderHit2D {
  readonly controller: CharacterController2D;
  readonly collider: Collider2D;
  readonly gameObject: GameObject;
  readonly rigidbody: RigidBody2D | null;
  readonly point: Vector2;
  readonly normal: Vector2;
  readonly moveDirection: Vector2;
  readonly moveLength: number;
}

const NO_FLAGS: CollisionFlags = { below: false, sides: false, above: false };

/**
 * The 2D CharacterController (ADR 0091): an upright capsule (`radius`, `height` with the caps
 * included) that moves by `move(motion)`, sliding along what it hits, climbing slopes up to
 * `slopeLimit` and steps up to `stepOffset`, sticking to the ground over small drops
 * (`snapToGround`) and, with `pushBodies`, pushing dynamic bodies. "Up" is +y. Gravity is yours to
 * apply, or use `simpleMove`.
 */
@component("engine.CharacterController2D")
export class CharacterController2D extends Collider2D {
  @field(Number) radius = 0.5;
  @field(Number) height = 2;
  /** The steepest slope it walks up, in degrees. */
  @field(Number) slopeLimit = 45;
  /** The highest step it climbs, in units (0: none). */
  @field(Number) stepOffset = 0.3;
  /** Gap kept between the capsule and what it touches, in units. */
  @field(Number) skinWidth = 0.02;
  /** How far down it sticks to the ground, in units (0: never). */
  @field(Number) snapToGround = 0.2;
  @field(Boolean) pushBodies = true;
  /** How heavy it is when pushing bodies. */
  @field(Number) mass = 1;
  /** Ride kinematic and dynamic bodies it stands on (moving platforms), moving with them each fixed step. */
  @field(Boolean) moveWithPlatforms = true;
  /** A character controller is never a one-way platform itself; it honours other colliders' `oneWay` (ADR 0439). */
  @field(Boolean, { hidden: true }) override oneWay = false;

  /** @internal */ _flags: CollisionFlags = NO_FLAGS;
  /** @internal */ _velocity = new Vector2();
  /** @internal */ _fallSpeed = 0;

  /** True if the last `move` ended on the ground. */
  get isGrounded(): boolean {
    return this._flags.below;
  }

  /** Which sides touched something during the last `move`. */
  get collisionFlags(): CollisionFlags {
    return this._flags;
  }

  /** The velocity of the last `move` (distance moved over the frame's `deltaTime`). Returns a copy. */
  get velocity(): Vector2 {
    return this._velocity.clone();
  }

  override get attachedRigidbody(): RigidBody2D | null {
    return null;
  }

  /** Move by `motion`, sliding along what it hits. The node moves at once. See CharacterController.move. */
  move(motion: Vec2Like): CollisionFlags {
    if (refusesMove(this, "CharacterController2D")) return this._flags;
    const result = physics2DOf(this._world)?.moveCharacter(this, motion);
    const t = this.node.transform;
    if (!result) {
      if (t) {
        const p = t.worldPosition;
        t.worldPosition = [p.x + motion.x, p.y + motion.y, p.z];
      }
      this._flags = NO_FLAGS;
      this.setVelocity(motion.x, motion.y);
      return this._flags;
    }
    this._flags = result.flags;
    this.setVelocity(result.movement.x, result.movement.y);
    for (const hit of result.hits) this._world._sendMessage([this.node, this.owner], "onControllerColliderHit", hit);
    return this._flags;
  }

  /**
   * Pass down through every one-way collider it stands on or overlaps now (ADR 0439): Down + Jump on a plank. One-way
   * colliders reached later still hold it, so the next platform below catches it; solid colliders always do. Does
   * nothing on a backend without one-way platforms.
   */
  dropThrough(): void {
    physics2DOf(this._world)?.dropThrough(this);
  }

  /** Walk at `speed.x` units per second for this frame, falling with gravity when not grounded. Returns `isGrounded`. */
  simpleMove(speed: Vec2Like): boolean {
    if (refusesMove(this, "CharacterController2D")) return this.isGrounded; // its fall doesn't gather speed while it can't move
    const dt = this._world.time.deltaTime;
    const g = physics2DOf(this._world)?.gravity.y ?? -9.81;
    this._fallSpeed = this.isGrounded ? Math.min(0, g * dt) : this._fallSpeed + g * dt;
    this.move({ x: speed.x * dt, y: this._fallSpeed * dt });
    if (this.isGrounded) this._fallSpeed = 0;
    return this.isGrounded;
  }

  private setVelocity(x: number, y: number): void {
    const dt = this._world.time.deltaTime;
    if (dt > 0) this._velocity.set(x / dt, y / dt);
  }

  override _shapeFields(): ShapeFields2D {
    return { kind: "capsule", radius: this.radius, height: this.height };
  }

  /** @internal */
  _settingsSignature(): string {
    return [this.slopeLimit, this.stepOffset, this.skinWidth, this.snapToGround, this.pushBodies, this.mass].join("|");
  }
}
