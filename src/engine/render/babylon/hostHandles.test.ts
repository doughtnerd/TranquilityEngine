// ADR 0827 §3.2, task A3: the handle tables the Babylon adapter's services own. A handle is index | generation << 22
// (the layout `render/feature/ids.ts` gives every handle), index 0 is null, freed rows come back oldest first with the
// generation bumped, a row reaching generation 1,023 is retired, and a stale handle is refused, never misread.
import { describe, expect, it } from "vitest";
import { HandleTable, INDEX_MASK } from "./hostHandles";

/** A handle's generation, by the handle layout of `render/feature/ids.ts`. */
const generationOf = (handle: number): number => handle >>> 22;

describe("the adapter's handle tables (ADR 0827 §3.2)", () => {
  it("hands out rows from 1 with generation 0, and resolves them by row", () => {
    const t = new HandleTable<string>(8);
    const a = t.alloc("a"), b = t.alloc("b");
    expect([a & INDEX_MASK, generationOf(a), b & INDEX_MASK]).toEqual([1, 0, 2]);
    expect([t.get(a), t.get(b), t.row(b)]).toEqual(["a", "b", 2]);
    expect(t.get(0)).toBeUndefined(); // the null handle names nothing
    expect(t.get(a | (1 << 22))).toBeUndefined(); // a generation it never had
  });

  it("refuses a freed handle, and gives the row back with the next generation, oldest first", () => {
    const t = new HandleTable<string>(8);
    const a = t.alloc("a"), b = t.alloc("b");
    expect(t.free(a)).toBe("a");
    expect(t.free(b)).toBe("b");
    expect(t.get(a)).toBeUndefined();
    expect(t.row(b)).toBe(-1);
    expect(t.free(a)).toBeUndefined(); // freeing twice frees nothing
    const c = t.alloc("c"), d = t.alloc("d");
    expect([c & INDEX_MASK, generationOf(c)]).toEqual([1, 1]); // a's row first (first in, first out), one generation on
    expect([d & INDEX_MASK, generationOf(d)]).toEqual([2, 1]);
    expect(t.get(a)).toBeUndefined(); // the old handle still names nothing: its row holds c now
    expect(t.get(c)).toBe("c");
  });

  it("returns 0 when every row is taken, and takes a freed row after", () => {
    const t = new HandleTable<number>(2);
    const a = t.alloc(1);
    t.alloc(2);
    expect(t.alloc(3)).toBe(0);
    t.free(a);
    expect(t.alloc(3) & INDEX_MASK).toBe(1);
  });

  it("retires a row whose generation reaches 1,023", () => {
    const t = new HandleTable<number>(4);
    let h = t.alloc(0);
    for (let g = 1; g < 1023; g++) {
      t.free(h);
      h = t.alloc(g);
      expect(h & INDEX_MASK).toBe(1);
      expect(generationOf(h)).toBe(g);
    }
    t.free(h); // generation 1,023: retired
    expect(t.alloc(-1) & INDEX_MASK).toBe(2);
    expect(t.get(h)).toBeUndefined();
  });

  it("visits every live row", () => {
    const t = new HandleTable<string>(8);
    const a = t.alloc("a");
    t.alloc("b");
    t.alloc("c");
    t.free(a);
    const seen: string[] = [];
    t.forEach((v, handle) => seen.push(`${v}${handle & INDEX_MASK}`));
    expect(seen).toEqual(["b2", "c3"]);
  });
});
