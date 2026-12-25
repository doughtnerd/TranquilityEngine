// ADR 0827 §6.2, §6.3 (task A11): the slots' half column, the composer's lint on lighting-slot `reads`, and the
// registry's stable order.
import { describe, expect, it } from "vitest";
import { lintContribution, SlotContributions } from "./slotRegistry";
import { GBUFFER_READS, SHADING_MODELS, SLOTS, type SlotContribution, type SlotHalf, type SlotInfo } from "./slots";

const halves = (half: SlotHalf) => Object.entries(SLOTS).filter(([, s]) => s.half === half).map(([name]) => name);

describe("the slots (§6.3)", () => {
  it("count 20 surface and 13 lighting among the 33 named points, as the design does", () => {
    const named = Object.keys(SLOTS).filter((s) => !s.includes("."));
    expect(named).toHaveLength(33);
    const lightingNamed = halves("lighting").filter((s) => !s.includes("."));
    expect(lightingNamed).toHaveLength(13);
    expect(named.length - lightingNamed.length).toBe(20);
  });

  it("put the vertex points in the vertex stage and every other in the fragment stage", () => {
    for (const [name, s] of Object.entries(SLOTS)) expect(s.stage === "vertex", name).toBe(s.half === "vertex");
  });

  it("give every lighting slot a context and no other slot one", () => {
    for (const [name, s] of Object.entries(SLOTS) as [string, SlotInfo][]) expect((s.context?.length ?? 0) > 0, name).toBe(s.half === "lighting");
  });

  it("list the shading models in id order, default first", () => {
    expect(SHADING_MODELS[0]).toBe("default");
    expect(SHADING_MODELS).toEqual(["default", "unlit", "hair", "skin", "eye", "subsurface", "sprite"]);
  });
});

describe("the composer's lint on lighting-slot reads", () => {
  it("passes a lighting contribution that reads the G-buffer and its slot's context", () => {
    const hair: SlotContribution = {
      owner: "Hair",
      shadingModel: ["hair"],
      slots: [
        { slot: "directSpecular", wgsl: "info.specular *= 2.0;", reads: ["normal_w", "view_dir", "roughness", "params", "dir", "color", "ndl"] },
        { slot: "albedoBlock", wgsl: "// surface code declares no reads" },
      ],
    };
    expect(lintContribution(hair)).toEqual([]);
  });

  it("fails a lighting contribution that reads what the slot does not provide", () => {
    const faults = lintContribution({ owner: "Bad", slots: [{ slot: "lightShadow", wgsl: "shadow *= 0.5;", reads: ["shadow", "uv", "env_radiance"] }] });
    expect(faults).toHaveLength(2);
    expect(faults[0]).toContain(`lighting slot "lightShadow" reads "uv"`);
    expect(faults[1]).toContain(`reads "env_radiance"`); // the environment's, not a light's
  });

  it("fails a lighting contribution that declares no reads", () => {
    expect(lintContribution({ owner: "Silent", slots: [{ slot: "irradiance", wgsl: "finalIrradiance *= 0.5;" }] })).toEqual([`contribution "Silent": lighting slot "irradiance" declares no reads`]);
  });

  it("takes every G-buffer field in every lighting slot", () => {
    for (const slot of halves("lighting")) expect(lintContribution({ owner: "All", slots: [{ slot: slot as never, wgsl: "", reads: [...GBUFFER_READS] }] }), slot).toEqual([]);
  });

  it("fails an unknown slot, a shading model that isn't one, a broken layer and code in neither language", () => {
    const faults = lintContribution({
      owner: "Odd",
      shadingModel: ["velvet" as never],
      slots: [
        { slot: "nowhere" as never, wgsl: "" },
        { slot: "irradiance", wgsl: "", reads: [], layer: -1 },
        { slot: "albedoBlock", wgsl: null, glsl: null },
      ],
    });
    expect(faults).toHaveLength(4);
    expect(faults.join("\n")).toMatch(/"nowhere"[\s\S]*layer -1[\s\S]*neither language[\s\S]*"velvet"/);
  });
});

describe("SlotContributions", () => {
  const contribution = (owner: string): SlotContribution => ({ owner, slots: [{ slot: "fragment.begin", wgsl: `// ${owner}` }] });

  it("lists contributions in registration order, stable across removals", () => {
    const r = new SlotContributions();
    r.register(contribution("a"));
    const removeB = r.register(contribution("b"));
    r.register(contribution("c"));
    removeB();
    r.register(contribution("b"));
    expect(r.list().map((c) => c.owner)).toEqual(["a", "c", "b"]);
  });

  it("orders by the owner's rank first, then by registration", () => {
    const rank: Record<string, number> = { late: 2, early: 0, mid: 1, mid2: 1 };
    const r = new SlotContributions((owner) => rank[owner]!);
    for (const owner of ["late", "mid", "early", "mid2"]) r.register(contribution(owner));
    expect(r.list().map((c) => c.owner)).toEqual(["early", "mid", "mid2", "late"]);
  });

  it("refuses a contribution the lint fails, and a second one from an owner", () => {
    const r = new SlotContributions();
    expect(() => r.register({ owner: "x", slots: [{ slot: "lightTotals", wgsl: "", reads: ["uv"] }] })).toThrow(/refuses a contribution.*reads "uv"/);
    r.register(contribution("x"));
    expect(() => r.register(contribution("x"))).toThrow(/registered already/);
    expect(r.list()).toHaveLength(1);
  });

  it("takes a removed contribution out once", () => {
    const r = new SlotContributions();
    const remove = r.register(contribution("a"));
    r.register(contribution("b"));
    remove();
    remove();
    expect(r.list().map((c) => c.owner)).toEqual(["b"]);
  });
});
