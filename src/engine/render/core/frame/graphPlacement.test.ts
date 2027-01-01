// Shader graphs in the core frame's slots (task D6): a graph of every target, compiled in the core's dialect and
// placed, against the registered code written out in `graphPlacement/<case>.wgsl`; what cannot be drawn is refused by
// name. The Rust side composes the same files into the frame's four templates and validates them with naga
// (`native/render/crates/render-shader/tests/graph_goldens.rs`), so a golden is code that compiles.
import { afterEach, describe, expect, it } from "vitest";
import { Assets } from "../../../index";
import { defaultShaderGraph, parseShaderGraph, SHADER_GRAPH_TARGETS,type GraphNode, type ShaderGraph, type ShaderGraphTarget } from "../../../scene/shaderGraph";
import { parseShaderAsset } from "../../../scene/shaderAsset";
import { allKeywordDefines } from "../../../scene/shaderKeywords";
import { compileShaderGraph, type CompiledShaderGraph } from "../../shaderGraph/compile";
import { CORE_DIALECT, coreValueLayout } from "../../shaderGraph/coreWgsl";
import { compileShaderAsset } from "../../shaderGraph/shaderAsset";
import { mayKeep } from "../../shaderGraph/wgslConditionals";
import { placeGraph } from "./graphPlacement";

afterEach(() => Assets.clearSources());

const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });

/** A graph whose output node has `inputs`. */
const graph = (target: ShaderGraphTarget, inputs: GraphNode["inputs"], nodes: GraphNode[], edges: [string, string][], extra: Partial<ShaderGraph> = {}): ShaderGraph => ({
  ...defaultShaderGraph(),
  target,
  nodes: [node("output", "output", { inputs }), ...nodes],
  edges: edges.map(([from, to]) => ({ from, to })),
  ...extra,
});

const PROPERTIES: ShaderGraph["properties"] = [
  { name: "Gain", type: "float", value: 0.5 },
  { name: "Tint", type: "color", value: "#ff8040" },
  { name: "Sway", type: "vector3", value: [0, 0.25, 0] },
  { name: "Tile", type: "vector2", value: [2, 3] },
  { name: "Map", type: "texture", value: "tex/a.png" },
];
const property = (name: string): GraphNode => node(name, "property", { settings: { property: name } });

/** Nodes the surface targets share: a textured tint, a normal map, the time. */
const SURFACE: GraphNode[] = [property("Tint"), property("Gain"), property("Map"), node("map", "sampleTexture"), node("bumps", "sampleTexture", { settings: { texture: "tex/n.png", type: "normal" } }), node("lit", "multiply"), node("t", "time")];
const SURFACE_EDGES: [string, string][] = [
  ["Map.out", "map.texture"],
  ["map.rgb", "lit.a"],
  ["Tint.out", "lit.b"],
  ["lit.out", "output.baseColor"],
  ["map.a", "output.alpha"],
];
const NORMAL: [string, string] = ["bumps.rgb", "output.normal"];

const MOVED: GraphNode[] = [property("Sway"), node("at", "position"), node("n", "normal", { settings: { space: "object" } }), node("push", "multiply"), node("sum", "add")];
const MOVED_EDGES: [string, string][] = [
  ["n.out", "push.a"],
  ["Gain.out", "push.b"],
  ["push.out", "sum.a"],
  ["Sway.out", "sum.b"],
  ["sum.out", "output.vertexOffset"],
];

const spaces = (type: string): GraphNode[] => ["object", "world", "view"].map((space) => node(`${type}_${space}`, type, { settings: { space } }));
const sum = (id: string, a: string, b: string): { nodes: GraphNode[]; edges: [string, string][] } => ({ nodes: [node(id, "add")], edges: [[a, `${id}.a`], [b, `${id}.b`]] });

/** Every built-in value the vertex stage reads, into the displacement, and every one of the fragment's, into the emission. */
function builtins(): ShaderGraph {
  const sums = [
    sum("v1", "position_object.out", "position_world.out"),
    sum("v2", "position_view.out", "normal_object.out"),
    sum("v3", "normal_world.out", "normal_view.out"),
    sum("v4", "v1.out", "v2.out"),
    sum("v5", "v3.out", "view.out"),
    sum("v6", "v4.out", "v5.out"),
    sum("v7", "v6.out", "wave.out"),
    sum("f1", "v7.out", "color.rgb"),
    sum("f2", "f1.out", "rim.out"),
    sum("f3", "f2.out", "frame.rgb"),
  ];
  return graph(
    "lit",
    {},
    [...spaces("position"), ...spaces("normal"), node("view", "viewDirection"), node("wave", "simpleNoise"), node("color", "particleColor"), node("rim", "fresnel"), node("t", "time"), node("screen", "screenPosition"), node("frame", "combine"), node("cut", "split"), ...sums.flatMap((s) => s.nodes)],
    [["screen.out", "cut.in"], ["cut.r", "frame.r"], ["cut.g", "frame.g"], ["t.time", "frame.b"],...sums.flatMap((s) => s.edges), ["v7.out", "output.vertexOffset"], ["f3.out", "output.emission"]],
  );
}

const compile = (g: ShaderGraph): CompiledShaderGraph => compileShaderGraph(g, { dialect: CORE_DIALECT });

