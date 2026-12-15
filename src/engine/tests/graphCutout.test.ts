// ADR 0760: shader graphs' alpha clip as a cut-out. §2: the clip follows the anti-aliasing mode as a mask material's
// alpha test does (hashed under TAA, alpha to coverage under MSAA, else plain), through the cut-out plugin's code, read
// in the WGSL Babylon compiles for a graph material; hair and sprite graphs keep their own. §1: the textures whose alpha
// the graph clips load with coverage-preserving mips at the clip's threshold, through the loader a graph material is
// handed (`createGraphMaterial`).
import { Scene } from "@babylonjs/core/scene.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, defaultTier } from "../core/graphics";
import { Graphics } from "../render/Graphics";
import { cutoutPlugin } from "../render/babylon/cutout";
import { createGraphMaterial, type LoadGraphTexture } from "../render/babylon/graphMaterial";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { HASHED_ALPHA } from "../render/hashedAlpha";
import { defaultShaderGraph, type GraphNode, type GraphValue, type ShaderGraph } from "../scene/shaderGraph";
import { graphShaders } from "./graphPluginCode";
import { nullEngine } from "./pbrShaderSource";

const graph = (nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}, clip?: number): ShaderGraph => ({
  ...defaultShaderGraph(),
  nodes: [{ id: "output", type: "output", position: [0, 0], ...(clip !== undefined ? { inputs: { alphaClip: clip } } : {}) }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;

/** A leaf: its colour and alpha from one texture, a detail texture in the emission, a normal map; clipped at `clip`. */
const LEAF_NODES = [
  node("leaf", "sampleTexture", { settings: { texture: "asset:leaf.png" } }),
  node("detail", "sampleTexture", { settings: { texture: "asset:detail.png" } }),
  node("bump", "sampleTexture", { settings: { texture: "asset:bump.png", type: "normal" } }),
];
const LEAF_EDGES: [string, string][] = [
  ["leaf.rgb", "output.baseColor"],
  ["leaf.a", "output.alpha"],
  ["detail.rgb", "output.emission"],
  ["bump.rgb", "output.normal"],
];
const leaf = (clip = 0.4) => compileShaderGraph(graph(LEAF_NODES, LEAF_EDGES, {}, clip));

afterEach(() => {
  Graphics._configure(defaultGraphics());
  Graphics._apply("High");
});

describe("a shader graph's alpha clip is a cut-out edge (ADR 0760 §2)", () => {
  it("hashes the clip's threshold around the graph's value under TAA, after the graph's alpha, with the shared hash", async () => {
    Graphics._apply("High"); // TAA
    const c = leaf();
    expect(c.problems).toEqual([]);
    const { main } = await graphShaders(c);
    const f = main.fragment;
    expect(defined(main.defines, "MYCO_CUTOUT_CLIP")).toBe(true);
    expect(defined(main.defines, "MYCO_CUTOUT_HASHED")).toBe(true);
    expect(defined(main.defines, "ALPHATEST")).toBe(false); // the graph clips, not Babylon's test
    const hash = f.search(/mycoCutoutHash = mycoHashedThreshold\(cutoutP, max\(length\(dpdx\(cutoutP\)\)/);
    const alpha = f.indexOf(`alpha = ${c.fragment.alpha};`);
    const at = f.indexOf(`mycoCutoutAt = ${c.fragment.alphaClip};`);
    const hashed = f.indexOf("mycoCutoutCut = mycoCutoutHashedCut(mycoCutoutHash, mycoCutoutAt);", at);
    const clip = f.indexOf("if (alpha < mycoCutoutCut) { discard; }");
    expect(hash).toBeGreaterThan(0);
    expect(hash).toBeLessThan(alpha); // in uniform control flow, at the start of main
    expect(at).toBeGreaterThan(alpha);
    expect(hashed).toBeGreaterThan(at);
    expect(clip).toBeGreaterThan(hashed);
    expect(f).not.toContain(`if (alpha < ${c.fragment.alphaClip}) { discard; }`);
    expect(count(f, /fn mycoHashedThreshold\(/g)).toBe(1);
    expect(f).toContain(HASHED_ALPHA.text("wgsl"));
  });

  it("covers by alpha under MSAA, and tests plainly with the other modes", async () => {
    const g = defaultGraphics();
    Graphics._configure({ ...g, tiers: [...g.tiers, { ...defaultTier("Msaa"), antialias: "msaa" }] });
    Graphics._apply("Msaa");
    const msaa = (await graphShaders(leaf())).main;
    expect(defined(msaa.defines, "MYCO_CUTOUT_A2C")).toBe(true);
    expect(defined(msaa.defines, "MYCO_CUTOUT_HASHED")).toBe(false);
    expect(msaa.fragment).toMatch(/#if defined\(MYCO_CUTOUT_A2C\)\s*\{\s*let cutoutWidth: f32 = max\(fwidth\(mycoCutoutAlpha\), 0\.0001\);/);
    const ramp = msaa.fragment.search(/finalColor\.a = clamp\(\(mycoCutoutAlpha - mycoCutoutAt\) \/ cutoutWidth \+ 0\.5, 0\.0, 1\.0\);/);
    expect(ramp).toBeGreaterThan(msaa.fragment.indexOf("mycoCutoutAlpha = alpha;"));
    expect(ramp).toBeLessThan(msaa.fragment.lastIndexOf("fragmentOutputs.color=finalColor"));
    for (const tier of ["Low", "Medium"]) {
      Graphics._apply(tier); // off, SMAA
      const plain = (await graphShaders(leaf())).main;
      expect(defined(plain.defines, "MYCO_CUTOUT_CLIP")).toBe(true);
      expect(defined(plain.defines, "MYCO_CUTOUT_HASHED")).toBe(false);
      expect(defined(plain.defines, "MYCO_CUTOUT_A2C")).toBe(false);
      expect(plain.fragment).toContain("if (alpha < mycoCutoutCut) { discard; }");
    }
  });

  it("is only on graphs that clip and aren't hair, sprites or transparent", () => {
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    try {
      const made = (g: ShaderGraph) => createGraphMaterial(scene, "g", compileShaderGraph(g), {}, { time: 0, resolution: [1, 1] }, () => Promise.reject(new Error("no textures"))).material;
      expect(cutoutPlugin(made(graph(LEAF_NODES, LEAF_EDGES, {}, 0.4)))?.test).toBe("clip");
      expect(cutoutPlugin(made(graph(LEAF_NODES, LEAF_EDGES)))).toBeNull(); // no clip
      expect(cutoutPlugin(made(graph([], [], { target: "hair" }, 0.4)))).toBeNull(); // hair's own threshold
      expect(cutoutPlugin(made(graph([], [], { target: "sprite-unlit" }, 0.4)))).toBeNull(); // 2D art keeps the plain test
      expect(cutoutPlugin(made(graph(LEAF_NODES, LEAF_EDGES, { surface: "transparent" }, 0.4)))).toBeNull(); // blended: plain
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("a shader graph's clipped textures keep their coverage (ADR 0760 §1)", () => {
  /** The loads a graph material asks for, as [path, linear, cutoff], with `overrides` as its property values. */
  function loads(g: ShaderGraph, overrides: Record<string, GraphValue> = {}) {
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    const load = vi.fn<LoadGraphTexture>(() => new Promise<BaseTexture>(() => {}));
    const m = createGraphMaterial(scene, "g", compileShaderGraph(g), overrides, { time: 0, resolution: [1, 1] }, load);
    return {
      calls: () => load.mock.calls.map(([path, linear, cutoff]) => [path, linear, cutoff]),
      set: (values: Record<string, GraphValue>) => m.setProperties(values),
      clear: () => load.mockClear(),
      dispose: () => (scene.dispose(), engine.dispose()),
    };
  }

  it("finds the textures the Alpha output reads, and a constant clip's threshold", () => {
    const c = leaf(0.4);
    const byPath = (p: string) => c.uniforms.find((u) => u.value === `asset:${p}` || u.value === p)!.name;
    expect(c.fragment.alphaTextures).toEqual([byPath("leaf.png")]);
    expect(c.fragment.alphaClipValue).toBe(0.4);
    const perPixel = compileShaderGraph(graph(LEAF_NODES, [...LEAF_EDGES, ["detail.r", "output.alphaClip"]]));
    expect(perPixel.fragment.alphaClipValue).toBeNull();
  });

  it("loads the texture whose alpha is clipped at the clip's value, and the others as before", () => {
    const l = loads(graph(LEAF_NODES, LEAF_EDGES, {}, 0.4));
    try {
      expect(l.calls()).toEqual(expect.arrayContaining([["leaf.png", false, 0.4], ["detail.png", false, undefined], ["bump.png", true, undefined]]));
      expect(l.calls()).toHaveLength(3);
    } finally {
      l.dispose();
    }
  });

  it("takes a float property's value for this material, and loads again when it changes", () => {
    const g = graph([...LEAF_NODES, node("cut", "property", { settings: { property: "Cut" } })], [...LEAF_EDGES, ["cut.out", "output.alphaClip"]], { properties: [{ name: "Cut", type: "float", value: 0.3 }] });
    const l = loads(g, { Cut: 0.6 });
    try {
      expect(l.calls()).toContainEqual(["leaf.png", false, 0.6]);
      l.clear();
      l.set({ Cut: 0.7 });
      expect(l.calls()).toEqual([["leaf.png", false, 0.7]]); // only the clipped texture, at the new threshold
      l.clear();
      l.set({ Cut: 0.7 });
      expect(l.calls()).toEqual([]);
    } finally {
      l.dispose();
    }
  });

  it("keeps ordinary mips where the threshold varies per pixel or nothing clips; hair clips at its threshold", () => {
    for (const g of [graph(LEAF_NODES, [...LEAF_EDGES, ["detail.r", "output.alphaClip"]]), graph(LEAF_NODES, LEAF_EDGES)]) {
      const l = loads(g);
      try {
        expect(l.calls()).toContainEqual(["leaf.png", false, undefined]);
      } finally {
        l.dispose();
      }
    }
    const hair = loads(graph([LEAF_NODES[0]], [["leaf.rgb", "output.baseColor"], ["leaf.a", "output.alpha"]], { target: "hair" }));
    try {
      expect(hair.calls()).toEqual([["leaf.png", false, 0.5]]);
    } finally {
      hair.dispose();
    }
  });
});
