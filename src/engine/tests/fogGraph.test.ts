import { describe, expect, it } from "vitest";
import { compileShaderGraph, shaderGraphListing } from "../render/shaderGraph/compile";
import { builtinFogGraph, compileFogGraph, fogHelpersKsl, FOG_GRAPH_BUILTIN, FOG_VOLUME_GRAPH_BUILTIN, type CompiledFogGraph } from "../render/shaderGraph/fogGraph";
import { NODES, nodePorts, nodeWorksIn, outputPorts } from "../render/shaderGraph/nodes";
import { HELPERS_WGSL } from "../render/shaderGraph/wgslHelpers";
import { shaderSource } from "../render/shaderSource/shaderSource";
import { formatShaderGraph, parseShaderGraph, type GraphNode, type ShaderGraph } from "../scene/shaderGraph";
import { defaultSurfaceAuthoring } from "../scene/surfaceSettings";

// Fog graphs (ADR 0676): a `fog` target graph compiles to one KSL function, run here as JavaScript through KSL's
// runner (ADR 0250), the very code the froxel media pass compiles to WGSL and GLSL.

type V3 = [number, number, number];
type V4 = [number, number, number, number];

const fogGraph = (nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}): ShaderGraph => ({
  target: "fog",
  surface: "opaque",
  ...defaultSurfaceAuthoring(),
  doubleSided: false,
  properties: [],
  nodes: [{ id: "output", type: "output", position: [0, 0] }, ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});
const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });

/** Run a compiled fog graph as JavaScript: its function at (p, l, t, s0…s3) → (albedo, density), and its emission after. */
function run(c: CompiledFogGraph, uniforms: Record<string, number | number[]> = {}) {
  const program = shaderSource(fogHelpersKsl(c.helperNames), c.code).js({ uniforms });
  const f = program.fn(c.fn);
  return (p: V3, l: V3, t: number, s: [V4, V4, V4, V4]) => {
    const out = f(p, l, t, ...s) as number[];
    return { albedo: out.slice(0, 3), density: out[3], emission: program.global(c.emission) as number[] };
  };
}

