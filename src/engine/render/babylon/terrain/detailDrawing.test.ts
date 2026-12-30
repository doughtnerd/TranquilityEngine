// ADR 0761 §3, §4: one terrain's details on the NullEngine: each chunk's instances as thin instances of the kind's
// mesh, the built-in grass and a model's mesh with a copy of its shared material, models that load later, shadow casters,
// disposal, the kinds' warm items (ADR 0080), copies following their sources' edits and keeping the engine's plugins, the
// frame values motion vectors start from, and the MycoWind code as Babylon puts it in its shaders (both languages).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { grassClump } from "../../../../plugins/terrain/runtime/grassClump";
import { meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { nullEngine, shaderText } from "../../../tests/pbrShaderSource";
import { cloneMaterial } from "../materialClone";
import { parallaxPlugin, setParallax } from "../parallax";
import type { WarmCustom, WarmParts } from "../warmUp";
import { BabylonTerrainDetails, BUILTIN_GRASS_MESH, type DetailDrawKind, type DetailMeshSources } from "./detailDrawing";
import type { MycoWindPlugin } from "./detailMaterial";
import { meshesInto } from "../featureIds.testSupport";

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
  let asset: PBRMaterial | null;
  let loaded: boolean;
  let models: Record<string, string>;
  let warmed: WarmCustom[];
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    base = new PBRMaterial("shared", scene);
    asset = null;
    loaded = true;
    models = {};
    warmed = [];
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const sources = (): DetailMeshSources => ({
    grass: grassClump(),
    // A model reference stands for the built-in mesh `models` maps it to (its import, which an edit can change).
    meshes: (ref) => (loaded ? meshesIfLoaded(models[ref] ?? ref) : null),
    material: () => asset,
    slotMaterials: () => () => base,
    warm: (items) => warmed.push(...items),
    warnOnce: () => {},
  });
  const meshes = (): Mesh[] => scene.meshes.filter((m) => m.name.startsWith("detail:")) as Mesh[];
  const plugin = (m: Material | null) => m?.pluginManager?.getPlugin<MycoWindPlugin>("MycoWind") ?? null;
  /** What a warm item builds in front of a camera (`PipelineWarmer` gives it the warm meshes' matrix). */
  const build = (item: WarmCustom): WarmParts | null => item.build(Matrix.Translation(0, 1, 5), null as never, null as never);
  /** The values the wind plugin of `m` binds for a draw, by uniform. */
  const bound = (m: Material): Record<string, number[]> => {
    const out: Record<string, number[]> = {};
    const ubo = { updateFloat4: (name: string, ...v: number[]) => void (out[name] = v) } as unknown as UniformBuffer;
    plugin(m)!.bindForSubMesh(ubo, scene, engine, null as never);
    return out;
  };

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
    d.casters(meshesInto(casters));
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
    d.casters(meshesInto(casters));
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

  it("is ready to be drawn into a shadow map before anything has drawn it: the first frame waits for its shadow maps (K72)", async () => {
    new FreeCamera("camera", new Vector3(0, 1, -5), scene);
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind({ castShadows: true })]);
    const a = instances(4);
    d.setChunk(0, 0, 4, a.matrices, a.params, box);
    const [mesh] = meshes();
    const shadows = new ShadowGenerator(64, new DirectionalLight("sun", new Vector3(0, -1, 0), scene));
    shadows.addShadowCaster(mesh!);
    // as the frame graph's build asks, again and again, with no draw between (`buildWithoutMeshes`)
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) {
      ready = shadows.isReady(mesh!.subMeshes[0]!, true, false);
      if (!ready) await new Promise((r) => setTimeout(r, 5));
    }
    expect(ready).toBe(true);
    d.dispose();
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
  it("hands the warm-up one item per kind, which draws a hidden instance of each mesh with the chunks' material, in the shadow maps when it casts", () => {
    loaded = false;
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind(), kind({ mesh: "builtin:cube", castShadows: true }), kind()]);
    expect(warmed.map((w) => w.key)).toEqual(["terrain-detail|builtin:grass||", "terrain-detail|builtin:cube||casts"]);
    const [grass, cube] = warmed;
    expect(build(cube!)).toBeNull(); // the model is loading: asked again later
    loaded = true;
    const g = build(grass!)!;
    const c = build(cube!)!;
    expect(g.casters).toEqual([]);
    expect(c.casters).toEqual(c.meshes);
    const [warm] = c.meshes;
    expect(warm!.name.startsWith("myco.warm:")).toBe(true);
    expect(warm!.thinInstanceCount).toBe(1);
    // Laid out as a chunk's mesh, with its material: the pipeline the warm draw makes is the chunk's.
    for (const b of ["world0", "previousWorld0", "mycoDetail"]) expect(warm!.getVertexBuffer(b)).not.toBeNull();
    const a = instances(2);
    d.setChunk(0, 1, 2, a.matrices, a.params, box);
    const chunk = meshes().find((m) => m.name.startsWith("detail:"))!;
    expect(warm!.material).toBe(chunk.material);
    expect(plugin(warm!.material)).not.toBeNull();
    expect(chunk.material!.shadowDepthWrapper).not.toBeNull();
    c.dispose();
    g.dispose();
    expect(scene.meshes.some((m) => m.name.startsWith("myco.warm:"))).toBe(false);
    expect(chunk.isDisposed()).toBe(false);
    // Kinds replaced: an item of a kind that's gone draws nothing.
    d.setKinds([kind({ mesh: "builtin:sphere" })]);
    expect(build(cube!)!.meshes).toEqual([]);
    d.dispose();
  });

  it("copies the shared material again when its asset is rebuilt or its textures arrive, and starts again with a re-imported model", () => {
    models = { "asset:plant.glb": "builtin:cube" };
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind({ mesh: "asset:plant.glb", castShadows: true })]);
    const a = instances(3);
    d.setChunk(0, 0, 3, a.matrices, a.params, box);
    d.setFrame(frame);
    const [first] = meshes();
    const copy = first!.material as PBRMaterial;
    d.setFrame(frame); // nothing changed: the same mesh and copy
    expect(meshes()).toEqual([first]);
    // A texture arrives on the shared material after the copy was taken: the copy is taken again, with it.
    base.albedoTexture = new Texture(null, scene);
    d.setFrame(frame);
    const [second] = meshes();
    expect(second).not.toBe(first);
    expect(first!.isDisposed()).toBe(true);
    expect(scene.materials.includes(copy)).toBe(false);
    const withTexture = second!.material as PBRMaterial;
    expect(withTexture.albedoTexture).not.toBeNull();
    expect(plugin(withTexture)).not.toBeNull();
    expect(withTexture.shadowDepthWrapper).not.toBeNull();
    expect(second!.thinInstanceCount).toBe(3);
    // The asset edited: the library built it again.
    base = new PBRMaterial("edited", scene);
    d.setFrame(frame);
    const [third] = meshes();
    expect(third!.material!.name).toContain("edited");
    expect(scene.materials.includes(withTexture)).toBe(false);
    // The model re-imported: other meshes.
    models = { "asset:plant.glb": "builtin:sphere" };
    d.setFrame(frame);
    const [fourth] = meshes();
    expect(fourth).not.toBe(third);
    expect(fourth!.getTotalVertices()).toBe(meshesIfLoaded("builtin:sphere")![0]!.data.positions.length / 3);
    expect(fourth!.thinInstanceCount).toBe(3);
    // Loading again: it draws what it has meanwhile.
    loaded = false;
    d.setFrame(frame);
    expect(meshes()).toEqual([fourth]);
    d.dispose();
    expect(meshes()).toEqual([]);
  });

  it("draws built-in grass with a copy of its material asset once there is one, and follows the asset's edits", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind({ material: "asset:grass.material.json" })]);
    const a = instances(2);
    d.setChunk(0, 0, 2, a.matrices, a.params, box);
    d.setFrame(frame);
    expect(meshes()[0]!.material!.name).toContain(":grass:"); // no asset yet: the built-in look
    asset = new PBRMaterial("meadow", scene);
    d.setFrame(frame);
    const drawn = meshes()[0]!.material!;
    expect(drawn.name).toContain("meadow");
    expect(drawn.backFaceCulling).toBe(false);
    asset = new PBRMaterial("meadow2", scene);
    d.setFrame(frame);
    expect(meshes()[0]!.material!.name).toContain("meadow2");
    expect(scene.materials.includes(drawn)).toBe(false);
    d.dispose();
  });

  it("keeps the engine's plugins on a copy: a parallax material's copy draws parallax and sways; a copy of that copy sways too", () => {
    setParallax(base, "occlusion", 0.04);
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind({ mesh: "builtin:cube" })]);
    const a = instances(1);
    d.setChunk(0, 0, 1, a.matrices, a.params, box);
    const drawn = meshes()[0]!.material!;
    expect(parallaxPlugin(drawn)?.mode).toBe("occlusion");
    expect(plugin(drawn)).not.toBeNull();
    // Babylon can't make the wind plugin from its class name (it takes the kind's values): it puts its twin on the copy.
    const again = cloneMaterial(drawn, "again")!;
    expect(plugin(again.material)).not.toBeNull();
    expect(parallaxPlugin(again.material)?.mode).toBe("occlusion");
    d.setFrame(frame);
    expect(bound(again.material)["mycoDetailA"]).toEqual(bound(drawn)["mycoDetailA"]);
    again.dispose();
    d.dispose();
  });

  it("binds last frame's camera, time and wind for motion vectors, and this frame's after a pause or a gap", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind()]);
    const a = instances(1);
    d.setChunk(0, 0, 1, a.matrices, a.params, box);
    const m = meshes()[0]!.material!;
    d.setFrame(frame);
    let v = bound(m);
    expect(v["mycoWindPrevEye"]).toEqual(v["mycoWindEye"]); // the first frame has no last frame
    d.setFrame({ ...frame, eyeX: 11, time: 1.02, windStrength: 4, windPulse: 0.3 });
    v = bound(m);
    expect(v["mycoWindEye"]).toEqual([11, 4, 10, 1.02]);
    expect(v["mycoWindPrevEye"]).toEqual([10, 4, 10, 1]);
    expect(v["mycoWindDir"]![2]).toBe(4);
    expect(v["mycoWindPrevDir"]![2]).toBe(3);
    expect(v["mycoWindPulse"]!.slice(0, 2).map((x) => Math.round(x * 100) / 100)).toEqual([0.3, 0.2]);
    d.setFrame({ ...frame, time: 9 }); // hidden for a while: no motion from the frame before
    v = bound(m);
    expect(v["mycoWindPrevEye"]).toEqual(v["mycoWindEye"]);
    expect(v["mycoWindPrevDir"]).toEqual(v["mycoWindDir"]);
    d.dispose();
  });

  it("binds the render origin for the gusts, and moves last frame's eye into this frame's render space on a rebase (ADR 0786 §3.2)", () => {
    const d = new BabylonTerrainDetails(scene, "t", sources());
    d.setKinds([kind()]);
    const a = instances(1);
    d.setChunk(0, 0, 1, a.matrices, a.params, box);
    const m = meshes()[0]!.material!;
    d.setFrame({ ...frame, originX: 1024, originZ: -2048 });
    let v = bound(m);
    expect(v["mycoWindPulse"]!.slice(2)).toEqual([1024, -2048]);
    // The camera walks on and render space moves 1,024 m on with it: its eye reads 1,024 m less.
    d.setFrame({ ...frame, eyeX: 11 - 1024, time: 1.02, originX: 2048, originZ: -2048 });
    v = bound(m);
    expect(v["mycoWindPulse"]!.slice(2)).toEqual([2048, -2048]);
    expect(v["mycoWindEye"]!.slice(0, 3)).toEqual([11 - 1024, 4, 10]);
    expect(v["mycoWindPrevEye"]).toEqual([10 - 1024, 4, 10, 1]);
    d.dispose();
  });
});

