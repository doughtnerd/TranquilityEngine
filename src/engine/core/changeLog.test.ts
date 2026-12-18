import { describe, expect, it } from "vitest";
import { ChangeLog } from "./changeLog";

const read = (log: ChangeLog<string>, cursor: number): string[] | null => {
  if (!log.readable(cursor)) return null;
  const out: string[] = [];
  for (let p = cursor; p < log.end; p++) out.push(log.at(p));
  return out;
};

describe("ChangeLog", () => {
  it("gives each reader the changes since its cursor, in order", () => {
    const log = new ChangeLog<string>(4);
    const a = log.end;
    log.push("x");
    log.push("y");
    const b = log.end;
    log.push("z");
    expect(read(log, a)).toEqual(["x", "y", "z"]);
    expect(read(log, b)).toEqual(["z"]);
    expect(read(log, log.end)).toEqual([]);
  });

  it("says a reader more than its capacity behind must look at everything", () => {
    const log = new ChangeLog<string>(2);
    const start = log.end;
    log.push("a");
    log.push("b");
    expect(read(log, start)).toEqual(["a", "b"]);
    log.push("c");
    expect(log.readable(start)).toBe(false);
    expect(read(log, start + 1)).toEqual(["b", "c"]);
    expect(log.readable(-1)).toBe(false);
  });
});
