// ADR 0779 §3: every material source resolves to one surface (opaque, cutout or transparent, with a blend, a depth
// prepass and a render priority), authored alike in material assets, shader graphs and shader assets, and stamped on
// the Babylon material whenever its settings are applied, so the render queues read it (`surfaceOfMaterial`).
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { createGraphMaterial, type GraphShared } from "../render/babylon/graphMaterial";
import { cloneMaterial } from "../render/babylon/materialClone";
import { applyBuiltinOverrides, applySlotOverrides } from "../render/babylon/materialOverrides";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { surfaceOfMaterial } from "../render/babylon/queues";
import { SURFACE_BLENDS, type SurfaceBlend } from "../render/renderQueue";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { compileShaderAsset } from "../render/shaderGraph/shaderAsset";
import { defaultMaterialSettings, formatMaterial, parseMaterial, type MaterialSettings } from "../scene/material";
import type { ModelMesh, SurfaceInfo } from "../scene/models";
import { formatShaderAsset, parseShaderAsset } from "../scene/shaderAsset";
import { defaultShaderGraph, formatShaderGraph, parseShaderGraph, type ShaderGraph } from "../scene/shaderGraph";
import { SURFACE_BLEND_MODES } from "../scene/surfaceSettings";

const BABYLON_BLEND: Record<SurfaceBlend, number> = {
  alpha: Constants.ALPHA_COMBINE,
  premultiplied: Constants.ALPHA_PREMULTIPLIED,
  additive: Constants.ALPHA_ADD,
  multiply: Constants.ALPHA_MULTIPLY,
};

const material = (fields: Record<string, unknown>) => parseMaterial({ format: "myco.material@1", ...fields }, "m");

