// ADR 0671: the Particle Graph's edit of the effect's effect type, and the `effecttype` asset kind's format.
import { describe, expect, it } from "vitest";
import { defaultParticleGraph } from "../../../../engine/scene/particleGraphFormat";
import { effectTypeFormat } from "../particleFormat";
import { setEffectType } from "./graphEdit";

describe("setEffectType", () => {
  it("names the effect type, and removes the settings again for the default", () => {
    const g = defaultParticleGraph();
    const named = setEffectType(g, "asset:fx/ambient.effecttype.json");
    expect(named.settings).toEqual({ effectType: "asset:fx/ambient.effecttype.json" });
    expect(g.settings).toBeUndefined(); // not changed in place
    expect(setEffectType(named, "asset:fx/ambient.effecttype.json")).toBe(named); // no change: the same graph
    expect(setEffectType(named, "").settings).toBeUndefined();
  });
});

describe("the effecttype asset format", () => {
  it("reads and writes effect types, and refuses a file that isn't one (the host then reads empty())", () => {
    const read = effectTypeFormat.parse({ format: "myco.effecttype@1", levels: { high: { maxDistance: 9 } } }, "fx/a.effecttype.json");
    expect(read.problems).toEqual([]);
    expect(read.value.levels.high?.maxDistance).toBe(9);
    expect(JSON.parse(effectTypeFormat.format(read.value)).levels.high.maxDistance).toBe(9);
    expect(() => effectTypeFormat.parse({ format: "myco.particles@2" }, "fx/a.effecttype.json")).toThrow(/unknown format/);
    expect(Object.keys(effectTypeFormat.empty().levels)).toEqual(["low", "medium", "high"]);
  });
});
