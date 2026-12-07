// ADR 0691 §2: shader graphs with the skin target. The output node's skin ports beside the lit ones, the compiled outputs
// and profile, and the shader text Babylon makes from a skin graph material (WGSL, as every graph): the skin plugin's
// lobes in the lights, the graph's values over the plugin's before them, and translucency when the graph uses it.
import { describe, expect, it } from "vitest";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodePorts } from "../render/shaderGraph/nodes";
import { defaultShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";
import { graphShaders } from "./graphPluginCode";

const graph = (nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}, output: Partial<GraphNode> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target: "skin",
  nodes: [{ id: "output", type: "output", position: [0, 0], ...output }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const ports = (g: ShaderGraph): string[] => nodePorts(g.nodes.find((n) => n.type === "output")!, g).inputs.map((p) => p.id);
const SKIN_PORTS = ["scatteringColor", "scatteringRadius", "skinThickness", "translucency", "skinSpecular", "skinSecondaryRoughness", "lobeMix"];

describe("skin shader graphs (ADR 0691 §2)", () => {
  it("is a target, whose output takes the skin ports with the lit ones", () => {
    expect(SHADER_GRAPH_TARGETS).toContain("skin");
    const skin = ports(graph([], []));
    for (const id of [...SKIN_PORTS, "baseColor", "alpha", "metalness", "roughness", "emission", "normal"]) expect(skin).toContain(id);
    for (const id of ["clearcoat", "transmission", "hairTangent"]) expect(skin).not.toContain(id);
    for (const target of ["lit", "physical", "hair", "unlit"] as const) for (const id of SKIN_PORTS) expect(ports(graph([], [], { target }))).not.toContain(id);
  });

  it("compiles every skin output, with the profile from the inline scattering values", () => {
    const c = compileShaderGraph(graph([], []));
    expect(c.problems).toEqual([]);
    expect(c.target).toBe("skin");
    expect(Object.keys(c.fragment.skin!.outputs).sort()).toEqual([...SKIN_PORTS].sort());
    expect(c.fragment.metalness).not.toBeNull();
    expect(c.fragment.skin!.profile.radius).toBe(3);
    expect(c.fragment.skin!.profile.color[0]).toBeGreaterThan(c.fragment.skin!.profile.color[1]); // red travels furthest
    expect(c.fragment.skin!.translucent).toBe(false);
    expect(compileShaderGraph(defaultShaderGraph()).fragment.skin ?? null).toBeNull();
    const wide = compileShaderGraph(graph([], [], {}, { inputs: { scatteringRadius: 6, translucency: 0.5 } }));
    expect(wide.fragment.skin!.profile.radius).toBe(6);
    expect(wide.fragment.skin!.translucent).toBe(true);
    expect(wide.key).not.toBe(c.key);
  });

  it("draws as a skin material: the second lobe in every light, the graph's values over the plugin's before them", async () => {
    const c = compileShaderGraph(graph([node("f", "float", { inputs: { x: 0.3 } })], [["f.out", "output.lobeMix"], ["f.out", "output.translucency"]]));
    expect(c.problems).toEqual([]);
    const { main } = await graphShaders(c);
    const src = main.fragment;
    expect(main.defines).toMatch(/#define MYCO_SKIN\b/);
    expect(main.defines).toMatch(/#define SS_TRANSLUCENCY\b/);
    expect(src).toMatch(/info\.specular = info\.specular \* mycoSkinLobeFactor\(/);
    const s = c.fragment.skin!.outputs;
    const plugin = src.indexOf("mycoSkinLobe = uniforms.mycoSkinLobes.xy;");
    const graphLobe = src.indexOf(`mycoSkinLobe = vec2f(${s.skinSecondaryRoughness}, ${s.lobeMix});`);
    expect(plugin).toBeGreaterThan(0);
    expect(graphLobe).toBeGreaterThan(plugin);
    expect(graphLobe).toBeLessThan(src.indexOf("aggShadow+=shadow"));
    expect(src).toContain(`mycoSkinSpec = ${s.skinSpecular};`);
    expect(src).toContain(`mycoSkinD = max((${s.scatteringColor}) * max(${s.scatteringRadius}, 0.0), vec3f(0.0001));`);
    expect(src).toContain(`vec3f(uniforms.vSubSurfaceIntensity.x, ${s.translucency}, uniforms.vSubSurfaceIntensity.z)`);
  });
});
