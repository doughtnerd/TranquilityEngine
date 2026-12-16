// ADR 0691 §4: shader graphs with the eye target. The output node's eye ports beside the lit and skin ones (skin's with
// the eye's defaults), the compiled outputs and their prelude, and the shader text Babylon makes from an eye graph
// material (WGSL, as every graph): the eye resolved from the graph's outputs after the prelude, the rest of the graph's
// UV reads refracted, and the eye and skin plugins on the material.
import { describe, expect, it } from "vitest";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodePorts } from "../render/shaderGraph/nodes";
import { defaultShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";
import { graphShaders } from "./graphPluginCode";

const graph = (nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}, output: Partial<GraphNode> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target: "eye",
  nodes: [{ id: "output", type: "output", position: [0, 0], ...output }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const outputPortsOf = (g: ShaderGraph) => nodePorts(g.nodes.find((n) => n.type === "output")!, g).inputs;
const EYE_PORTS = ["eyeIrisUv", "irisDepth", "corneaIOR", "limbalRing"];
const SKIN_PORTS = ["scatteringColor", "scatteringRadius", "skinThickness", "translucency", "skinSpecular", "skinSecondaryRoughness", "lobeMix"];

describe("eye shader graphs (ADR 0691 §4)", () => {
  it("is a target, whose output takes the eye ports with the lit and skin ones, skin's at the sclera's defaults", () => {
    expect(SHADER_GRAPH_TARGETS).toContain("eye");
    const ports = outputPortsOf(graph([], []));
    const ids = ports.map((p) => p.id);
    for (const id of [...EYE_PORTS, ...SKIN_PORTS, "baseColor", "metalness", "roughness", "normal"]) expect(ids).toContain(id);
    for (const id of ["clearcoat", "hairTangent"]) expect(ids).not.toContain(id);
    expect(ports.find((p) => p.id === "scatteringRadius")!.default).toBe(1);
    expect(ports.find((p) => p.id === "eyeIrisUv")!.bind).toBe("uv");
    for (const target of ["lit", "skin", "hair"] as const) for (const id of EYE_PORTS) expect(outputPortsOf(graph([], [], { target })).map((p) => p.id)).not.toContain(id);
    expect(outputPortsOf(graph([], [], { target: "skin" })).find((p) => p.id === "scatteringRadius")!.default).toBe(3);
  });

  it("compiles the eye outputs first, as a prelude, with the inline values the eye starts from", () => {
    const c = compileShaderGraph(graph([], [], {}, { inputs: { irisDepth: 3, corneaIOR: 1.4 } }));
    expect(c.problems).toEqual([]);
    const eye = c.fragment.eye!;
    expect(Object.keys(eye.outputs).sort()).toEqual([...EYE_PORTS].sort());
    expect(eye.inline).toEqual({ irisDepth: 3, corneaIOR: 1.4, limbalRing: 0.1 });
    expect(eye.prelude).toContain(`${eye.outputs.eyeIrisUv}: vec2f = fragmentInputs.vMycoUv`); // unconnected, the mesh's UV
    expect(c.fragment.body).not.toContain(eye.outputs.eyeIrisUv);
    expect(c.fragment.skin!.profile.radius).toBe(1); // the sclera's profile
    expect(compileShaderGraph(defaultShaderGraph()).fragment.eye ?? null).toBeNull();
  });

  it("draws as an eye material: resolved from the graph's outputs, the rest of the graph sampling at the refracted UV", async () => {
    const c = compileShaderGraph(
      graph(
        [node("tex", "sampleTexture"), node("d", "float", { inputs: { x: 2 } })],
        [["tex.rgb", "output.baseColor"], ["d.out", "output.irisDepth"]],
        { properties: [] },
      ),
    );
    expect(c.problems).toEqual([]);
    const { main } = await graphShaders(c);
    const src = main.fragment;
    for (const name of ["MYCO_EYE", "MYCO_SKIN", "CLEARCOAT"]) expect(main.defines).toMatch(new RegExp(`#define ${name}\\b`));
    const e = c.fragment.eye!.outputs;
    const plugin = src.indexOf("uniforms.mycoEyeShape, uniforms.mycoEyeLimbus.w);");
    const graphResolve = src.indexOf(`dpdx(eyeUv), dpdy(eyeUv), vec4f(uniforms.mycoEyeShape.x, ${e.irisDepth}, uniforms.mycoEyeShape.z, ${e.corneaIOR}), ${e.limbalRing});`);
    expect(plugin).toBeGreaterThan(0);
    expect(graphResolve).toBeGreaterThan(plugin);
    expect(src.indexOf(`var eyeUv: vec2f = ${e.eyeIrisUv};`)).toBeLessThan(graphResolve);
    // The base colour's texture reads the refracted UV, after the resolve.
    const sample = src.search(/(?:textureSample|mycoGraphSample)\([^;]*mycoEyeUv/);
    expect(sample).toBeGreaterThan(graphResolve);
    expect(src.slice(graphResolve)).not.toMatch(/(?:textureSample|mycoGraphSample)\([^;]*fragmentInputs\.vMycoUv/);
    expect(src).toMatch(/info\.diffuse = info\.diffuse \* mycoEyeCaustic\(/);
  });
});
