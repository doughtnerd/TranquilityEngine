// ADR 0785 §5.2: diffusion profiles in shader graphs. The subsurface target (the lit ports with Subsurface Mask and
// Thickness), the output node's Diffusion Profile and Mode settings on skin, eye and subsurface graphs, what they
// compile to (the profile file a dependency, in the key), and the materials and shader text Babylon makes from them
// (WGSL, as every graph).
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { createGraphMaterial } from "../render/babylon/graphMaterial";
import { skinPlugin, subsurfaceScene } from "../render/babylon/skinMaterial";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { nodeDef, nodePorts, nodeSettings } from "../render/shaderGraph/nodes";
import { iorF0 } from "../render/subsurface";
import { Assets } from "../scene/Assets";
import { DIFFUSION_PROFILE_FORMAT, FOLIAGE_DIFFUSION_PROFILE, SKIN_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE } from "../scene/diffusionProfile";
import { defaultShaderGraph, SHADER_GRAPH_TARGETS, type GraphNode, type ShaderGraph, type ShaderGraphTarget } from "../scene/shaderGraph";
import { graphShaders } from "./graphPluginCode";
import { nullEngine } from "./pbrShaderSource";

const graph = (target: ShaderGraphTarget, nodes: GraphNode[] = [], edges: [string, string][] = [], output: Partial<GraphNode> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target,
  nodes: [{ id: "output", type: "output", position: [0, 0], ...output }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const ports = (g: ShaderGraph): string[] => nodePorts(g.nodes.find((n) => n.type === "output")!, g).inputs.map((p) => p.id);
const settingIds = (target: ShaderGraphTarget): string[] => nodeSettings(nodeDef("output")!, target).map((s) => s.id);
const SOFT = { format: DIFFUSION_PROFILE_FORMAT, scatteringColor: "#ff8040", multiplier: 5, ior: 1.33, texturingMode: "prePostScatter", transmission: "thin" };

afterEach(() => Assets.clearSources());

/** The material `createGraphMaterial` makes for `c` on a NullEngine, handed to `body`, then disposed. */
function withGraphMaterial(c: ReturnType<typeof compileShaderGraph>, body: (m: ReturnType<typeof createGraphMaterial>["material"], scene: Scene) => void): void {
  const engine = nullEngine("wgsl");
  const scene = new Scene(engine);
  try {
    body(createGraphMaterial(scene, "graph", c, {}, { time: 0, resolution: [1, 1] }, () => Promise.reject(new Error("no textures in tests"))).material, scene);
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

describe("subsurface shader graphs and diffusion profiles in graphs (ADR 0785 §5.2)", () => {
  it("is a target whose output takes the lit ports, Subsurface Mask and Thickness, but not skin's scattering or lobes", () => {
    expect(SHADER_GRAPH_TARGETS).toContain("subsurface");
    const p = ports(graph("subsurface"));
    for (const id of ["baseColor", "alpha", "metalness", "roughness", "emission", "normal", "subsurfaceMask", "skinThickness"]) expect(p).toContain(id);
    for (const id of ["scatteringColor", "scatteringRadius", "translucency", "lobeMix", "skinSpecular", "clearcoat", "hairTangent"]) expect(p).not.toContain(id);
    for (const target of ["lit", "skin", "eye", "physical"] as const) expect(ports(graph(target))).not.toContain("subsurfaceMask");
  });

  it("gives the output node a Diffusion Profile on skin, eye and subsurface graphs, and subsurface a Mode", () => {
    expect(settingIds("skin")).toEqual(["diffusionProfile"]);
    expect(settingIds("eye")).toEqual(["diffusionProfile"]);
    expect(settingIds("subsurface")).toEqual(["diffusionProfile", "subsurfaceMode"]);
    for (const target of ["lit", "physical", "hair", "unlit", "fog", "sprite-lit"] as const) expect(settingIds(target)).toEqual([]);
    expect(nodeSettings(nodeDef("output")!, "skin")[0]).toMatchObject({ kind: "diffusion", default: "" });
  });

  it("compiles a subsurface graph's mask, thickness, mode and profile; the profile file a dependency and in the key", () => {
    const plain = compileShaderGraph(graph("subsurface"));
    expect(plain.problems).toEqual([]);
    expect(plain.fragment.subsurface).toEqual({ mask: null, maskValue: 1, thickness: null, mode: "scatter", diffusionProfile: "" });
    expect(plain.fragment.skin ?? null).toBeNull();
    expect(plain.fragment.metalness).not.toBeNull();
    const wired = compileShaderGraph(graph("subsurface", [node("f", "float", { inputs: { x: 0.4 } })], [["f.out", "output.subsurfaceMask"], ["f.out", "output.skinThickness"]], { settings: { diffusionProfile: "asset:profiles/soft.diffusion.json", subsurfaceMode: "transmission" } }));
    expect(wired.problems).toEqual([]);
    expect(wired.fragment.subsurface).toMatchObject({ mode: "transmission", diffusionProfile: "asset:profiles/soft.diffusion.json" });
    expect(wired.fragment.subsurface!.mask).not.toBeNull();
    expect(wired.fragment.subsurface!.thickness).not.toBeNull();
    expect(wired.dependencies).toContain("profiles/soft.diffusion.json");
    expect(wired.key).not.toBe(plain.key);
    const inline = compileShaderGraph(graph("subsurface", [], [], { inputs: { subsurfaceMask: 0.3 } }));
    expect(inline.fragment.subsurface!.maskValue).toBe(0.3);
    // A built-in profile is no file.
    expect(compileShaderGraph(graph("skin", [], [], { settings: { diffusionProfile: WAX_DIFFUSION_PROFILE } })).dependencies).toEqual([]);
  });

  it("keeps a skin graph without a profile as it was (key and all); with one, the profile's distances replace the graph's", async () => {
    const before = compileShaderGraph(graph("skin"));
    expect(before.fragment.skin!.diffusionProfile).toBe("");
    expect(compileShaderGraph(graph("skin", [], [], { settings: { diffusionProfile: "" } })).key).toBe(before.key);
    const profiled = compileShaderGraph(graph("skin", [], [], { settings: { diffusionProfile: WAX_DIFFUSION_PROFILE } }));
    expect(profiled.key).not.toBe(before.key);
    const s = profiled.fragment.skin!.outputs;
    const plainSrc = (await graphShaders(before)).main.fragment;
    const src = (await graphShaders(profiled)).main.fragment;
    expect(plainSrc).toContain(`mycoSkinD = max((${before.fragment.skin!.outputs.scatteringColor}) * max(${before.fragment.skin!.outputs.scatteringRadius}, 0.0), vec3f(0.0001));`);
    expect(src).not.toContain(`mycoSkinD = max((${s.scatteringColor})`);
    expect(src).toContain(`mycoSkinLobe = vec2f(${s.skinSecondaryRoughness}, ${s.lobeMix});`);
    withGraphMaterial(profiled, (m) => {
      const p = skinPlugin(m)!;
      expect(p.profile.texturingMode).toBe("prePostScatter");
      expect(p.values.profile).not.toBeNull();
    });
    withGraphMaterial(before, (m) => expect(skinPlugin(m)!.values.profile).toBeNull());
  });

  it("draws a subsurface graph as a subsurface material: no second lobe, its mask per pixel, F0 from the profile's ior", async () => {
    Assets.addSource(Assets.fromObject({ "profiles/soft.diffusion.json": SOFT }));
    const c = compileShaderGraph(graph("subsurface", [node("f", "float", { inputs: { x: 0.4 } })], [["f.out", "output.subsurfaceMask"], ["f.out", "output.skinThickness"]], { settings: { diffusionProfile: "profiles/soft.diffusion.json" } }));
    const { main } = await graphShaders(c);
    expect(main.defines).toMatch(/#define MYCO_SKIN\b/);
    expect(main.defines).not.toMatch(/#define MYCO_SKIN_DUAL\b/);
    const src = main.fragment;
    const graphMask = src.indexOf(`mycoSssMaskValue = clamp(${c.fragment.subsurface!.mask}, 0.0, 1.0);`);
    expect(graphMask).toBeGreaterThan(src.indexOf("mycoSssMaskValue = 1.0;"));
    expect(graphMask).toBeLessThan(src.indexOf("aggShadow+=shadow"));
    expect(src).toContain(`vec2f(uniforms.vThicknessParam.x, uniforms.vThicknessParam.x + uniforms.vThicknessParam.y * (${c.fragment.subsurface!.thickness}))`);
    withGraphMaterial(c, (m, scene) => {
      const p = skinPlugin(m)!;
      expect(p.values.subsurface).toEqual({ mask: 1, mode: "scatter", perPixel: true });
      expect(p.profile.multiplier).toBe(5);
      expect(m.metallicF0Factor).toBeCloseTo(iorF0(1.33) / 0.04, 6);
      expect(m.subSurface.isTranslucencyEnabled).toBe(true); // thin
      expect(subsurfaceScene(scene).size).toBe(1);
    });
  });

  it("takes the built-in Skin profile without one, and keeps a transmission-mode graph out of the pass", () => {
    withGraphMaterial(compileShaderGraph(graph("subsurface", [], [], { inputs: { subsurfaceMask: 0.5 } })), (m, scene) => {
      const p = skinPlugin(m)!;
      expect(p.values.subsurface).toEqual({ mask: 0.5, mode: "scatter", perPixel: false });
      expect(p.profile.multiplier).toBe(3); // Skin's
      expect(m.metallicF0Factor).toBeCloseTo(iorF0(1.4) / 0.04, 6);
      expect(subsurfaceScene(scene).size).toBe(1);
    });
    withGraphMaterial(compileShaderGraph(graph("subsurface", [], [], { settings: { diffusionProfile: FOLIAGE_DIFFUSION_PROFILE, subsurfaceMode: "transmission" } })), (m, scene) => {
      expect(skinPlugin(m)!.values.subsurface?.mode).toBe("transmission");
      expect(subsurfaceScene(scene).size).toBe(0);
    });
    expect(SKIN_DIFFUSION_PROFILE).toBe("builtin:diffusion/skin");
  });
});
