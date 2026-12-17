// ADR 0785 §6.7: the shader graph's `decal` target. Its output takes the lit ports, Ambient Occlusion and per-output
// opacities (HDRP's Affect options: Base Color, Normal, Mask, Emission); what they compile to; and the decal material
// Babylon makes from a decal graph: the DBuffer's weights scaled by the opacities, its mask plane's occlusion from the
// graph, and an additive decal emitting the graph's Emission times its opacity (WGSL, as every graph).
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { asDecalMaterial } from "../render/babylon/decals";
import { createGraphMaterial } from "../render/babylon/graphMaterial";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodePorts } from "../render/shaderGraph/nodes";
import { defaultShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph, type ShaderGraphTarget } from "../scene/shaderGraph";
import { nullEngine, shaderText } from "./pbrShaderSource";

const graph = (target: ShaderGraphTarget, nodes: GraphNode[] = [], edges: [string, string][] = [], output: Partial<GraphNode> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target,
  nodes: [{ id: "output", type: "output", position: [0, 0], ...output }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const ports = (g: ShaderGraph): string[] => nodePorts(g.nodes.find((n) => n.type === "output")!, g).inputs.map((p) => p.id);
const DECAL_PORTS = ["decalAo", "baseColorOpacity", "normalOpacity", "maskOpacity", "emissionOpacity"];

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

/** A decal material made from graph `g` (WGSL), set up as a decal of `blend`. */
function decalMaterial(g: ShaderGraph, blend: "alpha" | "multiply" | "additive") {
  const engine = nullEngine("wgsl");
  const scene = new Scene(engine);
  disposers.push(() => {
    scene.dispose();
    engine.dispose();
  });
  const m = createGraphMaterial(scene, "graph", compileShaderGraph(g), {}, { time: 0, resolution: [1, 1] }, () => Promise.reject(new Error("no textures in tests"))).material;
  asDecalMaterial(m, blend);
  return m;
}

describe("decal shader graphs (ADR 0785 §6.7)", () => {
  it("is a target whose output takes the lit ports, Ambient Occlusion and the four opacities, but no vertex offset or refraction", () => {
    expect(SHADER_GRAPH_TARGETS).toContain("decal");
    const p = ports(graph("decal"));
    for (const id of ["baseColor", "alpha", "metalness", "roughness", "emission", "normal", ...DECAL_PORTS]) expect(p).toContain(id);
    for (const id of ["vertexOffset", "refraction", "subsurfaceMask", "clearcoat", "hairTangent"]) expect(p).not.toContain(id);
    for (const target of ["lit", "unlit", "physical", "subsurface", "sprite-lit"] as const) for (const id of DECAL_PORTS) expect(ports(graph(target))).not.toContain(id);
  });

  it("compiles the occlusion and opacities; wiring one changes the key, and other targets have none", () => {
    const plain = compileShaderGraph(graph("decal"));
    expect(plain.problems).toEqual([]);
    expect(plain.fragment.decal).toBeTruthy();
    expect(plain.fragment.decal!.opacity).toHaveLength(4);
    expect(plain.fragment.metalness).not.toBeNull();
    expect(plain.fragment.emission).not.toBeNull();
    expect(plain.fragment.decal!.opacity[1]).toContain("normalOpacity"); // an inline value is a material uniform
    const wired = compileShaderGraph(graph("decal", [node("f", "float", { inputs: { x: 0.25 } })], [["f.out", "output.maskOpacity"], ["f.out", "output.decalAo"]]));
    expect(wired.problems).toEqual([]);
    expect(wired.key).not.toBe(plain.key);
    expect(compileShaderGraph(graph("lit")).fragment.decal ?? null).toBeNull();
  });

  it("scales a DBuffer decal's plane weights by the opacities and writes the graph's occlusion", async () => {
    const m = decalMaterial(graph("decal", [], [], { inputs: { baseColorOpacity: 0.5, maskOpacity: 0 } }), "alpha");
    const text = await shaderText(m);
    expect(text.defines).toContain("#define MYCO_DECAL_GRAPH");
    expect(text.defines).toContain("#define MYCO_DECAL_DBUFFER");
    const f = text.fragment;
    // The graph's values, set after its body; read by the DBuffer writes after the weights are taken.
    const set = f.indexOf("mycoDecalOpacity = clamp(vec4f(");
    expect(set).toBeGreaterThan(-1);
    expect(f).toContain("var<private> mycoDecalOpacity: vec4f = vec4f(1.0);");
    expect(f).toContain("mycoDecalAo = clamp(");
    const scaled = f.indexOf("mycoDbAa = mycoDbAa * mycoDecalOpacity.x;");
    expect(scaled).toBeGreaterThan(set);
    expect(f.indexOf("mycoDbAn = mycoDbAn * mycoDecalOpacity.y;")).toBeGreaterThan(scaled);
    expect(f.indexOf("mycoDbAm = mycoDbAm * mycoDecalOpacity.z;")).toBeGreaterThan(scaled);
    expect(f.indexOf("mycoDbAO = mycoDecalAo;")).toBeGreaterThan(scaled);
    expect(f.indexOf("fragData[PREPASS_ALBEDO_INDEX] = vec4f(mycoDecalAlbedo * mycoDbAa, mycoDbAa);")).toBeGreaterThan(scaled);
  });

  it("makes an additive decal graph emit its Emission times its Emission Opacity, faded as any decal", async () => {
    const g = graph("decal", [node("c", "color", { inputs: { color: [1, 0.5, 0, 1] } })], [["c.out", "output.emission"]], { inputs: { emissionOpacity: 0.5 } });
    const f = (await shaderText(decalMaterial(g, "additive"))).fragment;
    const emit = f.indexOf("finalColor = vec4f(mycoDecalEmission * mycoDecalOpacity.w, finalColor.a);");
    expect(emit).toBeGreaterThan(-1);
    expect(f.indexOf("finalColor = vec4f(finalColor.rgb, finalColor.a * mycoDecalFade);")).toBeGreaterThan(emit);
    expect(f).toContain("mycoDecalEmission = ");
    // A lit graph on an additive decal keeps emitting its colour as before.
    const lit = (await shaderText(decalMaterial(graph("lit"), "additive")));
    expect(lit.defines).not.toContain("MYCO_DECAL_GRAPH");
  });
});
