// ADR 0691 §3: shader graphs with the hair target. The output node's hair ports, the compiled outputs, and the shader
// text Babylon makes from a hair graph material (WGSL, as every graph): the hair plugin's lobes in the lights, the
// graph's values over the plugin's before them, and its alpha clip against the hair threshold.
import { describe, expect, it } from "vitest";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodePorts } from "../render/shaderGraph/nodes";
import { defaultShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";
import { graphShaders } from "./graphPluginCode";

const graph = (nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target: "hair",
  nodes: [{ id: "output", type: "output", position: [0, 0] }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const ports = (g: ShaderGraph): string[] => nodePorts(g.nodes.find((n) => n.type === "output")!, g).inputs.map((p) => p.id);
const HAIR_PORTS = ["hairTangent", "hairShift", "primaryRoughness", "secondaryRoughness", "hairTransmission"];

describe("hair shader graphs (ADR 0691 §3)", () => {
  it("is a target, whose output takes the hair ports with colour, alpha, emission and the normal, not metalness or roughness", () => {
    expect(SHADER_GRAPH_TARGETS).toContain("hair");
    const hair = ports(graph([], []));
    for (const id of [...HAIR_PORTS, "baseColor", "alpha", "emission", "normal", "alphaClip"]) expect(hair).toContain(id);
    for (const id of ["metalness", "roughness", "clearcoat", "transmission"]) expect(hair).not.toContain(id);
    for (const target of ["lit", "physical", "unlit"] as const) for (const id of HAIR_PORTS) expect(ports(graph([], [], { target }))).not.toContain(id);
  });

  it("compiles every hair output, at the hair shader's defaults when unconnected", () => {
    const c = compileShaderGraph(graph([], []));
    expect(c.problems).toEqual([]);
    expect(c.target).toBe("hair");
    expect(Object.keys(c.fragment.hair!).sort()).toEqual([...HAIR_PORTS].sort());
    expect(c.fragment.metalness).toBeNull();
    expect(c.fragment.roughness).toBeNull();
    expect(c.fragment.emission).not.toBeNull();
    expect(compileShaderGraph(defaultShaderGraph()).fragment.hair ?? null).toBeNull();
    // A connected output changes the program.
    const shifted = compileShaderGraph(graph([node("f", "float", { inputs: { x: 0.2 } })], [["f.out", "output.hairShift"]]));
    expect(shifted.problems).toEqual([]);
    expect(shifted.key).not.toBe(c.key);
  });

  it("draws as a hair material: the lobes in every light, the graph's values over the plugin's before them, clipped by the hair threshold", async () => {
    const c = compileShaderGraph(graph([node("f", "float", { inputs: { x: 0.2 } })], [["f.out", "output.hairShift"], ["f.out", "output.alphaClip"]]));
    expect(c.problems).toEqual([]);
    const { main } = await graphShaders(c);
    const src = main.fragment;
    expect(main.defines).toMatch(/#define MYCO_HAIR\b/);
    expect(main.defines).toMatch(/#define ANISOTROPIC\b/);
    expect(src).toMatch(/info\.specular = lightColor \* preInfo\.attenuation \* mycoHairSpecular\(/);
    const h = c.fragment.hair!;
    const plugin = src.indexOf("mycoHairShifts = uniforms.mycoHairLobes.xy;");
    const graphShift = src.indexOf(`mycoHairShifts = mycoHairShifts + vec2f(${h.hairShift});`);
    expect(plugin).toBeGreaterThan(0);
    expect(graphShift).toBeGreaterThan(plugin);
    expect(graphShift).toBeLessThan(src.indexOf("aggShadow+=shadow"));
    expect(src).toContain(`var hairGT: vec3f = TBN * (${h.hairTangent});`);
    expect(src).toContain(`mycoHairRough = vec2f(${h.primaryRoughness}, ${h.secondaryRoughness});`);
    expect(src).toContain(`mycoHairTT = ${h.hairTransmission};`);
    // The clip runs after the graph's alpha: hashed under TAA (the default tier here), else the graph's threshold.
    const alpha = src.indexOf(`alpha = ${c.fragment.alpha};`);
    expect(src.indexOf("if (alpha < mycoHairCut) { discard; }")).toBeGreaterThan(alpha);
    expect(src.indexOf(`if (alpha < ${c.fragment.alphaClip}) { discard; }`)).toBeGreaterThan(alpha);
  });
});
