// ADR 0785 §7: back-then-front double-sided transparency. `backThenFront` is authored on material assets, shader graphs,
// shader assets and model surfaces, resolves with `depthPrepass` (cleared there), and is stamped as Babylon's
// `separateCullingPass` with culling off and two-sided lighting.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { createGraphMaterial, type GraphShared } from "../render/babylon/graphMaterial";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { stampSurface, surfaceOfMaterial } from "../render/babylon/queues";
import { surfaceOf } from "../render/surfaceRules";
import { compileShaderGraph } from "../render/shaderGraph/compile";
import { compileShaderAsset } from "../render/shaderGraph/shaderAsset";
import { defaultMaterialSettings, formatMaterial, parseMaterial, type MaterialSettings } from "../scene/material";
import type { ModelMesh, SurfaceInfo } from "../scene/models";
import { formatShaderAsset, parseShaderAsset } from "../scene/shaderAsset";
import { defaultShaderGraph, formatShaderGraph, parseShaderGraph, type ShaderGraph } from "../scene/shaderGraph";
import { defaultSurfaceAuthoring } from "../scene/surfaceSettings";

const BAD: unknown[] = [1, 0, "true", null, {}];

describe("backThenFront authoring", () => {
  it("defaults to false everywhere", () => {
    expect(defaultSurfaceAuthoring().backThenFront).toBe(false);
    expect(defaultMaterialSettings().backThenFront).toBe(false);
    expect(defaultShaderGraph().backThenFront).toBe(false);
  });

  it("material assets read and write it; false isn't written; bad values keep false", () => {
    for (const backThenFront of [true, false]) {
      const { settings, problems } = parseMaterial({ format: "myco.material@1", alphaMode: "blend", backThenFront }, "m");
      expect(problems).toEqual([]);
      expect(settings.backThenFront).toBe(backThenFront);
      const written = JSON.parse(formatMaterial(settings));
      if (backThenFront) expect(written.backThenFront).toBe(true);
      else expect(written).not.toHaveProperty("backThenFront");
    }
    for (const backThenFront of BAD) {
      const { settings, problems } = parseMaterial({ format: "myco.material@1", backThenFront }, "m");
      expect(settings.backThenFront).toBe(false);
      expect(problems).toEqual(['m: "backThenFront" should be true or false.']);
    }
  });

  it("an older material file without it reads false", () => {
    expect(parseMaterial({ format: "myco.material@1", alphaMode: "blend", depthPrepass: true }, "m").settings.backThenFront).toBe(false);
  });

  it("shader graphs read, write and compile it; it changes the compiled key", () => {
    const base = JSON.parse(formatShaderGraph(defaultShaderGraph()));
    for (const backThenFront of [true, false]) {
      const { graph, problems } = parseShaderGraph({ ...base, backThenFront }, "g");
      expect(problems).toEqual([]);
      expect(graph.backThenFront).toBe(backThenFront);
      const written = JSON.parse(formatShaderGraph(graph));
      if (backThenFront) expect(written.backThenFront).toBe(true);
      else expect(written).not.toHaveProperty("backThenFront");
      expect(compileShaderGraph(graph).backThenFront).toBe(backThenFront);
    }
    expect(compileShaderGraph({ ...defaultShaderGraph(), backThenFront: true }).key).not.toBe(compileShaderGraph(defaultShaderGraph()).key);
    for (const backThenFront of BAD) {
      const { graph, problems } = parseShaderGraph({ ...base, backThenFront }, "g");
      expect(graph.backThenFront).toBe(false);
      expect(problems).toContain('g: "backThenFront" should be true or false.');
    }
  });

  it("shader assets read, write and compile it", () => {
    const raw = (fields: Record<string, unknown>) => ({ format: "myco.shader@1", wgsl: { code: "" }, ...fields });
    for (const backThenFront of [true, false]) {
      const { shader, problems } = parseShaderAsset(raw({ backThenFront }), "s");
      expect(problems).toEqual([]);
      expect(shader.backThenFront).toBe(backThenFront);
      const written = JSON.parse(formatShaderAsset(shader));
      if (backThenFront) expect(written.backThenFront).toBe(true);
      else expect(written).not.toHaveProperty("backThenFront");
      expect(compileShaderAsset(shader, { wgsl: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {}" }).backThenFront).toBe(backThenFront);
    }
    for (const backThenFront of BAD) {
      const { shader, problems } = parseShaderAsset(raw({ backThenFront }), "s");
      expect(shader.backThenFront).toBe(false);
      expect(problems).toContain('s: "backThenFront" should be true or false.');
    }
  });
});

describe("backThenFront on Babylon materials", () => {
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

  /** What a back-then-front material looks like to Babylon: two passes, no culling, lit from both sides. */
  const twoPass = (m: PBRMaterial) => [m.separateCullingPass, m.backFaceCulling, m.twoSidedLighting];
  const builtin = (patch: Partial<MaterialSettings>, shader?: MaterialSettings["shader"]): PBRMaterial => {
    const m = new PBRMaterial("m", scene);
    applyBuiltinSettings(m, { ...defaultMaterialSettings(shader), ...patch });
    return m;
  };

  it("stampSurface carries it: separate culling pass, no culling, two-sided lighting; and clears the pass flag after", () => {
    const m = new PBRMaterial("m", scene);
    m.backFaceCulling = true;
    m.twoSidedLighting = false;
    stampSurface(m, surfaceOf("transparent", "alpha", false, 0, false, 0, true));
    expect(twoPass(m)).toEqual([true, false, true]);
    expect(surfaceOfMaterial(m).backThenFront).toBe(true);
    stampSurface(m, surfaceOf("transparent"));
    expect(m.separateCullingPass).toBe(false);
  });

  it("stampSurface leaves a single-pass surface alone, whatever its kind", () => {
    for (const surface of [surfaceOf("opaque"), surfaceOf("cutout"), surfaceOf("transparent"), surfaceOf("transparent", "alpha", false, 0, true)]) {
      const m = new PBRMaterial("m", scene);
      m.backFaceCulling = true;
      stampSurface(m, surface);
      expect([m.separateCullingPass, m.backFaceCulling]).toEqual([false, true]);
    }
  });

  it("built-ins: a blended material with it draws two passes; every blend mode keeps it", () => {
    for (const blendMode of ["alpha", "premultiplied", "additive", "multiply"] as const) {
      const m = builtin({ alphaMode: "blend", blendMode, backThenFront: true });
      expect(twoPass(m), blendMode).toEqual([true, false, true]);
      expect(surfaceOfMaterial(m).backThenFront).toBe(true);
    }
  });

  it("built-ins: off by default, and not on opaque or cutout surfaces", () => {
    const plain = builtin({ alphaMode: "blend" });
    expect([plain.separateCullingPass, surfaceOfMaterial(plain).backThenFront]).toEqual([false, false]);
    for (const alphaMode of ["opaque", "cutout"] as const) {
      const m = builtin({ alphaMode, backThenFront: true });
      expect([m.separateCullingPass, surfaceOfMaterial(m).backThenFront], alphaMode).toEqual([false, false]);
    }
  });

  it("built-ins: depthPrepass clears it (the prepass would write the front faces' depth over the back ones)", () => {
    const m = builtin({ alphaMode: "blend", backThenFront: true, depthPrepass: true });
    expect([m.separateCullingPass, surfaceOfMaterial(m).backThenFront, surfaceOfMaterial(m).depthPrepass]).toEqual([false, false, true]);
  });

  it("built-ins: re-applying settings turns it on and off again, restoring the material's own culling", () => {
    const m = builtin({ alphaMode: "blend", backThenFront: true });
    applyBuiltinSettings(m, { ...defaultMaterialSettings(), alphaMode: "blend" });
    expect([m.separateCullingPass, m.backFaceCulling, surfaceOfMaterial(m).backThenFront]).toEqual([false, true, false]);
    applyBuiltinSettings(m, { ...defaultMaterialSettings(), alphaMode: "blend", backThenFront: true });
    expect(twoPass(m)).toEqual([true, false, true]);
  });

  it("built-ins: glass (physical transmission) keeps it too", () => {
    const m = builtin({ transmission: 0.8, alphaMode: "opaque", backThenFront: true }, "physical");
    expect(surfaceOfMaterial(m)).toMatchObject({ kind: "transparent", transmissive: true, backThenFront: true });
    expect(twoPass(m)).toEqual([true, false, true]);
  });

  describe("model surfaces", () => {
    const surface = (patch: Partial<SurfaceInfo>): SurfaceInfo => ({ name: "s", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 1, doubleSided: false, map: null, ...patch }) as SurfaceInfo;
    const made = (s: SurfaceInfo) => modelBaseMaterial(scene, new WeakMap(), { name: "m", surfaces: [s], data: { groups: [] } } as unknown as ModelMesh) as PBRMaterial;

    it("a blended one with it draws two passes; without it, or on a solid one, one", () => {
      const on = made(surface({ alphaMode: "blend", opacity: 0.5, backThenFront: true, doubleSided: true }));
      expect(twoPass(on)).toEqual([true, false, true]);
      const off = made(surface({ alphaMode: "blend", opacity: 0.5, doubleSided: true }));
      expect([off.separateCullingPass, surfaceOfMaterial(off).backThenFront]).toEqual([false, false]);
      const solid = made(surface({ alphaMode: "opaque", backThenFront: true }));
      expect([solid.separateCullingPass, surfaceOfMaterial(solid).backThenFront]).toEqual([false, false]);
    });
  });

  describe("shader graphs", () => {
    const shared: GraphShared = { time: 0, resolution: [1, 1] };
    const noTextures = () => Promise.reject(new Error("no textures in tests"));
    const graphMaterial = (g: Partial<ShaderGraph>) => createGraphMaterial(scene, "g", compileShaderGraph({ ...defaultShaderGraph(), ...g }), {}, shared, noTextures).material;

    it("a transparent graph with it draws two passes, a single-sided one too (the stamp turns culling off)", () => {
      const m = graphMaterial({ surface: "transparent", backThenFront: true, doubleSided: false });
      expect(twoPass(m)).toEqual([true, false, true]);
      expect(surfaceOfMaterial(m).backThenFront).toBe(true);
    });

    it("off by default; not on opaque or cutout graphs; cleared by depthPrepass", () => {
      expect(graphMaterial({ surface: "transparent" }).separateCullingPass).toBe(false);
      for (const surface of ["opaque", "cutout"] as const) expect(graphMaterial({ surface, backThenFront: true }).separateCullingPass, surface).toBe(false);
      const prepass = graphMaterial({ surface: "transparent", backThenFront: true, depthPrepass: true });
      expect([prepass.separateCullingPass, surfaceOfMaterial(prepass).backThenFront]).toEqual([false, false]);
    });
  });
});
