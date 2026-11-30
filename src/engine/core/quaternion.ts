// Rotations (ADR 0163, 0164, 0560): `Quaternion`, a plain value or a live view over engine storage like the vectors,
// and the engine-internal `Quat` helpers. Re-exported by `math.ts`.
import { basisToQuaternion } from "./mat4";
import { Mathf } from "./mathf";
import { readVec3, Vector3, type ChangeHook, type Storage, type Vec3Input, type Vec3Like } from "./vector";

/**
 * The order Euler angles are applied in, as in Unity.Mathematics' `RotationOrder`: `"ZXY"` turns about Z,
 * then X, then Y, each about the parent's (fixed) axes, so `q = qY · qX · qZ`. `"ZXY"` (yaw outermost) is
 * the default everywhere (ADR 0163). Angles are radians (ADR 0164).
 */
export type RotationOrder = "XYZ" | "XZY" | "YXZ" | "YZX" | "ZXY" | "ZYX";

const AXIS_INDEX = { X: 0, Y: 1, Z: 2 } as const;

const TAU = Math.PI * 2;

/** Wrap radians into [0, 2π), as Unity's `eulerAngles` reads back (float32 noise next to 0 or 2π reads as 0). */
const wrapTau = (rad: number): number => {
  const r = rad - Math.floor(rad / TAU) * TAU;
  return r > TAU - 2e-6 || r < 2e-6 ? 0 : r;
};

/**
 * A rotation, stored as a unit quaternion `(x, y, z, w)`: the data a Transform holds, as Unity ECS's
 * `LocalTransform.Rotation` (ADR 0163). Euler angles (radians, as Unity.Mathematics, ADR 0164) only build or
 * describe one. Coordinates are Unity's: left-handed, +Y up, +Z forward; positive turns follow the left hand
 * (yaw turns right, pitch looks down).
 * Static builders return new quaternions; instance methods named as verbs change this one.
 */
export class Quaternion {
  /** @internal */ _a!: Storage;
  /** @internal */ _o!: number;
  /** @internal */ _onChange!: ChangeHook;

  constructor(x = 0, y = 0, z = 0, w = 1) {
    this._a = [x, y, z, w];
    this._o = 0;
    this._onChange = null;
  }

  /** @internal */
  static view(array: Storage, offset: number, onChange: ChangeHook): Quaternion {
    const q = Object.create(Quaternion.prototype) as Quaternion;
    q._a = array;
    q._o = offset;
    q._onChange = onChange;
    return q;
  }

  static get identity(): Quaternion { return new Quaternion(0, 0, 0, 1); }

  /**
   * A quaternion from `[x, y, z, w]` (a raw quaternion, as scene files store rotations), Euler radians
   * `[x, y, z]` (in `order`), or another Quaternion (copied).
   */
  static from(value: Quaternion | QuatLike | readonly number[], order: RotationOrder = "ZXY"): Quaternion {
    if (value instanceof Quaternion) return value.clone();
    if (Array.isArray(value)) {
      const a = value as readonly number[];
      return a.length >= 4 ? new Quaternion(a[0], a[1], a[2], a[3]) : Quaternion.euler(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, order);
    }
    const q = value as QuatLike;
    return new Quaternion(q.x, q.y, q.z, q.w);
  }

  /**
   * From Euler angles in radians, applied in `order` (default `"ZXY"`: roll about Z, then pitch about X,
   * then yaw about Y, as Unity's `quaternion.Euler` and `Quaternion.Euler`). Takes three numbers or a vector.
   */
  static euler(x: number, y: number, z: number, order?: RotationOrder): Quaternion;
  static euler(angles: Vec3Input, order?: RotationOrder): Quaternion;
  static euler(a: number | Vec3Input, b?: number | RotationOrder, c?: number, order: RotationOrder = "ZXY"): Quaternion {
    if (typeof a === "number") return new Quaternion().setFromEuler(a, b as number, c as number, order);
    const [x, y, z] = readVec3(a);
    return new Quaternion().setFromEuler(x, y, z, (b as RotationOrder | undefined) ?? "ZXY");
  }

  /** Same as {@link Quaternion.euler} with three numbers (default order `"ZXY"`). */
  static fromEuler(x: number, y: number, z: number, order: RotationOrder = "ZXY"): Quaternion {
    return new Quaternion().setFromEuler(x, y, z, order);
  }

