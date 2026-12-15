// ADR 0761 §3, §4: one terrain's details on the NullEngine: each chunk's instances as thin instances of the kind's
// mesh, the built-in grass and a model's mesh with a copy of its shared material, models that load later, shadow casters
// and disposal. (Shaders don't compile here: the MycoWind plugin's code is checked in a browser.)
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { grassClump } from "../../../../plugins/terrain/runtime/grassClump";
import { meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { BabylonTerrainDetails, BUILTIN_GRASS_MESH, type DetailDrawKind, type DetailMeshSources } from "./detailDrawing";

const kind = (patch: Partial<DetailDrawKind> = {}): DetailDrawKind => ({
  mesh: BUILTIN_GRASS_MESH,
  material: "",
  distance: 60,
  density: 1,
  healthy: [1, 1, 1],
  dry: [0.8, 0.7, 0.4],
  castShadows: false,
  wind: 1,
  maxScale: 1.2,
  ...patch,
});
const box = { x0: 0, z0: 0, x1: 64, z1: 64, minY: 2, maxY: 9 };
const frame = { eyeX: 10, eyeY: 4, eyeZ: 10, windX: 1, windZ: 0, windStrength: 3, windTurbulence: 0.5, windPulse: 0.2, time: 1 };
const instances = (n: number) => ({ matrices: new Float32Array(n * 16), params: new Float32Array(n * 4) });

describe("BabylonTerrainDetails (ADR 0761)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let base: PBRMaterial;
  let loaded: boolean;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    base = new PBRMaterial("shared", scene);
    loaded = true;
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const sources = (): DetailMeshSources => ({
    grass: grassClump(),
    meshes: (ref) => (loaded ? meshesIfLoaded(ref) : null),
    material: () => null,
    slotMaterials: () => () => base,
    isGraph: () => false,
    warnOnce: () => {},
  });
  const meshes = (): Mesh[] => scene.meshes.filter((m) => m.name.startsWith("detail:")) as Mesh[];
  const plugin = (m: Material | null) => m?.pluginManager?.getPlugin("MycoWind") ?? null;

  it("places a chunk's bounds where the terrain node puts it, so the view doesn't cull it", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind()]);
    const at = Matrix.Translation(-512, -45, -512);
    d.setMatrix(at.m);
    const a = instances(4);
    d.setChunk(1, 0, 4, a.matrices, a.params, box);
    const [mesh] = meshes();
    let b = mesh!.getBoundingInfo().boundingBox;
    expect(b.minimumWorld.x).toBeLessThan(-500);
    expect(b.maximumWorld.x).toBeLessThan(-400);
    expect(b.maximumWorld.y).toBeLessThan(0);
    // The node moved: the chunk's bounds follow.
    d.setMatrix(Matrix.Translation(100, 0, 0).m);
    b = mesh!.getBoundingInfo().boundingBox;
    expect(b.minimumWorld.x).toBeGreaterThan(50);
    d.setChunk(1, 0, 0, a.matrices, a.params, box);
  });

  it("gives each chunk of grass its own instance buffers", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind()]);
    const a = instances(3), b = instances(7);
    d.setChunk(1, 0, 3, a.matrices, a.params, box);
    d.setChunk(2, 0, 7, b.matrices, b.params, box);
    const [first, second] = meshes();
    expect(first!.getVertexBuffer("world0")!.getData()).not.toBe(second!.getVertexBuffer("world0")!.getData());
    expect((first!.getVertexBuffer("world0")!.getData() as Float32Array).length).toBe(3 * 16);
    expect((second!.getVertexBuffer("world0")!.getData() as Float32Array).length).toBe(7 * 16);
    d.dispose();
  });

  it("draws a chunk of built-in grass as thin instances, two-sided, swayed by the wind plugin", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind()]);
    const a = instances(8);
    d.setChunk(3, 0, 5, a.matrices, a.params, box);
    d.setFrame(frame);
    const [mesh] = meshes();
    expect(meshes().length).toBe(1);
    expect(mesh!.thinInstanceCount).toBe(5);
    expect(mesh!.isEnabled()).toBe(true);
    expect(mesh!.material!.backFaceCulling).toBe(false);
    expect(plugin(mesh!.material)).not.toBeNull();
    expect(mesh!.getVerticesData("color")?.length).toBe((grassClump().positions.length / 3) * 4);
    // The chunk's box, grown by the clump, bounds it (in the terrain's local space).
    const b = mesh!.getBoundingInfo().boundingBox;
    expect(b.minimum.x).toBeLessThanOrEqual(0);
    expect(b.maximum.y).toBeGreaterThan(9);
    // The same arrays rewritten: the same mesh, more instances; none: it goes.
    d.setChunk(3, 0, 8, a.matrices, a.params, box);
    expect(meshes()).toEqual([mesh]);
    expect(mesh!.thinInstanceCount).toBe(8);
    const casters: AbstractMesh[] = [];
    d.casters(casters);
    expect(casters).toEqual([]);
    d.setVisible(false);
    expect(mesh!.isEnabled()).toBe(false);
    d.setChunk(3, 0, 0, a.matrices, a.params, box);
    expect(meshes()).toEqual([]);
    // The clump's geometry went with its last mesh: a new chunk has it again.
    d.setVisible(true);
    d.setChunk(4, 0, 2, a.matrices, a.params, box);
    expect(meshes()[0]!.getTotalVertices()).toBe(grassClump().positions.length / 3);
    d.dispose();
  });

  it("draws a model's mesh with its own copy of the shared material, once the model has loaded, and casts when asked", () => {
    loaded = false;
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind({ mesh: "builtin:cube", castShadows: true })]);
    const a = instances(4);
    d.setChunk(0, 0, 4, a.matrices, a.params, box);
    expect(meshes()).toEqual([]); // still loading
    loaded = true;
    d.setFrame(frame);
    const [mesh] = meshes();
    expect(mesh?.thinInstanceCount).toBe(4);
    const drawn = mesh!.material!;
    expect(drawn).not.toBe(base);
    expect(plugin(drawn)).not.toBeNull();
    expect(plugin(base)).toBeNull();
    expect(drawn.shadowDepthWrapper).not.toBeNull();
    expect(base.shadowDepthWrapper ?? null).toBeNull();
    const casters: AbstractMesh[] = [];
    d.casters(casters);
    expect(casters).toEqual([mesh]);
    // A second chunk shares the kind's copy.
    d.setChunk(1, 0, 2, instances(2).matrices, instances(2).params, box);
    expect(meshes().length).toBe(2);
    expect(meshes()[1]!.material).toBe(drawn);
    d.dispose();
    expect(meshes()).toEqual([]);
    expect(scene.materials.includes(drawn)).toBe(false);
    expect(scene.materials.includes(base)).toBe(true);
  });

  it("starts again with new kinds and draws nothing for a mesh that can't load", () => {
    const d = new BabylonTerrainDetails(scene, "t", { ...sources(), meshes: (ref): readonly ModelMesh[] | null => (ref === "asset:missing.glb" ? [] : meshesIfLoaded(ref)) });
    d.setKinds([kind(), kind({ mesh: "asset:missing.glb" })]);
    const a = instances(2);
    d.setChunk(0, 0, 2, a.matrices, a.params, box);
    d.setChunk(0, 1, 2, a.matrices, a.params, box);
    d.setFrame(frame);
    expect(meshes().length).toBe(1);
    d.setKinds([kind({ mesh: "builtin:sphere" })]);
    expect(meshes()).toEqual([]);
    d.setChunk(0, 0, 2, a.matrices, a.params, box);
    expect(meshes().length).toBe(1);
    d.dispose();
  });
});
