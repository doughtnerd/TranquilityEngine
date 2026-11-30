import { afterEach, describe, expect, it, vi } from "vitest";
import { onceWarner } from "./onceWarnings";

describe("onceWarner (ADR 0555)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns once per key", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const once = onceWarner();
    once("a", "first");
    once("a", "again");
    once("b", "other");
    expect(warn.mock.calls).toEqual([["first"], ["other"]]);
  });

  it("gives each warner its own keys, so one module never silences another's warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const graph = onceWarner(), timeline = onceWarner();
    graph("refused:a.json", "graph refused");
    timeline("refused:a.json", "timeline refused");
    expect(warn.mock.calls).toEqual([["graph refused"], ["timeline refused"]]);
  });
});