const ASSET_CODE = `// uniforms.uMycoMainLight is only named here
fn lift(p: vec3f) -> f32 {
  return sin(p.x + uniforms.uMycoTime) * uniforms.Gain;
}
fn vertexOffset(v: MycoVertex) -> vec3f {
  return v.normal * lift(v.position);
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let base = textureSample(Map, MapSampler, s.uv) * uniforms.Tint;
  (*out).baseColor = base.rgb;
  (*out).alpha = base.a;
#ifdef KW_FROST
  (*out).roughness = 0.9;
#endif
  (*out).emission = s.viewDir * uniforms.uMycoResolution.x * 0.0;
  (*out).normal = vec3f(0.1, 0.0, 1.0);
}`;
const asset = (code: string, extra: Record<string, unknown> = {}): CompiledShaderGraph =>
  compileShaderAsset(
    parseShaderAsset({ format: "myco.shader@1", target: "lit", properties: PROPERTIES, keywords: [{ name: "FROST" }], wgsl: { code }, ...extra }, "s/frost.shader.json").shader,
    { wgsl: code },
    [],
    CORE_DIALECT,
  );

/** Every name the core's own text has or puts in the code, as a name of the project's: at module scope, a parameter, a local. */
const NAMES_CODE = `struct Params { Gain: f32, plugin: f32 }
struct Material { plugin: vec3f }
const plugin_values = 0.5;
fn plugin_myco_graph(uniforms: Params) -> f32 {
  return uniforms.Gain + uniforms.plugin;
}
fn world_normal(p: vec3f) -> vec3f {
  return p;
}
fn mycoTime() -> f32 {
  return uniforms.uMycoTime * plugin_values;
}
fn tinted(uv: vec2f) -> vec4f {
  let plugin = textureSample(plugin, pluginSampler, uv);
  return plugin * uniforms.Tint * mycoTime();
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  let gain = uniforms.Gain;
  let uniforms = Params(gain * uniforms.Gain, 0.0);
  let own = Material(world_normal(s.normal));
  (*out).baseColor = tinted(s.uv).rgb * uniforms.Gain + own.plugin;
  (*out).alpha = plugin_myco_graph(uniforms);
}`;
const NAMES: ShaderGraph["properties"] = [...PROPERTIES.slice(0, 2), { name: "plugin", type: "texture", value: "" }];
/** Declarations that spell the language's own words, each beside the place that takes the word; and names that only begin as one of the engine's. */
const LANGUAGE_CODE = `const position = 0.5;
const flat = 1.0;
const off = 1.0;
const derivative_uniformity = 1.0;
const function = 1.0;
const read_write = 1.0;
const rgba8unorm = 1.0;
const xy = 1.0;
struct Lane { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32 }
fn saturate(x: f32) -> f32 {
  return clamp(x, 0.0, position);
}
fn stored(t: texture_storage_2d<rgba8unorm, read_write>) -> vec2f {
  return textureLoad(t, vec2i(0)).xy * xy * rgba8unorm * read_write;
}
@diagnostic(off, derivative_uniformity) fn gainΔ(p: ptr<function, f32>) -> f32 {
  *p = *p * function;
  return saturate(*p) * flat * off * derivative_uniformity;
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  var uniformsΔ = uniforms.Gain;
  let sampled = textureSample(sampler, samplerSampler, s.uv);
  (*out).baseColor = sampled.rgb;
  (*out).alpha = gainΔ(&uniformsΔ);
}`;
const LANGUAGE: ShaderGraph["properties"] = [...PROPERTIES.slice(0, 1), { name: "sampler", type: "texture", value: "" }];
/** Built-in functions and a type that the text declares under a keyword alone, or without it alone, and uses with and without. */
const KEYWORD_CODE = `#ifdef KW_FROST
fn saturate(x: f32) -> f32 {
  return clamp(x, 0.1, 0.9);
}
#endif
#if !defined(KW_FROST)
fn fract(x: f32) -> f32 { return x - floor(x); }
#else
fn step(edge: f32, x: f32) -> f32 { return select(0.0, 1.0, x >= edge); }
#endif
#ifdef KW_FROST
fn sign(x: f32) -> f32 { return select(-1.0, 1.0, x > 0.0); }
#else
fn sign(x: f32) -> f32 { return select(1.0, -1.0, x < 0.0); }
#endif
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  (*out).alpha = saturate(uniforms.Gain) * step(0.5, fract(s.uv.x)) * sign(s.uv.y); // saturate, twice
#ifdef KW_FROST
  (*out).roughness = saturate(s.uv.x);
#else
  (*out).roughness = saturate(s.uv.y);
#endif
}`;
/** The same in a Custom Function: ports and locals. */
const NAMES_FUNCTION = `struct_like += uniforms * mycoTime;
let plugin = struct_like;
{
  let uniforms = plugin;
  struct_like += uniforms;
}
struct_like += plugin * sin(uniforms);`;

const PHYSICAL = { ior: 1.4, specularIntensity: 0.8, specularColor: [0.9, 0.8, 0.7], metalness: 0.2 };

