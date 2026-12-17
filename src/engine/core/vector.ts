// Vectors (ADR 0560): `Vector2` and `Vector3`, plain values or *live views* over engine storage (ADR 0019): a view
// reads and writes the backing array directly and notifies its owner on change, so `transform.position.x += 1` moves
// the node. Re-exported by `math.ts`.
import { Mathf } from "./mathf";

/** @internal The storage a live view reads and writes. */
export type Storage = Float32Array | Float64Array | number[];
/** @internal What a live view calls after a write. */
export type ChangeHook = (() => void) | null;

export interface Vec2Like {
  x: number;
  y: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Accepts `[x, y]`, `{x, y}` or a Vector2. */
export type Vec2Input = Vec2Like | readonly [number, number] | readonly number[];
/** Accepts `[x, y, z]`, `{x, y, z}` or a Vector3. */
export type Vec3Input = Vec3Like | readonly [number, number, number] | readonly number[];

/** @internal `[x, y]` from any 2D input (missing components read 0). */
export function readVec2(v: Vec2Input): [number, number] {
  if (Array.isArray(v)) return [v[0] ?? 0, v[1] ?? 0];
  const o = v as Vec2Like;
  return [o.x, o.y];
}

/** @internal `[x, y, z]` from any 3D input (missing components read 0). */
export function readVec3(v: Vec3Input): [number, number, number] {
  if (Array.isArray(v)) return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
  const o = v as Partial<Vec3Like> & Vec2Like;
  return [o.x, o.y, o.z ?? 0];
}

export class Vector2 implements Vec2Like {
  /** @internal */ _a!: Storage;
  /** @internal */ _o!: number;
  /** @internal */ _onChange!: ChangeHook;

  constructor(x = 0, y = 0) {
    this._a = [x, y];
    this._o = 0;
    this._onChange = null;
  }

  /** @internal Create a live view over `array[offset..offset+1]`. */
  static view(array: Storage, offset: number, onChange: ChangeHook): Vector2 {
    const v = Object.create(Vector2.prototype) as Vector2;
    v._a = array;
    v._o = offset;
    v._onChange = onChange;
    return v;
  }

  static from(v: Vec2Input): Vector2 {
    const [x, y] = readVec2(v);
    return new Vector2(x, y);
  }

  static get zero(): Vector2 { return new Vector2(0, 0); }
  static get one(): Vector2 { return new Vector2(1, 1); }
  static get up(): Vector2 { return new Vector2(0, 1); }
  static get down(): Vector2 { return new Vector2(0, -1); }
  static get left(): Vector2 { return new Vector2(-1, 0); }
  static get right(): Vector2 { return new Vector2(1, 0); }

  get x(): number { return this._a[this._o]; }
  set x(value: number) { this._a[this._o] = value; this._onChange?.(); }
  get y(): number { return this._a[this._o + 1]; }
  set y(value: number) { this._a[this._o + 1] = value; this._onChange?.(); }

  set(x: number, y: number): this {
    this._a[this._o] = x;
    this._a[this._o + 1] = y;
    this._onChange?.();
    return this;
  }

  copy(v: Vec2Input): this {
    const [x, y] = readVec2(v);
    return this.set(x, y);
  }

  clone(): Vector2 { return new Vector2(this.x, this.y); }
  add(v: Vec2Like): this { return this.set(this.x + v.x, this.y + v.y); }
  sub(v: Vec2Like): this { return this.set(this.x - v.x, this.y - v.y); }
  scale(s: number): this { return this.set(this.x * s, this.y * s); }
  addScaled(v: Vec2Like, s: number): this { return this.set(this.x + v.x * s, this.y + v.y * s); }
  get length(): number { return Math.hypot(this.x, this.y); }
  normalize(): this { const l = this.length; return l > 0 ? this.scale(1 / l) : this; }
  equals(v: Vec2Like, epsilon = 1e-6): boolean {
    return Math.abs(this.x - v.x) <= epsilon && Math.abs(this.y - v.y) <= epsilon;
  }
  toArray(): [number, number] { return [this.x, this.y]; }
  toJSON(): [number, number] { return this.toArray(); }
  toString(): string { return `Vector2(${this.x}, ${this.y})`; }

  static add(a: Vec2Like, b: Vec2Like): Vector2 { return new Vector2(a.x + b.x, a.y + b.y); }
  static sub(a: Vec2Like, b: Vec2Like): Vector2 { return new Vector2(a.x - b.x, a.y - b.y); }
  static scale(a: Vec2Like, s: number): Vector2 { return new Vector2(a.x * s, a.y * s); }
  static dot(a: Vec2Like, b: Vec2Like): number { return a.x * b.x + a.y * b.y; }
  static distance(a: Vec2Like, b: Vec2Like): number { return Math.hypot(a.x - b.x, a.y - b.y); }
  static lerp(a: Vec2Like, b: Vec2Like, t: number): Vector2 {
    return new Vector2(Mathf.lerp(a.x, b.x, t), Mathf.lerp(a.y, b.y, t));
  }
}

export class Vector3 implements Vec3Like {
  /** @internal */ _a!: Storage;
  /** @internal */ _o!: number;
  /** @internal */ _onChange!: ChangeHook;

