// Scalar maths: the degree/radian factors and Unity's `Mathf` helpers (ADR 0560). Re-exported by `math.ts`.

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export const Mathf = {
  /** Multiply degrees by this for radians (Unity's `Mathf.Deg2Rad`). */
  Deg2Rad: DEG2RAD,
  /** Multiply radians by this for degrees (Unity's `Mathf.Rad2Deg`). */
  Rad2Deg: RAD2DEG,
  PI: Math.PI,
  clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
  },
  lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  },
  inverseLerp(a: number, b: number, value: number): number {
    return a === b ? 0 : (value - a) / (b - a);
  },
  randomRange(min: number, max: number): number {
    return min + Math.random() * (max - min);
  },
  repeat(t: number, length: number): number {
    return t - Math.floor(t / length) * length;
  },
  approximately(a: number, b: number, epsilon = 1e-6): boolean {
    return Math.abs(a - b) <= epsilon;
  },
};
