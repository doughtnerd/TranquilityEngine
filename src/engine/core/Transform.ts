import { Mat4, Quaternion, Vector2, Vector3, type Vec3Input, type Vec3Like } from "./math";
import type { World } from "./World";
import type { GameObject } from "./GameObject";
import { directionBack, directionThrough, LocalToWorld, pointBack, pointThrough } from "./LocalToWorld";
import { frame2DFromMatrix, localAngle2D } from "./frame2d";

const tmpA = new Float64Array(16);
const tmpP = new Float64Array(3);
const tmpQ = new Float32Array(4);
const tmpS = new Float32Array(3);

/**
 * A node's position, rotation and scale (ADR 0008, 0010, 0163).
 *
 * `position`, `rotation` (a quaternion) and `scale` are **local** (relative to the parent), as the fields
 * of Unity ECS's `LocalTransform`, and are live views (ADR 0019): `transform.position.x += 1` moves the
 * node. Use `.clone()` to keep a snapshot. Turn with `rotate`, `rotateX/Y/Z` rather than by editing
 * Euler angles. World space: `localToWorld` (as Unity ECS's `LocalToWorld`), `worldPosition`,
 * `worldRotation`, `worldRotation2D` and `worldScale`; `transformPoint`, `transformDirection` and their inverses
 * convert between the node's space and the world's where the node is now (ADR 0822).
 *
 * Transform data lives in the World's typed arrays; this class is a facade over it.
 */
export class Transform {
  private readonly _position: Vector3;
  private readonly _position2D: Vector2;
  private readonly _rotation: Quaternion;
  private readonly _scale: Vector3;

  /** @internal */
  constructor(private readonly world: World, private readonly e: number) {
    const dirty = () => world.markTransformDirty(e);
    this._position = Vector3.view(world.tPos, e * 3, dirty);
    this._position2D = Vector2.view(world.tPos, e * 3, dirty);
    this._rotation = Quaternion.view(world.tRot, e * 4, dirty);
    this._scale = Vector3.view(world.tScl, e * 3, dirty);
  }

  /** @internal Re-point views after the World grows its storage. */
  _rebind(): void {
    this._position._a = this.world.tPos;
    this._position2D._a = this.world.tPos;
    this._rotation._a = this.world.tRot;
    this._scale._a = this.world.tScl;
  }

  get node(): GameObject {
    return this.world.handle(this.e);
  }

  /** Local position (live view). */
  get position(): Vector3 { return this._position; }
  set position(v: Vec3Input) { this._position.copy(v); }

  /** Local x/y position (live view over the same storage as `position`). */
  get position2D(): Vector2 { return this._position2D; }
  set position2D(v: Vector2 | readonly [number, number]) { this._position2D.copy(v); }

  /** Local rotation (live view). */
  get rotation(): Quaternion { return this._rotation; }
  set rotation(q: Quaternion) { this._rotation.copy(q); }

  /** Local scale (live view). */
  get scale(): Vector3 { return this._scale; }
  set scale(v: Vec3Input) { this._scale.copy(v); }

  /**
   * Local rotation as Euler angles in radians, as Unity's `localEulerAngles` (but radians, ADR 0164): order
   * ZXY (roll, then pitch, then yaw), each read back in [0, 2π). Returns a copy. Reading, changing and writing
   * back works for yaw (y) all the way round but not for pitch (x) past ±π/2, which reads back flipped; turn
   * with `rotate`, `rotateX/Y/Z` instead.
   */
  get eulerAngles(): Vector3 { return this._rotation.eulerAngles; }
  set eulerAngles(v: Vec3Input) {
    const e = Vector3.from(v);
    this._rotation.setFromEuler(e.x, e.y, e.z, "ZXY");
  }

  /**
   * Turn by `rotation`, about the parent's axes (`rotation = q · rotation`, default) or the node's own
   * (`"self"`: `rotation = rotation · q`). Named after Unity ECS's `LocalTransform.Rotate`.
   */
  rotate(rotation: Quaternion, space: "parent" | "self" = "parent"): void {
    if (space === "self") this._rotation.multiply(rotation).normalize();
    else this._rotation.premultiply(rotation).normalize();
  }

