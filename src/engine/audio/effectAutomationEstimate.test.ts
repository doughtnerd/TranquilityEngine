import { describe, expect, it } from "vitest";
import { estimateEffectAutomation } from "./effectAutomationEstimate";
import { defaultAudioProject } from "./project/format";
import { coreSectionOf } from "./project/runtimeView";
import type { AudioProject } from "./project/types";
import type { Effect } from "./effects/types";

/** Music with `effect` on it and an automation of `param` over "Depth" (0..1, at 0.5) from 100 to 10000. */
function projectWith(effect: Effect, param: string): AudioProject {
  const p = defaultAudioProject();
  return {
    ...p,
    parameters: [{ name: "Depth", min: 0, max: 1, default: 0.5, seekSpeed: 0 }],
    buses: p.buses.map((b) => (b.name === "Music" ? { ...b, effects: [effect] } : b)),
    automation: [{ on: "Music", target: `fx:${effect.id}:${param}`, parameter: "Depth", curve: [[0, 100], [1, 10000]], bypass: false }],
  };
}

const estimate = (p: AudioProject, values: Record<string, number> = {}) => estimateEffectAutomation(p, values).get("Music")!.get("fx1")!;

describe("estimateEffectAutomation (main's estimate reads a curve as the core does)", () => {
  it("evaluates a log-scale catalogue parameter in log scale (a band-pass centre)", () => {
    const p = projectWith({ id: "fx1", type: "bandpass", on: true, params: { centre: 1000 } }, "centre");
    // The core runs it on the curve's log2 (the runtime view's entry is marked log).
    const entry = coreSectionOf(p).automation.find((a) => a.bus === "Music")!;
    expect(entry.log).toBe(true);
    expect(estimate(p).get("centre")).toBeCloseTo(1000, 6);
  });

  it("evaluates a chorus rate (log scale, no frequency in its name) in log scale", () => {
    const p = projectWith({ id: "fx1", type: "chorus", on: true, params: {} }, "rate");
    expect(estimate(p, { Depth: 0.5 }).get("rate")).toBeCloseTo(1000, 6);
  });

  it("evaluates a low-pass carrier's cutoff linearly, as the core's bus low-pass target does", () => {
    const p = projectWith({ id: "fx1", type: "lowpass", on: true, params: { cutoff: 20000 } }, "cutoff");
    const entry = coreSectionOf(p).automation.find((a) => a.bus === "Music")!;
    expect(entry.target).toBe("lowpass");
    expect(estimate(p).get("cutoff")).toBeCloseTo(5050, 6);
  });

  it("evaluates a closed low-pass cutoff (in the chain) in log scale", () => {
    const p = projectWith({ id: "fx1", type: "lowpass", on: true, params: { cutoff: 5000 } }, "cutoff");
    expect(estimate(p).get("cutoff")).toBeCloseTo(1000, 6);
  });

  it("evaluates a linear parameter linearly and reads the parameter's value", () => {
    const p = projectWith({ id: "fx1", type: "delay", on: true, params: {} }, "time");
    expect(estimate(p).get("time")).toBeCloseTo(5050, 6);
    expect(estimate(p, { Depth: 1 }).get("time")).toBeCloseTo(10000, 6);
  });

  it("skips bypassed lanes, unknown effects and unknown parameters", () => {
    const p = projectWith({ id: "fx1", type: "delay", on: true, params: {} }, "time");
    expect(estimateEffectAutomation({ ...p, automation: p.automation.map((a) => ({ ...a, bypass: true })) }, {}).size).toBe(0);
    expect(estimateEffectAutomation({ ...p, automation: p.automation.map((a) => ({ ...a, target: "fx:nope:time" as const })) }, {}).size).toBe(0);
    expect(estimateEffectAutomation({ ...p, parameters: [] }, {}).size).toBe(0);
  });
});