/** Deterministic pseudo-random numbers in [0, 1). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Tokens only WGSL has: KSL spells them with its macros. */
const WGSL_ONLY = [/\bvec[234]f\b/, /\bf32\(/, /\buniforms\./, /\bvar\s/, /\blet\s/, /\bfn\s/, /\bsaturate\(/];
const expectKsl = (text: string, label: string) => {
  for (const re of WGSL_ONLY) expect(text, `${label}: ${re}`).not.toMatch(re);
  expect(() => shaderSource(text).text("wgsl"), label).not.toThrow();
  expect(() => shaderSource(text).text("glsl"), label).not.toThrow();
};

const heightFog = (p: V3, s1: V4) => Math.max(0, s1[0]) * Math.exp(-Math.max(1e-4, s1[2]) * Math.max(0, p[1] - s1[1]));
const volumeShape = (l: V3, falloff: number) => {
  const r2 = l[0] * l[0] + l[1] * l[1] + l[2] * l[2];
  return r2 < 1 ? Math.max(0, 1 - Math.min(Math.max(falloff, 0), 1) * r2) : 0;
};

describe("fog graphs", () => {
  it("give the fog target Density, Albedo and Emission alone", () => {
    expect(outputPorts("fog").map((p) => [p.id, p.type, p.default])).toEqual([
      ["density", "float", 0],
      ["albedo", "vec3", [1, 1, 1]],
      ["emission", "vec3", [0, 0, 0]],
    ]);
    for (const target of ["lit", "unlit", "physical", "sprite-lit"] as const) expect(outputPorts(target).some((p) => p.id === "density" || p.id === "albedo"), target).toBe(false);
    const parsed = parseShaderGraph(JSON.parse(formatShaderGraph(fogGraph([], []))), "f");
    expect(parsed.problems).toEqual([]);
    expect(parsed.graph.target).toBe("fog");
  });

  it("take the fog nodes, which other targets don't, and not the nodes that need a surface (what node search lists)", () => {
    const works = (type: string, target: "fog" | "lit" | "sprite-lit") => nodeWorksIn(NODES.find((d) => d.type === type)!, target);
    for (const type of ["fogSettings", "heightFog", "fogVolumeShape"]) expect([works(type, "fog"), works(type, "lit"), works(type, "sprite-lit")], type).toEqual([true, false, false]);
    for (const type of ["noise3D", "time", "position", "add", "simpleNoise"]) expect([works(type, "fog"), works(type, "lit")], type).toEqual([true, true]);
    for (const type of ["uv", "viewDirection", "sampleTexture", "customFunction", "keyword", "fresnel", "spriteTexture"]) expect(works(type, "fog"), type).toBe(false);
  });

  it("compile an empty graph to the defaults: no density, white, no emission", () => {
    const c = compileFogGraph(fogGraph([], []), "emptyFog");
    expect(c.problems).toEqual([]);
    expect(c.fn).toBe("emptyFog");
    expect(c.emission).toBe("emptyFogEmission");
    expect(c.helperNames).toEqual([]);
    expectKsl(c.code, "empty");
    const r = run(c)([1, 2, 3], [0, 0, 0], 0, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
    expect(r).toEqual({ albedo: [1, 1, 1], density: 0, emission: [0, 0, 0] });
  });

  it("read p, l and t for world position, object position and time, and clamp density to zero", () => {
    const g = fogGraph(
      [node("w", "position", { settings: { space: "world" } }), node("o", "position", { settings: { space: "object" } }), node("time", "time"), node("neg", "negate"), node("sx", "split")],
      [
        ["w.out", "output.albedo"],
        ["o.out", "output.emission"],
        ["time.time", "neg.in"],
        ["neg.out", "output.density"],
      ],
    );
    const c = compileFogGraph(g, "probe");
    expect(c.problems).toEqual([]);
    const f = run(c);
    const z: V4 = [0, 0, 0, 0];
    expect(f([1, 2, 3], [0.1, 0.2, 0.3], 5, [z, z, z, z])).toEqual({ albedo: [1, 2, 3], density: 0, emission: [0.1, 0.2, 0.3] });
    expect(f([1, 2, 3], [0, 0, 0], -2, [z, z, z, z]).density).toBe(2);
  });

  it("make properties uniforms named after the function, declared in the code", () => {
    const g = fogGraph([node("p", "property", { settings: { property: "Thickness" } })], [["p.out", "output.density"]], { properties: [{ name: "Thickness", type: "float", value: 0.25 }] });
    const c = compileFogGraph(g, "mist");
    expect(c.uniforms).toEqual([{ name: "mist_uP0_Thickness", type: "float", property: "Thickness", propertyType: "float", value: 0.25 }]);
    expect(c.code).toContain("UNIFORM(KF, mist_uP0_Thickness);");
    const z: V4 = [0, 0, 0, 0];
    expect(run(c, { mist_uP0_Thickness: 0.75 })([0, 0, 0], [0, 0, 0], 0, [z, z, z, z]).density).toBe(0.75);
  });

  it("report what fog graphs lack, which reads zero", () => {
    const g = fogGraph(
      [node("uv", "uv"), node("view", "viewDirection"), node("tex", "sampleTexture"), node("light", "lambert"), node("vp", "position", { settings: { space: "view" } }), node("noise", "simpleNoise"), node("sum", "add"), node("sum2", "add"), node("len", "length")],
      [
        ["uv.out", "sum.a"],
        ["tex.a", "sum.b"],
        ["light.out", "sum2.a"],
        ["noise.out", "sum2.b"],
        ["view.out", "len.in"],
        ["vp.out", "output.albedo"],
        ["len.out", "output.emission"],
        ["sum2.out", "output.density"],
      ],
    );
    const c = compileFogGraph(g, "lacking");
    for (const id of ["view", "light"]) expect(c.nodeProblems[id], id).toEqual(["doesn't work in fog graphs; it reads zero"]);
    expect(c.nodeProblems.vp).toEqual(["View position doesn't work in fog graphs; it reads zero"]);
    expect(c.nodeProblems.noise).toEqual(["unconnected, UV reads UV, which doesn't work in fog graphs; it reads zero"]);
    expect(c.problems.some((p) => p.startsWith("Lambert (light):"))).toBe(true);
    expect(c.uniforms).toEqual([]); // no textures
    expectKsl(c.code, "lacking");
    const z: V4 = [0, 0, 0, 0];
    const r = run(c)([4, 5, 6], [1, 1, 1], 1, [z, z, z, z]);
    expect(r.albedo).toEqual([0, 0, 0]);
    expect(r.emission).toEqual([0, 0, 0]);
    expect(Number.isFinite(r.density)).toBe(true);
  });

  it("compile every node that works in them to KSL that runs, and leave out the rest", () => {
    for (const def of NODES) {
      if (def.type === "output" || def.type === "subgraph" || def.type === "property") continue;
      const n = node("n", def.type, def.type === "customFunction" ? { function: { name: "f", inputs: [], outputs: [{ name: "o", type: "float" }], wgsl: "o = 1.0;" } } : {});
      const g = fogGraph([n], []);
      const out = nodePorts(n, g).outputs.find((p) => p.type !== "texture");
      if (!out) continue;
      n.inputs = Object.fromEntries(nodePorts(n, g).inputs.filter((p) => !p.bind && p.type !== "texture").map((p, i) => [p.id, 0.37 + 0.11 * i])); // no division by zero, no equal edges
      g.edges = [{ from: `n.${out.id}`, to: "output.density" }, { from: `n.${out.id}`, to: "output.albedo" }];
      const c = compileFogGraph(g, "probe");
      const works = nodeWorksIn(def, "fog");
      if (works) expect((c.nodeProblems.n ?? []).filter((m) => !m.startsWith("unconnected, UV reads UV")), def.type).toEqual([]); // a UV input reads zero unconnected
      else expect(c.nodeProblems.n, def.type).toContain(def.targets && !def.targets.includes("fog") ? `only works in ${def.targets.map((t) => `"${t}"`).join(", ")} graphs; it reads zero here` : "doesn't work in fog graphs; it reads zero");
      expectKsl(fogHelpersKsl(c.helperNames) + c.code, def.type);
      const r = run(c)([0.3, 1.7, -2.2], [0.1, -0.2, 0.3], 1.5, [[0.5, 0.6, 0.7, 0.2], [0.3, 1, 0.2, 0], [0.5, 4, 0, 0], [1, 0, 0.4, 0]]);
      expect(Number.isFinite(r.density), def.type).toBe(true);
      expect(r.density, def.type).toBeGreaterThanOrEqual(0);
    }
  });

  it("join several graphs' code after one copy of their helpers", () => {
    const a = compileFogGraph(builtinFogGraph(FOG_GRAPH_BUILTIN)!, "fogA");
    const b = compileFogGraph(builtinFogGraph(FOG_VOLUME_GRAPH_BUILTIN)!, "fogB");
    const helpers = fogHelpersKsl([...a.helperNames, ...b.helperNames]);
    expect(helpers.match(/FN\(KF, mycoNoise3D,/g)).toHaveLength(1);
    const program = shaderSource(helpers, a.code, b.code).js();
    const z: V4 = [0, 0, 0, 0];
    expect(program.fn("fogA")([0, 0, 0], [0, 0, 0], 0, [1, 1, 1, 0], [0.5, 0, 0.1, 0], z, z)).toEqual([1, 1, 1, 0.5]);
    expect(program.fn("fogB")([0, 0, 0], [0, 0, 0], 0, [0.2, 0.4, 0.6, 0.3], [0.5, 0, 0, 0], z, z)).toEqual([0.2, 0.4, 0.6, 0.3]);
    expect(a.key).not.toBe(b.key);
    expect(compileFogGraph(builtinFogGraph(FOG_GRAPH_BUILTIN)!, "fogA").key).toBe(a.key);
  });

  it("compile through compileShaderGraph with the same problems and types, no surface, and the KSL to list", () => {
    const g = fogGraph([node("uv", "uv"), node("hf", "heightFog")], [["hf.density", "output.density"], ["uv.out", "output.albedo"]]);
    const f = compileFogGraph(g, "fogGraph");
    const c = compileShaderGraph(g);
    expect(c.target).toBe("fog");
    expect(c.problems).toEqual(f.problems);
    expect(c.nodeProblems).toEqual(f.nodeProblems);
    expect(c.portTypes).toEqual(f.portTypes);
    expect(c.dynamicTypes).toEqual(f.dynamicTypes);
    expect(c.portTypes["hf.density"]).toBe("float");
    expect(c.vertex.body + c.fragment.body + c.fragment.declarations).toBe("");
    expect(shaderGraphListing(c)).toBe(fogHelpersKsl(f.helperNames) + f.code);
  });
});

describe("the built-in fog graphs", () => {
  const graphs = [
    ["fog", FOG_GRAPH_BUILTIN],
    ["volume", FOG_VOLUME_GRAPH_BUILTIN],
  ] as const;

  it("are valid fog graphs that compile without problems, calling Noise 3D alone", () => {
    expect(builtinFogGraph("builtin:fog/nothing.shadergraph.json")).toBeNull();
    for (const [label, ref] of graphs) {
      const g = builtinFogGraph(ref)!;
      expect(parseShaderGraph(JSON.parse(formatShaderGraph(g)), ref).problems, label).toEqual([]);
      expect(g.target, label).toBe("fog");
      expect(builtinFogGraph(ref), label).not.toBe(g); // a fresh copy each call
      const c = compileFogGraph(g, `${label}Graph`);
      expect(c.problems, label).toEqual([]);
      expect(c.helperNames, label).toEqual(["noise3D"]);
      expect(c.uniforms, label).toEqual([]);
      expectKsl(fogHelpersKsl(c.helperNames) + c.code, label);
    }
  });

  /** Settings: s0 = (colour, volume density), s1 = (height density or falloff, base, falloff, 0), s2 = (noise, scale), s3 = wind. */
  const settings = (colour: V3, density: number, s1: V4, noise: number, scale: number, wind: V3): [V4, V4, V4, V4] => [[...colour, density], s1, [noise, scale, 0, 0], [...wind, 0]];

  it("equal ADR 0110's height fog and ADR 0672's volume profile at noise 0, with no emission", () => {
    const fog = run(compileFogGraph(builtinFogGraph(FOG_GRAPH_BUILTIN)!, "fogGraph"));
    const volume = run(compileFogGraph(builtinFogGraph(FOG_VOLUME_GRAPH_BUILTIN)!, "volumeGraph"));
    const next = rng(7);
    for (let i = 0; i < 40; i++) {
      const p: V3 = [next() * 200 - 100, next() * 40 - 10, next() * 200 - 100];
      const l: V3 = [next() * 2.4 - 1.2, next() * 2.4 - 1.2, next() * 2.4 - 1.2];
      const colour: V3 = [next(), next(), next()];
      const s1: V4 = [next() * 0.2, next() * 10 - 5, next() * 0.5, 0];
      const t = next() * 100;
      const a = fog(p, p, t, settings(colour, 0, s1, 0, 1 + next() * 20, [1, 0, 0.4]));
      expect(a.density).toBe(heightFog(p, s1));
      expect(a.albedo).toEqual(colour);
      expect(a.emission).toEqual([0, 0, 0]);
      const density = next() * 2;
      const falloff = next() * 1.2;
      const b = volume(p, l, t, settings(colour, density, [falloff, 0, 0, 0], 0, 1 + next() * 8, [0, 0, 1]));
      expect(b.density).toBeCloseTo(density * volumeShape(l, falloff), 12);
      expect(b.albedo).toEqual(colour);
      expect(b.emission).toEqual([0, 0, 0]);
    }
    // Below the base (froxels under the sea), the base's density: it doesn't grow (unclamped it overflowed to Infinity).
    expect(fog([0, -400, 0], [0, -400, 0], 0, settings([1, 1, 1], 0, [0.01, 0, 0.35, 0], 0, 12, [1, 0, 0])).density).toBeCloseTo(0.01, 9);
    // Height fog off, and outside a volume: nothing.
    expect(fog([0, 0, 0], [0, 0, 0], 0, settings([1, 1, 1], 0, [0, 0, 0.1, 0], 0.5, 12, [1, 0, 0])).density).toBe(0);
    expect(volume([0, 0, 0], [0, 1.01, 0], 0, settings([1, 1, 1], 1, [0.5, 0, 0, 0], 0.5, 4, [1, 0, 0])).density).toBe(0);
  });

  it("average to the noise-free density with noise", () => {
    const fog = run(compileFogGraph(builtinFogGraph(FOG_GRAPH_BUILTIN)!, "fogGraph"));
    const volume = run(compileFogGraph(builtinFogGraph(FOG_VOLUME_GRAPH_BUILTIN)!, "volumeGraph"));
    for (const noise of [0.5, 1]) {
      const next = rng(11 + noise * 10);
      let fogSum = 0, fogRef = 0, volSum = 0, volRef = 0, broken = 0;
      const s1: V4 = [0.05, 0, 0.02, 0];
      for (let i = 0; i < 4000; i++) {
        const p: V3 = [next() * 2000 - 1000, next() * 20, next() * 2000 - 1000];
        const l: V3 = [next() - 0.5, next() - 0.5, next() - 0.5];
        const t = next() * 50;
        const a = fog(p, p, t, settings([1, 1, 1], 0, s1, noise, 12, [1, 0, 0.4]));
        fogSum += a.density;
        fogRef += heightFog(p, s1);
        const b = volume(p, l, t, settings([1, 1, 1], 0.8, [0.5, 0, 0, 0], noise, 4, [1, 0, 0.4]));
        volSum += b.density;
        volRef += 0.8 * volumeShape(l, 0.5);
        if (Math.abs(b.density - 0.8 * volumeShape(l, 0.5)) > 1e-3) broken++;
      }
      expect(fogSum / fogRef, `fog, noise ${noise}`).toBeGreaterThan(0.97);
      expect(fogSum / fogRef, `fog, noise ${noise}`).toBeLessThan(1.03);
      expect(volSum / volRef, `volume, noise ${noise}`).toBeGreaterThan(0.97);
      expect(volSum / volRef, `volume, noise ${noise}`).toBeLessThan(1.03);
      expect(broken, "the noise breaks the fog up").toBeGreaterThan(3000);
    }
  });
});

describe("Noise 3D", () => {
  const noiseGraph = (octaves: string, scale = 1) => fogGraph([node("n", "noise3D", { settings: { octaves }, inputs: { scale } })], [["n.out", "output.density"]]);

  it("is fractal value noise in 0…1 with mean ½, for every octave count", () => {
    for (const octaves of ["1", "2", "3", "4"]) {
      const f = run(compileFogGraph(noiseGraph(octaves, 0.37), "noise"));
      const next = rng(3 + Number(octaves));
      const z: V4 = [0, 0, 0, 0];
      let sum = 0, min = 1, max = 0;
      const n = 6000;
      for (let i = 0; i < n; i++) {
        const v = f([next() * 4000 - 2000, next() * 4000 - 2000, next() * 4000 - 2000], [0, 0, 0], 0, [z, z, z, z]).density;
        sum += v;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
      expect(sum / n, `octaves ${octaves}`).toBeGreaterThan(0.48);
      expect(sum / n, `octaves ${octaves}`).toBeLessThan(0.52);
      expect(min, `octaves ${octaves}`).toBeGreaterThanOrEqual(0);
      expect(max, `octaves ${octaves}`).toBeLessThanOrEqual(1);
      expect(max - min, `octaves ${octaves}`).toBeGreaterThan(0.5);
    }
  });

  it("is smooth: nearby points read nearby values", () => {
    const f = run(compileFogGraph(noiseGraph("3"), "noise"));
    const z: V4 = [0, 0, 0, 0];
    const a = f([10.2, 3.3, -7.1], [0, 0, 0], 0, [z, z, z, z]).density;
    const b = f([10.2001, 3.3, -7.1], [0, 0, 0], 0, [z, z, z, z]).density;
    expect(Math.abs(a - b)).toBeLessThan(0.01);
  });

  it("works in every target: its WGSL helper is translated from the KSL", () => {
    expect(HELPERS_WGSL.noise3D).toContain("fn mycoNoise3D(p: vec3f, scale: f32, octaves: f32) -> f32 {");
    expect(HELPERS_WGSL.noise3D).not.toMatch(/\bK(F|V3|I)\b|\bVAR\(/);
    const c = compileShaderGraph({ target: "unlit", surface: "opaque", ...defaultSurfaceAuthoring(), doubleSided: false, properties: [], nodes: [{ id: "output", type: "output", position: [0, 0] }, node("n", "noise3D")], edges: [{ from: "n.out", to: "output.baseColor" }] });
    expect(c.problems).toEqual([]);
    expect(c.fragment.declarations).toContain(HELPERS_WGSL.noise3D);
    expect(c.fragment.body).toContain("mycoNoise3D(fragmentInputs.vPositionW, 1.0, 3.0)");
  });
});
