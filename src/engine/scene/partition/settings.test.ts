// ADR 0786 §1.1, §1.2, §1.4: the scene's partition settings read leniently, and the Streaming and StreamingSource
// components' fields.
import { describe, expect, it } from "vitest";
import { readPartitionSettings, writePartitionSettings } from "./settings";
import { SOURCE_PRIORITIES, STREAMING_MODES, Streaming, StreamingSource } from "./components";
import { DEFAULT_PARTITION } from "./types";
import { getComponentClass, getFields } from "../../core/registry";

describe("partition settings (ADR 0786 §1.1)", () => {
  it("is null for a scene without them, and the defaults for an empty object", () => {
    const problems: string[] = [];
    expect(readPartitionSettings(undefined, problems)).toBeNull();
    expect(readPartitionSettings(null, problems)).toBeNull();
    expect(readPartitionSettings({}, problems)).toEqual(DEFAULT_PARTITION);
    expect(problems).toEqual([]);
  });

  it("reads every field of §1.1's example", () => {
    const problems: string[] = [];
    const s = readPartitionSettings({ enabled: true, cellSize: 64, loadRange: 400, activateRange: 200, levels: 6, is2D: false, physicsOrigin: [2048, 0, -1024], hlod: "hlod/city.hlod.json" }, problems);
    expect(s).toEqual({ enabled: true, cellSize: 64, loadRange: 400, activateRange: 200, levels: 6, is2D: false, physicsOrigin: [2048, 0, -1024], hlod: "hlod/city.hlod.json" });
    expect(problems).toEqual([]);
  });

  it("falls back or clamps with one problem a field, and never throws", () => {
    const problems: string[] = [];
    const s = readPartitionSettings({ enabled: "yes", cellSize: 0, loadRange: "far", activateRange: 900, levels: 12, physicsOrigin: [1, 2], hlod: 5 }, problems)!;
    expect(s.enabled).toBe(false);
    expect(s.cellSize).toBe(1);
    expect(s.loadRange).toBe(DEFAULT_PARTITION.loadRange);
    expect(s.activateRange).toBe(DEFAULT_PARTITION.loadRange); // kept within loadRange
    expect(s.levels).toBe(8);
    expect(s.physicsOrigin).toEqual([0, 0, 0]);
    expect(s.hlod).toBeNull();
    for (const f of ["enabled", "cellSize", "loadRange", "activateRange", "levels", "physicsOrigin", "hlod"]) expect(problems.some((p) => p.includes(`partition.${f}`)), f).toBe(true);
    const more: string[] = [];
    expect(readPartitionSettings("on", more)).toBeNull();
    expect(more).toEqual([expect.stringContaining("partition")]);
  });

  it("writes only what differs from the defaults, and reads back what it wrote", () => {
    expect(writePartitionSettings({ ...DEFAULT_PARTITION, enabled: true })).toEqual({ enabled: true });
    const custom = { ...DEFAULT_PARTITION, enabled: true, cellSize: 256, levels: 2, is2D: false, physicsOrigin: [0, 100, 0] as const, hlod: "a.hlod.json" };
    const written = writePartitionSettings(custom);
    expect(written).toEqual({ enabled: true, cellSize: 256, levels: 2, is2D: false, physicsOrigin: [0, 100, 0], hlod: "a.hlod.json" });
    expect(readPartitionSettings(JSON.parse(JSON.stringify(written)), [])).toEqual(custom);
  });
});

describe("the Streaming and StreamingSource components (ADR 0786 §1.2, §1.4)", () => {
  it("register under their ids with their fields, defaults and choices", () => {
    expect(getComponentClass("engine.Streaming")).toBe(Streaming);
    expect(getComponentClass("engine.StreamingSource")).toBe(StreamingSource);
    expect(getFields(Streaming).map((f) => f.name)).toEqual(["mode", "layers", "recycle"]);
    expect(getFields(StreamingSource).map((f) => f.name)).toEqual(["rangeScale", "priority", "predict"]);
    expect(STREAMING_MODES).toEqual(["auto", "static", "actor", "always"]);
    expect(SOURCE_PRIORITIES).toEqual(["normal", "high"]);
    expect(getFields(Streaming).find((f) => f.name === "mode")!.options!.choices).toBe(STREAMING_MODES);
    expect(getFields(StreamingSource).find((f) => f.name === "priority")!.options!.choices).toBe(SOURCE_PRIORITIES);
    for (const f of [...getFields(Streaming), ...getFields(StreamingSource)]) expect(f.options?.description, f.name).toBeTruthy();
    const s = new StreamingSource();
    const m = new Streaming();
    expect([m.mode, m.layers]).toEqual(["auto", []]);
    expect([s.rangeScale, s.priority, s.predict]).toEqual([1, "normal", 1.5]);
  });
});
