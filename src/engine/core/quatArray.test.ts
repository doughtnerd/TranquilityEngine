// ADR 0565: the array form of the core's quaternion maths agrees with `Quaternion`, works on offsets into plain and
// typed arrays, may write over its inputs, and turns a zero quaternion into the identity.
import { describe, expect, it } from "vitest";
import { Quaternion } from "./quaternion";
import { QuatArray } from "./quatArray";

const a = Quaternion.euler(0.3, -1.1, 0.7);
const b = Quaternion.euler(-0.4, 2.2, 0.1);
const close = (got: ArrayLike<number>, want: readonly number[]) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 12));

describe("QuatArray", () => {
  it("multiply is the Hamilton product a ⊗ b, as Quaternion.mul", () => {
    const out = [0, 0, 0, 0];
    QuatArray.multiply(out, 0, a.toArray(), 0, b.toArray(), 0);
    close(out, Quaternion.mul(a, b).toArray());
  });

  it("multiply reads and writes at offsets, and may write over either input", () => {
    const store = new Float64Array([9, ...a.toArray(), ...b.toArray()]);
    QuatArray.multiply(store, 1, store, 1, store, 5);
    close(store.subarray(1, 5), Quaternion.mul(a, b).toArray());
    expect(store[0]).toBe(9);
    const second = b.toArray();
    QuatArray.multiply(second, 0, a.toArray(), 0, second, 0);
    close(second, Quaternion.mul(a, b).toArray());
  });

  it("rotate turns a vector as Quaternion.rotate, and by the inverse when asked", () => {
    const out = new Float64Array(5);
    QuatArray.rotate(out, 2, [0, ...a.toArray()], 1, 1, -2, 3);
    const want = Quaternion.rotate(a, [1, -2, 3]);
    close(out.subarray(2), [want.x, want.y, want.z]);
    const back = [0, 0, 0];
    QuatArray.rotate(back, 0, a.toArray(), 0, out[2]!, out[3]!, out[4]!, true);
    close(back, [1, -2, 3]);
    const inv = Quaternion.rotate(Quaternion.inverse(a), [1, -2, 3]);
    QuatArray.rotate(back, 0, a.toArray(), 0, 1, -2, 3, true);
    close(back, [inv.x, inv.y, inv.z]);
  });

  it("normalize scales to unit length; a zero (or not-a-number) quaternion becomes the identity", () => {
    const q = [0, 3, 0, 4];
    QuatArray.normalize(q, 0, q, 0);
    expect(q).toEqual([0, 0.6, 0, 0.8]);
    const out = new Float32Array([5, 5, 5, 5, 5]);
    QuatArray.normalize(out, 1, [0, 0, 0, 0], 0);
    expect([...out]).toEqual([5, 0, 0, 0, 1]);
    QuatArray.normalize(out, 1, [NaN, 0, 0, 1], 0);
    expect([...out]).toEqual([5, 0, 0, 0, 1]);
  });
});
