import { expect, it } from "vitest";
import { nearest } from "./nearest";

it("gives the nearest n, nearest first, equal ones in their order", () => {
  const items = [{ at: 5 }, { at: 1 }, { at: 3 }, { at: 1 }];
  expect(nearest(items, 3, (i) => i.at)).toEqual([items[1], items[3], items[2]]);
  expect(nearest(items, 9, (i) => i.at)).toHaveLength(4);
  expect(nearest(items, 0, (i) => i.at)).toEqual([]);
  expect(items[0]).toEqual({ at: 5 });
});
