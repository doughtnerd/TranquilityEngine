// ADR 0785 §6.3: `MeshRenderer.receiveDecals` turns the decal bit of the renderer's draws on or off; the bit is a
// mesh's, so a renderer that refuses decals never draws as an instance of a mesh shared with receivers. The mesh
// feature on a NullEngine, read through Babylon's meshes and `geometryFlagsOf`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { geometryFlagsOf } from "../render/babylon/geometryFlags";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../render/geometryFlags";

const RED = "asset:materials/red.material.json";

describe("MeshRenderer.receiveDecals (ADR 0785 §6.3)", () => {
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let materials: BabylonMaterialLibrary;
  let meshes: BabylonMeshes;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" } }));
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    materials = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    meshes = new BabylonMeshes({ scene, materials, probes: { any: false, version: 0, lookup: () => null } });
  });
  afterEach(() => {
    Material._resetShared();
    meshes.dispose();
    materials.dispose();
    scene.dispose();
    nullEngine.dispose();
  });

  const box = (name: string, x: number): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, 0);
    return node.addBehavior(MeshRenderer, { mesh: "builtin:cube", material: RED });
  };
  const meshOf = (r: MeshRenderer): AbstractMesh => {
    const shape = [...meshes.drawn()].find((d) => d.component === r)?.shape;
    if (shape?.kind !== "meshes") throw new Error("no meshes");
    return shape.meshes[0]!;
  };
  const flags = (r: MeshRenderer): number => {
    const m = meshOf(r);
    const drawn = m instanceof InstancedMesh ? m.sourceMesh : m;
    return geometryFlagsOf(drawn, drawn.material!) & GEOMETRY_FLAG_RECEIVES_DECALS;
  };

  it("clears the decal bit of a refusing renderer's own mesh, keeps it on its neighbours' instances, and sets it again when turned back on", () => {
    const a = box("a", 0), b = box("b", 2), refuser = box("refuser", 4);
    refuser.receiveDecals = false;
    meshes.sync(world);
    expect(flags(a)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    expect(flags(b)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    expect(meshOf(refuser)).not.toBeInstanceOf(InstancedMesh); // its own mesh, not an instance of the receivers' source
    expect(flags(refuser)).toBe(0);
    refuser.receiveDecals = true;
    meshes.sync(world);
    expect(flags(refuser)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    a.receiveDecals = false;
    meshes.sync(world);
    expect(flags(a)).toBe(0);
    expect(flags(b)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
  });
});
