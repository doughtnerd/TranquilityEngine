import { Mat4, Quaternion, Vector3, type Vec3Input, type Vec3Like } from "./math";

const tmpP = [0, 0, 0];
const tmpQ = [0, 0, 0, 1];
const tmpS = [1, 1, 1];

// The four conversions over a matrix where it is (ADR 0822): `Transform` reads the World's, `LocalToWorld` its own
// copy. What is converted is read into `given` and an inverse worked out in `inverse`, so a call makes nothing but
// the vector it returns, and not that when it is handed one to fill.
const given = new Float64Array(3);
const inverse = new Float64Array(16);

/** `v`'s three numbers into `given` (a missing one reads 0, as `Vector3.from`). */
function read(v: Vec3Input): void {
  if (Array.isArray(v)) {
    given[0] = v[0] ?? 0;
    given[1] = v[1] ?? 0;
    given[2] = v[2] ?? 0;
  } else {
    const o = v as Partial<Vec3Like> & { x: number; y: number };
    given[0] = o.x;
    given[1] = o.y;
    given[2] = o.z ?? 0;
  }
}

/** The inverse of the matrix at `m[o..]` into `inverse`: all zeros when it has none, as a new matrix was. */
function invert(m: Float64Array, o: number): void {
  if (!Mat4.invert(inverse, 0, m, o)) inverse.fill(0);
}

/** @internal `point` under the matrix at `m[o..]`, into `out` when given (it may be `point`) or a new vector. */
export function pointThrough(m: Float64Array, o: number, point: Vec3Input, out?: Vector3): Vector3 {
  read(point);
  const px = given[0], py = given[1], pz = given[2];
  const x = m[o] * px + m[o + 4] * py + m[o + 8] * pz + m[o + 12];
  const y = m[o + 1] * px + m[o + 5] * py + m[o + 9] * pz + m[o + 13];
  const z = m[o + 2] * px + m[o + 6] * py + m[o + 10] * pz + m[o + 14];
  return out ? out.set(x, y, z) : new Vector3(x, y, z);
}

/** @internal `direction` under the matrix at `m[o..]` without its translation, into `out` when given or a new vector. */
export function directionThrough(m: Float64Array, o: number, direction: Vec3Input, out?: Vector3): Vector3 {
  read(direction);
  const dx = given[0], dy = given[1], dz = given[2];
  const x = m[o] * dx + m[o + 4] * dy + m[o + 8] * dz;
  const y = m[o + 1] * dx + m[o + 5] * dy + m[o + 9] * dz;
  const z = m[o + 2] * dx + m[o + 6] * dy + m[o + 10] * dz;
  return out ? out.set(x, y, z) : new Vector3(x, y, z);
}

/** @internal `point` under the inverse of the matrix at `m[o..]`. */
export function pointBack(m: Float64Array, o: number, point: Vec3Input, out?: Vector3): Vector3 {
  invert(m, o);
  return pointThrough(inverse, 0, point, out);
}

/** @internal `direction` under the inverse of the matrix at `m[o..]`, without its translation. */
export function directionBack(m: Float64Array, o: number, direction: Vec3Input, out?: Vector3): Vector3 {
  invert(m, o);
  return directionThrough(inverse, 0, direction, out);
}

/**
 * A node's local-to-world matrix and what it tells you (ADR 0163), after Unity ECS's `LocalToWorld`:
 * `value` (the matrix), `position`, `rotation`, and the world directions `right` (+X), `up` (+Y) and
 * `forward` (+Z, where cameras look; Unity's coordinates, ADR 0164). Read from `transform.localToWorld`, which takes a snapshot: it
 * doesn't follow later moves. To convert a point each frame, `transform.transformPoint` and its siblings read the
 * node's matrix where it is and make no snapshot (ADR 0822).
 *
 * The four conversions take an `out` to fill and return in place of a new vector. It may be the vector converted.
 */
export class LocalToWorld {
  /** The matrix, column-major (16 numbers; translation in 12..14). */
  readonly value: Float64Array;

  /** @internal Copies 16 numbers from `matrix` at `offset`. */
  constructor(matrix: ArrayLike<number>, offset = 0) {
    this.value = new Float64Array(16);
    for (let i = 0; i < 16; i++) this.value[i] = matrix[offset + i];
  }

  /** World-space position (a new Vector3). */
  get position(): Vector3 {
    const m = this.value;
    return new Vector3(m[12], m[13], m[14]);
  }

  /** World-space rotation, with scale taken out (a new Quaternion). */
  get rotation(): Quaternion {
    Mat4.decompose(this.value, 0, tmpP, 0, tmpQ, 0, tmpS, 0);
    return new Quaternion(tmpQ[0], tmpQ[1], tmpQ[2], tmpQ[3]);
  }

  /** The node's +X axis in world space, unit length. */
  get right(): Vector3 { return this.axis(0, 1); }
  /** The node's +Y axis in world space, unit length. */
  get up(): Vector3 { return this.axis(4, 1); }
  /** The node's forward (+Z) in world space, unit length. */
  get forward(): Vector3 { return this.axis(8, 1); }

  /** A point in the node's local space, in world space. */
  transformPoint(point: Vec3Input, out?: Vector3): Vector3 { return pointThrough(this.value, 0, point, out); }

  /** A direction in the node's local space, in world space (rotation and scale, no translation). */
  transformDirection(direction: Vec3Input, out?: Vector3): Vector3 { return directionThrough(this.value, 0, direction, out); }

  /** A world-space point, in the node's local space. */
  inverseTransformPoint(point: Vec3Input, out?: Vector3): Vector3 { return pointBack(this.value, 0, point, out); }

  /** A world-space direction, in the node's local space. */
  inverseTransformDirection(direction: Vec3Input, out?: Vector3): Vector3 { return directionBack(this.value, 0, direction, out); }

  private axis(o: number, sign: number): Vector3 {
    const m = this.value;
    return new Vector3(m[o] * sign, m[o + 1] * sign, m[o + 2] * sign).normalize();
  }
}