  /** Turn `angle` radians about the X axis (the parent's, or the node's own with `"self"`); positive pitches down. */
  rotateX(angle: number, space: "parent" | "self" = "parent"): void { this.rotate(Quaternion.rotateX(angle), space); }
  /** Turn `angle` radians about the Y axis (the parent's, or the node's own with `"self"`); positive yaws right. */
  rotateY(angle: number, space: "parent" | "self" = "parent"): void { this.rotate(Quaternion.rotateY(angle), space); }
  /** Turn `angle` radians about the Z axis (the parent's, or the node's own with `"self"`). */
  rotateZ(angle: number, space: "parent" | "self" = "parent"): void { this.rotate(Quaternion.rotateZ(angle), space); }

  /** Local rotation around Z in radians (-π..π); positive is counter-clockwise on screen. */
  get rotation2D(): number { return this._rotation.angle2D; }
  set rotation2D(angle: number) { this._rotation.setFromEuler(0, 0, angle); }

  /** World-space position. Returns a copy; assigning moves the node. */
  get worldPosition(): Vector3 {
    const m = this.world.worldMatrix64(this.e), o = this.e * 16;
    return new Vector3(m[o + 12], m[o + 13], m[o + 14]);
  }
  set worldPosition(v: Vec3Input) {
    const p = Vector3.from(v);
    const parent = this.world.parentEntity(this.e);
    if (parent < 0) {
      this._position.copy(p);
      return;
    }
    Mat4.invert(tmpA, 0, this.world.worldMatrix64(parent), parent * 16);
    this._position.set(...Mat4.transformPoint(tmpA, 0, p.x, p.y, p.z));
  }

  /**
   * World-space rotation around Z in radians (2D), as the node's 2D frame reads it (ADR 0301): a mirrored node
   * carries its mirror on x, so a node scaled (-1, 1) and turned θ reads θ (not θ + π). Assigning turns the node
   * and keeps its mirroring.
   */
  get worldRotation2D(): number {
    return frame2DFromMatrix(this.world.worldMatrix64(this.e), this.e * 16).angle;
  }
  set worldRotation2D(angle: number) {
    this.rotation2D = this.localAngleFor2D(angle);
  }

  /** The local Z rotation that gives the node world angle `angle` (its 2D frame's) and keeps its world scale and mirroring. */
  private localAngleFor2D(angle: number): number {
    const frame = frame2DFromMatrix(this.world.worldMatrix64(this.e), this.e * 16);
    // A parent without a Transform still has a world matrix (its own parent's), which this node's local frame is in.
    const parent = this.world.parentEntity(this.e);
    const s = this._scale;
    return localAngle2D(angle, frame.scale, parent >= 0 ? this.world.worldMatrix64(parent) : null, parent * 16, [s.x, s.y]);
  }

  /** World-space rotation. Returns a copy; assigning turns the node. */
  get worldRotation(): Quaternion {
    Mat4.decompose(this.world.worldMatrix64(this.e), this.e * 16, tmpP, 0, tmpQ, 0, tmpS, 0);
    return new Quaternion(tmpQ[0], tmpQ[1], tmpQ[2], tmpQ[3]);
  }
  set worldRotation(q: Quaternion) {
    const parent = this.world.parentEntity(this.e);
    if (parent < 0) {
      this._rotation.copy(q);
      return;
    }
    // A parent without a Transform has its own parent's world matrix: the rotation is relative to that.
    Mat4.decompose(this.world.worldMatrix64(parent), parent * 16, tmpP, 0, tmpQ, 0, tmpS, 0);
    // local = inverse(parent) * world
    this._rotation.copy(new Quaternion(-tmpQ[0], -tmpQ[1], -tmpQ[2], tmpQ[3]).multiply(q).normalize());
  }

