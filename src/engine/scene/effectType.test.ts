// ADR 0671: the effect type format, its built-ins, the level a quality reads and the resolver.
import { describe, expect, it } from "vitest";
import {
  AMBIENT_EFFECT_TYPE,
  BUILTIN_EFFECT_TYPES,
  BURST_EFFECT_TYPE,
  DEFAULT_EFFECT_TYPE,
  EFFECT_TYPE_FORMAT,
  NO_SCALABILITY,
  builtinEffectType,
  defaultEffectType,
  effectTypeLevel,
  effectTypeRef,
  effectTypeResolver,
  formatEffectType,
  parseEffectType,
  withEffectTypeLevel,
} from "./effectType";

const ADR_EXAMPLE = {
  format: "myco.effecttype@1",
  significance: "distance",
  levels: {
    low: { maxDistance: 60, maxInstances: 4, spawnScale: 1, cullOffscreenAfter: 1, cullReaction: "pause" },
    medium: { maxDistance: 100, maxInstances: 8, spawnScale: 1, cullOffscreenAfter: 2, cullReaction: "pause" },
    high: { maxDistance: 0, maxInstances: 0, spawnScale: 1, cullOffscreenAfter: 0, cullReaction: "pause" },
  },
};

describe("effect type format", () => {
  it("reads the ADR's example and writes it back the same", () => {
    const r = parseEffectType(ADR_EXAMPLE, "fx/ambient.effecttype.json");
    expect(r).toMatchObject({ ok: true, problems: [] });
    expect(r.type.levels.medium).toEqual({ maxDistance: 100, maxInstances: 8, spawnScale: 1, cullOffscreenAfter: 2, cullReaction: "pause" });
    expect(JSON.parse(formatEffectType(r.type))).toEqual(ADR_EXAMPLE);
  });

  it("fills a level's missing fields with no-scaling values and keeps missing levels missing", () => {
    const r = parseEffectType({ format: EFFECT_TYPE_FORMAT, levels: { medium: { maxDistance: 30 } } });
    expect(r.problems).toEqual([]);
    expect(r.type).toEqual({ significance: "distance", levels: { medium: { ...NO_SCALABILITY, maxDistance: 30 } } });
    expect(Object.keys(JSON.parse(formatEffectType(r.type)).levels)).toEqual(["medium"]);
  });

  it("reports bad values and uses the fallbacks", () => {
    const r = parseEffectType({ format: EFFECT_TYPE_FORMAT, significance: "age", levels: { low: { maxDistance: -1, maxInstances: 2.7, cullReaction: "explode" }, ultra: {}, high: 3 } }, "t");
    expect(r.ok).toBe(true);
    expect(r.type.significance).toBe("distance");
    expect(r.type.levels.low).toEqual({ ...NO_SCALABILITY, maxInstances: 2 });
    expect(r.type.levels.high).toBeUndefined();
    expect(r.problems).toHaveLength(5);
    expect(r.problems.join("\n")).toMatch(/significance "age"[\s\S]*unknown level "ultra"[\s\S]*cullReaction "explode"[\s\S]*maxDistance[\s\S]*level "high" should be an object/);
  });

  it("refuses a file that isn't an effect type (the default type, not ok)", () => {
    for (const raw of [undefined, { format: "myco.particles@2" }, { levels: {} }]) {
      const r = parseEffectType(raw, "x.json");
      expect(r.ok).toBe(false);
      expect(r.problems).toHaveLength(1);
      expect(r.type).toEqual(builtinEffectType(DEFAULT_EFFECT_TYPE));
    }
    expect(parseEffectType({ format: "myco.effecttype@2" }).problems[0]).toMatch(/newer/);
  });

  it("a new effect type holds every level", () => {
    expect(Object.keys(defaultEffectType().levels)).toEqual(["low", "medium", "high"]);
  });
});

describe("effectTypeLevel", () => {
  it("reads the quality's own level, else the next higher one present, else no scaling", () => {
    const t = parseEffectType({ format: EFFECT_TYPE_FORMAT, levels: { low: { maxDistance: 1 }, high: { maxDistance: 3 } } }).type;
    expect(effectTypeLevel(t, "low").maxDistance).toBe(1);
    expect(effectTypeLevel(t, "medium").maxDistance).toBe(3);
    expect(effectTypeLevel(t, "high").maxDistance).toBe(3);
    const onlyLow = parseEffectType({ format: EFFECT_TYPE_FORMAT, levels: { low: { maxDistance: 1 } } }).type;
    expect(effectTypeLevel(onlyLow, "medium")).toEqual(NO_SCALABILITY);
  });
});

