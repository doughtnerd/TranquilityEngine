// A steady frame's material overrides (ADR 0049, 0764): a renderer whose overrides are applied again every frame (an
// animated sign's emission) changes only uniforms, so a draw of its copy stays ready. Setting the copy's alpha and blend
// back to its base's and then the glass's over them marked every submesh drawn with it dirty twice a frame; Babylon walks
// the scene's every mesh for each mark, and the dirty draws worked out their defines again (the night city: 100 signs,
// about 10% of the main thread).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { applyBuiltinSettings } from "../render/babylon/builtinMaterials";
import { pbr } from "../render/babylon/enginePbr";
import { applyBuiltinOverrides, applySlotOverrides } from "../render/babylon/materialOverrides";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { defaultMaterialSettings, type MaterialSettings } from "../scene/material";
import type { ModelMesh, SurfaceInfo } from "../scene/models";
import { shaderText } from "./pbrShaderSource";

describe("re-applying a renderer's overrides on a steady frame", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  const asset = (settings: MaterialSettings): PBRMaterial => {
    const m = pbr("material:sign", scene);
    applyBuiltinSettings(m, settings);
    return m;
  };
  const physical = (over: Partial<MaterialSettings>): MaterialSettings => ({ ...defaultMaterialSettings("physical"), ...over });

  /** `copy` drawn by a mesh and ready (its defines processed), then `apply` run `times` times: whether a draw went dirty. */
  async function dirtied(copy: PBRMaterial, apply: () => void, times = 3): Promise<boolean[]> {
    const mesh: Mesh = CreateBox("sign", { size: 1 }, scene);
    apply();
    mesh.material = copy;
    await shaderText(copy, mesh);
    const defines = mesh.subMeshes[0]!.materialDefines!;
    expect(defines.isDirty).toBe(false);
    const out: boolean[] = [];
    for (let i = 0; i < times; i++) {
      apply();
      out.push(defines.isDirty);
    }
    return out;
  }

  it("a built-in material's copy with a changing emission and a see-through colour: no draw goes dirty", async () => {
    const base = asset(physical({ color: Color.from("#ff00ff") }));
    const copy = base.clone("material:sign:Sign");
    let t = 0;
    const result = await dirtied(copy, () => applyBuiltinOverrides(copy, base, { color: [1, 1, 1, 0.5], emission: [t, t++, 1, 1] }));
    expect(result).toEqual([false, false, false]);
    expect(copy.alpha).toBe(0.5);
    // Opaque, only the emission changing (an animated neon panel).
    const panel = base.clone("material:sign:Panel");
    expect(await dirtied(panel, () => applyBuiltinOverrides(panel, base, { emission: [t++, 0, 1, 1] }))).toEqual([false, false, false]);
    expect(panel.needAlphaBlending()).toBe(false);
  });

  it("a glass material's copy (thin glass over the base's own alpha): no draw goes dirty, and the glass stays", async () => {
    const base = asset(physical({ color: Color.from("#e6eee4"), roughness: 0.04, transmission: 0.92, thickness: 0.01, ior: 1.5 }));
    const copy = base.clone("material:glass:Window");
    let t = 0;
    expect(await dirtied(copy, () => applyBuiltinOverrides(copy, base, { emission: [t++, 0, 0, 1] }))).toEqual([false, false, false]);
    expect(copy.alpha).toBeCloseTo(0.08, 6);
    expect(copy.needAlphaBlending()).toBe(true);
    // A see-through colour on the glass too.
    expect(await dirtied(copy, () => applyBuiltinOverrides(copy, base, { color: [1, 1, 1, 0.5] }))).toEqual([false, false, false]);
    expect(copy.alpha).toBeCloseTo(0.04, 6);
  });

  it("a script's Material re-applied to itself (the base is the copy) as glass: no draw goes dirty", async () => {
    const m = asset(physical({ transmission: 0.5 }));
    expect(await dirtied(m, () => applyBuiltinOverrides(m, m, {}))).toEqual([false, false, false]);
    expect(m.alpha).toBeCloseTo(0.5, 6);
  });

  it("a model slot's glass copy (and a probe copy following its base, no overrides): no draw goes dirty", async () => {
    const surface = {
      name: "Glass",
      color: [1, 1, 1],
      opacity: 1,
      transparent: false,
      metalness: 0,
      roughness: 0.05,
      doubleSided: false,
      map: null,
      unlit: false,
      physical: { clearcoat: 0, clearcoatRoughness: 0, sheen: 0, sheenColor: [0, 0, 0], sheenRoughness: 0, transmission: 0.8, thickness: 0, ior: 1.5, specularIntensity: 1, specularColor: [1, 1, 1], iridescence: 0, iridescenceIOR: 1.3 },
    } as unknown as SurfaceInfo;
    const base = modelBaseMaterial(scene, new WeakMap(), { name: "Pane", surfaces: [surface], data: { groups: [] } } as unknown as ModelMesh) as PBRMaterial;
    const copy = base.clone("model:Pane:Glass:copy");
    expect(await dirtied(copy, () => applySlotOverrides(copy, base, new Map()))).toEqual([false, false, false]);
    expect(copy.alpha).toBeCloseTo(0.2, 6);
    let t = 0;
    const tinted = () => applySlotOverrides(copy, base, new Map<string, number | number[]>([["color", [1, 1, 1, 0.5]], ["emission", [t++, 0, 0]]]));
    expect(await dirtied(copy, tinted)).toEqual([false, false, false]);
    expect(copy.alpha).toBeCloseTo(0.1, 6);
  });

  it("an override that does change the blend still marks its draws dirty, once", async () => {
    const base = asset(physical({}));
    const copy = base.clone("material:sign:Fade");
    let alpha = 1;
    const result = await dirtied(copy, () => applyBuiltinOverrides(copy, base, { color: [1, 1, 1, alpha] }), 1);
    expect(result).toEqual([false]);
    alpha = 0.5;
    applyBuiltinOverrides(copy, base, { color: [1, 1, 1, alpha] });
    expect(copy.needAlphaBlending()).toBe(true);
  });
});
