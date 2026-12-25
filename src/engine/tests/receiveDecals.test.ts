// ADR 0785 §6.3: `MeshRenderer.receiveDecals` turns the decal bit of the renderer's draws on or off; the bit is a
// mesh's (an instance draws with its source's), so a renderer that refuses decals never draws as an instance of a mesh
// shared with receivers; refusers of one look instance together, in a batch of their own (`DrawKey.receiveDecals`). The
// mesh feature on a NullEngine, read through Babylon's meshes and `geometryFlagsOf`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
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
import { meshesOfIds } from "../render/babylon/featureIds.testSupport";

const RED = "asset:materials/red.material.json";
const THIN = "asset:materials/thin.material.json";

describe("MeshRenderer.receiveDecals (ADR 0785 §6.3)", () => {
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let materials: BabylonMaterialLibrary;
  let meshes: BabylonMeshes;
  let world: World;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" }, "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" } }));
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

  const box = (name: string, x: number, material = RED): MeshRenderer => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, 0);
    return node.addBehavior(MeshRenderer, { mesh: "builtin:cube", material });
  };
  /** The mesh Babylon draws `r` with: its instance's source, or its own mesh. */
  const drawnWith = (r: MeshRenderer): AbstractMesh => {
    const m = meshOf(r);
    return m instanceof InstancedMesh ? m.sourceMesh : m;
  };
  const meshOf = (r: MeshRenderer): AbstractMesh => {
    const shape = [...meshes.drawn()].find((d) => d.component === r)?.shape;
    if (shape?.kind !== "meshes") throw new Error("no meshes");
    return meshesOfIds(shape.drawables)[0]!;
  };
  const flags = (r: MeshRenderer): number => {
    const drawn = drawnWith(r);
    return geometryFlagsOf(drawn, drawn.material!) & GEOMETRY_FLAG_RECEIVES_DECALS;
  };

  it("clears the decal bit of a refusing renderer's own mesh, keeps it on its neighbours' instances, and sets it again when turned back on", () => {
    const a = box("a", 0), b = box("b", 2), refuser = box("refuser", 4);
    refuser.receiveDecals = false;
    meshes.sync(world);
    expect(flags(a)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    expect(flags(b)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    expect(drawnWith(refuser)).not.toBe(drawnWith(a)); // not an instance of the receivers' source
    expect(flags(refuser)).toBe(0);
    refuser.receiveDecals = true;
    meshes.sync(world);
    expect(flags(refuser)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
    a.receiveDecals = false;
    meshes.sync(world);
    expect(flags(a)).toBe(0);
    expect(flags(b)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
  });

  it("draws refusers of one look as instances of one source, apart from the receivers' (DrawKey.receiveDecals)", () => {
    // Before, a renderer refusing decals drew a mesh of its own ("off"), so a street of them drew one call each.
    const a = box("a", 0), r1 = box("r1", 2), r2 = box("r2", 4), r3 = box("r3", 6);
    for (const r of [r1, r2, r3]) r.receiveDecals = false;
    meshes.sync(world);
    for (const r of [a, r1, r2, r3]) expect(meshOf(r)).toBeInstanceOf(InstancedMesh);
    expect(drawnWith(r2)).toBe(drawnWith(r1));
    expect(drawnWith(r3)).toBe(drawnWith(r1));
    expect(drawnWith(r1)).not.toBe(drawnWith(a));
    expect(flags(r1)).toBe(0);
    expect(flags(a)).toBe(GEOMETRY_FLAG_RECEIVES_DECALS);
  });

  it("draws thin refusers in one thin batch whose source carries the decal bit off", () => {
    const thinSources = () => scene.meshes.filter((m): m is Mesh => m instanceof Mesh && m.thinInstanceCount > 0);
    const a = box("a", 0, THIN), b = box("b", 2, THIN), r1 = box("r1", 4, THIN), r2 = box("r2", 6, THIN);
    r1.receiveDecals = r2.receiveDecals = false;
    meshes.sync(world);
    const sources = thinSources();
    expect(sources.map((m) => m.thinInstanceCount).sort()).toEqual([2, 2]);
    const decalBits = sources.map((m) => geometryFlagsOf(m, m.material!) & GEOMETRY_FLAG_RECEIVES_DECALS).sort();
    expect(decalBits).toEqual([0, GEOMETRY_FLAG_RECEIVES_DECALS]);
    expect([a, b].every((r) => r.receiveDecals)).toBe(true);
  });
});
