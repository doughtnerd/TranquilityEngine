// ADR 0671: an effect's own settings (`settings.effectType`) in the particle graph format, and on the compiled program.
import { describe, expect, it } from "vitest";
import { compileParticleEffect } from "../scene/particleEffect";
import { defaultParticleGraph, formatParticleGraph, parseParticleGraph } from "../scene/particleGraphFormat";

const withSettings = (settings: unknown) => ({ ...JSON.parse(formatParticleGraph(defaultParticleGraph())), settings });

describe("effect settings (ADR 0671)", () => {
  it("reads and writes the effect type, right after the format", () => {
    const { graph, problems } = parseParticleGraph(withSettings({ effectType: "asset:fx/ambient.effecttype.json" }));
    expect(problems).toEqual([]);
    expect(graph.settings).toEqual({ effectType: "asset:fx/ambient.effecttype.json" });
    const written = JSON.parse(formatParticleGraph(graph)) as Record<string, unknown>;
    expect(Object.keys(written).slice(0, 2)).toEqual(["format", "settings"]);
    expect(written.settings).toEqual({ effectType: "asset:fx/ambient.effecttype.json" });
  });

  it("writes no settings when none is set (files stay as they were)", () => {
    expect(JSON.parse(formatParticleGraph(defaultParticleGraph())).settings).toBeUndefined();
    expect(JSON.parse(formatParticleGraph({ ...defaultParticleGraph(), settings: { effectType: "" } })).settings).toBeUndefined();
    expect(parseParticleGraph(withSettings({ effectType: "" })).graph.settings).toBeUndefined();
  });

  it("keeps unknown settings with a warning, and warns about a type that isn't text", () => {
    const r = parseParticleGraph(withSettings({ effectType: 3, budget: { ms: 2 } }));
    expect(r.graph.settings).toEqual({ budget: { ms: 2 } });
    expect(r.problems.map((p) => p.at)).toEqual(["settings.budget", "settings.effectType"]);
    expect(JSON.parse(formatParticleGraph(r.graph)).settings).toEqual({ budget: { ms: 2 } });
    expect(parseParticleGraph(withSettings("fast")).problems[0]).toMatchObject({ severity: "warning", at: "settings" });
  });

  it("carries the effect type onto the compiled program (\"\" for the default)", () => {
    const named = compileParticleEffect({ raw: withSettings({ effectType: "builtin:effecttype/burst" }) }, () => undefined);
    expect(named.program.effectType).toBe("builtin:effecttype/burst");
    expect(compileParticleEffect({ graph: defaultParticleGraph() }, () => undefined).program.effectType).toBe("");
  });
});
