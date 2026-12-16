import { describe, expect, it } from "vitest";
import { defaultShaderGraph, type ShaderGraph } from "../../../../engine/scene/shaderGraph";
import { clipboardText } from "../../../../editor/sdk";
import {
  addKeyword,
  addNode,
  shaderGraphEdits as edits,
  connect,
  disconnect,
  firstInputFor,
  firstOutputFor,
  moveNodes,
  removeKeyword,
  removeNodes,
  renameKeyword,
  setKeyword,
  whyNotKeywordName,
  setGraphOptions,
  setInput,
  setPropertyType,
  setSetting,
  whyNotConnect,
  addFunctionPort,
  defaultFunction,
  removeFunctionPort,
  renameFunctionPort,
  setFunction,
} from "./graphEdit";
import { inlineFields, nodeBox, portOffset, HEADER, ROW } from "./nodeLayout";

/** Output, an Add node and a Time node, with Add feeding Base Color. */
function sample(): ShaderGraph {
  let g = defaultShaderGraph();
  g = addNode(g, "add", [0, 0]).graph;
  g = addNode(g, "time", [-200, 0]).graph;
  return connect(g, "add1.out", "output.baseColor");
}

describe("shader graph edits", () => {
  it("adds nodes with unique ids and never changes the graph it was given", () => {
    const g = defaultShaderGraph();
    const a = addNode(g, "add", [10.4, 20.6]);
    const b = addNode(a.graph, "add", [0, 0]);
    expect([a.id, b.id]).toEqual(["add1", "add2"]);
    expect(a.graph.nodes[1].position).toEqual([10, 21]);
    expect(g.nodes).toHaveLength(1);
  });

  it("connects an output to an input, replacing the input's connection", () => {
    let g = sample();
    g = connect(g, "time1.time", "output.baseColor");
    expect(g.edges).toEqual([{ from: "time1.time", to: "output.baseColor" }]);
    expect(disconnect(g, "output.baseColor").edges).toEqual([]);
  });

  it("refuses loops, self-connections, textures into numbers and missing ports", () => {
    let g = sample();
    g = connect(g, "time1.time", "add1.a");
    expect(whyNotConnect(g, "add1.out", "add1.b")).toMatch(/itself/);
    g = addNode(g, "sine", [0, 0]).graph;
    g = connect(g, "add1.out", "sine1.in");
    expect(whyNotConnect(g, "sine1.out", "add1.a")).toMatch(/loop/);
    expect(connect(g, "sine1.out", "add1.a")).toBe(g);
    g = edits.addProperty(g, "texture").graph;
    g = addNode(g, "property", [0, 0], { property: "Texture" }).graph;
    expect(whyNotConnect(g, "property1.out", "add1.b")).toMatch(/texture/);
    expect(whyNotConnect(g, "add1.nope", "output.alpha")).toMatch(/port/);
  });

  it("removes nodes with their connections but keeps the output node", () => {
    const g = removeNodes(sample(), ["add1", "output"]);
    expect(g.nodes.map((n) => n.id)).toEqual(["output", "time1"]);
    expect(g.edges).toEqual([]);
  });

  it("duplicates nodes with ids named after their type, but never the output node", () => {
    const g = connect(sample(), "time1.time", "add1.a");
    const d = edits.duplicate(g, ["add1", "time1", "output"]);
    expect(d.ids).toEqual(["add2", "time2"]);
    expect(d.graph.edges).toContainEqual({ from: "time2.time", to: "add2.a" });
    expect(d.graph.nodes.filter((n) => n.type === "output")).toHaveLength(1);
    expect(d.graph.edges.filter((e) => e.to === "output.baseColor")).toHaveLength(1); // the copy doesn't feed the output
  });

  it("pastes a property node into a graph with a same-named property of another type as a new property under a free name", () => {
    const from = edits.addProperty(defaultShaderGraph(), "color").graph;
    const name = from.properties[0].name;
    const prop = addNode(from, "property", [0, 0], { property: name });
    const clip = edits.copy(prop.graph, [prop.id])!;
    const sameType = edits.paste(from, clip, [0, 0]);
    expect(sameType.graph.properties).toEqual(from.properties);
    let into = edits.addProperty(defaultShaderGraph(), "float").graph;
    into = edits.renameProperty(into, into.properties[0].name, name);
    const pasted = edits.paste(into, clip, [0, 0]);
    expect(pasted.graph.properties.map((p) => [p.name, p.type])).toEqual([[name, "float"], [`${name} 2`, "color"]]);
    expect(pasted.graph.nodes.find((n) => n.id === pasted.ids[0])!.settings?.property).toBe(`${name} 2`);
  });

  it("pastes nodes into another graph from their clipboard text, and reads none from malformed text (ADR 0226)", () => {
    let g = connect(sample(), "time1.time", "add1.a");
    g = edits.addProperty(g, "color").graph;
    const prop = addNode(g, "property", [50, 50], { property: g.properties[0].name });
    const clip = edits.copy(prop.graph, ["add1", "time1", prop.id, "output"])!;
    const read = edits.clipboardFromText(clipboardText(clip));
    expect(read).toEqual(clip);
    const into = edits.paste(defaultShaderGraph(), read!, [0, 0]);
    expect(into.ids).toHaveLength(3);
    expect(into.graph.edges).toContainEqual({ from: "time1.time", to: "add1.a" });
    expect(into.graph.properties.map((p) => p.name)).toEqual([g.properties[0].name]);
    const text = (v: object) => JSON.stringify({ ...clip, ...v });
    expect(edits.clipboardFromText("add1")).toBeNull(); // plain text
    expect(edits.clipboardFromText(text({ format: "myco.particles.clipboard@1" }))).toBeNull(); // another graph's
    expect(edits.clipboardFromText(text({ nodes: [] }))).toBeNull();
    expect(edits.clipboardFromText(text({ nodes: [{ id: "a.b", type: "add", position: [0, 0] }] }))).toBeNull(); // a dot in an id
    expect(edits.clipboardFromText(text({ nodes: [clip.nodes[0], clip.nodes[0]] }))).toBeNull(); // an id twice
    expect(edits.clipboardFromText(text({ edges: [{ from: "nowhere.out", to: "add1.a" }] }))).toBeNull(); // a wire to a missing node
  });

  it("moves nodes, and returns the same graph when nothing moved", () => {
    const g = sample();
    expect(moveNodes(g, new Map([["add1", [0, 0]]]))).toBe(g);
    expect(moveNodes(g, new Map([["add1", [5.2, 7.8]]])).nodes[1].position).toEqual([5, 8]);
  });

  it("sets and clears inline values and settings", () => {
    let g = setInput(sample(), "add1", "b", [1, 2, 3]);
    expect(g.nodes[1].inputs).toEqual({ b: [1, 2, 3] });
    g = setInput(g, "add1", "b", undefined);
    expect(g.nodes[1].inputs).toBeUndefined();
    g = setSetting(g, "time1", "x", "y");
    expect(g.nodes[2].settings).toEqual({ x: "y" });
  });

  it("drops lit-only connections when the graph turns unlit", () => {
    let g = connect(sample(), "time1.time", "output.roughness");
    g = setGraphOptions(g, { target: "unlit", surface: "transparent" });
    expect(g.edges).toEqual([{ from: "add1.out", to: "output.baseColor" }]);
    expect(g.surface).toBe("transparent");
  });

  it("sets the reactive value (ADR 0780 §1.4), held to 0–1", () => {
    for (const [given, kept] of [[0.4, 0.4], [1, 1], [0, 0], [3, 1], [-2, 0], [Number.NaN, 0]]) expect(setGraphOptions(sample(), { reactive: given }).reactive).toBe(kept);
    expect(setGraphOptions({ ...sample(), reactive: 0.7 }, { surface: "cutout" }).reactive).toBe(0.7); // other changes keep it
  });

  it("sets back-then-front (ADR 0785 §7), both ways, and other changes keep it", () => {
    for (const on of [true, false]) expect(setGraphOptions(sample(), { backThenFront: on }).backThenFront).toBe(on);
    expect(setGraphOptions({ ...sample(), backThenFront: true }, { surface: "transparent" }).backThenFront).toBe(true);
  });

  it("renames, retypes and removes properties with the Property nodes reading them", () => {
    let g = edits.addProperty(defaultShaderGraph(), "color").graph;
    g = edits.addProperty(g, "color").graph;
    expect(g.properties.map((p) => p.name)).toEqual(["Color", "Color 2"]);
    expect(g.properties[0].value).toBe("#ffffff");
    g = addNode(g, "property", [0, 0], { property: "Color" }).graph;
    g = connect(g, "property1.out", "output.baseColor");
    g = edits.renameProperty(g, "Color", "Tint");
    expect(g.nodes[1].settings).toEqual({ property: "Tint" });
    g = edits.moveProperty(g, "Tint", 1);
    g = setPropertyType(g, "Tint", "texture");
    expect(g.properties[1]).toEqual({ name: "Tint", type: "texture", value: "" });
    expect(g.edges).toEqual([]); // a texture can't feed Base Color
    g = edits.removeProperty(g, "Tint");
    expect(g.nodes.map((n) => n.id)).toEqual(["output"]);
  });

  it("carries a Custom Function input's typed value through a rename and drops it with the port", () => {
    let g = addNode(defaultShaderGraph(), "customFunction", [0, 0]).graph;
    g = setFunction(g, "customFunction1", defaultFunction());
    g = setInput(g, "customFunction1", "In", [1, 2, 3]);
    const node = () => g.nodes.find((n) => n.id === "customFunction1")!;
    const r = renameFunctionPort(node().function!, "inputs", "In", "Colour")!;
    g = setFunction(g, "customFunction1", r.fn, r.renamed);
    expect(node().inputs).toEqual({ Colour: [1, 2, 3] });
    // A port removed takes its value along, so a port added later under that name starts at its default.
    g = setFunction(g, "customFunction1", removeFunctionPort(node().function!, "inputs", "Colour"));
    expect(node().inputs).toBeUndefined();
    const added = addFunctionPort(node().function!, "inputs");
    g = setFunction(g, "customFunction1", renameFunctionPort(added, "inputs", added.inputs[0]!.name, "Colour")!.fn);
    expect(node().inputs).toBeUndefined();
  });

  it("finds the port a new node connects through", () => {
    const g = defaultShaderGraph();
    expect(firstInputFor("multiply", "vec3", g)).toBe("a");
    expect(firstInputFor("sampleTexture", "texture", g)).toBe("texture");
    expect(firstInputFor("time", "float", g)).toBeNull();
    expect(firstOutputFor("sampleTexture", "vec3", g)).toBe("rgba");
    expect(firstOutputFor("time", "texture", g)).toBeNull();
  });
});