  /** World-space scale (lossy, from matrix column lengths). */
  get worldScale(): Vector3 {
    const m = this.world.worldMatrix64(this.e), o = this.e * 16;
    return new Vector3(Math.hypot(m[o], m[o + 1], m[o + 2]), Math.hypot(m[o + 4], m[o + 5], m[o + 6]), Math.hypot(m[o + 8], m[o + 9], m[o + 10]));
  }

  /** Move by `delta`, in local (parent) space by default or world space. */
  translate(delta: Vec3Like, space: "local" | "world" = "local"): void {
    if (space === "local") this._position.add(delta);
    else this.worldPosition = Vector3.add(this.worldPosition, delta);
  }

  /** Rotate around Z by `angle` radians. */
  rotate2D(angle: number): void {
    this.rotation2D = this.rotation2D + angle;
  }

  /**
   * A snapshot of the node's local-to-world matrix (as Unity ECS's `LocalToWorld`): `value`, `position`,
   * `rotation`, `right`, `up`, `forward`, and `transformPoint` / `inverseTransformPoint` to convert
   * points between this node's space and world space. To convert a point each frame, use the methods below: they
   * make no snapshot.
   */
  get localToWorld(): LocalToWorld {
    return new LocalToWorld(this.world.worldMatrix64(this.e), this.e * 16);
  }

  /**
   * A point in the node's local space, in world space, where the node is now (as Unity's `Transform.TransformPoint`,
   * ADR 0822). With `out`, that vector is filled and returned and nothing is made: `out` may be `point`, or a live
   * vector such as a line's point, which then moves.
   */
  transformPoint(point: Vec3Input, out?: Vector3): Vector3 {
    return pointThrough(this.world.worldMatrix64(this.e), this.e * 16, point, out);
  }

  /** A direction in the node's local space, in world space: rotation and scale, no translation (Unity's `TransformVector`). `out` as `transformPoint`'s. */
  transformDirection(direction: Vec3Input, out?: Vector3): Vector3 {
    return directionThrough(this.world.worldMatrix64(this.e), this.e * 16, direction, out);
  }

  /** A world-space point, in the node's local space. `out` as `transformPoint`'s. */
  inverseTransformPoint(point: Vec3Input, out?: Vector3): Vector3 {
    return pointBack(this.world.worldMatrix64(this.e), this.e * 16, point, out);
  }

  /** A world-space direction, in the node's local space. `out` as `transformPoint`'s. */
  inverseTransformDirection(direction: Vec3Input, out?: Vector3): Vector3 {
    return directionBack(this.world.worldMatrix64(this.e), this.e * 16, direction, out);
  }

  /** @internal Set world x/y and the 2D frame's angle in one go, keeping the node's mirroring (physics write-back, ADR 0301). */
  _setWorldPose2D(x: number, y: number, angle: number): void {
    const parent = this.world.parentEntity(this.e);
    const a = this.world.tPos, o = this.e * 3;
    if (parent <= 0 || !this.world.hasTransform[parent]) {
      // Fast path: parent has no transform, so local == world (apart from inherited identity).
      if (parent > 0) {
        Mat4.invert(tmpA, 0, this.world.worldMatrix64(parent), parent * 16);
        [a[o], a[o + 1]] = Mat4.transformPoint(tmpA, 0, x, y, a[o + 2]);
      } else {
        a[o] = x;
        a[o + 1] = y;
      }
      this.world.markTransformDirty(this.e);
    } else {
      this.worldPosition = [x, y, this.worldPosition.z];
    }
    this.rotation2D = this.localAngleFor2D(angle); // marks dirty
  }

  /** @internal Set world position and rotation in one go (used by 3D physics write-back). */
  _setWorldPose3D(x: number, y: number, z: number, q: Quaternion): void {
    this.worldPosition = [x, y, z];
    this.worldRotation = q;
  }

  /** @internal */
  get entity(): number {
    return this.e;
  }
}