  /** A turn of `angle` radians about the X axis (positive pitches forward down). */
  static rotateX(angle: number): Quaternion { return Quaternion.axisAngle([1, 0, 0], angle); }
  /** A turn of `angle` radians about the Y axis (positive yaws right). */
  static rotateY(angle: number): Quaternion { return Quaternion.axisAngle([0, 1, 0], angle); }
  /** A turn of `angle` radians about the Z axis (positive is counter-clockwise on screen). */
  static rotateZ(angle: number): Quaternion { return Quaternion.axisAngle([0, 0, 1], angle); }

  /** Rotation of `angle` radians around the Z axis (the 2D rotation axis). */
  static fromAngle2D(angle: number): Quaternion {
    return Quaternion.rotateZ(angle);
  }

  /** A turn of `angle` radians about `axis` (normalized here; a zero axis gives the identity). */
  static axisAngle(axis: Vec3Input, angle: number): Quaternion {
    const [ax, ay, az] = readVec3(axis);
    const l = Math.hypot(ax, ay, az);
    if (l === 0) return Quaternion.identity;
    const h = angle / 2, s = Math.sin(h) / l;
    return new Quaternion(ax * s, ay * s, az * s, Math.cos(h));
  }

  /**
   * The rotation that points a node's forward (+Z, where cameras look) along `forward`, with its up (+Y)
   * as close to `up` as it can be. Both need not be unit length; they must not be parallel or zero
   * (see {@link Quaternion.lookRotationSafe}).
   */
  static lookRotation(forward: Vec3Input, up: Vec3Input = [0, 1, 0]): Quaternion {
    const [fx, fy, fz] = readVec3(forward);
    const [ux, uy, uz] = readVec3(up);
    // Basis columns: right (X = up × forward), up (Y = forward × right), forward (Z), as Unity's LookRotation.
    let zx = fx, zy = fy, zz = fz;
    const zl = Math.hypot(zx, zy, zz) || 1;
    zx /= zl; zy /= zl; zz /= zl;
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const out = [0, 0, 0, 1];
    basisToQuaternion(xx, xy, xz, yx, yy, yz, zx, zy, zz, out, 0);
    return new Quaternion(out[0], out[1], out[2], out[3]);
  }