describe("MycoWind in Babylon's PBR shaders (ADR 0761, 0685)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`places the vertex with this frame's and last frame's values, and Babylon's previous position takes last frame's (${language})`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const d = new BabylonTerrainDetails(scene, "t", {
          grass: grassClump(),
          meshes: () => null,
          material: () => null,
          slotMaterials: () => () => new PBRMaterial("unused", scene),
          warm: () => {},
          warnOnce: () => {},
        });
        d.setKinds([kind()]);
        const a = instances(1);
        d.setChunk(0, 0, 1, a.matrices, a.params, box);
        const mesh = scene.meshes.find((m) => m.name.startsWith("detail:"))!;
        const { vertex } = await shaderText(mesh.material!, mesh);
        const vec4 = language === "wgsl" ? "vec4f" : "vec4";
        expect(vertex.match(/mycoDetailPlace\(positionUpdated/g)).toHaveLength(2);
        expect(vertex).toMatch(/mycoPrevPosition\s*=\s*mycoDetailPlace\(positionUpdated,\s*mycoO,\s*(uniforms\.)?mycoWindPulse\.zw,\s*(uniforms\.)?mycoWindPrevEye,\s*(uniforms\.)?mycoWindPrevDir,\s*(uniforms\.)?mycoWindPulse\.y/);
        expect(vertex).toMatch(/positionUpdated\s*=\s*mycoDetailPlace\(positionUpdated,\s*mycoO,\s*(uniforms\.)?mycoWindPulse\.zw,\s*(uniforms\.)?mycoWindEye,\s*(uniforms\.)?mycoWindDir,\s*(uniforms\.)?mycoWindPulse\.x/);
        // The gusts and the pulse read the world place: render space plus the render origin (ADR 0786 §3.2).
        expect(vertex).toMatch(/mycoAt\s*=\s*mycoOrigin\.xz\s*\+\s*mycoRenderO;/);
        expect(vertex).toMatch(/mycoDetailNoise\(mycoAt \* 0\.045/);
        expect(vertex).toMatch(/dot\(mycoAt, mycoDir\)/);
        expect(vertex.match(new RegExp(`finalPreviousWorld\\s*\\*\\s*${vec4}\\(\\(mycoPrevPosition\\)`, "g"))).toHaveLength(2);
        // Last frame's place is worked out before this frame's moves the vertex, and before Babylon reads it.
        expect(vertex.indexOf("mycoPrevPosition = mycoDetailPlace")).toBeLessThan(vertex.indexOf("positionUpdated = mycoDetailPlace"));
        expect(vertex.indexOf("positionUpdated = mycoDetailPlace")).toBeLessThan(vertex.indexOf("(mycoPrevPosition)"));
        d.dispose();
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