/** A graph of every target, and the shapes whose code differs. */
const CASES: Record<string, () => CompiledShaderGraph> = {
  lit: () => compile(graph("lit", { metalness: 0.3 }, [...SURFACE, ...MOVED], [...SURFACE_EDGES, NORMAL, ...MOVED_EDGES, ["Gain.out", "output.roughness"], ["Tint.out", "output.emission"]], { properties: PROPERTIES })),
  unlit: () => compile(graph("unlit", {}, SURFACE, SURFACE_EDGES, { properties: PROPERTIES, surface: "transparent" })),
  physical: () => compile(graph("physical", PHYSICAL, SURFACE, [...SURFACE_EDGES, ["Gain.out", "output.transmission"]], { properties: PROPERTIES })),
  "physical-layers": () => compile(graph("physical", { clearcoat: 1, sheenColor: [1, 0, 0], iridescence: 0.5, anisotropy: 0.5 }, SURFACE, SURFACE_EDGES, { properties: PROPERTIES })),
  hair: () => compile(graph("hair", {}, SURFACE, [...SURFACE_EDGES, NORMAL], { properties: PROPERTIES })),
  skin: () => compile(graph("skin", { translucency: 0.5 }, SURFACE, [...SURFACE_EDGES, NORMAL], { properties: PROPERTIES })),
  eye: () => compile(graph("eye", {}, [...SURFACE, property("Tile"), node("uv", "tilingOffset")], [...SURFACE_EDGES, ["Tile.out", "uv.tiling"], ["uv.out", "output.eyeIrisUv"]], { properties: PROPERTIES })),
  subsurface: () => compile(graph("subsurface", {}, SURFACE, [...SURFACE_EDGES, ["Gain.out", "output.subsurfaceMask"], ["Gain.out", "output.skinThickness"]], { properties: PROPERTIES })),
  decal: () => compile(graph("decal", { baseColorOpacity: 0.5 }, SURFACE, [...SURFACE_EDGES, NORMAL], { properties: PROPERTIES })),
  "sprite-lit": () => compile(graph("sprite-lit", {}, [node("own", "spriteTexture"), node("map", "sampleTexture")], [["own.out", "map.texture"], ["map.rgb", "output.baseColor"], ["map.a", "output.alpha"], ["map.rgb", "output.normal"], ["map.rgba", "output.mask"]])),
  "sprite-unlit": () => compile(graph("sprite-unlit", { alphaClip: 0.2 }, [node("own", "spriteTexture"), node("map", "sampleTexture")], [["own.out", "map.texture"], ["map.rgb", "output.baseColor"], ["map.a", "output.alpha"]])),
  "sprite-custom-lit": () => compile(graph("sprite-custom-lit", {}, [node("light", "lightColor2D")], [["light.out", "output.baseColor"]])),
  builtins: () => compile(builtins()),
  "clip-blended": () => compile(graph("lit", { alphaClip: 0.25 }, SURFACE, SURFACE_EDGES, { properties: PROPERTIES, surface: "transparent" })),
  cutout: () => compile(graph("lit", {}, SURFACE, SURFACE_EDGES, { properties: PROPERTIES, surface: "cutout" })),
  parallax: () => compile(graph("lit", {}, [node("pom", "parallaxOcclusion", { settings: { texture: "tex/h.png" } }), node("map", "sampleTexture", { settings: { texture: "tex/a.png" } })], [["pom.uv", "map.uv"], ["map.rgb", "output.baseColor"]])),
  keywords: () =>
    compile(
      graph("lit", {}, [node("wet", "keyword", { settings: { keyword: "WET" } }), node("look", "keyword", { settings: { keyword: "LOOK" }, inputs: { A: 0.1, B: 0.5, C: 0.9 } })], [["wet.out", "output.metalness"], ["look.out", "output.roughness"]], {
        keywords: [{ name: "WET" }, { name: "LOOK", values: ["A", "B", "C"] }],
      }),
    ),
  function: () =>
    compile(
      graph("lit", {}, [node("fn", "customFunction", { function: { name: "Glow", inputs: [{ name: "a", type: "float" }], outputs: [{ name: "o", type: "vec3" }], wgsl: "o = vec3f(a * sin(uniforms.uMycoTime));" } as never, inputs: { a: 2 } })], [["fn.o", "output.emission"], ["fn.o", "output.vertexOffset"]]),
    ),
  asset: () => asset(ASSET_CODE),
  "names-asset": () => asset(NAMES_CODE, { properties: NAMES }),
  "names-language": () => asset(LANGUAGE_CODE, { properties: LANGUAGE }),
  "names-keyword": () => asset(KEYWORD_CODE),
  // every old name the core has (D22), in both stages: the Rust side composes it into the four templates
  "old-names": () =>
    asset(`fn seen() -> vec3f {
  return (scene.view * scene.vEyePosition).xyz + finalWorld[3].xyz * uniforms.uMycoResolution.x * uniforms.uMycoTime;
}
fn vertexOffset(v: MycoVertex) -> vec3f {
  return seen() * 0.0;
}
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  (*out).baseColor = seen() + fragmentInputs.vPositionW + fragmentInputs.vNormalW;
  (*out).emission = uniforms.uMycoMainLightColor * max(dot(s.normal, normalize(uniforms.uMycoMainLightDir)), 0.0);
}`),
  "main-light": () =>
    compile(graph("lit", {}, [node("way", "mainLightDirection"), node("light", "mainLightColor"), node("facing", "lambert"), node("sum", "multiply")], [["light.out", "sum.a"], ["facing.out", "sum.b"], ["sum.out", "output.emission"], ["way.out", "output.baseColor"]])),
  "names-function": () => {
    const port = (name: string) => ({ name, type: "float" });
    const own = (id: string, inputs: string[], output: string, wgsl: string): GraphNode => node(id, "customFunction", { function: { name: "plugin", inputs: inputs.map(port), outputs: [port(output)], wgsl } as never });
    return compile(
      graph(
        "lit",
        {},
        [property("Gain"), own("names", ["uniforms", "mycoTime"], "struct_like", NAMES_FUNCTION), own("reads", [], "plugin", "plugin = uniforms.uMycoTime;\nlet mycoTime = uniforms.uMycoResolution.x;\nplugin += mycoTime;")],
        [["Gain.out", "names.uniforms"], ["reads.plugin", "names.mycoTime"], ["names.struct_like", "output.roughness"]],
        { properties: PROPERTIES },
      ),
    );
  },
};

