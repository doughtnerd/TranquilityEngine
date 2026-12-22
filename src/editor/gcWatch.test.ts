import { describe, expect, it } from "vitest";
import { GcWatch } from "./gcWatch";

describe("the full garbage collection count (ADR 0821, gap 20)", () => {
  /** A registry the test collects by hand: `collect()` finalizes every object the watch no longer holds. */
  const setup = () => {
    let now = 0;
    const registered: WeakRef<object>[] = [];
    let collected: () => void = () => {};
    const watch = new GcWatch(
      () => now,
      (c) => {
        collected = c;
        return { register: (target) => void registered.push(new WeakRef(target)) };
      },
    );
    return {
      watch,
      registered,
      advance: (ms: number) => (now += ms),
      /** The page collected `objects` of them: one finalizer call each, as a registry makes. */
      collect: (objects: number) => {
        for (let i = 0; i < objects; i++) collected();
      },
    };
  };

  it("holds one object a frame, and counts a collection once however many objects it took", () => {
    const t = setup();
    for (let i = 0; i < 400; i++) {
      t.watch.tick();
      t.advance(16);
    }
    expect(t.registered).toHaveLength(400);
    expect(t.watch.count(5000)).toBe(0);
    t.collect(60); // one collection took sixty of the objects let go
    expect(t.watch.count(5000)).toBe(1);
    t.advance(200);
    t.collect(12);
    t.advance(200);
    t.collect(12);
    expect(t.watch.count(5000)).toBe(3);
  });

  it("counts within the window asked for", () => {
    const t = setup();
    t.watch.tick();
    t.collect(1);
    t.advance(3000);
    t.collect(1);
    t.advance(3000);
    expect(t.watch.count(5000)).toBe(1);
    t.advance(3000);
    expect(t.watch.count(5000)).toBe(0);
  });

  it("can't tell where the page has no finalizers", () => {
    const watch = new GcWatch(
      () => 0,
      () => null,
    );
    watch.tick();
    expect(watch.count(5000)).toBeNull();
  });
});