describe("authored surface settings", () => {
  it("are the render queues' blends, by name", () => {
    expect(SURFACE_BLEND_MODES).toEqual(SURFACE_BLENDS);
  });

  it("material assets: older files' mask loads as cutout and is written cutout", () => {
    const { settings, problems } = material({ alphaMode: "mask", alphaCutoff: 0.3 });
    expect(problems).toEqual([]);
    expect(settings.alphaMode).toBe("cutout");
    expect(JSON.parse(formatMaterial(settings))).toEqual({ format: "myco.material@1", alphaMode: "cutout", alphaCutoff: 0.3 });
  });

  it("material assets: every alpha mode and blend mode, the depth prepass and the priority read and write", () => {
    for (const alphaMode of ["auto", "opaque", "blend", "cutout"] as const) expect(material({ alphaMode }).settings.alphaMode).toBe(alphaMode);
    for (const blendMode of SURFACE_BLEND_MODES) {
      const { settings, problems } = material({ alphaMode: "blend", blendMode, depthPrepass: true, renderPriority: -7 });
      expect(problems).toEqual([]);
      expect([settings.blendMode, settings.depthPrepass, settings.renderPriority]).toEqual([blendMode, true, -7]);
      const written = JSON.parse(formatMaterial(settings));
      expect(written).toEqual({ format: "myco.material@1", alphaMode: "blend", ...(blendMode === "alpha" ? {} : { blendMode }), depthPrepass: true, renderPriority: -7 });
    }
    expect(JSON.parse(formatMaterial(defaultMaterialSettings()))).toEqual({ format: "myco.material@1" });
  });

  it("material assets: the priority is clamped to a whole number in -128…127, and bad values keep the defaults", () => {
    expect(material({ renderPriority: 300 }).settings.renderPriority).toBe(127);
    expect(material({ renderPriority: -1000 }).settings.renderPriority).toBe(-128);
    expect(material({ renderPriority: 2.6 }).settings.renderPriority).toBe(3);
    const bad = material({ alphaMode: "clip", blendMode: "screen", depthPrepass: 1, renderPriority: "high" });
    expect([bad.settings.alphaMode, bad.settings.blendMode, bad.settings.depthPrepass, bad.settings.renderPriority]).toEqual(["auto", "alpha", false, 0]);
    expect(bad.problems).toEqual([
      'm: "alphaMode" should be "auto", "opaque", "blend" or "cutout"; using the default.',
      'm: "blendMode" should be "alpha", "premultiplied", "additive" or "multiply"; using "alpha".',
      'm: "depthPrepass" should be true or false.',
      'm: "renderPriority" should be a whole number from -128 to 127; using 0.',
    ]);
  });

  it("shader graphs: cutout, the blend, the depth prepass and the priority read and write", () => {
    const raw = JSON.parse(formatShaderGraph({ ...defaultShaderGraph(), surface: "transparent", blendMode: "additive", depthPrepass: true, renderPriority: 5 }));
    expect(raw).toMatchObject({ surface: "transparent", blendMode: "additive", depthPrepass: true, renderPriority: 5 });
    const { graph, problems } = parseShaderGraph(raw, "g");
    expect(problems).toEqual([]);
    expect([graph.surface, graph.blendMode, graph.depthPrepass, graph.renderPriority]).toEqual(["transparent", "additive", true, 5]);
    expect(parseShaderGraph({ ...raw, surface: "cutout", renderPriority: 999 }).graph).toMatchObject({ surface: "cutout", renderPriority: 127 });
    expect(parseShaderGraph({ ...raw, surface: "mask" }, "g").problems).toContain('g: "surface" should be "opaque", "cutout" or "transparent"; using "opaque".');
    const plain = JSON.parse(formatShaderGraph(defaultShaderGraph()));
    expect(plain).not.toHaveProperty("blendMode");
    expect(plain).not.toHaveProperty("renderPriority");
  });

  it("shader assets: cutout with its alpha clip, the blend, the depth prepass and the priority read and write", () => {
    const { shader, problems } = parseShaderAsset({ format: "myco.shader@1", surface: "cutout", alphaClip: 0.25, blendMode: "multiply", depthPrepass: true, renderPriority: -3, wgsl: { code: "" } }, "s");
    expect(problems).toEqual([]);
    expect([shader.surface, shader.alphaClip, shader.blendMode, shader.depthPrepass, shader.renderPriority]).toEqual(["cutout", 0.25, "multiply", true, -3]);
    expect(JSON.parse(formatShaderAsset(shader))).toMatchObject({ surface: "cutout", alphaClip: 0.25, blendMode: "multiply", depthPrepass: true, renderPriority: -3 });
    expect(parseShaderAsset({ format: "myco.shader@1", alphaClip: 2, wgsl: { code: "" } }, "s").problems).toContain('s: "alphaClip" should be a number from 0 to 1; using 0.5.');
  });

  it("compiles a cutout graph's clip at the Alpha Clip port, and at 0.5 when it is left at 0", () => {
    const cut = compileShaderGraph({ ...defaultShaderGraph(), surface: "cutout" });
    expect(cut.fragment.alphaClip).toBe("0.5");
    expect(cut.fragment.alphaClipValue).toBe(0.5);
    const g = defaultShaderGraph();
    g.surface = "cutout";
    g.nodes[0].inputs = { alphaClip: 0.3 };
    expect(compileShaderGraph(g).fragment.alphaClipValue).toBe(0.3);
    expect(compileShaderGraph(defaultShaderGraph()).fragment.alphaClip).toBeNull(); // an opaque graph clips nothing
  });

  it("compiles a cutout shader asset's clip in both languages", () => {
    const { shader } = parseShaderAsset({ format: "myco.shader@1", surface: "cutout", alphaClip: 1, wgsl: { code: "" }, glsl: { code: "" } });
    const c = compileShaderAsset(shader, { wgsl: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {}", glsl: "void surface(MycoSurfaceInput s, inout MycoSurface o) {}" });
    expect([c.fragment.alphaClip, c.glsl?.fragment.alphaClip]).toEqual(["1.0", "1.0"]);
    const opaque = compileShaderAsset({ ...shader, surface: "opaque" }, { wgsl: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {}" });
    expect(opaque.fragment.alphaClip).toBeNull();
  });
});

describe("Babylon materials stamp their surface", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const builtin = (patch: Partial<MaterialSettings>, shader?: MaterialSettings["shader"]): PBRMaterial => {
    const m = new PBRMaterial("m", scene);
    applyBuiltinSettings(m, { ...defaultMaterialSettings(shader), ...patch });
    return m;
  };

  it("built-ins: each blend mode is Babylon's blend equation and a stamped transparent surface", () => {
    for (const blendMode of SURFACE_BLENDS) {
      const m = builtin({ alphaMode: "blend", blendMode });
      expect(m.transparencyMode).toBe(PBRMaterial.PBRMATERIAL_ALPHABLEND);
      expect(m.alphaMode).toBe(BABYLON_BLEND[blendMode]);
      expect(surfaceOfMaterial(m)).toMatchObject({ kind: "transparent", blend: blendMode });
    }
  });

  it("built-ins: opaque, cutout, blend and auto (by the colour's alpha)", () => {
    const opaque = builtin({ alphaMode: "opaque", color: new Color(1, 1, 1, 0.5) });
    expect([opaque.transparencyMode, surfaceOfMaterial(opaque).kind]).toEqual([PBRMaterial.PBRMATERIAL_OPAQUE, "opaque"]);
    const cutout = builtin({ alphaMode: "cutout", alphaCutoff: 0.3 });
    expect([cutout.transparencyMode, cutout.alphaCutOff, cutout.useAlphaFromAlbedoTexture, surfaceOfMaterial(cutout).kind]).toEqual([PBRMaterial.PBRMATERIAL_ALPHATEST, 0.3, true, "cutout"]);
    const blend = builtin({ alphaMode: "blend", color: new Color(1, 1, 1, 0.4) });
    expect([blend.alpha, surfaceOfMaterial(blend).kind]).toEqual([0.4, "transparent"]);
    const autoSolid = builtin({});
    expect([autoSolid.transparencyMode, autoSolid.alpha, surfaceOfMaterial(autoSolid).kind]).toEqual([PBRMaterial.PBRMATERIAL_OPAQUE, 1, "opaque"]);
    // An auto surface that blends reads its texture's alpha too (audit #11).
    const autoSeeThrough = builtin({ color: new Color(1, 1, 1, 0.5), blendMode: "premultiplied" });
    expect([autoSeeThrough.useAlphaFromAlbedoTexture, autoSeeThrough.alphaMode, surfaceOfMaterial(autoSeeThrough)]).toEqual([
      true,
      Constants.ALPHA_PREMULTIPLIED,
      { kind: "transparent", blend: "premultiplied", depthPrepass: false, priority: 0, transmissive: false, reactive: 0, backThenFront: false },
    ]);
  });

  it("built-ins: re-applying settings puts the new surface on, from shared surfaces", () => {
    const m = builtin({ alphaMode: "blend", blendMode: "additive", color: new Color(1, 1, 1, 0.5) });
    const first = surfaceOfMaterial(m);
    applyBuiltinSettings(m, { ...defaultMaterialSettings(), alphaMode: "blend", blendMode: "additive", color: new Color(1, 1, 1, 0.5) });
    expect(surfaceOfMaterial(m)).toBe(first); // the same frozen object: nothing allocated per apply
    expect(Object.isFrozen(first)).toBe(true);
    applyBuiltinSettings(m, defaultMaterialSettings());
    expect([m.transparencyMode, m.alpha, m.useAlphaFromAlbedoTexture, surfaceOfMaterial(m).kind]).toEqual([PBRMaterial.PBRMATERIAL_OPAQUE, 1, false, "opaque"]);
  });

  it("built-ins: the priority is stamped (clamped) on every kind; the depth prepass on transparent ones only", () => {
    expect(surfaceOfMaterial(builtin({ renderPriority: 12 })).priority).toBe(12);
    expect(surfaceOfMaterial(builtin({ alphaMode: "cutout", renderPriority: 500 })).priority).toBe(127);
    expect(surfaceOfMaterial(builtin({ alphaMode: "blend", depthPrepass: true, renderPriority: -4 }))).toMatchObject({ kind: "transparent", depthPrepass: true, priority: -4 });
    expect(surfaceOfMaterial(builtin({ alphaMode: "opaque", depthPrepass: true })).depthPrepass).toBe(false);
  });

  it("built-ins: hair is cut out whatever its alpha mode; physical transmission is glass, transmissive with its priority", () => {
    const hair = builtin({ alphaMode: "blend", renderPriority: 3 }, "hair");
    expect([hair.transparencyMode, surfaceOfMaterial(hair)]).toEqual([PBRMaterial.PBRMATERIAL_ALPHATEST, expect.objectContaining({ kind: "cutout", priority: 3 })]);
    const glass = builtin({ transmission: 0.8, alphaMode: "opaque", renderPriority: 2 }, "physical");
    // ADR 0779 §2 step 8: glass refracts the scene colour behind it, in the transmissive queue.
    expect(surfaceOfMaterial(glass)).toEqual({ kind: "transparent", blend: "alpha", depthPrepass: false, priority: 2, transmissive: true, reactive: 0, backThenFront: false });
    applyBuiltinSettings(glass, { ...defaultMaterialSettings("physical"), alphaMode: "opaque" });
    expect(surfaceOfMaterial(glass).kind).toBe("opaque"); // stops being glass
  });

  it("a copy of a material keeps its surface", () => {
    const base = builtin({ alphaMode: "blend", blendMode: "multiply", renderPriority: 9 });
    const copy = cloneMaterial(base, "copy")!;
    expect(surfaceOfMaterial(copy.material)).toBe(surfaceOfMaterial(base));
    copy.dispose();
  });

  describe("runtime colour alpha changes the queue only of an auto surface (audit #4, the slot rule)", () => {
    const half = [1, 1, 1, 0.5];
    const copyOf = (base: PBRMaterial) => base.clone("copy");

    it("a renderer's copy (colour override): an opaque or cutout material stays as authored", () => {
      for (const alphaMode of ["opaque", "cutout"] as const) {
        const base = builtin({ alphaMode });
        const copy = copyOf(base);
        applyBuiltinOverrides(copy, base, { color: half });
        expect(copy.transparencyMode).toBe(base.transparencyMode);
        expect(surfaceOfMaterial(copy).kind).toBe(alphaMode);
      }
    });

    it("a renderer's copy (colour override): an auto material blends below 1 and goes back at 1", () => {
      const base = builtin({ blendMode: "additive", renderPriority: 4 });
      const copy = copyOf(base);
      applyBuiltinOverrides(copy, base, { color: half });
      expect([copy.transparencyMode, copy.alphaMode]).toEqual([PBRMaterial.PBRMATERIAL_ALPHABLEND, Constants.ALPHA_ADD]);
      expect(surfaceOfMaterial(copy)).toMatchObject({ kind: "transparent", blend: "additive", priority: 4 });
      applyBuiltinOverrides(copy, base, { color: [1, 1, 1, 1] });
      expect(surfaceOfMaterial(copy).kind).toBe("opaque");
    });

    it("a model slot's copy: the same rule", () => {
      for (const [alphaMode, kind] of [["opaque", "opaque"], ["cutout", "cutout"], ["auto", "transparent"]] as const) {
        const base = builtin({ alphaMode });
        const copy = copyOf(base);
        applySlotOverrides(copy, base, new Map([["color", half]]));
        expect(surfaceOfMaterial(copy).kind).toBe(kind);
      }
    });
  });

  describe("model surfaces", () => {
    const surface = (patch: Partial<SurfaceInfo>): SurfaceInfo => ({ name: "s", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 1, doubleSided: false, map: null, ...patch }) as SurfaceInfo;
    const made = (s: SurfaceInfo) => modelBaseMaterial(scene, new WeakMap(), { name: "m", surfaces: [s], data: { groups: [] } } as unknown as ModelMesh) as PBRMaterial;

    it("glTF's alpha modes: opaque, cutout (MASK), blend", () => {
      expect(surfaceOfMaterial(made(surface({ alphaMode: "opaque" }))).kind).toBe("opaque");
      const cut = made(surface({ alphaMode: "cutout", alphaCutoff: 0.3 }));
      expect([cut.alphaCutOff, surfaceOfMaterial(cut).kind]).toEqual([0.3, "cutout"]);
      const blend = made(surface({ alphaMode: "blend", opacity: 0.6 }));
      expect([blend.alpha, blend.transparencyMode, surfaceOfMaterial(blend).kind]).toEqual([0.6, PBRMaterial.PBRMATERIAL_ALPHABLEND, "transparent"]);
    });

    it("OBJ/FBX: blended when the model says transparent, auto otherwise (so a slot override can still fade it)", () => {
      expect(surfaceOfMaterial(made(surface({ transparent: true, opacity: 0.5 }))).kind).toBe("transparent");
      const solid = made(surface({}));
      expect(surfaceOfMaterial(solid).kind).toBe("opaque");
      const copy = solid.clone("copy");
      applySlotOverrides(copy, solid, new Map([["color", [1, 1, 1, 0.5]]]));
      expect(surfaceOfMaterial(copy).kind).toBe("transparent");
    });
  });

  describe("shader graphs", () => {
    const shared: GraphShared = { time: 0, resolution: [1, 1] };
    const noTextures = () => Promise.reject(new Error("no textures in tests"));
    const graphMaterial = (g: Partial<ShaderGraph>) => createGraphMaterial(scene, "g", compileShaderGraph({ ...defaultShaderGraph(), ...g }), {}, shared, noTextures).material;

    it("opaque, cutout and every blend of a transparent graph, with its priority and depth prepass", () => {
      expect(surfaceOfMaterial(graphMaterial({ renderPriority: -2 }))).toMatchObject({ kind: "opaque", priority: -2 });
      const cut = graphMaterial({ surface: "cutout" });
      expect(surfaceOfMaterial(cut).kind).toBe("cutout");
      expect(cut.transparencyMode).not.toBe(PBRMaterial.PBRMATERIAL_ALPHATEST); // the graph clips in its own code
      for (const blendMode of SURFACE_BLENDS) {
        const m = graphMaterial({ surface: "transparent", blendMode, depthPrepass: true });
        expect([m.transparencyMode, m.alphaMode]).toEqual([PBRMaterial.PBRMATERIAL_ALPHABLEND, BABYLON_BLEND[blendMode]]);
        expect(surfaceOfMaterial(m)).toMatchObject({ kind: "transparent", blend: blendMode, depthPrepass: true });
      }
    });

    it("a graph with its Refraction output connected is transmissive, whatever its surface (ADR 0779 §2 step 8)", () => {
      const refracting = (g: Partial<ShaderGraph>): Partial<ShaderGraph> => ({
        ...g,
        nodes: [...defaultShaderGraph().nodes, { id: "uv", type: "uv", position: [0, 0] }],
        edges: [{ from: "uv.out", to: "output.refraction" }],
      });
      const c = compileShaderGraph({ ...defaultShaderGraph(), ...refracting({}) });
      expect(c.problems).toEqual([]);
      expect(c.fragment.refraction).toBeTruthy();
      expect(compileShaderGraph(defaultShaderGraph()).fragment.refraction).toBeNull();
      expect(surfaceOfMaterial(graphMaterial(refracting({ surface: "opaque", renderPriority: 4 })))).toMatchObject({ kind: "transparent", transmissive: true, priority: 4 });
      expect(surfaceOfMaterial(graphMaterial({ surface: "transparent" })).transmissive).toBe(false);
    });

    it("a hair graph is cut out", () => {
      expect(surfaceOfMaterial(graphMaterial({ target: "hair", surface: "transparent" })).kind).toBe("cutout");
    });
  });
});