  constructor(x = 0, y = 0, z = 0) {
    this._a = [x, y, z];
    this._o = 0;
    this._onChange = null;
  }

  /** @internal Create a live view over `array[offset..offset+2]`. */
  static view(array: Storage, offset: number, onChange: ChangeHook): Vector3 {
    const v = Object.create(Vector3.prototype) as Vector3;
    v._a = array;
    v._o = offset;
    v._onChange = onChange;
    return v;
  }

  static from(v: Vec3Input): Vector3 {
    const [x, y, z] = readVec3(v);
    return new Vector3(x, y, z);
  }

  static get zero(): Vector3 { return new Vector3(0, 0, 0); }
  static get one(): Vector3 { return new Vector3(1, 1, 1); }
  static get up(): Vector3 { return new Vector3(0, 1, 0); }
  static get down(): Vector3 { return new Vector3(0, -1, 0); }
  static get left(): Vector3 { return new Vector3(-1, 0, 0); }
  static get right(): Vector3 { return new Vector3(1, 0, 0); }
  /** +Z: where an unrotated node, and a camera, faces (Unity's coordinates, ADR 0164). */
  static get forward(): Vector3 { return new Vector3(0, 0, 1); }
  static get back(): Vector3 { return new Vector3(0, 0, -1); }

  get x(): number { return this._a[this._o]; }
  set x(value: number) { this._a[this._o] = value; this._onChange?.(); }
  get y(): number { return this._a[this._o + 1]; }
  set y(value: number) { this._a[this._o + 1] = value; this._onChange?.(); }
  get z(): number { return this._a[this._o + 2]; }
  set z(value: number) { this._a[this._o + 2] = value; this._onChange?.(); }

  set(x: number, y: number, z: number): this {
    this._a[this._o] = x;
    this._a[this._o + 1] = y;
    this._a[this._o + 2] = z;
    this._onChange?.();
    return this;
  }

  copy(v: Vec3Input): this {
    const [x, y, z] = readVec3(v);
    return this.set(x, y, z);
  }

  clone(): Vector3 { return new Vector3(this.x, this.y, this.z); }
  add(v: Vec3Like): this { return this.set(this.x + v.x, this.y + v.y, this.z + v.z); }
  sub(v: Vec3Like): this { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
  scale(s: number): this { return this.set(this.x * s, this.y * s, this.z * s); }
  /** Adds `v * s`. `v` may be any object with numeric x/y/z (a data component view, for example). */
  addScaled(v: Partial<Vec3Like>, s: number): this {
    return this.set(this.x + (v.x ?? 0) * s, this.y + (v.y ?? 0) * s, this.z + (v.z ?? 0) * s);
  }
  get length(): number { return Math.hypot(this.x, this.y, this.z); }
  normalize(): this { const l = this.length; return l > 0 ? this.scale(1 / l) : this; }
  equals(v: Vec3Like, epsilon = 1e-6): boolean {
    return Math.abs(this.x - v.x) <= epsilon && Math.abs(this.y - v.y) <= epsilon && Math.abs(this.z - v.z) <= epsilon;
  }
  toArray(): [number, number, number] { return [this.x, this.y, this.z]; }
  toJSON(): [number, number, number] { return this.toArray(); }
  toString(): string { return `Vector3(${this.x}, ${this.y}, ${this.z})`; }

  static add(a: Vec3Like, b: Vec3Like): Vector3 { return new Vector3(a.x + b.x, a.y + b.y, a.z + b.z); }
  static sub(a: Vec3Like, b: Vec3Like): Vector3 { return new Vector3(a.x - b.x, a.y - b.y, a.z - b.z); }
  static scale(a: Vec3Like, s: number): Vector3 { return new Vector3(a.x * s, a.y * s, a.z * s); }
  static dot(a: Vec3Like, b: Vec3Like): number { return a.x * b.x + a.y * b.y + a.z * b.z; }
  static cross(a: Vec3Like, b: Vec3Like): Vector3 {
    return new Vector3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  }
  static distance(a: Vec3Like, b: Vec3Like): number { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
  static lerp(a: Vec3Like, b: Vec3Like, t: number): Vector3 {
    return new Vector3(Mathf.lerp(a.x, b.x, t), Mathf.lerp(a.y, b.y, t), Mathf.lerp(a.z, b.z, t));
  }
}

/**
 * @internal A unit vector at right angles to `axis` (any length; a zero axis counts as +X): `axis` crossed with the world
 * axis it leans on least, so the result is stable and well away from degenerate. The reference direction joint gizmos
 * measure angles from, and the side vector of a directional light's arrow (ADR 0555).
 */
export function perpendicular(axis: readonly number[]): [number, number, number] {
  const l = Math.hypot(axis[0], axis[1], axis[2]);
  const [x, y, z] = l < 1e-9 ? [1, 0, 0] : [axis[0] / l, axis[1] / l, axis[2] / l];
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  // a × e for the least-leaned-on world axis e.
  const [a, b, c] = ax <= ay && ax <= az ? [0, z, -y] : ay <= az ? [-z, 0, x] : [y, -x, 0];
  const n = Math.hypot(a, b, c);
  return [a / n, b / n, c / n];
}
