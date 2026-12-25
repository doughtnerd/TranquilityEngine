// ADR 0108: MeshRenderers draw GPU-instanced by geometry, material and shadow settings; a material may
// ask for thin-instance batches or none. The mesh feature on a NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../index";
import { MeshRenderer } from "../render/components";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { BabylonMaterialLibrary } from "../render/babylon/materialLibrary";
import { BabylonMeshes } from "../render/babylon/meshes";
import { meshesOfIds } from "../render/babylon/featureIds.testSupport";

const RED = "asset:materials/red.material.json";
const THIN = "asset:materials/thin.material.json";
const OFF = "asset:materials/off.material.json";

describe("GPU instancing in the Babylon mesh feature (ADR 0108)", () => {
  let nullEngine: NullEngine;
  let babylon: BabylonMeshes;
  let materials: BabylonMaterialLibrary;
  let scene: BabylonScene;
  let world: World;
  /** A mesh feature on its own scene; `perObject` is the host's draw policy (what the renderer's `drawPolicy` gives the library, ADR 0129). */
  const make = (perObject: boolean) => {
    const sc = new BabylonScene(nullEngine);
    const lib = new BabylonMaterialLibrary(sc, { editorPicking: () => perObject });
    return { sc, lib, meshes: new BabylonMeshes({ scene: sc, materials: lib, probes: { any: false, version: 0, lookup: () => null } }) };
  };

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" },
        "materials/thin.material.json": { format: "myco.material@1", color: "#00ff00", instancing: "thin" },
        "materials/off.material.json": { format: "myco.material@1", instancing: "off" },
      }),
    );
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    world = World.require();
    nullEngine = new NullEngine();
    ({ sc: scene, lib: materials, meshes: babylon } = make(false));
  });
  afterEach(() => {
    Material._resetShared();
    babylon.dispose();
    materials.dispose();
    scene.dispose();
    nullEngine.dispose();
  });

  const box = (name: string, material = RED, x = 0) => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, 0);
    return node.addBehavior(MeshRenderer, { mesh: "builtin:cube", material });
  };
  const sync = () => babylon.sync(world);

  /** The batches in a Babylon scene, read through Babylon's own API: hidden sources drawing instances or thin instances. */
  const batchSources = (sc = scene) => sc.meshes.filter((m): m is Mesh => ((m as Mesh).instances?.length ?? 0) > 0 || (m as Mesh).thinInstanceCount > 0);
  const batchStats = (sc = scene) => {
    const sources = batchSources(sc);
    const instanced = sources.filter((m) => m.instances.length > 0);
    const drawables = sources.reduce((n, m) => n + (m.instances.length || m.thinInstanceCount), 0);
    return { batches: sources.length, instanced: instanced.length, thin: sources.length - instanced.length, drawables };
  };
  /** A renderer's own Babylon meshes (none in a thin batch), as the editor tools see them (ADR 0276 `drawn`). */
  const meshesOf = (r: MeshRenderer, feature = babylon): readonly AbstractMesh[] | undefined => {
    const shape = [...feature.drawn()].find((d) => d.component === r)?.shape;
    return shape?.kind === "meshes" ? meshesOfIds(shape.drawables) : undefined;
  };

  it("draws renderers of one mesh and material as instances of one hidden source", () => {
    const rs = [box("a"), box("b", RED, 2), box("c", RED, 4)];
    sync();
    expect(batchStats()).toMatchObject({ batches: 1, instanced: 1, drawables: 3 });
    const meshes = rs.map((r) => meshesOf(r)![0]);
    expect(meshes.every((m) => m instanceof InstancedMesh)).toBe(true);
    const source = (meshes[0] as InstancedMesh).sourceMesh;
    expect(meshes.every((m) => (m as InstancedMesh).sourceMesh === source)).toBe(true);
    expect(source.isVisible).toBe(false);
    expect(meshes[1].getWorldMatrix().m[12]).toBeCloseTo(2);
  });

  it("splits batches by material, shadow settings and per-renderer copies", () => {
    const a = box("a"), b = box("b");
    box("c", OFF);
    const d = box("d");
    d.receiveShadows = false;
    sync();
    expect(batchStats()).toMatchObject({ batches: 2, drawables: 3 }); // red+receive (a, b), red no-receive (d); "off" isn't batched
    a.setMaterialProperty("color", Color.from("#0000ff")); // its own copy: a batch of one
    sync();
    expect(batchStats().batches).toBe(3);
    a.clearMaterialProperties();
    b.materialInstance.setFloat("metalness", 1); // an instance (ADR 0107): its own batch too
    sync();
    expect(batchStats()).toMatchObject({ batches: 3, drawables: 3 });
  });

  it("draws a slot's own material (ADR 0089) and its script instance, still batching renderers that match", () => {
    const a = box("a", RED), b = box("b", RED);
    a.materials = [THIN];
    b.materials = [THIN];
    sync();
    const meshOf = (r: MeshRenderer) => meshesOf(r)!;
    // The slot's own entry wins over `material` (thin draws as thin outside the editor: no meshes per renderer).
    expect(batchStats()).toMatchObject({ batches: 1, thin: 1, drawables: 2 });
    expect(meshOf(a)).toHaveLength(0);
    // A script instance of slot 0 draws apart.
    a.materials = [RED];
    b.materials = [RED];
    a.getMaterialInstance(0).setFloat("metalness", 1);
    sync();
    expect(batchStats()).toMatchObject({ batches: 2, drawables: 2 });
    const mat = (meshOf(a)[0] as InstancedMesh).sourceMesh.material as unknown as { metallic: number };
    expect(mat.metallic).toBe(1);
  });

  it("disposes a batch with its last renderer, and hides disabled renderers", () => {
    const a = box("a"), b = box("b");
    sync();
    const source = (meshesOf(a)![0] as InstancedMesh).sourceMesh;
    const [bMesh] = meshesOf(b)!;
    b.enabled = false;
    sync();
    expect(bMesh.isEnabled()).toBe(false);
    expect(meshesOf(b)).toBeUndefined(); // not drawn now
    babylon.release(a); // what destroying the component does (`_onDetach`)
    expect(source.isDisposed()).toBe(false);
    babylon.release(b);
    expect(source.isDisposed()).toBe(true);
    expect(batchStats().batches).toBe(0);
  });

  it("packs a thin material's renderers into one thin-instance buffer", () => {
    const rs = [box("a", THIN), box("b", THIN, 2), box("c", THIN, 4)];
    sync();
    expect(batchStats()).toMatchObject({ batches: 1, thin: 1, drawables: 3 });
    const source = batchSources()[0];
    expect(source.thinInstanceCount).toBe(3);
    expect(rs.every((r) => meshesOf(r)!.length === 0)).toBe(true);
    rs[1].enabled = false;
    sync();
    expect(source.thinInstanceCount).toBe(2);
    // The last slot moved into the freed one: both remaining matrices are still in the buffer.
    const xs = source.thinInstanceGetWorldMatrices().slice(0, 2).map((m) => m.m[12]).sort();
    expect(xs).toEqual([0, 4]);
  });

  it("draws a model mesh's vertex streams from one interleaved buffer, which CPU reads still see per stream (WebGPU allows 8 vertex buffers a pipeline)", () => {
    box("a", THIN);
    box("b", THIN, 2);
    sync();
    const source = batchSources()[0]!;
    const kinds = ["position", "normal", "uv"];
    const views = kinds.map((k) => source.getVertexBuffer(k)!);
    expect(views.every(Boolean)).toBe(true);
    expect(new Set(views.map((v) => v.getBuffer())).size).toBe(1);
    expect(views.map((v) => v.byteOffset / 4)).toEqual([0, 3, 6]);
    // Picking and the down ray read positions and normals through Babylon: de-interleaved, one vertex after another.
    const positions = source.getVerticesData("position")!;
    const normals = source.getVerticesData("normal")!;
    expect(positions.length).toBe(source.getTotalVertices() * 3);
    expect(normals.length).toBe(source.getTotalVertices() * 3);
    for (let i = 0; i < positions.length; i++) expect(Math.abs(positions[i]!)).toBeCloseTo(0.5, 6); // a unit cube's corners
    for (let v = 0; v < normals.length; v += 3) expect(Math.hypot(normals[v]!, normals[v + 1]!, normals[v + 2]!)).toBeCloseTo(1, 6);
  });

  it("keeps per-object instances in the editor's scene view, where picking needs them", () => {
    const editor = make(true); // the host's policy: what the editor's viewport handle sets (ADR 0129)
    box("a", THIN);
    editor.meshes.sync(world);
    expect(batchStats(editor.sc)).toMatchObject({ thin: 0, instanced: 1 });
    editor.meshes.dispose();
    editor.lib.dispose();
    editor.sc.dispose();
  });
});
