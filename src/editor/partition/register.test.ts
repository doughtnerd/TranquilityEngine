// ADR 0786 T30: the Profiler's World Partition table (Play Stats) is registered by the editor and shows a World's
// streaming counters only while it streams.
import { afterEach, describe, expect, it } from "vitest";
import { World } from "../../engine/core/World";
import { playStatsTables } from "../contributions";
import { registerPartitionEditor } from "./register";

let undo: (() => void) | null = null;
afterEach(() => {
  undo?.();
  undo = null;
});

describe("the editor's World Partition contributions (ADR 0786 §1.8, T30)", () => {
  it("adds a World Partition table to Play Stats that leaves out Worlds that don't stream, and removes it again", () => {
    undo = registerPartitionEditor();
    const table = playStatsTables.get("myco.partition.stats")!;
    expect(table.title).toBe("World Partition");
    expect(table.rows(new World("runtime", {}, { name: "still" }))).toBeNull();
    undo();
    undo = null;
    expect(playStatsTables.get("myco.partition.stats")).toBeUndefined();
  });
});
