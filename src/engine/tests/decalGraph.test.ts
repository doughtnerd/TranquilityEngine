// ADR 0785 §6.7: the shader graph's `decal` target. Its output takes the lit ports, Ambient Occlusion and per-output
// opacities (HDRP's Affect options: Base Color, Normal, Mask, Emission); what they compile to; and the decal material
// Babylon makes from a decal graph: the DBuffer's weights scaled by the opacities, its mask plane's occlusion from the
// graph, and an additive decal emitting the graph's Emission times its opacity (WGSL, as every graph).
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "../index";
import { asDecalMaterial, BabylonDecals } from "../render/babylon/decals";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { createGraphMaterial } from "../render/babylon/graphMaterial";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodePorts } from "../render/shaderGraph/nodes";
import { defaultShaderGraph, formatShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph, type ShaderGraphTarget } from "../scene/shaderGraph";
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

  it("compiles whether a decal graph emits: its Emission wired or not black, and its Emission Opacity wired or above 0", () => {
    const emits = (g: ShaderGraph) => compileShaderGraph(g).fragment.decal!.emits;
    expect(emits(graph("decal"))).toBe(false); // black by default
    expect(emits(graph("decal", [], [], { inputs: { emission: [0, 0.2, 0] } }))).toBe(true);
    expect(emits(graph("decal", [], [], { inputs: { emission: [1, 1, 1], emissionOpacity: 0 } }))).toBe(false);
    expect(emits(graph("decal", [node("c", "color", { inputs: { color: [1, 0.5, 0, 1] } })], [["c.out", "output.emission"]]))).toBe(true);
    expect(emits(graph("decal", [node("f", "float", { inputs: { x: 0 } })], [["f.out", "output.emissionOpacity"]], { inputs: { emission: [1, 1, 1], emissionOpacity: 0 } }))).toBe(true);
  });

  it("draws an alpha decal whose graph emits twice: in the DBuffer, and an emissive copy at step 5 over the same decals (ADR 0785 §6.8)", () => {
    const glowing = graph("decal", [], [], { inputs: { emission: [1, 0.5, 0], emissionOpacity: 0.5 } });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "materials/sign.material.json": { format: "myco.material@1", shader: "asset:shaders/sign.shadergraph.json" },
        "materials/dull.material.json": { format: "myco.material@1", shader: "asset:shaders/dull.shadergraph.json" },
        "shaders/sign.shadergraph.json": JSON.parse(formatShaderGraph(glowing)),
        "shaders/dull.shadergraph.json": JSON.parse(formatShaderGraph(graph("decal"))),
      }),
    );
    disposers.push(() => Assets.clearSources());
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    disposers.push(() => {
      scene.dispose();
      engine.dispose();
    });
    const decals = new BabylonDecals({ scene, materials: new BabylonMaterialLibrary(scene), warnOnce: () => {} });
    disposers.unshift(() => decals.dispose());
    const two = new Float32Array(32);
    two.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1]);
    const place = (b: ReturnType<BabylonDecals["createBatch"]>) => {
      b.setVisible(true);
      b.setOrder(2);
      b.setInstances(2, two, new Float32Array(8).fill(1), new Float32Array([1, 1, 0, 0, 1, 1, 0, 0]), new Float32Array([0.5, 0, 0.5, 0]));
      return b;
    };
    const sign = place(decals.createBatch("sign", { material: "asset:materials/sign.material.json", texture: "", blend: "alpha" }));
    place(decals.createBatch("dull", { material: "asset:materials/dull.material.json", texture: "", blend: "alpha" }));
    place(decals.createBatch("lamp", { material: "asset:materials/sign.material.json", texture: "", blend: "additive" }));
    const box = (name: string) => scene.meshes.find((m) => m.name === name);
    // The DBuffer box stays on no layer; the emissive copy is a step-5 decal: additive, on the cameras' layers, the same decals.
    expect(box("decals:sign")!.layerMask).toBe(0);
    const glow = box("decals:sign:emissive")!;
    expect(glow).toBeTruthy();
    expect(glow.layerMask).not.toBe(0);
    expect(glow.isEnabled()).toBe(true);
    expect(glow.material!.alphaMode).toBe(Constants.ALPHA_ADD);
    expect(glow.material).not.toBe(box("decals:sign")!.material);
    expect((glow as unknown as { thinInstanceCount: number }).thinInstanceCount).toBe(2);
    expect(glow.renderingGroupId).toBe(box("decals:lamp")!.renderingGroupId);
    expect(glow.alphaIndex).toBe(box("decals:sign")!.alphaIndex);
    // The same look as an additive decal of the graph: one material between them.
    expect(glow.material).toBe(box("decals:lamp")!.material);
    // A decal graph whose Emission is black, and an additive decal, have no copy.
    expect(box("decals:dull:emissive")).toBeUndefined();
    expect(box("decals:lamp:emissive")).toBeUndefined();
    // Hidden and gone with the batch.
    sign.setVisible(false);
    expect(glow.isEnabled()).toBe(false);
    sign.dispose();
    expect(box("decals:sign:emissive")).toBeUndefined();
  });
});