describe("node layout", () => {
  it("puts outputs, then inputs, then settings in fixed rows", () => {
    const g = sample();
    const swizzle = { id: "s", type: "swizzle", position: [0, 0] as [number, number] };
    const box = nodeBox(swizzle, g, () => false);
    expect(box.rows.map((r) => r.kind)).toEqual(["output", "input", "setting"]);
    expect(portOffset(box, "output", "out")).toEqual({ x: box.width, y: HEADER + ROW / 2 });
    expect(portOffset(box, "input", "in")).toEqual({ x: 0, y: HEADER + ROW * 1.5 });
    expect(box.height).toBeGreaterThan(HEADER + 3 * ROW);
  });

  it("widens nodes for vector fields and hides fields on connected inputs", () => {
    const g = sample();
    const add = g.nodes[1];
    expect(nodeBox(add, g, () => false, "vec4").width).toBeGreaterThan(nodeBox(add, g, () => false, "float").width);
    const port = { id: "a", label: "A", type: "dynamic" as const };
    expect(inlineFields(port, false, "vec3")).toBe(3);
    expect(inlineFields(port, true, "vec3")).toBe(0);
    expect(inlineFields({ ...port, bind: "uv" }, false, "vec2")).toBe(0);
  });
});

describe("shader graph keywords (ADR 0106)", () => {
  it("adds keywords with free upper-case names", () => {
    let g = addKeyword(defaultShaderGraph()).graph;
    g = addKeyword(g).graph;
    expect(g.keywords?.map((k) => k.name)).toEqual(["KEYWORD", "KEYWORD_2"]);
  });

  it("renames a keyword and the Keyword nodes reading it, refusing bad or taken names", () => {
    let g = addKeyword(defaultShaderGraph()).graph;
    g = addKeyword(g).graph;
    g = addNode(g, "keyword", [0, 0], { keyword: "KEYWORD" }).graph;
    expect(whyNotKeywordName(g, "KEYWORD", "rim")).toMatch(/upper case/);
    expect(whyNotKeywordName(g, "KEYWORD", "KEYWORD_2")).toMatch(/already/);
    expect(renameKeyword(g, "KEYWORD", "rim")).toBe(g);
    const r = renameKeyword(g, "KEYWORD", "RIM");
    expect(r.keywords?.[0].name).toBe("RIM");
    expect(r.nodes.find((n) => n.type === "keyword")?.settings?.keyword).toBe("RIM");
  });

  it("refuses a rename or values whose defines another keyword sets (ADR 0574)", () => {
    let g = addKeyword(defaultShaderGraph()).graph; // KEYWORD
    g = addKeyword(g).graph; // KEYWORD_2
    g = renameKeyword(g, "KEYWORD_2", "QUALITY");
    // A boolean QUALITY_HIGH and an enum QUALITY with value HIGH would both be KW_QUALITY_HIGH.
    g = setKeyword(g, "QUALITY", { values: ["LOW", "HIGH"] });
    expect(whyNotKeywordName(g, "KEYWORD", "QUALITY_HIGH")).toMatch(/KW_QUALITY_HIGH/);
    expect(renameKeyword(g, "KEYWORD", "QUALITY_HIGH")).toBe(g);
    g = renameKeyword(g, "KEYWORD", "QUALITY_MID");
    expect(setKeyword(g, "QUALITY", { values: ["LOW", "MID"] })).toBe(g);
  });

  it("switches between on/off and enum, sets variants, and drops connections to ports that go", () => {
    let g = addKeyword(defaultShaderGraph()).graph;
    g = addNode(g, "keyword", [0, 0], { keyword: "KEYWORD" }).graph;
    g = setKeyword(g, "KEYWORD", { values: ["LOW", "HIGH"] });
    g = connect(g, "keyword1.out", "output.baseColor");
    expect(g.keywords?.[0].values).toEqual(["LOW", "HIGH"]);
    expect(setKeyword(g, "KEYWORD", { values: ["LOW"] })).toBe(g);
    expect(setKeyword(g, "KEYWORD", { values: ["LOW", "low"] })).toBe(g);
    g = setKeyword(g, "KEYWORD", { variants: "all" });
    expect(g.keywords?.[0].variants).toBe("all");
    g = setKeyword(g, "KEYWORD", { values: null, variants: "used" });
    expect(g.keywords).toEqual([{ name: "KEYWORD" }]);
  });

  it("removes a keyword with its nodes, and copies the keywords pasted nodes read", () => {
    let g = addKeyword(defaultShaderGraph()).graph;
    g = addNode(g, "keyword", [0, 0], { keyword: "KEYWORD" }).graph;
    const clip = edits.copy(g, ["keyword1"])!;
    expect(clip.keywords?.map((k) => k.name)).toEqual(["KEYWORD"]);
    expect(edits.paste(defaultShaderGraph(), clip, [0, 0]).graph.keywords?.map((k) => k.name)).toEqual(["KEYWORD"]);
    const removed = removeKeyword(g, "KEYWORD");
    expect(removed.keywords).toBeUndefined();
    expect(removed.nodes.some((n) => n.type === "keyword")).toBe(false);
  });
});