describe("withEffectTypeLevel", () => {
  it("edits a level, gives a missing one its own settings from what it read, and removes one", () => {
    const t = parseEffectType({ format: EFFECT_TYPE_FORMAT, levels: { high: { maxDistance: 3 } } }).type;
    const own = withEffectTypeLevel(t, "low", {});
    expect(own.levels.low).toEqual({ ...NO_SCALABILITY, maxDistance: 3 });
    expect(withEffectTypeLevel(own, "low", { maxInstances: 2 }).levels.low?.maxInstances).toBe(2);
    expect(withEffectTypeLevel(own, "low", null).levels).toEqual(t.levels);
    expect(t.levels.low).toBeUndefined(); // not changed in place
  });
});

describe("built-in types", () => {
  it("ships default (no culling), ambient (distance and off-screen, pause) and burst (distance and a cap, kill)", () => {
    expect(BUILTIN_EFFECT_TYPES).toEqual([DEFAULT_EFFECT_TYPE, AMBIENT_EFFECT_TYPE, BURST_EFFECT_TYPE]);
    for (const q of ["low", "medium", "high"] as const) {
      expect(effectTypeLevel(builtinEffectType(DEFAULT_EFFECT_TYPE)!, q)).toEqual(NO_SCALABILITY);
      const ambient = effectTypeLevel(builtinEffectType(AMBIENT_EFFECT_TYPE)!, q);
      expect(ambient).toMatchObject({ cullReaction: "pause", maxInstances: 0 });
      expect(ambient.maxDistance).toBeGreaterThan(0);
      expect(ambient.cullOffscreenAfter).toBeGreaterThan(0);
      const burst = effectTypeLevel(builtinEffectType(BURST_EFFECT_TYPE)!, q);
      expect(burst).toMatchObject({ cullReaction: "kill", cullOffscreenAfter: 0 });
      expect(burst.maxInstances).toBeGreaterThan(0);
    }
    expect(builtinEffectType("builtin:effecttype/nope")).toBeNull();
  });

  it("an effect plays under the component's type, else its own, else the default", () => {
    expect(effectTypeRef("asset:a.effecttype.json", "asset:b.effecttype.json")).toBe("asset:a.effecttype.json");
    expect(effectTypeRef("", "asset:b.effecttype.json")).toBe("asset:b.effecttype.json");
    expect(effectTypeRef(undefined, "")).toBe(DEFAULT_EFFECT_TYPE);
  });
});

describe("effectTypeResolver", () => {
  it("reads built-ins and assets (parsed once per file value), and the default type for missing ones, warning once each", () => {
    const files: Record<string, unknown> = { "asset:fx/a.effecttype.json": ADR_EXAMPLE, "asset:fx/bad.json": 5 };
    let reads = 0;
    const warnings = new Map<string, string>();
    const resolve = effectTypeResolver(
      (ref) => {
        reads++;
        if (!(ref in files)) throw new Error("missing");
        return files[ref];
      },
      (key, message) => warnings.set(key, message),
    );
    expect(effectTypeLevel(resolve(BURST_EFFECT_TYPE), "high").cullReaction).toBe("kill");
    const a = resolve("asset:fx/a.effecttype.json");
    expect(effectTypeLevel(a, "low").maxDistance).toBe(60);
    expect(resolve("asset:fx/a.effecttype.json")).toBe(a); // same file value: parsed once
    files["asset:fx/a.effecttype.json"] = { ...ADR_EXAMPLE, levels: { low: { maxDistance: 7 } } };
    expect(effectTypeLevel(resolve("asset:fx/a.effecttype.json"), "low").maxDistance).toBe(7); // the file changed
    expect(reads).toBe(3);
    expect(effectTypeLevel(resolve("asset:fx/gone.effecttype.json"), "low")).toEqual(NO_SCALABILITY);
    expect(effectTypeLevel(resolve("asset:fx/bad.json"), "low")).toEqual(NO_SCALABILITY);
    expect(effectTypeLevel(resolve("builtin:effecttype/nope"), "low")).toEqual(NO_SCALABILITY);
    expect([...warnings.values()].join("\n")).toMatch(/gone\.effecttype\.json" isn't in the project[\s\S]*bad\.json" isn't an effect type[\s\S]*nope" isn't a built-in/);
  });
});
