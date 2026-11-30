// ADR 0571: contact pairs per pair of collider Components, across their backend colliders.
import { describe, expect, it } from "vitest";
import { ContactPairs } from "./contacts";

const A = { name: "a" }, B = { name: "b" };

describe("ContactPairs", () => {
  it("a Component with several backend colliders begins once and ends with its last contact", () => {
    const c = new ContactPairs<object>();
    expect(c.begin(1, 10, A, B, false).begin).toBe("enter");
    expect(c.begin(2, 10, A, B, false).begin).toBe("continue");
    expect(c.end(10, 1)).toBeNull();
    expect(c.end(2, 10)?.a).toBe(A);
    expect(c.end(2, 10)).toBeNull(); // already over
  });

  it("a rebuilt collider's new contact carries the pair on; one with none left ends at settle", () => {
    const c = new ContactPairs<object>();
    c.begin(1, 10, A, B, true);
    c.release(1);
    expect(c.begin(2, 10, A, B, true).begin).toBe("continue");
    expect(c.settle()).toEqual([]);
    c.release(2);
    expect(c.settle().map((p) => [p.a, p.b, p.trigger])).toEqual([[A, B, true]]);
    expect(c.stays()).toEqual([]);
  });

  it("a pair continuing as the other kind switches; Stay waits a step after a pair begins", () => {
    const c = new ContactPairs<object>();
    c.begin(1, 10, A, B, false);
    expect(c.stays()).toEqual([]);
    expect(c.stays()).toHaveLength(1);
    c.release(1);
    const { pair, begin } = c.begin(2, 10, A, B, true);
    expect([begin, pair.trigger]).toEqual(["switch", true]);
    expect(c.stays()).toEqual([]);
    c.forget(pair);
    expect(c.stays()).toEqual([]);
    expect(c.end(2, 10)).toBeNull();
  });
});