/** A placed graph as its golden's text: `//@@` lines, then each slot's code. The Rust test reads the same. */
function golden(c: CompiledShaderGraph): string {
  const p = placeGraph(c);
  expect(p.fault).toBeNull();
  const head = [`//@@ model ${p.model}`, `//@@ keywords ${allKeywordDefines(c.keywords).join(" ")}`.trimEnd(), `//@@ values ${coreValueLayout(c.uniforms).bytes + (p.mainLight ? 32 : 0)}`, ...p.uniforms.map((u) => `//@@ value ${u.name} ${u.type}`), ...p.refused.map((r) => `//@@ refused ${r}`)];
  // A colour made linear differs in a double's last digit between versions of Node: ten decimals are more than an f32 has.
  const wgsl = `${[...head, ...p.code.flatMap((s) => [`//@@ slot ${s.slot}`, s.wgsl])].join("\n")}\n`;
  return wgsl.replace(/\b\d+\.\d{11,}\b/g, (n) => String(Number(Number(n).toFixed(10))));
}

describe("shader graphs in the core frame's slots", () => {
  for (const [name, make] of Object.entries(CASES)) {
    it(`places ${name}`, async () => {
      const c = make();
      // Only the 2D lights, the core has none, are a problem of the graph's own.
      expect(c.problems).toEqual(name === "sprite-custom-lit" ? [expect.stringMatching(/2D light colour .*the render core's frame yet/)] : []);
      await expect(golden(c)).toMatchFileSnapshot(`./graphPlacement/${name}.wgsl`);
    });
  }

  it("covers every target: a golden, or a fog graph's refusal by name", () => {
    const placed = Object.values(CASES).map((make) => make().target);
    expect(SHADER_GRAPH_TARGETS.filter((t) => !placed.includes(t))).toEqual(["fog"]);
    const fog = placeGraph(compile({ ...defaultShaderGraph(), target: "fog" }));
    expect(fog.fault).toMatch(/fog graph.*built-in.*CM5/);
    expect(fog.code).toEqual([]);
  });

  it("names nothing of Babylon's shaders", () => {
    for (const [name, make] of Object.entries(CASES)) expect(placeGraph(make()).code.map((s) => s.wgsl).join("\n").replace(/\/\/.*$/gm, ""), name).not.toMatch(/fragmentInputs|vertexInputs|vertexOutputs|finalWorld|scene\.|uMyco|varying|mycoL2D/);
  });

  it("refuses what it cannot draw by name: a vertex stage's colour, Babylon's names, too much of its own", () => {
    const tinted = compile(graph("lit", {}, [node("c", "particleColor")], [["c.rgb", "output.vertexOffset"]]));
    expect(tinted.problems.join()).toMatch(/Vertex colour.*the render core's frame yet/);

    const body = (line: string): string => `fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  ${line}\n}`;
    expect(placeGraph(asset(body("(*out).alpha = fragmentInputs.vMycoUv.x;"))).fault).toMatch(/"fragmentInputs\.vMycoUv", which is a name of the Babylon renderer's shaders$/);

    // A shader asset declares every property of its own.
    const many = (length: number) => asset(body("(*out).alpha = 1.0;"), { properties: Array.from({ length }, (_, i) => ({ name: `T${i}`, type: "texture", value: "" })) });
    expect([placeGraph(many(6)).fault, placeGraph(many(7)).fault]).toEqual([null, expect.stringMatching(/reads 7 textures; .* has 6/)]);
    const wide = (length: number) => asset(body("(*out).alpha = 1.0;"), { properties: Array.from({ length }, (_, i) => ({ name: `V${i}`, type: "vector4", value: [0, 0, 0, 0] })) });
    expect([placeGraph(wide(64)).fault, placeGraph(wide(65)).fault]).toEqual([null, expect.stringMatching(/take 1040 bytes; .* has 1024/)]);
  });

  it("gives a decal's template alone what a decal asks beside the surface, and refuses what a decal has no place for by name (K83)", () => {
    const decal = (extra: readonly (readonly [string, string])[] = [], nodes: readonly ReturnType<typeof node>[] = []) =>
      placeGraph(compile(graph("decal", { baseColorOpacity: 0.5, decalAo: 0.25 }, [...SURFACE, ...nodes], [...SURFACE_EDGES, ...extra] as never, { properties: PROPERTIES })));
    const block = (p: ReturnType<typeof placeGraph>): string => p.code.find((s) => s.slot === "albedoBlock")!.wgsl;
    const only = (p: ReturnType<typeof placeGraph>): string => /#ifdef TEMPLATE_DECALS\n([^#]*)#endif/.exec(block(p))?.[1] ?? "";
    const plain = decal();
    expect(block(plain)).toMatch(/mOut_decalAo: f32 = 0\.25;[^]*mOut_baseColorOpacity: f32 = 0\.5;/);
    expect(plain.refused).toEqual([]);
    expect(only(plain)).toBe("decal_opacity = clamp(vec3f(mOut_baseColorOpacity, mOut_normalOpacity, mOut_maskOpacity), vec3f(0.0), vec3f(1.0));\nsurface.occlusion = clamp(mOut_decalAo, 0.0, 1.0);\n");
    expect(only(decal([NORMAL as never]))).toContain("decal_has_normal = 1.0;");
    // a graph of another target lays all of itself: no opacity and no occlusion of its own, and nothing of a decal's in another template
    expect(only(placeGraph(CASES.lit()))).toBe("decal_has_normal = 1.0;\n");
    expect(only(placeGraph(CASES.unlit()))).toBe("");
    // light it gives off, and light it reads (ruling R120: the main light is a decal's too)
    expect(decal([["map.rgb", "output.emission"]]).refused).toEqual([expect.stringMatching(/Emission and Emission Opacity .*F23/)]);
    const read = decal([["light.out", "output.metalness"]], [node("light", "mainLightColor")]);
    expect(read.refused).toEqual([]);
    expect(read.uniforms.slice(-2).map((u) => u.name)).toEqual(["mycoMainLightWay", "mycoMainLightShine"]);
  });

  it("reads the main light from the material's block in both stages, and asks for its values only where the code does (R120)", () => {
    const lit = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).emission = uniforms.uMycoMainLightColor;\n}\n";
    const swayed = placeGraph(asset(`${lit}fn vertexOffset(v: MycoVertex) -> vec3f {\n  return uniforms.uMycoMainLightDir;\n}`));
    expect(swayed.fault).toBeNull();
    const text = swayed.code.map((s) => s.wgsl).join("\n");
    expect(text).toContain("return plugin.myco_graph.mycoMainLightWay;");
    expect(text).toContain("(*out).emission = mycoMainLightRadiance();");
    expect(text).toContain("return mycoMainLightToward();");
    expect(text).not.toMatch(/lighting\.|TEMPLATE_COLOUR/);
    expect([swayed.mainLight, swayed.uniforms.map((u) => u.name)]).toEqual([true, ["Gain", "Tint", "Sway", "Tile", "mycoMainLightWay", "mycoMainLightShine"]]);
    const plain = placeGraph(CASES.lit());
    expect(plain.mainLight).toBe(false);
    expect(plain.uniforms.map((u) => u.name)).not.toContain("mycoMainLightWay");
    // the two values count against the block's bytes: 62 vector4 and the light's 32 fill it
    const wide = (length: number) => asset("fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).emission = uniforms.uMycoMainLightColor;\n}", { properties: Array.from({ length }, (_, i) => ({ name: `V${i}`, type: "vector4", value: [0, 0, 0, 0] })) });
    expect([placeGraph(wide(62)).fault, placeGraph(wide(63)).fault]).toEqual([null, expect.stringMatching(/take 1040 bytes; .* has 1024/)]);
  });

  const surfaceOf = (line: string): string => `fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  ${line}\n}`;
  const placedText = (code: string): string => {
    const p = placeGraph(asset(code));
    expect(p.fault).toBeNull();
    return p.code.map((s) => `//@@ ${s.slot}\n${s.wgsl}`).join("\n");
  };
  const slot = (text: string, name: string): string => text.split("//@@ ").find((part) => part.startsWith(`${name}\n`)) ?? "";

  // (each name, what the function that reads it says in its place, and what else the module then has)
  const REWRITTEN: readonly (readonly [string, string, readonly string[]])[] = [
    ["uniforms.uMycoTime", "mycoTime()", ["fn mycoTime() -> f32"]],
    ["uniforms.uMycoResolution", "mycoResolution()", ["return view.size;"]],
    ["scene.view", "mycoViewMatrix()", ["return view.view;"]],
    ["scene.vEyePosition", "vec4f(mycoEye(), -1.0)", ["return view.eye.xyz;"]],
    ["fragmentInputs.vPositionW", "mycoOldPosW", ["var<private> mycoOldPosW: vec3f;"]],
    ["fragmentInputs.vNormalW", "mycoOldNormalW", ["var<private> mycoOldNormalW: vec3f;"]],
    ["finalWorld", "mycoOldWorld", ["var<private> mycoOldWorld: mat4x4f;", "fn mycoWorldMatrix(instance: u32) -> mat4x4f"]],
  ];
  for (const [old, core, module] of REWRITTEN) {
    it(`writes the old renderer's ${old} as the core has it (D22)`, () => {
      const text = placedText(`fn read() {\n  let v = ${old}; // ${old}\n}\n${surfaceOf("read();")}`);
      expect(text).toContain(`let v = ${core}; // ${old}`);
      for (const part of module) expect(text).toContain(part);
    });
  }

  it("fills what stands for the old names where their code runs: the surface's before its code, the matrix before the vertex's (D22)", () => {
    const code = `fn vertexOffset(v: MycoVertex) -> vec3f { return finalWorld[1].xyz; }\n${surfaceOf("(*out).baseColor = fragmentInputs.vPositionW + fragmentInputs.vNormalW;")}`;
    const text = placedText(code);
    expect(slot(text, "vertex.position")).toMatch(/^vertex\.position\nmycoOldWorld = mycoWorldMatrix\(vertex\.instance\);\nlet mycoOffset/);
    expect(slot(text, "albedoBlock")).toMatch(/^albedoBlock\nmycoOldPosW = surface\.pos_w;\nmycoOldNormalW = surface\.normal_w;\nvar mycoS/);
    expect(text.match(/fn mycoWorldMatrix\(/g)).toHaveLength(1);
    expect(placedText(surfaceOf("(*out).alpha = 1.0;"))).not.toContain("mycoOld");
  });

  it("rewrites two names on a line, in a Custom Function too, and leaves a comment's and a project's own (D22)", () => {
    const fn = { name: "Old", inputs: [], outputs: [{ name: "o", type: "vec3" }], wgsl: "/* scene.view */\no = fragmentInputs.vPositionW + (scene.view * finalWorld)[3].xyz;" };
    const p = placeGraph(compile(graph("lit", {}, [node("fn", "customFunction", { function: fn as never })], [["fn.o", "output.emission"]])));
    expect(p.fault).toBeNull();
    const text = p.code.map((s) => s.wgsl).join("\n");
    expect(text).toContain("/* scene.view */\no = mycoOldPosW + (mycoViewMatrix() * mycoOldWorld)[3].xyz;");
    expect(placedText(`var<private> finalWorld: f32;\nvar<private> mycoEye: vec4f;\n${surfaceOf("(*out).alpha = finalWorld * scene.vEyePosition.w * mycoEye.x;")}`)).toContain("(*out).alpha = mycoOwn_finalWorld * vec4f(mycoEye(), -1.0).w * mycoOwn_mycoEye.x;");
  });

  it("refuses an old name the core has nothing for by name, and says where it stands (D22)", () => {
    const fault = placeGraph(asset(surfaceOf("(*out).alpha = scene.ambient + finalWorld[0].x;")), [{ name: "scene.ambient", at: "s/frost.wgsl:2", rewritten: false }]).fault;
    expect(fault).toBe(`its WGSL reads "scene.ambient" at s/frost.wgsl:2, which is a name of the Babylon renderer's shaders`);
  });

  it("reads a normal map in the derivatives' frame for a mesh without tangents among ones that have them, where the kind hands its own (K33)", () => {
    // The lines of the graph's normal that a variant with `defines` keeps, as the composer reads a slot's text: by the
    // defines it is given alone, `KIND_OWN_TANGENT` among them for a kind that hands its own tangents.
    const text = placeGraph(CASES.lit()).code.find((s) => s.slot === "vertex.definitions")!.wgsl;
    const from = text.indexOf("fn mycoGraphNormal("), to = text.indexOf("\n}", from);
    const kept = (...defines: string[]): string => {
      let out = "";
      for (let at = from; at < to; at = text.indexOf("\n", at) + 1) {
        const line = text.slice(at, text.indexOf("\n", at));
        if (!line.startsWith("#") && mayKeep(text, at, (name) => (defines.includes(name) ? 1 : null))) out += `${line.trim()}\n`;
      }
      return out;
    };
    const fallback = "let screen = mycoTangentFrame(pos, n, uv);\nreturn select(mycoMeshNormal(n, tangent, across, mapped), mycoFaceNormal(screen * mapped), dot(tangent.xyz, tangent.xyz) == 0.0);\n";
    for (const sides of [[], ["TWO_SIDED"]]) {
      const lines = kept("NORMAL", "TANGENT", "KIND_VERTEX", "KIND_OWN_TANGENT", ...sides);
      expect(lines).toContain(fallback);
      expect(lines).not.toMatch(/\bif\b/); // (derivatives need uniform control flow, which naga does not check)
    }
    // a mesh that binds its own tangent stream takes no derivative for it, nor does a kind that binds it (a skin's)
    for (const kind of [[], ["KIND_VERTEX"]]) {
      expect(kept("NORMAL", "TANGENT", ...kind)).toMatch(/\{\nlet across = vec3f\(0\.0\);\nreturn mycoMeshNormal\(n, tangent, across, mapped\);\n$/);
    }
  });

  describe("a fragment's value read by vertex code, which Babylon does not compile (T-o)", () => {
    const REFUSED = (names: string): RegExp => new RegExp(`its vertex code reads ${names}.*only the surface`);
    const offset = (body: string): string => `fn vertexOffset(v: MycoVertex) -> vec3f {\n${body}\n}\n`;

    it("refuses it by its name and place: in the entry function, and in one that function calls", () => {
      const own = surfaceOf("(*out).alpha = 1.0;");
      expect(placeGraph(asset(offset("  return fragmentInputs.vNormalW;") + own), [{ name: "fragmentInputs.vNormalW", at: "s/wave.wgsl:2", rewritten: true }]).fault).toMatch(REFUSED(`"fragmentInputs.vNormalW" at s/wave.wgsl:2`));
      const reach = "fn deep() -> vec3f { return fragmentInputs.vPositionW; }\nfn push() -> vec3f { return deep(); }\n";
      expect(placeGraph(asset(reach + offset("  return push();") + own)).fault).toMatch(REFUSED(`"fragmentInputs.vPositionW"`));
    });

    it("refuses it in a Custom Function that feeds the vertex offset", () => {
      const fn = { name: "Old", inputs: [], outputs: [{ name: "o", type: "vec3" }], wgsl: "o = fragmentInputs.vNormalW;" };
      const drawn = (into: string) => placeGraph(compile(graph("lit", {}, [node("fn", "customFunction", { function: fn as never })], [["fn.o", into]]))).fault;
      expect(drawn("output.vertexOffset")).toMatch(REFUSED(`"fragmentInputs.vNormalW"`));
      expect(drawn("output.emission")).toBeNull();
    });

    it("leaves a function only the surface calls, a comment, a name of the project's own, and what a keyword may leave out", () => {
      const seen = "fn seen() -> vec3f { return fragmentInputs.vPositionW; }\n";
      const lit = surfaceOf("(*out).baseColor = seen();");
      expect(placeGraph(asset(seen + offset("  // seen() of fragmentInputs.vPositionW\n  let seen = v.position;\n  return seen;") + lit)).fault).toBeNull();
      expect(placeGraph(asset(seen + offset("#ifdef MYCO_KEYWORD_WET\n  return seen();\n#endif\n  return vec3f(0.0);") + lit)).fault).toBeNull();
    });
  });

  it("lays out the parameters of every sample's shader asset and graph as Babylon's compile has them (D22)", () => {
    const files = import.meta.glob<string>("../../../../../samples/*/shaders/*", { query: "?raw", import: "default", eager: true });
    const project: Record<string, string> = {};
    for (const [path, text] of Object.entries(files)) project[path.slice(path.indexOf("shaders/"))] = text;
    Assets.addSource(Assets.fromObject(Object.fromEntries(Object.entries(project).map(([path, text]) => [path, path.endsWith(".json") ? JSON.parse(text) : text]))));
    const made = Object.keys(project).filter((path) => /\.(shader|shadergraph)\.json$/.test(path));
    expect(made.length).toBeGreaterThanOrEqual(5);
    for (const path of made) {
      const raw = JSON.parse(project[path]!);
      const layout = (dialect?: typeof CORE_DIALECT) => {
        const c = path.endsWith(".shader.json")
          ? compileShaderAsset(parseShaderAsset(raw, path).shader, { wgsl: project[path.replace(".shader.json", ".wgsl")] }, [], dialect)
          : compileShaderGraph(parseShaderGraph(raw, path).graph, { dialect });
        return coreValueLayout(c.uniforms);
      };
      expect(layout(CORE_DIALECT), path).toEqual(layout());
    }
  });

  it("lays numbers out as WGSL's uniform layout does", () => {
    const u = (name: string, type: "float" | "vec2" | "vec3" | "vec4" | "sampler2D") => ({ name, type, value: 0 });
    const { values, bytes } = coreValueLayout([u("a", "float"), u("t", "sampler2D"), u("b", "vec3"), u("c", "float"), u("d", "vec2"), u("e", "vec4"), u("f", "float")]);
    expect(values.map((v) => [v.uniform.name, v.offset])).toEqual([["a", 0], ["b", 16], ["c", 28], ["d", 32], ["e", 48], ["f", 64]]);
    expect(bytes).toBe(80);
    expect(coreValueLayout([u("t", "sampler2D")])).toEqual({ values: [], bytes: 0 });
  });

  it("knows the alpha clip that is one value for the whole material: a float property's, or the output's own number", () => {
    const clipped = (edges: [string, string][], alphaClip = 0) => compile(graph("lit", { alphaClip }, [...SURFACE, node("half", "multiply")], [...SURFACE_EDGES, ...edges], { properties: PROPERTIES })).fragment.alphaClipValue;
    expect(clipped([["Gain.out", "output.alphaClip"]])).toMatch(/^uP\d+_Gain$/);
    expect(clipped([], 0.25)).toBe(0.25);
    expect(clipped([["Gain.out", "half.a"], ["map.a", "half.b"], ["half.out", "output.alphaClip"]])).toBeNull();
  });

  it("reads a property by `uniforms.<Name>` where the composer declares it, and leaves a struct's own member of that name", () => {
    const placed = placeGraph(asset("struct Box { uniforms: f32 }\nfn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  var box: Box;\n  box.uniforms = uniforms . Gain;\n  let all = uniforms;\n  (*out).alpha = box.uniforms * all.Gain;\n}"));
    const text = placed.code.map((s) => s.wgsl).join("\n");
    expect(placed.fault).toBeNull();
    for (const line of ["{ uniforms: f32 }", "box.uniforms = plugin.myco_graph . Gain;", "let all = plugin.myco_graph;", "(*out).alpha = box.uniforms * all.Gain;"]) expect(text).toContain(line);
    expect(text).not.toContain("@binding(9)");
    expect(placed.uniforms).toContainEqual({ name: "Gain", type: "f32" });
  });

  it("leaves a parameter or a local named `uniforms` to the function that has it", () => {
    const text = placeGraph(asset(NAMES_CODE, { properties: NAMES })).code[0].wgsl;
    const lines = ["return uniforms.Gain + uniforms.plugin;", "let gain = plugin.myco_graph.Gain;", "(gain * plugin.myco_graph.Gain, 0.0);", "* uniforms.Gain + own.plugin;"];
    for (const line of lines) expect(text).toContain(line);
  });

  it("has no two declarations of one name in a module, and hides none of the composer's", () => {
    const module = placeGraph(asset(NAMES_CODE, { properties: NAMES })).code[0].wgsl;
    for (const name of ["plugin", "plugin_values", "plugin_myco_graph", "Material", "world_normal", "pluginSampler"]) expect(module).not.toMatch(new RegExp(`(struct|fn|const|let|var(<\\w+>)?) ${name}\\b`));
    expect(module.match(/fn mycoTime\(/g)).toHaveLength(1);
    // the properties it names are read where the composer has them, under a local of the block's name too
    expect(module).toContain("* plugin.myco_graph.Tint * ");
  });

  it("renames what an asset declares, and no word of the language's spelt the same, in its own code and in its textures' bindings", () => {
    const module = placeGraph(asset(LANGUAGE_CODE, { properties: LANGUAGE })).code[0].wgsl;
    for (const kept of [
      "struct mycoOwn_Lane { @builtin(position) at: vec4f, @location(0) @interpolate(flat) id: u32 }",
      "texture_storage_2d<rgba8unorm, read_write>) -> vec2f",
      ".xy * mycoOwn_xy * mycoOwn_rgba8unorm * mycoOwn_read_write;",
      "@diagnostic(off, derivative_uniformity) fn mycoOwn_gainΔ(p: ptr<function, f32>)",
      "return mycoOwn_saturate(*p) * mycoOwn_flat * mycoOwn_off * mycoOwn_derivative_uniformity;",
      "var uniformsΔ = plugin.myco_graph.Gain;",
      "var mycoOwn_sampler: texture_2d<f32>;",
      "var mycoOwn_samplerSampler: sampler;",
    ]) expect(module).toContain(kept);
    // a property named as a type its own bindings are written with
    const typed = placeGraph(asset("fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = textureSample(f32, f32Sampler, s.uv).rgb;\n}", { properties: [{ name: "f32", type: "texture", value: "" }] })).code[0].wgsl;
    expect(typed).toContain("var mycoOwn_f32: texture_2d<f32>;");
    expect(typed).toContain("textureSample(mycoOwn_f32, mycoOwn_f32Sampler, s.uv)");
  });

  it("calls the language's function where the keywords leave out the text's own of its name (B13)", () => {
    const module = placeGraph(asset(KEYWORD_CODE)).code[0].wgsl;
    expect(module).toContain("#ifdef KW_FROST\nfn mycoOwn_saturate(x: f32)");
    // a use the keyword decides is written as it is with it; the others ask
    expect(module).toContain("#ifdef KW_FROST\n  (*out).roughness = mycoOwn_saturate(s.uv.x);\n#else\n  (*out).roughness = saturate(s.uv.y);\n#endif");
    expect(module).toContain("(*out).alpha = \n#if defined(KW_FROST)\nmycoOwn_saturate\n#else\nsaturate\n#endif\n(plugin.myco_graph.Gain)");
    expect(module).toContain("#if !(defined(KW_FROST))\nmycoOwn_fract\n#else\nfract\n#endif\n");
    // declared by every branch: always the text's own
    expect(module).toContain("* mycoOwn_sign(s.uv.y); // saturate, twice");
  });

  it("refuses a `uniforms` declared at module scope in a conditional's branch with the keywords that keep the branch alone (B8)", () => {
    const surface = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).alpha = uniforms.Gain;\n}";
    const placed = (before: string) => placeGraph(asset(`${before}\n${surface}`));
    const declared = "struct Box { Gain: f32 }\nvar<private> uniforms: Box;";
    const on = new Set(["KW_FROST"]), off = new Set<string>();
    const faults = (before: string): boolean[] => {
      const p = placed(before);
      expect(p.fault).toBeNull();
      // what draws reads the properties
      expect(p.code[0]!.wgsl).toContain("(*out).alpha = plugin.myco_graph.Gain;");
      return [off, on].map((keywords) => p.faultWith(keywords) !== null);
    };
    expect(faults(`#ifdef KW_FROST\n${declared}\n#endif`)).toEqual([false, true]);
    expect(faults(`#ifndef KW_FROST\n${declared}\n#endif`)).toEqual([true, false]);
    expect(faults(`#if defined(KW_FROST) && !defined(KW_GONE)\n${declared}\n#endif`)).toEqual([false, true]);
    // a define the placement knows nothing of may be there
    expect(faults(`#if defined(TWO_SIDED)\n${declared}\n#endif`)).toEqual([true, true]);
    expect(placed(`#ifdef KW_FROST\n${declared}\n#endif`).faultWith(on)).toMatch(/declares "uniforms" at module scope.*KW_FROST.*rename it/);
    expect(placeGraph(asset(ASSET_CODE)).faultWith(on)).toBeNull();
  });

  it("refuses by name a `uniforms` that no reading makes right: one at module scope, one under a keyword alone", () => {
    const body = (lines: string, before = ""): string => `${before}fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n${lines}\n}`;
    const reads = "  (*out).alpha = uniforms.Gain;";
    expect(placeGraph(asset(body(reads, "// uniforms\nstruct P { Gain: f32 }\nvar<private> uniforms: P;\n"))).fault).toMatch(/declares "uniforms" at module scope.*rename it/);
    expect(placeGraph(asset(body(reads), { properties: [...PROPERTIES, { name: "uniforms", type: "texture", value: "" }] })).fault).toMatch(/declares "uniforms" at module scope/);
    expect(placeGraph(asset(body(`#ifdef KW_FROST\n  let uniforms = s;\n#endif\n${reads}`))).fault).toMatch(/"uniforms" under a keyword.*rename/);
    // a name of Babylon's is only that where the project declares none of its own
    expect(placeGraph(asset(body("  (*out).alpha = lit(s);", "fn lit(scene: MycoSurfaceInput) -> f32 { return scene.uv.x; }\n"))).fault).toBeNull();
  });
});
