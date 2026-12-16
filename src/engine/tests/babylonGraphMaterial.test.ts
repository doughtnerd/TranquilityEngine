// ADR 0075 stage 4: shader graph materials on the Babylon backend — where the plugin puts a graph's
// WGSL in Babylon's PBR shaders, its uniforms and textures, and property overrides (ADR 0049).
// Headless on Babylon's NullEngine with a hand-made compiled graph, so it doesn't depend on the compiler.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGraphMaterial, type GraphShared } from "../render/babylon/graphMaterial";
import { shadowMoves } from "../render/babylon/movingShadows";
import { cloneMaterial } from "../render/babylon/materialClone";
import { graphCode, graphPlugins, graphShaders } from "./graphPluginCode";
import { nullEngine, shaderText } from "./pbrShaderSource";
import { MIP_BIAS_UNIFORM, registerMipBias, unregisterMipBias } from "../render/babylon/mipBias";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { defaultShaderGraph } from "../scene/shaderGraph";
import type { CompiledShaderGraph } from "../render/shaderGraph/compile";

function compiled(overrides: Partial<CompiledShaderGraph> = {}): CompiledShaderGraph {
  return {
    language: "wgsl",
    target: "lit",
    surface: "opaque",
    doubleSided: false,
    vertex: { declarations: "varying vMycoUv: vec2f;", body: "var n1: f32 = 1.0;", offset: "vec3f(0.0, n1, 0.0)", varyings: "vertexOutputs.vMycoUv = mycoVUv;" },
    fragment: {
      declarations: "varying vMycoUv: vec2f;\nvar tex1: texture_2d<f32>;\nvar tex1Sampler: sampler;",
      body: "var n2: vec4f = uniforms.uTint;",
      baseColor: "n2.rgb",
      alpha: "n2.a",
      metalness: "0.25",
      roughness: "0.75",
      emission: "vec3f(0.0)",
      normal: null,
      physical: null,
      alphaClip: "0.5",
    },
    uniforms: [
      { name: "uTint", type: "vec4", property: "Tint", propertyType: "color", value: "#ff0000" },
      { name: "uSpeed", type: "float", property: "Speed", propertyType: "float", value: 2 },
      { name: "tex1", type: "sampler2D", value: "" },
    ],
    problems: [],
    nodeProblems: {},
    portTypes: {},
    dynamicTypes: {},
    dependencies: [],
    usesShaderLevel: false,
    key: "abc123",
    ...overrides,
  } as CompiledShaderGraph;
}