  /**
   * As {@link Quaternion.lookRotation}, but safe for any input: a zero `forward` gives the identity, and
   * a `forward` parallel to `up` picks another up.
   */
  static lookRotationSafe(forward: Vec3Input, up: Vec3Input = [0, 1, 0]): Quaternion {
    const f = readVec3(forward), u = readVec3(up);
    const fl = Math.hypot(f[0], f[1], f[2]);
    if (fl < 1e-12) return Quaternion.identity;
    const ul = Math.hypot(u[0], u[1], u[2]);
    const cross = Math.hypot(f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]);
    if (ul < 1e-12 || cross < 1e-6 * fl * ul) {
      // Parallel: any up perpendicular to forward will do; use the world axis least aligned with it.
      const ax = Math.abs(f[0]), ay = Math.abs(f[1]), az = Math.abs(f[2]);
      const alt: [number, number, number] = ay <= ax && ay <= az ? [0, 1, 0] : az <= ax ? [0, 0, 1] : [1, 0, 0];
      return Quaternion.lookRotation(f, alt);
    }
    return Quaternion.lookRotation(f, u);
  }

  /** `a · b`: the rotation `b` followed by `a` (a new Quaternion). */
  static mul(a: QuatLike, b: QuatLike): Quaternion {
    return new Quaternion(a.x, a.y, a.z, a.w).multiply(b);
  }

  /** The inverse rotation of a unit quaternion (a new Quaternion). */
  static inverse(q: QuatLike): Quaternion {
    return new Quaternion(-q.x, -q.y, -q.z, q.w);
  }

  /** Dot product of two quaternions (1 or -1: the same rotation). */
  static dot(a: QuatLike, b: QuatLike): number {
    return a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  }

  /** The angle in radians between two rotations (0..π). */
  static angle(a: QuatLike, b: QuatLike): number {
    const d = Math.min(Math.abs(Quaternion.dot(a, b)), 1);
    return 2 * Math.acos(d);
  }

  /** `v` turned by `q` (a new Vector3). */
  static rotate(q: QuatLike, v: Vec3Input): Vector3 {
    const [x, y, z] = readVec3(v);
    return Quat.rotate(q, new Vector3(x, y, z));
  }

  /** Normalized linear interpolation (the shorter way round), cheaper than `slerp`. */
  static nlerp(a: QuatLike, b: QuatLike, t: number): Quaternion {
    const s = Quaternion.dot(a, b) < 0 ? -1 : 1;
    return new Quaternion(
      a.x + (b.x * s - a.x) * t,
      a.y + (b.y * s - a.y) * t,
      a.z + (b.z * s - a.z) * t,
      a.w + (b.w * s - a.w) * t,
    ).normalize();
  }

  /** Spherical interpolation (the shorter way round) from `a` (t = 0) to `b` (t = 1). */
  static slerp(a: QuatLike, b: QuatLike, t: number): Quaternion {
    let d = Quaternion.dot(a, b);
    let bx = b.x, by = b.y, bz = b.z, bw = b.w;
    if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    if (d > 0.9995) return Quaternion.nlerp(a, { x: bx, y: by, z: bz, w: bw }, t);
    const th = Math.acos(d), sn = Math.sin(th);
    const wa = Math.sin((1 - t) * th) / sn, wb = Math.sin(t * th) / sn;
    return new Quaternion(a.x * wa + bx * wb, a.y * wa + by * wb, a.z * wa + bz * wb, a.w * wa + bw * wb);
  }

  get x(): number { return this._a[this._o]; }
  set x(v: number) { this._a[this._o] = v; this._onChange?.(); }
  get y(): number { return this._a[this._o + 1]; }
  set y(v: number) { this._a[this._o + 1] = v; this._onChange?.(); }
  get z(): number { return this._a[this._o + 2]; }
  set z(v: number) { this._a[this._o + 2] = v; this._onChange?.(); }
  get w(): number { return this._a[this._o + 3]; }
  set w(v: number) { this._a[this._o + 3] = v; this._onChange?.(); }

  set(x: number, y: number, z: number, w: number): this {
    const a = this._a, o = this._o;
    a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = w;
    this._onChange?.();
    return this;
  }

  copy(q: QuatLike): this { return this.set(q.x, q.y, q.z, q.w); }
  clone(): Quaternion { return new Quaternion(this.x, this.y, this.z, this.w); }

  /** Set from Euler angles in radians, applied in `order` (default `"ZXY"`, see {@link Quaternion.euler}). */
  setFromEuler(x: number, y: number, z: number, order: RotationOrder = "ZXY"): this {
    const angles = [x, y, z];
    let rx = 0, ry = 0, rz = 0, rw = 1;
    // Each turn about a fixed axis goes on the left: q = q3 · q2 · q1.
    for (const axis of order) {
      const i = AXIS_INDEX[axis as "X" | "Y" | "Z"];
      const h = angles[i] / 2, s = Math.sin(h), c = Math.cos(h);
      const ax = i === 0 ? s : 0, ay = i === 1 ? s : 0, az = i === 2 ? s : 0;
      const nx = c * rx + ax * rw + ay * rz - az * ry;
      const ny = c * ry + ay * rw + az * rx - ax * rz;
      const nz = c * rz + az * rw + ax * ry - ay * rx;
      const nw = c * rw - ax * rx - ay * ry - az * rz;
      rx = nx; ry = ny; rz = nz; rw = nw;
    }
    return this.set(rx, ry, rz, rw);
  }

  /**
   * Euler angles in radians that rebuild this rotation in `order` (default `"ZXY"`). The middle axis of the
   * order (X for `"ZXY"`) is in -π/2..π/2, the others in -π..π. Returns a new Vector3.
   */
  toEuler(order: RotationOrder = "ZXY"): Vector3 {
    const { x, y, z, w } = this;
    const R = [
      [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
      [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ];
    // R = R_k · R_j · R_i for order "ijk" (i applied first).
    const i = AXIS_INDEX[order[0] as "X"], j = AXIS_INDEX[order[1] as "X"], k = AXIS_INDEX[order[2] as "X"];
    const e = (j - i + 3) % 3 === 1 ? 1 : -1; // +1 when i, j, k run cyclically (X→Y→Z)
    const sj = Mathf.clamp(-e * R[k][i], -1, 1);
    const out = [0, 0, 0];
    out[j] = Math.asin(sj);
    if (Math.abs(sj) < 0.9999999) {
      out[i] = Math.atan2(e * R[k][j], R[k][k]);
      out[k] = Math.atan2(e * R[j][i], R[i][i]);
    } else {
      // Gimbal lock: the first and last turns share an axis; put it all in the last.
      out[i] = 0;
      out[k] = Math.atan2(-e * R[i][j], R[j][j]);
    }
    return new Vector3(out[0] + 0, out[1] + 0, out[2] + 0);
  }

  /**
   * Euler angles in radians, order `"ZXY"`, each in [0, 2π). Returns a new Vector3; assigning sets the
   * rotation from them.
   */
  get eulerAngles(): Vector3 {
    const e = this.toEuler("ZXY");
    return new Vector3(wrapTau(e.x), wrapTau(e.y), wrapTau(e.z));
  }
  set eulerAngles(v: Vec3Input) {
    const [x, y, z] = readVec3(v);
    this.setFromEuler(x, y, z, "ZXY");
  }

  /** Rotation around Z in radians (-π..π), assuming a 2D (Z-only) rotation. */
  get angle2D(): number {
    const a = 2 * Math.atan2(this.z, this.w);
    return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a;
  }

  /** `this = this · q`: turn by `q` about this rotation's own axes. */
  multiply(q: QuatLike): this {
    const ax = this.x, ay = this.y, az = this.z, aw = this.w;
    const bx = q.x, by = q.y, bz = q.z, bw = q.w;
    return this.set(
      ax * bw + aw * bx + ay * bz - az * by,
      ay * bw + aw * by + az * bx - ax * bz,
      az * bw + aw * bz + ax * by - ay * bx,
      aw * bw - ax * bx - ay * by - az * bz,
    );
  }

  /** `this = q · this`: turn by `q` about the parent's (fixed) axes. */
  premultiply(q: QuatLike): this {
    const ax = q.x, ay = q.y, az = q.z, aw = q.w;
    const bx = this.x, by = this.y, bz = this.z, bw = this.w;
    return this.set(
      ax * bw + aw * bx + ay * bz - az * by,
      ay * bw + aw * by + az * bx - ax * bz,
      az * bw + aw * bz + ax * by - ay * bx,
      aw * bw - ax * bx - ay * by - az * bz,
    );
  }

  /** Invert this unit quaternion in place. */
  invert(): this {
    return this.set(-this.x, -this.y, -this.z, this.w);
  }

  normalize(): this {
    const l = Math.hypot(this.x, this.y, this.z, this.w) || 1;
    return this.set(this.x / l, this.y / l, this.z / l, this.w / l);
  }

  /** True when both describe the same rotation within `epsilon` (q and -q are the same rotation). */
  equals(q: QuatLike, epsilon = 1e-6): boolean {
    return Math.abs(Quaternion.dot(this, q)) >= 1 - epsilon;
  }

  toArray(): [number, number, number, number] { return [this.x, this.y, this.z, this.w]; }

  /** `[x, y, z, w]`: scene files store rotations as quaternions (ADR 0163). */
  toJSON(): [number, number, number, number] {
    return this.toArray();
  }

  toString(): string { return `Quaternion(${this.x}, ${this.y}, ${this.z}, ${this.w})`; }
}

/** @internal A quaternion's components, read only. */
export interface QuatLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/**
 * Quaternion helpers the engine uses internally (physics, the editor's gizmo), kept off the public
 * `Quaternion` class.
 * @internal
 */
export const Quat = {
  /** Turn `v` by `q` in place (a unit quaternion), and return it. */
  rotate<V extends Vec3Like>(q: QuatLike, v: V): V {
    const { x: qx, y: qy, z: qz, w: qw } = q;
    const vx = v.x, vy = v.y, vz = v.z;
    // t = 2 (q.xyz × v); v' = v + w t + q.xyz × t
    const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
    v.x = vx + qw * tx + qy * tz - qz * ty;
    v.y = vy + qw * ty + qz * tx - qx * tz;
    v.z = vz + qw * tz + qx * ty - qy * tx;
    return v;
  },

  /** The inverse of a unit quaternion: a new Quaternion. */
  conjugate(q: QuatLike): Quaternion {
    return new Quaternion(-q.x, -q.y, -q.z, q.w);
  },

  /** A turn of `radians` about the unit axis (x, y, z): a new Quaternion. */
  fromAxisAngle(x: number, y: number, z: number, radians: number): Quaternion {
    const h = radians / 2, s = Math.sin(h);
    return new Quaternion(x * s, y * s, z * s, Math.cos(h));
  },
};
