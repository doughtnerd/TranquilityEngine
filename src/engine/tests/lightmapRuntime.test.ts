// ADR 0690 §1, §6, §7: a scene's bake at runtime, on Babylon's NullEngine. A renderer with Contribute GI and an entry in
// `<scene>.lightmaps/lightmaps.json` draws in a lightmapped batch with its scale-offset per instance; one without
// draws as before; `baked` lights light nothing once lightmaps draw, `mixed` ones still do; a lightmapped renderer
// that moves warns once and falls back.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { BabylonLighting } from "../render/babylon/lighting";
import { LIGHTMAP_ST_ATTRIBUTE, lightmapAtlasOf } from "../render/babylon/lightmapPlugin";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { worldLightmaps } from "../render/lightmaps/worldLightmaps";
import { meshOfId } from "../render/babylon/featureIds.testSupport";
import type { DrawableId } from "../render/feature/ids";

const node = (id: string, components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, ...components] });
const ROOM = {
  format: "myco.scene@5",
  nodes: [
    node("wall", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }]),
    node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }]),
    node("lamp", [{ type: "engine.Light", data: { type: "point", intensity: 3, bakeMode: "baked" } }]),
    node("fill", [{ type: "engine.Light", data: { type: "point", intensity: 2, bakeMode: "mixed" } }]),
  ],
};
const BAKE = {
  format: "myco.lightmaps@1",
  settings: {},
  inputHash: "0123456789abcdef",
  atlases: [{ width: 64, height: 64, light: "light-0.png" }],
  renderers: { wall: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] } },
};
// A 1×1 PNG: the runtime only needs the file to be there (NullEngine textures load nothing).
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("baked lightmaps at runtime (ADR 0690)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let lighting: BabylonLighting;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "scenes/room.scene.json": ROOM, "scenes/room.lightmaps/lightmaps.json": BAKE, "scenes/room.lightmaps/light-0.png": PNG }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/room.scene.json");
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => true }); // a Babylon instance per renderer
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    lighting = new BabylonLighting(scene, { studio: null });
  });
  afterEach(() => {
    vi.restoreAllMocks();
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
    lighting.sync(World.require(), null, 1000);
  };
  const renderer = (name: string) => engine.world._componentsOfType(MeshRenderer).find((r) => r.node.name === name)!;
  const instanceOf = (r: MeshRenderer) => ([...feature.drawn()].find((d) => d.component === r)!.shape as { drawables: readonly DrawableId[] }).drawables.map(meshOfId)[0] as InstancedMesh;
  const st = (m: InstancedMesh) => {
    const v = m.instancedBuffers?.[LIGHTMAP_ST_ATTRIBUTE] as Vector4 | undefined;
    return v ? [v.x, v.y, v.z, v.w] : null;
  };
  const intensity = (name: string) => scene.lights.find((l) => l.name === `light:${name}`)!.intensity;

  it("draws a renderer with Contribute GI and an entry in its scene's bake in a lightmapped batch, at its scale-offset", () => {
    frame();
    const wall = instanceOf(renderer("wall"));
    const prop = instanceOf(renderer("prop"));
    expect(lightmapAtlasOf(wall.sourceMesh)).toMatchObject({ scene: "scenes/room.scene.json", index: 0, width: 64, height: 64, directionUrl: null, filtering: "bilinear" });
    expect(st(wall)).toEqual([0.5, 0.25, 0.5, 0]);
    expect(lightmapAtlasOf(prop.sourceMesh)).toBeNull();
    expect(st(prop)).toBeNull();
    expect(prop.sourceMesh).not.toBe(wall.sourceMesh);
    expect(worldLightmaps(engine.world).warmFieldsOf(renderer("wall"))).toEqual({ lightmapped: "flat" }); // scale 1: no lightmapScale
    expect(worldLightmaps(engine.world).warmFieldsOf(renderer("prop"))).toEqual({});
    expect(worldLightmaps(engine.world).active).toBe(true);
  });

  it("turns baked lights off once lightmaps draw, and leaves mixed ones lit", () => {
    frame();
    frame();
    expect(intensity("lamp")).toBe(0);
    expect(intensity("fill")).toBeGreaterThan(0);
  });

  it("lights with baked lights as real-time ones where nothing is lightmapped", () => {
    renderer("wall").contributeGI = false;
    frame();
    frame();
    expect(worldLightmaps(engine.world).active).toBe(false);
    expect(intensity("lamp")).toBeGreaterThan(0);
  });

  it("warns once when a lightmapped renderer moves, and draws it without its lightmap from then on", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    frame();
    expect(lightmapAtlasOf(instanceOf(renderer("wall")).sourceMesh)).not.toBeNull();
    renderer("wall").node.transform!.position.set(1, 0, 0);
    frame();
    frame();
    renderer("wall").node.transform!.position.set(2, 0, 0);
    frame();
    expect(lightmapAtlasOf(instanceOf(renderer("wall")).sourceMesh)).toBeNull();
    const moved = warn.mock.calls.filter(([m]) => String(m).includes("moved at runtime"));
    expect(moved).toHaveLength(1);
    expect(String(moved[0]![0])).toContain('"wall"');
  });
});
