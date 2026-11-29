// The Shader Graph panel's edits that used to live in its views (ADR 0526): Custom Function ports, keyword text, and a
// node added from the node search with a dropped wire.
import { describe, expect, it } from "vitest";
import { defaultShaderGraph } from "../../../../engine/scene/shaderGraph";
import { addFunctionPort, addNode, addSearchedNode, connect, defaultFunction, fitsPending, keywordNameFrom, keywordValuesFrom, removeFunctionPort, renameFunctionPort, setFunctionPortType, whyNotFunctionPortName } from "./graphEdit";

describe("a Custom Function's ports", () => {
  const f = defaultFunction(); // input In, output Out

  it("refuses an input named like an output (one WGSL scope: a parameter and a var of one name don't compile)", () => {
    expect(whyNotFunctionPortName(f, "inputs", "In", "Out")).toMatch(/already a port named "Out"/);
    expect(whyNotFunctionPortName(f, "outputs", "Out", "In")).toMatch(/already a port named "In"/);
    expect(renameFunctionPort(f, "inputs", "In", "Out")).toBeNull();
  });

  it("renames a port to a free name, and says which rename connections follow", () => {
    expect(whyNotFunctionPortName(f, "inputs", "In", "In")).toBeNull();
    expect(renameFunctionPort(f, "inputs", "In", "Color")).toEqual({ fn: { ...f, inputs: [{ name: "Color", type: "vec3" }] }, renamed: { In: "Color" } });
    expect(renameFunctionPort(f, "inputs", "In", "2bad")).toBeNull();
  });

  it("adds ports named apart from both sides, and changes or removes one", () => {
    const g = addFunctionPort(addFunctionPort(f, "inputs"), "outputs");
    expect(g.inputs.map((p) => p.name)).toEqual(["In", "In2"]);
    expect(g.outputs.map((p) => p.name)).toEqual(["Out", "Out2"]);
    expect(setFunctionPortType(g, "outputs", "Out2", "vec4").outputs[1]).toEqual({ name: "Out2", type: "vec4" });
    expect(removeFunctionPort(g, "inputs", "In").inputs.map((p) => p.name)).toEqual(["In2"]);
  });
});

describe("keyword text", () => {
  it("makes a typed keyword name one", () => {
    expect(keywordNameFrom("  fog mode ")).toBe("FOG_MODE");
  });

  it("reads enum values from a comma list", () => {
    expect(keywordValuesFrom("low, , High,ultra ")).toEqual(["LOW", "HIGH", "ULTRA"]);
  });
});

describe("a node from the node search", () => {
  it("connects to a dropped output's wire, a dynamic one as a number", () => {
    const g = addNode(defaultShaderGraph(), "time", [0, 0]).graph;
    const pending = { side: "output" as const, ref: "time1.time", type: "dynamic" as const };
    expect(fitsPending(g, "sine", undefined, pending)).toBe(true);
    const made = addSearchedNode(g, "sine", undefined, [100, 50], pending, () => 120);
    expect(made.graph.edges).toContainEqual({ from: "time1.time", to: `${made.id}.in` });
    expect(made.graph.nodes.find((n) => n.id === made.id)!.position).toEqual([100, 50]);
  });

  it("feeds a dropped input's wire, placed left of where it was picked", () => {
    const g = connect(addNode(defaultShaderGraph(), "add", [0, 0]).graph, "add1.out", "output.baseColor");
    const pending = { side: "input" as const, ref: "add1.a", type: "dynamic" as const };
    const made = addSearchedNode(g, "time", undefined, [300, 40], pending, () => 120);
    expect(made.graph.edges.some((e) => e.to === "add1.a" && e.from.startsWith(`${made.id}.`))).toBe(true);
    expect(made.graph.nodes.find((n) => n.id === made.id)!.position).toEqual([160, 40]);
  });

  it("gives a Custom Function its starting code, and fits anything without a wire", () => {
    const made = addSearchedNode(defaultShaderGraph(), "customFunction", undefined, [0, 0], null, () => 0);
    expect(made.graph.nodes.find((n) => n.id === made.id)!.function).toEqual(defaultFunction());
    expect(fitsPending(defaultShaderGraph(), "time", undefined, null)).toBe(true);
  });
});
