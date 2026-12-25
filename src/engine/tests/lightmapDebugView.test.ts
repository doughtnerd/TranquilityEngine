// ADR 0690 §8: the scene view's lightmap debug views in the mesh feature, on Babylon's NullEngine. While the host's
// `lightmapDebug` names a view, each renderer mesh draws in the material that view gives it (texel density with a UV2
// checker, its chart, or the baked light alone on white); renderers without Contribute GI take the flat colour; off,
// they draw as before.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { lightmapAtlasOf } from "../render/babylon/lightmapPlugin";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { chartColor, densityColor, LIGHTMAP_DEBUG_COLORS, type LightmapDebugSettings } from "../render/lightmaps/debugView";
import { meshOfId } from "../render/babylon/featureIds.testSupport";
import type { DrawableId } from "../render/feature/ids";

const node = (id: string, components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, ...components] });
const ROOM = {
  format: "myco.scene@5",
  nodes: [
    node("wall", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }]),
    node("floor", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true, lightmapScale: 2 } }]),
    node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }]),
  ],
};
const BAKE = {
  format: "myco.lightmaps@1",
  settings: {},
  inputHash: "0123456789abcdef",
  atlases: [{ width: 64, height: 64, light: "light-0.png" }],
  renderers: { wall: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] } },
};
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const hex = (c: { r: number; g: number; b: number }) => (Math.round(c.r * 255) << 16) | (Math.round(c.g * 255) << 8) | Math.round(c.b * 255);

describe("the lightmap debug views in the mesh feature (ADR 0690 §8)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let debug: LightmapDebugSettings | null = null;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "scenes/room.scene.json": ROOM, "scenes/room.lightmaps/lightmaps.json": BAKE, "scenes/room.lightmaps/light-0.png": PNG }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/room.scene.json");
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => true }); // a Babylon instance per renderer
    debug = null;
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, lightmapDebug: () => debug });
  });
  afterEach(() => {
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  const frame = () => {
    engine.step(1 / 60);
    feature.sync(engine.world);
  };
  const renderer = (name: string) => engine.world._componentsOfType(MeshRenderer).find((r) => r.node.name === name)!;
  const instanceOf = (name: string) => ([...feature.drawn()].find((d) => d.component === renderer(name))!.shape as { drawables: readonly DrawableId[] }).drawables.map(meshOfId)[0] as InstancedMesh;
  const materialOf = (name: string) => instanceOf(name).sourceMesh.material!;
  const checker = (name: string) => (materialOf(name) as StandardMaterial).diffuseTexture as Texture | null;

  it("draws as before while no view is on", () => {
    frame();
    expect(materialOf("wall").name).not.toMatch(/lightmap-debug/);
    expect(lightmapAtlasOf(instanceOf("wall").sourceMesh)).not.toBeNull();
  });

  it("texel density: measured for a baked renderer, lightmapScale for an unbaked one, a UV2 checker of texels, flat without Contribute GI", () => {
    debug = { mode: "density", texelsPerUnit: 20 };
    frame();
    const wall = materialOf("wall") as StandardMaterial;
    expect(wall).toBeInstanceOf(StandardMaterial);
    expect(lightmapAtlasOf(instanceOf("wall").sourceMesh)).toBeNull(); // the density view doesn't sample the lightmap
    // The wall's chart is 32 × 16 texels of a 64² atlas: one checker tile per two texels, on UV2.
    expect(checker("wall")!.coordinatesIndex).toBe(1);
    expect([checker("wall")!.uScale, checker("wall")!.vScale]).toEqual([16, 8]);
    // The floor isn't baked: twice the target from its lightmapScale.
    expect(hex((materialOf("floor") as StandardMaterial).diffuseColor)).toBe(densityColor(2));
    expect(checker("floor")!.coordinatesIndex).toBe(1);
    // The prop doesn't contribute GI: flat, no checker.
    expect(hex((materialOf("prop") as StandardMaterial).diffuseColor)).toBe(LIGHTMAP_DEBUG_COLORS.notGI);
    expect(checker("prop")).toBeNull();
  });

  it("charts: a baked renderer in its chart's colour, an unbaked one flat", () => {
    debug = { mode: "charts", texelsPerUnit: 20 };
    frame();
    expect(hex((materialOf("wall") as StandardMaterial).diffuseColor)).toBe(chartColor(0, `${renderer("wall").node.entity}:0`));
    expect(hex((materialOf("floor") as StandardMaterial).diffuseColor)).toBe(LIGHTMAP_DEBUG_COLORS.unbaked);
  });

  it("baked lighting: a baked renderer stays lightmapped on a white, unlit-by-lights PBR material", () => {
    debug = { mode: "baked", texelsPerUnit: 20 };
    frame();
    const m = materialOf("wall") as PBRMaterial;
    expect(m).toBeInstanceOf(PBRMaterial);
    expect(m.disableLighting).toBe(true);
    expect(m.metallicF0Factor).toBe(0);
    expect(lightmapAtlasOf(instanceOf("wall").sourceMesh)).toMatchObject({ index: 0, width: 64 });
    expect(materialOf("prop")).toBeInstanceOf(StandardMaterial);
  });

  it("goes back to the renderers' own materials when the view turns off", () => {
    frame();
    const own = materialOf("prop");
    debug = { mode: "density", texelsPerUnit: 20 };
    frame();
    expect(materialOf("prop")).not.toBe(own);
    debug = null;
    frame();
    expect(materialOf("prop")).toBe(own);
    expect(lightmapAtlasOf(instanceOf("wall").sourceMesh)).not.toBeNull();
  });
});
