import { physics3DOf } from "./systems3d";
import { Component } from "../../../engine/core/Component";
import { Vector3 } from "../../../engine/core/math";
import { AssetRef, PlainObject, component, field } from "../../../engine/core/registry";
import type { GameObject } from "../../../engine/core/GameObject";
import { AXIS_INDEX, type ShapeFields3D } from "../../../engine/physics/shape3d";
import { findHeightfieldSource3D, type HeightfieldSource3D } from "../../../engine/physics/heightfieldSource";
import type { PhysicsMaterial } from "../../../engine/physics/types";
import type { Dim3 } from "./backend";
import type { ColliderState } from "./core/state";
import { RigidBody } from "./RigidBody";
import { attachedBody } from "./attachedBody";

/**
 * Base class for 3D colliders (ADR 0005, 0045). Without a RigidBody on the node or an ancestor, a
 * collider is static. Sizes are in the node's local units, scaled by its world scale.
 */
export abstract class Collider extends Component {
  /** Offset from the node's origin, in local units. */
  @field(Vector3) center = new Vector3(0, 0, 0);
  /** Triggers report overlaps (onTriggerEnter/Exit) but don't collide. */
  @field(Boolean) isTrigger = false;
  /** Collision layer name from project settings. */
  @field(String, { choices: (s) => s.physics.layers }) layer = "Default";
  @field(PlainObject) material: PhysicsMaterial = { friction: 0.5, bounciness: 0 };

  /** @internal */ _state: ColliderState<Dim3, RigidBody> | null = null;

  /** The body this collider is attached to: the nearest active RigidBody on this node or an ancestor. */
  get attachedRigidbody(): RigidBody | null {
    return attachedBody(this.node, RigidBody);
  }

  /**
   * @internal The collider's shape as its fields describe it, backend-neutral (ADR 0305): what the 3D physics world
   * builds, the collider gizmo draws, and the shape is rebuilt on (`shapeSignature`).
   */
  abstract _shapeFields(): ShapeFields3D;

  override _onDetach(): void {
    physics3DOf(this._world)?.releaseCollider(this);
  }
}

/** A box, `size` across (local units). */
@component("engine.BoxCollider")
export class BoxCollider extends Collider {
  @field(Vector3) size = new Vector3(1, 1, 1);

  override _shapeFields(): ShapeFields3D {
    return { kind: "box", size: [this.size.x, this.size.y, this.size.z] };
  }
}

/** A sphere; its radius is scaled by the node's largest scale axis. */
@component("engine.SphereCollider")
export class SphereCollider extends Collider {
  @field(Number) radius = 0.5;

  override _shapeFields(): ShapeFields3D {
    return { kind: "sphere", radius: this.radius };
  }
}

export type CapsuleDirection = "x" | "y" | "z";

/**
 * A capsule along one of the node's axes: `height` is its full length, end caps included (as in
 * Unity), never less than its diameter. The radius is scaled by the larger of the other two axes.
 */
@component("engine.CapsuleCollider")
export class CapsuleCollider extends Collider {
  @field(Number) radius = 0.5;
  @field(Number) height = 2;
  @field(String, { choices: ["x", "y", "z"], animatable: false }) direction: CapsuleDirection = "y";

  override _shapeFields(): ShapeFields3D {
    return { kind: "capsule", radius: this.radius, height: this.height, axis: AXIS_INDEX[this.direction] ?? 1 };
  }
}

/**
 * A collider with a mesh's shape (ADR 0044, 0045): a model mesh (`asset:models/rock.obj`, or one
 * mesh of it with `#name`) or a built-in mesh. Empty uses the node's MeshRenderer's mesh.
 * `convex` wraps the mesh in its convex hull, which is what moving (dynamic) bodies need; an exact
 * (concave) mesh collides only with other shapes, so suits static level geometry.
 */
@component("engine.MeshCollider")
export class MeshCollider extends Collider {
  @field(AssetRef, { kind: "mesh", animatable: false }) mesh = "";
  @field(Boolean, { animatable: false }) convex = false;

  override _shapeFields(): ShapeFields3D {
    return { kind: "mesh", mesh: this.mesh, convex: this.convex };
  }
}

/**
 * A heightfield collider (ADR 0689 §2): the shape of the heightfield source on its node (a Terrain), scaled with the
 * node. It collides like ground, with no thickness below the surface, and has no shape until its source has loaded.
 */
@component("engine.TerrainCollider")
export class TerrainCollider extends Collider {
  /** The source it builds from: the first Component on its node that offers a heightfield, or null. */
  get source(): HeightfieldSource3D | null {
    return findHeightfieldSource3D(this.node);
  }

  override _shapeFields(): ShapeFields3D {
    return { kind: "heightfield" };
  }
}

/** Passed to onCollisionEnter/Exit in a 3D physics World. */
export interface Collision {
  /** The other collider. */
  readonly collider: Collider;
  /** This side's collider. */
  readonly otherCollider: Collider;
  /** The other collider's owner node. */
  readonly gameObject: GameObject;
  readonly rigidbody: RigidBody | null;
}
