// ADR 0676: the fog graphs the media pass runs, resolved from the Fog's and the fog volumes' `material` fields: the
// built-in graphs for empty or bad fields (with a warning once for bad), a material's graph and its property values,
// distinct volume graphs deduplicated up to FOG_GRAPH_MAX, and the set rebuilt only when its graphs change.
import { describe, expect, it } from "vitest";
import { FogMediaBuilder } from "../render/babylon/fogMedia";
import { FOG_GRAPH_MAX } from "../render/babylon/froxelPasses";

const graph = (value: number, target = "fog") => ({
  format: "myco.shadergraph@1",
  target,
  properties: [{ name: "Thickness", type: "float", value }],
  nodes: [
    { id: "output", type: "output", position: [0, 0] },
    { id: "p", type: "property", position: [0, 0], settings: { property: "Thickness" } },
  ],
  edges: [{ from: "p.out", to: "output.density" }],
});
const material = (shader: string, properties: Record<string, unknown> = {}) => ({ format: "myco.material@1", shader, properties });

function builder(files: Record<string, unknown>) {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const b = new FogMediaBuilder(
    (key, message) => {
      if (seen.has(key)) return;
      seen.add(key);
      warnings.push(message);
    },
    (path) => files[path.replace(/^asset:/, "")],
  );
  return { b, warnings };
}

describe("fog media from the components' materials (ADR 0676)", () => {
  it("runs the built-in graphs for empty fields, with one volume graph even without volumes", () => {
    const { b, warnings } = builder({});
    const m = b.build("", [], []);
    expect(m.global.fn).toBe("mycoFogG");
    expect(m.volumes.map((v) => v.fn)).toEqual(["mycoFogV0"]);
    expect(m.code).toContain("FN(KV4, mycoFogG,");
    expect(warnings).toEqual([]);
    // The same graphs again: the same set (one media-pass variant).
    expect(b.build("", [], [])).toBe(m);
  });

  it("reads a material's fog graph and its property values, the graph's default where it has none", () => {
    const files = { "fog/mist.shadergraph.json": graph(0.25), "fog/thick.material.json": material("fog/mist.shadergraph.json", { Thickness: 0.8 }), "fog/plain.material.json": material("fog/mist.shadergraph.json") };
    const { b, warnings } = builder(files);
    const thick = b.build("asset:fog/thick.material.json", [], []);
    expect(thick.values).toEqual([{ name: expect.stringMatching(/^mycoFogG_.*Thickness$/), size: 1, value: Float32Array.of(0.8) }]);
    expect(thick.uniforms).toEqual([thick.values[0]!.name]);
    // Values change in place; the code doesn't.
    const plain = b.build("asset:fog/plain.material.json", [], []);
    expect(plain).toBe(thick);
    expect(plain.values[0]!.value[0]).toBeCloseTo(0.25, 6);
    // A shader graph path names the graph itself.
    expect(b.build("asset:fog/mist.shadergraph.json", [], []).values[0]!.value[0]).toBeCloseTo(0.25, 6);
    expect(warnings).toEqual([]);
  });

  it("falls back to the built-in graph, warning once, for a missing material, a material without a graph or a graph of another target", () => {
    const files = { "lit.shadergraph.json": graph(1, "lit"), "litmat.material.json": material("lit.shadergraph.json"), "plain.material.json": { format: "myco.material@1", color: "#ffffff" } };
    const { b, warnings } = builder(files);
    const builtin = b.build("", [], []);
    for (const ref of ["asset:gone.material.json", "asset:plain.material.json", "asset:litmat.material.json"]) {
      expect(b.build(ref, [], []).key).toBe(builtin.key);
      b.build(ref, [], []);
    }
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("isn't in the project");
    expect(warnings[1]).toContain("isn't a shader graph material");
    expect(warnings[2]).toContain('"lit" shader graph, not a Fog one');
  });

  it("gives volumes with the same graph and values one graph, and draws volumes past FOG_GRAPH_MAX graphs as the first", () => {
    const files: Record<string, unknown> = { "g.shadergraph.json": graph(0.1) };
    for (let k = 0; k <= FOG_GRAPH_MAX; k++) files[`m${k}.material.json`] = material("g.shadergraph.json", { Thickness: k });
    const { b, warnings } = builder(files);
    const indices: number[] = [];
    const m = b.build("", ["asset:m1.material.json", "", "asset:m1.material.json", "asset:m2.material.json"], indices);
    expect(indices).toEqual([0, 1, 0, 2]);
    expect(m.volumes).toHaveLength(3);
    const all = b.build("", Array.from({ length: FOG_GRAPH_MAX + 1 }, (_, k) => `asset:m${k}.material.json`), indices);
    expect(all.volumes).toHaveLength(FOG_GRAPH_MAX);
    expect(indices).toEqual([0, 1, 2, 3, 0]);
    expect(warnings).toEqual([expect.stringContaining(`More than ${FOG_GRAPH_MAX} different fog graphs`)]);
  });
});