describe("shader graph materials on Babylon (ADR 0075 stage 4)", () => {
  let engine: NullEngine;
  let scene: Scene;
  const shared: GraphShared = { time: 0, resolution: [1, 1] };
  const noTextures = () => Promise.reject(new Error("no textures in tests"));

  beforeEach(() => {
    engine = nullEngine("glsl");
    scene = new Scene(engine);
  });
  /** From here on the test's materials are WGSL, so the graph plugin attaches (NullEngine materials are otherwise GLSL); nothing draws. */
  const asWebGPU = () => {
    scene.dispose();
    engine.dispose();
    engine = nullEngine("wgsl");
    scene = new Scene(engine);
  };
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("puts the vertex code before the world position, with the graph's inputs and offset", async () => {
    const src = (await graphShaders(compiled())).main.vertex;
    expect(src).toContain("varying vMycoUv");
    expect(src).toContain("let mycoVUv: vec2f");
    const worldPos = src.indexOf("var worldPos: vec4f = finalWorld * vec4f(positionUpdated, 1.0);");
    expect(src.indexOf("var n1")).toBeGreaterThan(-1);
    expect(src.indexOf("var n1")).toBeLessThan(worldPos);
    expect(src.indexOf("positionUpdated = positionUpdated + (vec3f(0.0, n1, 0.0));")).toBeLessThan(worldPos);
    expect(src.indexOf("vertexOutputs.vMycoUv = mycoVUv;")).toBeGreaterThan(worldPos);
  });

  it("sets the surface from the fragment code: albedo, alpha, clip, metallic, roughness, emission", async () => {
    const code = graphCode(compiled(), "fragment");
    expect(code.CUSTOM_FRAGMENT_MAIN_BEGIN).toBe("var n2: vec4f = uniforms.uTint;");
    expect(code.CUSTOM_FRAGMENT_UPDATE_ALPHA).toContain("surfaceAlbedo = n2.rgb;");
    // The clip is a cut-out edge at the graph's threshold (ADR 0760 §2, graphCutout.test.ts).
    expect(code.CUSTOM_FRAGMENT_UPDATE_ALPHA).toContain("mycoCutoutAt = 0.5;");
    expect(code.CUSTOM_FRAGMENT_UPDATE_ALPHA).toContain("if (alpha < mycoCutoutCut) { discard; }");
    expect((await graphShaders(compiled())).main.fragment).toContain("reflectivityBlock(vec4f(0.25, 0.75, uniforms.vReflectivityColor.zw)");
    expect(code.CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION).toBe("finalEmissive = vec3f(0.0);");
  });

  it("draws an unlit graph's colour directly, without the lit hooks", async () => {
    const m = createGraphMaterial(scene, "g", compiled({ target: "unlit" }), {}, shared, noTextures);
    expect(m.material.unlit).toBe(true);
    const code = graphCode(compiled({ target: "unlit" }), "fragment");
    expect((await graphShaders(compiled({ target: "unlit" }))).main.fragment).not.toContain("vec4f(0.25, 0.75, uniforms.vReflectivityColor.zw)");
    expect(code.CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION).toBeUndefined();
  });

  it("biases its fragment samples with the mip-bias plugin's define and uniform, and samples plainly without it (ADR 0780 §1.5)", async () => {
    const textured = compileShaderGraph({
      ...defaultShaderGraph(),
      nodes: [...defaultShaderGraph().nodes, { id: "a", type: "sampleTexture", position: [0, 0], settings: { texture: "asset:a.png" } }],
      edges: [{ from: "a.rgb", to: "output.baseColor" }],
    });
    expect(textured.problems).toEqual([]);
    registerMipBias();
    try {
      const { fragment, defines } = (await graphShaders(textured)).main;
      expect(defines).toMatch(/#define MYCO_MIP_BIAS\b/);
      expect(fragment).toContain(`textureSampleBias(t, s, uv, uniforms.${MIP_BIAS_UNIFORM})`);
      expect(fragment).toMatch(new RegExp(`\\b${MIP_BIAS_UNIFORM}\\s*:\\s*f32`)); // the plugin's uniform is declared beside it
      expect(fragment).toContain("mycoGraphSample(uTex0, uTex0Sampler, fragmentInputs.vMycoUv)");
    } finally {
      unregisterMipBias();
    }
    // Without the plugin (a material made before it, or a host that never registers it) the define is off: a plain sample.
    expect((await graphShaders(textured)).main.defines).not.toMatch(/MYCO_MIP_BIAS/);
  });

  it("leaves the plugin off a GLSL material (the WebGL2 fallback draws plain PBR) instead of throwing", () => {
    const m = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures); // NullEngine materials are GLSL
    expect(m.material.pluginManager?.getPlugin("MycoGraph") ?? null).toBeNull();
  });

  it("registers its uniforms with the shared time and resolution, and gives each texture slot a texture", () => {
    expect((graphPlugins(compiled()).main!.getUniforms() as { ubo: { name: string }[] }).ubo.map((u) => u.name)).toEqual(["uMycoTime", "uMycoResolution", "uMycoMainLightDir", "uMycoMainLightColor", "uTint", "uSpeed"]);
    const m = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures);
    expect(m.state.textures.has("tex1")).toBe(true); // white until a texture loads
  });

  it("takes property values from the material, over the graph's defaults, and changes them without recompiling (ADR 0049)", () => {
    const m = createGraphMaterial(scene, "g", compiled(), { Speed: 5 }, shared, noTextures);
    const p = m.state;
    expect(p.numbers.get("uSpeed")).toEqual([5]);
    expect(p.numbers.get("uTint")).toEqual([1, 0, 0, 1]); // #ff0000, linear
    m.setProperties({ Tint: "#000000" });
    expect(p.numbers.get("uTint")).toEqual([0, 0, 0, 1]);
    expect(p.numbers.get("uSpeed")).toEqual([2]); // back to the graph's default
  });

  it("asks for the mesh's UVs when the graph reads them, even with no texture (the ripple preview drew flat)", () => {
    asWebGPU();
    const noTexture = { uniforms: [], fragment: { ...compiled().fragment, declarations: "varying vMycoUv: vec2f;" } };
    const reads = compiled({ ...noTexture, vertex: { ...compiled().vertex, offset: null } });
    const ignores = compiled({ ...noTexture, key: "def456", vertex: { declarations: "", body: "", offset: null, varyings: "" } });
    const uv1 = (c: CompiledShaderGraph) => {
      const mesh = CreatePlane(`p${c.key}`, { size: 1 }, scene); // has UVs
      mesh.material = createGraphMaterial(scene, "g", c, {}, shared, noTextures).material;
      mesh.material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
      return (mesh.subMeshes[0].materialDefines as unknown as Record<string, unknown> | null)?.UV1;
    };
    expect(uv1(reads)).toBe(true);
    expect(uv1(ignores)).toBe(false);
  });

  it("defines mycoVColor from the vertex and instance colours (white without) only when the graph reads it", () => {
    const reads = compiled({ vertex: { ...compiled().vertex, body: "var c: vec4f = mycoVColor;" }, fragment: { ...compiled().fragment, body: "var n2: vec4f = mycoVColor;" } });
    const f = graphCode(reads, "fragment").CUSTOM_FRAGMENT_MAIN_BEGIN;
    expect(f).toContain("let mycoVColor: vec4f = fragmentInputs.vColor;");
    expect(f).toContain("#else\nlet mycoVColor: vec4f = vec4f(1.0);");
    expect(f.indexOf("mycoVColor: vec4f")).toBeLessThan(f.indexOf("var n2"));
    const v = Object.values(graphCode(reads, "vertex")).join("\n");
    expect(v).toContain("mycoVColor = mycoVColor * vertexInputs.color;");
    expect(v).toContain("mycoVColor = mycoVColor * vertexInputs.instanceColor;");
    expect(v.indexOf("var mycoVColor")).toBeLessThan(v.indexOf("var c: vec4f"));
    expect(graphCode(compiled(), "fragment").CUSTOM_FRAGMENT_MAIN_BEGIN).not.toContain("mycoVColor");
    expect(Object.values(graphCode(compiled(), "vertex")).join("\n")).not.toContain("mycoVColor");
  });

  it("is given vertex colours by meshes that have them (instance colours: see babylonParticles), with the graph material", () => {
    asWebGPU();
    const m = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures).material;
    const defines = (mesh: ReturnType<typeof CreatePlane>) => {
      mesh.material = m;
      m.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
      return mesh.subMeshes[0].materialDefines as unknown as Record<string, unknown>;
    };
    const quads = CreatePlane("q", { size: 1 }, scene);
    quads.setVerticesData("color", new Float32Array(16).fill(1), false, 4);
    expect(defines(quads).VERTEXCOLOR).toBe(true);
    expect(defines(CreatePlane("plain", { size: 1 }, scene)).VERTEXCOLOR).toBeFalsy();
  });

  it("keeps its graph on a copy (a terrain detail's), sharing the material's values", async () => {
    asWebGPU();
    const m = createGraphMaterial(scene, "g", compiled(), { Speed: 5 }, shared, noTextures);
    const made = cloneMaterial(m.material, "copy")!;
    const copy = made.material;
    expect(copy).not.toBe(m.material);
    expect(copy.pluginManager?.getPlugin("MycoGraph")).toBeTruthy();
    expect((await shaderText(copy)).vertex).toContain("positionUpdated = positionUpdated + (vec3f(0.0, n1, 0.0));");
    // The copy reads the original's values: a property change reaches both.
    m.setProperties({ Speed: 7 });
    expect(m.state.numbers.get("uSpeed")).toEqual([7]);
    made.dispose();
    m.dispose();
  });

  describe("shadows follow the vertex offset", () => {
    const plugin = (m: PBRMaterial) =>
      m.pluginManager?.getPlugin("MycoGraph") as unknown as { getCustomCode(t: string, l: ShaderLanguage): Record<string, string> | null } | null;

    it("gives a graph with an offset a standalone shadow-depth wrapper whose material runs the graph's vertex code", async () => {
      asWebGPU();
      const m = createGraphMaterial(scene, "g", compiled({ fragment: { ...compiled().fragment, alphaClip: null } }), {}, shared, noTextures);
      const wrapper = m.material.shadowDepthWrapper!;
      expect(wrapper).not.toBeNull();
      expect(wrapper.standalone).toBe(true);
      const depth = wrapper.baseMaterial as PBRMaterial;
      expect(depth).not.toBe(m.material);
      expect(depth.unlit).toBe(true);
      const vertex = plugin(depth)!.getCustomCode("vertex", ShaderLanguage.WGSL)!;
      expect(vertex.CUSTOM_VERTEX_DEFINITIONS).toContain("varying vMycoUv");
      expect((await shaderText(depth)).vertex).toContain("positionUpdated = positionUpdated + (vec3f(0.0, n1, 0.0));");
      // No surface code in the shadow pass: only the declarations.
      const fragment = plugin(depth)!.getCustomCode("fragment", ShaderLanguage.WGSL)!;
      expect(Object.keys(fragment)).toEqual(["CUSTOM_FRAGMENT_DEFINITIONS"]);
      expect(fragment.CUSTOM_FRAGMENT_DEFINITIONS).toContain("var tex1: texture_2d<f32>;");
      // Its own define: Babylon caches effects by defines, so it never shares the drawing material's program.
      const graphDefines = async (material: PBRMaterial) => (await shaderText(material)).defines.match(/\bMYCO_GRAPH\w*/g);
      expect(await graphDefines(depth)).toEqual(["MYCO_GRAPH_DEPTH_abc123"]);
      expect(await graphDefines(m.material)).toEqual(["MYCO_GRAPH_abc123"]);
      m.dispose();
      expect(scene.materials.includes(depth)).toBe(false);
    });

    it("leaves graphs without an offset or a clip, and the WebGL2 fallback, to Babylon's own shadow shader", () => {
      const glsl = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures);
      expect(glsl.material.shadowDepthWrapper).toBeNull();
      asWebGPU();
      const still = createGraphMaterial(scene, "g", compiled({ vertex: { ...compiled().vertex, offset: null }, fragment: { ...compiled().fragment, alphaClip: null } }), {}, shared, noTextures);
      expect(plugin(still.material)).not.toBeNull();
      expect(still.material.shadowDepthWrapper).toBeNull();
      // A transparent graph without `depthPrepass` casts no shadow at all (ADR 0779 §4): nothing to draw it with.
      const blended = createGraphMaterial(scene, "g", compiled({ surface: "transparent", vertex: { ...compiled().vertex, offset: null } }), {}, shared, noTextures);
      expect(blended.material.shadowDepthWrapper).toBeNull();
      // 2D art casts none either.
      const sprite = createGraphMaterial(scene, "g", compiled({ target: "sprite-unlit", vertex: { ...compiled().vertex, offset: null } } as Partial<CompiledShaderGraph>), {}, shared, noTextures);
      expect(sprite.material.shadowDepthWrapper).toBeNull();
    });

    /**
     * The fragment Babylon's shadow generator compiles for `m`'s first submesh through its wrapper (ADR 0779 M1 wave 3):
     * the depth material's own shader, with Babylon's shadow-map code spliced in.
     */
    const shadowFragment = async (m: { material: PBRMaterial }): Promise<string> => {
      const wrapper = m.material.shadowDepthWrapper!;
      const depth = wrapper.baseMaterial;
      const subMesh = CreatePlane("p", { size: 1 }, scene).subMeshes[0];
      for (let tries = 0; !depth.isReadyForSubMesh(subMesh.getMesh(), subMesh); tries++) {
        if (tries >= 200) throw new Error("the depth material never became ready");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      let fragment = "";
      const create = engine.createEffect.bind(engine);
      const spy = vi.spyOn(engine, "createEffect").mockImplementation(((source: { fragmentSource: string }, ...rest: unknown[]) => {
        fragment = source.fragmentSource;
        return (create as (...args: unknown[]) => unknown)(source, ...rest);
      }) as never);
      wrapper.isReadyForSubMesh(subMesh, ["#define SM_FLOAT 1", "#define SM_SOFTTRANSPARENTSHADOW 0"], { getShadowMap: () => ({}) } as never, false, 1);
      spy.mockRestore();
      return fragment;
    };

    // ADR 0779 M1 wave 3 (the audit's "graph clip in shadow maps"): Babylon's own shadow shader reads only an albedo
    // texture's alpha, which a graph never sets, so a clipped graph cast a solid shadow (a leaf card cast a square).
    it("draws a clipped graph's shadow with its own alpha and the plain clip, before Babylon's shadow-map code (WGSL)", async () => {
      asWebGPU();
      const m = createGraphMaterial(scene, "g", compiled({ vertex: { ...compiled().vertex, offset: null } }), {}, shared, noTextures);
      expect(m.material.shadowDepthWrapper).not.toBeNull();
      const depth = m.material.shadowDepthWrapper!.baseMaterial as PBRMaterial;
      const text = (await shaderText(depth)).fragment;
      expect(text).toContain("var n2: vec4f = uniforms.uTint;");
      expect(text).toContain("alpha = n2.a;\nif (alpha < 0.5) { discard; }");
      // The plain test (ADR 0779 §3), not the colour pass's hashed or coverage edge, and no lighting code of the graph's.
      expect(text).not.toContain("mycoCutoutCut");
      expect(text).not.toContain("finalEmissive = vec3f(0.0);");
      const fragment = await shadowFragment(m);
      const clip = fragment.indexOf("if (alpha < 0.5) { discard; }");
      expect(clip).toBeGreaterThan(-1);
      expect(fragment.indexOf("shadowMapFragment")).toBeGreaterThan(clip);
    });

    it("draws a clipped shader asset's shadow with its own alpha and the plain clip (GLSL, WebGL2)", async () => {
      const glsl = {
        vertex: { declarations: "varying vec2 vMycoUv;", body: "float n1 = 1.0;", offset: null, varyings: "vMycoUv = mycoVUv;" },
        fragment: { declarations: "varying vec2 vMycoUv;", body: "vec4 n2 = uTint;", baseColor: "n2.rgb", alpha: "n2.a", metalness: null, roughness: null, emission: null, normal: null, physical: null, alphaClip: "0.5" },
      };
      const m = createGraphMaterial(scene, "g", compiled({ vertex: { ...compiled().vertex, offset: null }, glsl } as Partial<CompiledShaderGraph>), {}, shared, noTextures);
      expect(m.material.shadowDepthWrapper).not.toBeNull();
      const depth = m.material.shadowDepthWrapper!.baseMaterial as PBRMaterial;
      const text = (await shaderText(depth)).fragment;
      expect(text).toContain("vec4 n2 = uTint;");
      expect(text).toContain("alpha = n2.a;\nif (alpha < 0.5) { discard; }");
      expect(text).not.toContain("mycoCutoutCut");
      const fragment = await shadowFragment(m);
      const clip = fragment.indexOf("if (alpha < 0.5) { discard; }");
      expect(clip).toBeGreaterThan(-1);
      expect(fragment.indexOf("shadowMapFragment")).toBeGreaterThan(clip);
    });

    it("dithers a transparent graph with depthPrepass by the graph's alpha in its shadow (ADR 0779 §4)", async () => {
      asWebGPU();
      const m = createGraphMaterial(scene, "g", compiled({ surface: "transparent", depthPrepass: true, vertex: { ...compiled().vertex, offset: null }, fragment: { ...compiled().fragment, alphaClip: null } }), {}, shared, noTextures);
      expect(m.material.shadowDepthWrapper).not.toBeNull();
      const fragment = await shadowFragment(m);
      // Babylon's soft transparent shadow tests `alpha`, which is now the graph's.
      expect(fragment.indexOf("alpha = n2.a;")).toBeGreaterThan(-1);
      expect(fragment.indexOf("shadowMapFragmentSoftTransparentShadow")).toBeGreaterThan(fragment.indexOf("alpha = n2.a;"));
    });

    it("clips a hair graph's shadow at the hair threshold when it has no clip of its own", async () => {
      asWebGPU();
      const hair = compiled({ target: "hair", vertex: { ...compiled().vertex, offset: null }, fragment: { ...compiled().fragment, alphaClip: null, hair: { hairTangent: "vec3f(1.0, 0.0, 0.0)", hairShift: "0.0", primaryRoughness: "0.3", secondaryRoughness: "0.5", hairTransmission: "0.5" } } } as Partial<CompiledShaderGraph>);
      const m = createGraphMaterial(scene, "g", hair, {}, shared, noTextures);
      const depth = m.material.shadowDepthWrapper!.baseMaterial as PBRMaterial;
      expect((await shaderText(depth)).fragment).toContain("alpha = n2.a;\nif (alpha < 0.5) { discard; }");
    });

    it("casts every frame when the clip reads the time (ADR 0741), and not otherwise", () => {
      asWebGPU();
      const still = createGraphMaterial(scene, "g", compiled({ vertex: { ...compiled().vertex, offset: null } }), {}, shared, noTextures);
      expect(shadowMoves(still.material)).toBe(false);
      const dissolve = compiled({ vertex: { ...compiled().vertex, offset: null }, fragment: { ...compiled().fragment, alphaClip: "fract(uniforms.uMycoTime)" } });
      const timed = createGraphMaterial(scene, "g", dissolve, {}, shared, noTextures);
      expect(shadowMoves(timed.material)).toBe(true);
    });

    it("runs the graph's clip before Babylon's depth prepass in the colour pass (ADR 0779 §3: the prepass draws the material's own shader)", async () => {
      const fragment = (await graphShaders(compiled({ surface: "transparent", depthPrepass: true }))).main.fragment;
      const clip = fragment.indexOf("if (alpha < 0.5) { discard; }");
      expect(clip).toBeGreaterThan(-1);
      expect(fragment.indexOf("#ifdef DEPTHPREPASS")).toBeGreaterThan(clip);
    });

    it("compiles one shadow program for every mesh and shadow generator, not one each", async () => {
      asWebGPU();
      const m = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures);
      const wrapper = m.material.shadowDepthWrapper!;
      const depth = wrapper.baseMaterial;
      const a = CreatePlane("a", { size: 1 }, scene).subMeshes[0];
      const b = CreatePlane("b", { size: 1 }, scene).subMeshes[0];
      // The depth material's own effect for each mesh first: the wrapper builds its shadow effect from it.
      for (const subMesh of [a, b]) {
        for (let tries = 0; !depth.isReadyForSubMesh(subMesh.getMesh(), subMesh); tries++) {
          if (tries >= 200) throw new Error("the depth material never became ready");
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
      expect(b.effect).toBe(a.effect); // one program for both meshes
      const tokens: string[] = [];
      let vertexSource = "";
      const create = engine.createEffect.bind(engine);
      vi.spyOn(engine, "createEffect").mockImplementation(((source: { vertexToken: string; vertexSource: string }, ...rest: unknown[]) => {
        tokens.push(source.vertexToken);
        vertexSource = source.vertexSource;
        return (create as (...args: unknown[]) => unknown)(source, ...rest);
      }) as never);
      const live = { getShadowMap: () => ({}) } as never;
      const disposed = { getShadowMap: () => null } as never;
      const shadowDefines = ["#define SM_FLOAT 1"];
      wrapper.isReadyForSubMesh(a, shadowDefines, disposed, false, 1);
      wrapper.isReadyForSubMesh(a, shadowDefines, live, false, 1);
      wrapper.isReadyForSubMesh(b, shadowDefines, live, false, 1);
      const token = `myco-graph-shadow-${a.effect!.uniqueId}`;
      expect(tokens).toEqual([token, token, token]);
      // Babylon's normal bias, reading the PBR shader's world normal.
      expect(vertexSource).toContain("#include<shadowMapVertexNormalBias>(vNormalW,vertexOutputs.vNormalW)");
      // Meeting a new generator drops the disposed one's entry.
      expect(wrapper.getEffect(a, disposed, 1)).toBeNull();
      expect(wrapper.getEffect(a, live, 1)).not.toBeNull();
      // Once made, the next draws reuse it.
      wrapper.isReadyForSubMesh(b, shadowDefines, live, false, 1);
      expect(tokens.length).toBe(3);
    });

    it("frees what its shadow draws held when their generator, mesh or material goes", async () => {
      asWebGPU();
      const live = new Set<object>();
      vi.spyOn(engine, "createDrawContext").mockImplementation(() => {
        const context = { reset: () => {}, dispose: () => live.delete(context) };
        live.add(context);
        return context as never;
      });
      const m = createGraphMaterial(scene, "g", compiled(), {}, shared, noTextures);
      const wrapper = m.material.shadowDepthWrapper!;
      const [a, b] = ["a", "b"].map((name) => CreatePlane(name, { size: 1 }, scene).subMeshes[0]);
      for (const subMesh of [a, b]) {
        for (let tries = 0; !wrapper.baseMaterial.isReadyForSubMesh(subMesh.getMesh(), subMesh); tries++) {
          if (tries >= 200) throw new Error("the depth material never became ready");
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
      const others = live.size;
      /** A shadow generator both meshes are drawn into, in two render passes. */
      const drawn = () => {
        let map: object | null = {};
        const generator = { getShadowMap: () => map, dispose: () => (map = null) };
        for (const subMesh of [a, b]) {
          wrapper.isReadyForSubMesh(subMesh, ["#define SM_FLOAT 1"], generator as never, false, 1);
          wrapper.getEffect(subMesh, generator as never, 2);
        }
        return generator;
      };
      let generator = drawn();
      expect(live.size - others).toBe(4);
      for (let tier = 0; tier < 3; tier++) {
        generator.dispose();
        generator = drawn();
        expect(live.size - others).toBe(4);
      }
      const ofA = [1, 2].map((pass) => wrapper.getEffect(a, generator as never, pass)!.drawContext as object);
      a.getMesh().dispose();
      for (const context of ofA) expect(live.has(context)).toBe(false);
      const ofB = [1, 2].map((pass) => wrapper.getEffect(b, generator as never, pass)!.drawContext as object);
      m.dispose();
      for (const context of ofB) expect(live.has(context)).toBe(false);
    });

    it("finds the spots Babylon's shadow-map code goes in the PBR vertex shader, after the graph's offset", async () => {
      const src = (await graphShaders(compiled())).shadow!.vertex;
      const at = src.indexOf("positionUpdated = positionUpdated + (vec3f(0.0, n1, 0.0));");
      expect(at).toBeGreaterThan(-1);
      // The normal bias goes at CUSTOM_VERTEX_UPDATE_WORLDPOS, reading the world normal varying.
      expect(src.indexOf("#define CUSTOM_VERTEX_UPDATE_WORLDPOS")).toBeGreaterThan(at);
      expect(src.indexOf("vertexOutputs.vNormalW=")).toBeGreaterThan(at);
      // No SHADOWDEPTH_METRIC: the metric code goes at the end of main, after the position is final.
      expect(src).not.toContain("SHADOWDEPTH_METRIC");
      expect(src.trimEnd().endsWith("}")).toBe(true);
    });
  });
});
