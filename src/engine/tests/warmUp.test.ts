// ADR 0080: what a scene load warms up (the warm set), the script scan that feeds it, and the
// Babylon warmer that draws each mesh once, hidden, on Babylon's NullEngine.
import { readFileSync } from "node:fs";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets } from "../index";
import { effectClock, PipelineWarmer, WARM_PREFIX } from "../render/babylon/warmUp";
import { nextBatchSize } from "../render/batchSize";
import { projectScriptAssetRefs, scriptAssetRefs } from "../scene/scriptAssetRefs";
import { _setScriptAssetRefs, warmSet, warmSetEmpty } from "../scene/warmUp";
import { loadMeshes, materialSlots } from "../scene/models";
import { modelBaseMaterial } from "../render/babylon/modelMaterials";
import { modelSubMeshes } from "../render/babylon/modelVertices";

const renderer = (data: Record<string, unknown>) => ({ type: "engine.MeshRenderer", data });

describe("the script scan (ADR 0080)", () => {
  it("finds prefab and material files named in string literals, with or without asset:", () => {
    const source = [
      'export const SPLASH = "prefabs/splash.prefab.json";',
      "const ball = 'asset:prefabs/ball.prefab.json';",
      "const m = `materials/wood.material.json`;",
      'const computed = `prefabs/${name}.prefab.json`;', // a substitution: not a literal path
      'const other = "images/a.png";',
    ].join("\n");
    expect(scriptAssetRefs(source).sort()).toEqual(["materials/wood.material.json", "prefabs/ball.prefab.json", "prefabs/splash.prefab.json"]);
  });

  it("keeps a project's references to files that exist", () => {
    const refs = projectScriptAssetRefs(['const a = "prefabs/a.prefab.json"; const b = "prefabs/gone.prefab.json";'], (p) => p === "prefabs/a.prefab.json");
    expect(refs).toEqual(["prefabs/a.prefab.json"]);
  });
});

describe("the warm set (ADR 0080)", () => {
  beforeEach(() => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "scenes/main.scene.json": {
          format: "myco.scene@1",
          settings: { preload: ["materials/glow.material.json"] },
          nodes: [
            { id: "rock", name: "Rock", components: [renderer({ mesh: "builtin:cube", material: "asset:materials/rock.material.json" })] },
            { id: "boat", name: "Boat", prefab: "prefabs/boat.prefab.json" },
            { id: "spawner", name: "Spawner", components: [{ type: "game.Spawner", data: { wreck: "asset:prefabs/wreck.prefab.json" } }] },
          ],
        },
        "prefabs/boat.prefab.json": { format: "myco.scene@1", nodes: [{ id: "b", name: "Boat", components: [renderer({ mesh: "builtin:capsule", castShadows: false })] }] },
        "prefabs/wreck.prefab.json": { format: "myco.scene@1", nodes: [{ id: "w", name: "Wreck", components: [renderer({ mesh: "builtin:cylinder", receiveShadows: false })] }] },
        "prefabs/splash.prefab.json": {
          format: "myco.scene@1",
          nodes: [{ id: "s", name: "Splash", components: [renderer({ mesh: "builtin:sphere", material: "asset:materials/splash.material.json" }), { type: "game.Fade", data: {} }] }],
        },
        "materials/rock.material.json": { shader: "lit" },
        "materials/glow.material.json": { shader: "lit" },
        "materials/splash.material.json": { shader: "lit" },
      }),
    );
  });
  afterEach(() => _setScriptAssetRefs([]));

  it("takes the scene's meshes, its prefab instances, prefabs its data names, and its preload list", () => {
    const set = warmSet("scenes/main.scene.json");
    expect(set.meshes.map((m) => m.mesh).sort()).toEqual(["builtin:capsule", "builtin:cube", "builtin:cylinder", "builtin:sphere"]);
    expect(set.meshes.find((m) => m.mesh === "builtin:capsule")!.castShadows).toBe(false);
    expect(set.meshes.find((m) => m.mesh === "builtin:cylinder")!.receiveShadows).toBe(false);
    expect(set.meshes.find((m) => m.mesh === "builtin:sphere")!.material).toBe("asset:materials/glow.material.json"); // the preload list's material, on a sphere
    expect(set.prefabs.sort()).toEqual(["prefabs/boat.prefab.json", "prefabs/wreck.prefab.json"]);
  });

  it("adds what the scripts name, with the blended variant for a node a script drives", () => {
    _setScriptAssetRefs(["prefabs/splash.prefab.json"]);
    const splash = warmSet("scenes/main.scene.json").meshes.find((m) => m.material === "asset:materials/splash.material.json")!;
    expect(splash.blended).toBe(true); // Splash has a script, which may fade it
    expect(warmSet("scenes/main.scene.json").meshes.find((m) => m.mesh === "builtin:cube")!.blended).toBe(false);
  });

  it("takes the blended variant for a renderer under a scripted node too: a ship's script fades its sails", () => {
    Assets.addSource(
      Assets.fromObject({
        "prefabs/ship.prefab.json": {
          format: "myco.scene@1",
          nodes: [
            { id: "ship", name: "Ship", components: [{ type: "game.Fade", data: {} }] },
            { id: "visual", name: "Visual", parent: "ship", components: [] },
            { id: "sails", name: "Sails", parent: "visual", components: [renderer({ mesh: "asset:models/sails.glb" })] },
          ],
        },
      }),
    );
    _setScriptAssetRefs(["prefabs/ship.prefab.json"]);
    const set = warmSet("scenes/main.scene.json");
    expect(set.meshes.find((m) => m.mesh === "asset:models/sails.glb")!.blended).toBe(true);
    expect(set.meshes.find((m) => m.mesh === "builtin:cube")!.blended).toBe(false); // nothing above it has a script
  });

  it("keeps a renderer's slot materials, as a warm mesh of its own (ADR 0089)", () => {
    Assets.addSource(
      Assets.fromObject({
        "prefabs/lamp.prefab.json": {
          format: "myco.scene@1",
          nodes: [
            { id: "a", name: "Lamp", components: [renderer({ mesh: "asset:models/lamp.glb", materials: ["", "asset:materials/rock.material.json"] })] },
            { id: "b", name: "Plain lamp", components: [renderer({ mesh: "asset:models/lamp.glb", materials: ["", ""] })] },
          ],
        },
      }),
    );
    const lamps = warmSet(null, ["prefabs/lamp.prefab.json"]).meshes;
    expect(lamps).toHaveLength(2); // the slot material makes it another mesh to warm
    expect(lamps.find((m) => m.materials)!.materials).toEqual(["", "asset:materials/rock.material.json"]);
    expect(lamps.filter((m) => !m.materials)).toHaveLength(1); // empty slots follow `material`
  });

  describe("skinned meshes and instance overrides (ADR 0816 §4)", () => {
    const skinned = (data: Record<string, unknown>) => ({ type: "engine.SkinnedMeshRenderer", data });
    const BODY = "asset:models/folk.glb#Body";
    beforeEach(() => {
      Assets.addSource(
        Assets.fromObject({
          "scenes/town.scene.json": {
            format: "myco.scene@1",
            nodes: [
              {
                id: "tobias",
                name: "Tobias",
                prefab: "prefabs/folk.prefab.json",
                overrides: [
                  { target: ["body"], component: "engine.SkinnedMeshRenderer", field: "material", value: "asset:materials/glow.material.json" },
                  { target: ["hat"], component: "engine.MeshRenderer", field: "material", value: "asset:materials/splash.material.json" },
                ],
              },
              { id: "anna", name: "Anna", prefab: "prefabs/folk.prefab.json" },
              { id: "ben", name: "Ben", prefab: "prefabs/folk.prefab.json" },
              { id: "ghost", name: "Ghost", components: [skinned({ mesh: BODY, materials: ["", "asset:materials/rock.material.json"], castShadows: false, receiveShadows: false })] },
              { id: "empty", name: "No mesh yet", components: [skinned({})] },
            ],
          },
          "prefabs/folk.prefab.json": {
            format: "myco.scene@1",
            nodes: [
              { id: "figure", name: "Folk", components: [{ type: "engine.Skeleton", data: { skeleton: "asset:models/folk.glb#Skeleton" } }] },
              { id: "body", name: "Body", parent: "figure", components: [skinned({ mesh: BODY, material: "asset:materials/rock.material.json" })] },
              { id: "hat", name: "Hat", parent: "figure", components: [renderer({ mesh: "builtin:cone", material: "asset:materials/rock.material.json" })] },
            ],
          },
        }),
      );
    });

    it("warms a MeshRenderer with the material a prefab instance's override sets, beside the prefab's own", () => {
      const hats = warmSet("scenes/town.scene.json").meshes.filter((m) => m.mesh === "builtin:cone");
      expect(hats.map((m) => m.material).sort()).toEqual(["asset:materials/rock.material.json", "asset:materials/splash.material.json"]);
    });

    it("takes each SkinnedMeshRenderer's saved data, once per distinct draw, with the material an instance's override sets", () => {
      const set = warmSet("scenes/town.scene.json");
      expect(set.skinned).toEqual([
        { mesh: BODY, material: "asset:materials/glow.material.json", castShadows: true, receiveShadows: true }, // Tobias: the override's material
        { mesh: BODY, material: "asset:materials/rock.material.json", castShadows: true, receiveShadows: true }, // Anna and Ben: the prefab's, once
        { mesh: BODY, material: "", materials: ["", "asset:materials/rock.material.json"], castShadows: false, receiveShadows: false },
      ]);
      expect(set.meshes.some((m) => m.mesh === BODY)).toBe(false); // not drawn as a MeshRenderer draws it: another vertex layout
    });

    it("warms a prefab's skinned meshes when the prefab is preloaded, and has nothing skinned without any", () => {
      expect(warmSet(null, ["prefabs/folk.prefab.json"]).skinned).toEqual([{ mesh: BODY, material: "asset:materials/rock.material.json", castShadows: true, receiveShadows: true }]);
      expect(warmSet("scenes/main.scene.json").skinned).toBeUndefined();
    });

    it("counts a set with only skinned meshes as something to draw", () => {
      const only = { meshes: [], effects: [], worldUI: false };
      expect(warmSetEmpty(only)).toBe(true);
      expect(warmSetEmpty({ ...only, skinned: [{ mesh: BODY, material: "", castShadows: true, receiveShadows: true }] })).toBe(false);
    });
  });

  it("warms a renderer its scene's bake lightmapped in that variant at its atlas's scale, and one the bake leaves out plain (ADR 0690 §7, 0820)", () => {
    Assets.addSource(
      Assets.fromObject({
        "scenes/lit.scene.json": {
          format: "myco.scene@1",
          nodes: [
            { id: "a", name: "Wall", components: [renderer({ mesh: "builtin:cube", contributeGI: true })] },
            { id: "b", name: "Prop", components: [renderer({ mesh: "builtin:sphere" })] },
            // Added after the bake (or it took no lightmap): it draws the plain variant, whatever `contributeGI` says.
            { id: "c", name: "Stall", components: [renderer({ mesh: "builtin:cylinder", contributeGI: true })] },
            // A node's key in the bake is its ids from the scene's top down, as the World reads it (`lightmapNodeKey`).
            { id: "g", name: "Group", components: [] },
            { id: "d", name: "Floor", parent: "g", components: [renderer({ mesh: "builtin:plane", contributeGI: true })] },
            { id: "e", name: "Loose", components: [renderer({ mesh: "builtin:capsule", contributeGI: true })] },
          ],
        },
        "scenes/lit.lightmaps/lightmaps.json": {
          format: "myco.lightmaps@1",
          settings: { directional: true },
          atlases: [
            { width: 64, height: 64, light: "light-0.png", direction: "dir-0.png", scale: 64 },
            { width: 64, height: 64, light: "light-1.png", direction: "dir-1.png" },
          ],
          renderers: { a: { atlas: 0, scaleOffset: [1, 1, 0, 0] }, "g/d": { atlas: 1, scaleOffset: [1, 1, 0, 0] }, "g/e": { atlas: 1, scaleOffset: [1, 1, 0, 0] } },
        },
      }),
    );
    const meshes = warmSet("scenes/lit.scene.json").meshes;
    const of = (mesh: string) => meshes.filter((m) => m.mesh === mesh).map((m) => [m.lightmapped, m.lightmapScale]);
    expect(of("builtin:cube")).toEqual([["directional", 64]]);
    expect(of("builtin:plane")).toEqual([["directional", undefined]]);
    expect(of("builtin:cylinder")).toEqual([[undefined, undefined]]);
    expect(of("builtin:capsule")).toEqual([[undefined, undefined]]); // the bake's `g/e` is another node
    expect(of("builtin:sphere")).toEqual([[undefined, undefined]]);
  });

  it("warms a model whose bake lightmaps only some of its meshes both ways (ADR 0820)", () => {
    Assets.addSource(
      Assets.fromObject({
        "scenes/part.scene.json": { format: "myco.scene@1", nodes: [{ id: "a", name: "Boat", components: [renderer({ mesh: "builtin:cube", contributeGI: true })] }] },
        "scenes/part.lightmaps/lightmaps.json": {
          format: "myco.lightmaps@1",
          settings: { directional: false },
          atlases: [{ width: 64, height: 64, light: "light-0.png" }],
          renderers: { a: { meshes: [{ atlas: 0, scaleOffset: [1, 1, 0, 0] }, null] } },
        },
      }),
    );
    const meshes = warmSet("scenes/part.scene.json").meshes;
    expect(meshes.map((m) => m.lightmapped).sort()).toEqual(["flat", undefined]);
  });

  it("warms files given at runtime (SceneManager.preload) without a scene", () => {
    const set = warmSet(null, ["prefabs/boat.prefab.json"]);
    expect(set.meshes.map((m) => m.mesh)).toEqual(["builtin:capsule"]);
  });

  it("matches file endings in any case, as scene paths do (ADR 0467)", () => {
    Assets.addSource(
      Assets.fromObject({
        "prefabs/Boss.Prefab.JSON": { format: "myco.scene@1", nodes: [{ id: "b", name: "Boss", components: [renderer({ mesh: "builtin:plane" })] }] },
        "materials/Gold.Material.JSON": { shader: "lit" },
        "fx/Spark.Particles.JSON": { format: "myco.particles@1" },
      }),
    );
    const set = warmSet(null, ["prefabs/Boss.Prefab.JSON", "materials/Gold.Material.JSON", "fx/Spark.Particles.JSON"]);
    expect(set.meshes.map((m) => m.mesh).sort()).toEqual(["builtin:plane", "builtin:sphere"]);
    expect(set.meshes.find((m) => m.mesh === "builtin:sphere")!.material).toBe("asset:materials/Gold.Material.JSON");
    expect(set.prefabs).toEqual(["prefabs/Boss.Prefab.JSON"]);
    expect(set.effects).toEqual(["fx/Spark.Particles.JSON"]);
  });

  it("skips files that aren't in the project", () => {
    expect(warmSet(null, ["prefabs/gone.prefab.json"]).meshes).toEqual([]);
  });
});

/**
 * Draw `warmer`'s batches until its meshes are drawn as the scene draws them (all a load waits for), then place the
 * batch of their extra variants, drawn later in the background (ADR 0698 §4).
 */
async function placeVariants(warmer: PipelineWarmer, scene: Scene, camera: TargetCamera, casters: AbstractMesh[] = []): Promise<void> {
  scene.activeCamera = camera;
  warmer.beforeRender(camera, []);
  for (let i = 0; i < 300 && warmer.busy; i++) {
    scene.render();
    warmer.afterRender();
    await new Promise((r) => setTimeout(r, 2)); // Babylon finishes a compile on a timer
    if (warmer.busy) warmer.beforeRender(camera, []);
  }
  warmer.beforeRender(camera, casters);
}

describe("the Babylon warmer (ADR 0080)", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  let warmer: PipelineWarmer;
  let fallback: PBRMaterial;
  const warmMeshes = () => scene.meshes.filter((m) => m.name.startsWith(WARM_PREFIX));

  beforeEach(() => {
    babylon = new NullEngine();
    scene = new Scene(babylon);
    camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    camera.setTarget(Vector3.Zero());
    fallback = new PBRMaterial("fallback", scene);
    const shared = new PBRMaterial("material:materials/splash.material.json", scene);
    const materialFor = (p: string) => (p.includes("splash") ? shared : null);
    warmer = new PipelineWarmer({
      scene,
      materials: {
        material: materialFor,
        slotMaterials: (w) => () => (w.material ? materialFor(w.material) : null) ?? fallback,
        isGraph: () => false,
        fogless: () => false,
        loading: () => false,
        instancing: () => "off",
        warmVariants: () => [],
      },
    });
  });
  afterEach(() => {
    warmer.dispose();
    scene.dispose();
    babylon.dispose();
  });

  it("draws each mesh tiny just in front of the camera, with its shadow casters, then removes it and resolves", async () => {
    let resolved = false;
    const done = warmer.add([{ mesh: "builtin:sphere", material: "asset:materials/splash.material.json", castShadows: true, receiveShadows: false, blended: true }]).then(() => (resolved = true));
    const casters: Mesh[] = [];
    warmer.beforeRender(camera, casters);
    const meshes = warmMeshes();
    expect(meshes).toHaveLength(1); // as the scene draws it: the shared material; its blended copy comes later
    expect(casters).toHaveLength(1);
    const at = meshes[0]!.getWorldMatrix().getTranslation();
    const d = Vector3.Distance(at, camera.position);
    expect(d).toBeGreaterThan(camera.minZ); // past the near plane, so it isn't clipped
    expect(d).toBeLessThan(camera.minZ * 5);
    expect(Vector3.Dot(at.subtract(camera.position), camera.getTarget().subtract(camera.position))).toBeGreaterThan(0); // in front
    expect(meshes[0]!.getWorldMatrix().m[0]).toBeLessThan(1e-4); // too small to cover a pixel
    expect(meshes[0]!.receiveShadows).toBe(false);
    scene.activeCamera = camera;
    let frames = 0;
    while (!resolved && frames < 300) {
      scene.render(); // as the frame graph does: the draw readies the materials
      warmer.afterRender();
      frames++;
      // Babylon finishes a compile on a timer, not a microtask: yield to it, so the frame count doesn't depend on CPU speed.
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(frames).toBeLessThan(100); // done once drawn ready (240 frames is giving up)
    await done;
    expect(warmMeshes()).toHaveLength(0);
    expect(warmer.busy).toBe(false);
    // Then, in the background (nothing waits: not busy), the blended copy, drawn beside the shared material again.
    const later: Mesh[] = [];
    warmer.beforeRender(camera, later);
    expect(warmer.busy).toBe(false);
    const variants = warmMeshes();
    expect(variants).toHaveLength(2);
    expect(variants.map((m) => (m.material as PBRMaterial).transparencyMode)).toContain(PBRMaterial.PBRMATERIAL_ALPHABLEND);
    expect(later).toHaveLength(2);
    for (let i = 0; i < 300 && warmMeshes().length; i++) {
      scene.render();
      warmer.afterRender();
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(warmMeshes()).toHaveLength(0);
    expect(scene.materials.some((m) => m.name.endsWith(":blend"))).toBe(false); // the copy went too
  });

  it("draws the extra variants during a load's wait, and in play only while no pipeline compiles (ADR 0821, gap 18; ADR 0698 §4)", async () => {
    let loading = true;
    let pending = 2; // pipelines compiling: a load's wait draws on all the same
    const shared = scene.materials.find((m) => m.name === "material:materials/splash.material.json") as PBRMaterial;
    const loadWarmer = new PipelineWarmer({
      scene,
      materials: { material: () => shared, slotMaterials: () => () => shared, isGraph: () => false, fogless: () => false, loading: () => false, instancing: () => "off", warmVariants: () => [] },
      loading: () => loading,
      pendingCompiles: () => pending,
    });
    const blended = { mesh: "builtin:sphere", material: "asset:materials/splash.material.json", castShadows: false, receiveShadows: true, blended: true } as const;
    const copies = () => warmMeshes().map((m) => m.material?.name);
    try {
      void loadWarmer.add([blended]);
      await placeVariants(loadWarmer, scene, camera);
      expect(loadWarmer.busy).toBe(false);
      expect(loadWarmer.variantsPending).toBe(true); // readiness waits for these too
      loadWarmer.beforeRender(camera, []);
      expect(copies()).toContain(`${WARM_PREFIX}${shared.name}:blend`); // drawn behind the loading screen
      for (let i = 0; i < 300 && loadWarmer.variantsPending; i++) {
        scene.render();
        loadWarmer.afterRender();
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(loadWarmer.variantsPending).toBe(false);

      // In play (content a script made): a few at a time, and not while the last ones' pipelines compile.
      loading = false;
      void loadWarmer.rewarm();
      await placeVariants(loadWarmer, scene, camera);
      loadWarmer.beforeRender(camera, []);
      expect(warmMeshes()).toHaveLength(0);
      pending = 0;
      loadWarmer.beforeRender(camera, []);
      expect(copies()).toContain(`${WARM_PREFIX}${shared.name}:blend`);
    } finally {
      loadWarmer.dispose();
    }
  });

  it("keeps a blended copy's texture in step with a material whose texture arrives later", async () => {
    void warmer.add([{ mesh: "builtin:sphere", material: "asset:materials/splash.material.json", castShadows: false, receiveShadows: true, blended: true }]);
    await placeVariants(warmer, scene, camera);
    const shared = scene.materials.find((m) => m.name === "material:materials/splash.material.json") as PBRMaterial;
    const blend = scene.materials.find((m) => m.name.endsWith(":blend")) as PBRMaterial;
    expect(blend.albedoTexture).toBeNull();
    shared.albedoTexture = new Texture(null, scene); // the material asset's texture loads
    warmer.beforeRender(camera, []);
    expect(blend.albedoTexture).toBe(shared.albedoTexture);
  });

  it("leaves no textures behind, however often everything is warmed again", async () => {
    const shared = scene.materials.find((m) => m.name === "material:materials/splash.material.json") as PBRMaterial;
    shared.albedoTexture = new Texture("splash.png", scene);
    const own = scene.textures.slice();
    void warmer.add([{ mesh: "builtin:sphere", material: "asset:materials/splash.material.json", castShadows: false, receiveShadows: true, blended: true }]);
    for (let tier = 0; tier < 3; tier++) {
      await placeVariants(warmer, scene, camera);
      for (let i = 0; i < 300 && warmMeshes().length; i++) {
        scene.render();
        warmer.afterRender();
        await new Promise((r) => setTimeout(r, 2));
      }
      expect(warmMeshes()).toHaveLength(0);
      expect(scene.textures).toEqual(own); // the blended copy's textures went with it, the material's stay
      void warmer.rewarm();
    }
  });

  it("draws the renderer's probe copies of a built-in material too, and keeps them (ADR 0080, 0054)", async () => {
    const probeCopy = new PBRMaterial("material:materials/splash.material.json:probe", scene);
    (warmer as unknown as { deps: { probeVariants?: (b: PBRMaterial) => PBRMaterial[] } }).deps.probeVariants = () => [probeCopy];
    void warmer.add([{ mesh: "builtin:sphere", material: "asset:materials/splash.material.json", castShadows: false, receiveShadows: true, blended: false }]);
    await placeVariants(warmer, scene, camera);
    expect(warmMeshes().map((m) => m.material)).toContain(probeCopy);
    warmer.dispose();
    expect(scene.materials).toContain(probeCopy); // the renderer's, not the batch's
  });

  it("warms everything again when asked (a new quality tier), skipping what's already queued", async () => {
    const item = { mesh: "builtin:cube", material: "", castShadows: false, receiveShadows: true, blended: false };
    void warmer.add([item]);
    void warmer.rewarm(); // already queued: not twice
    expect((warmer as unknown as { queue: unknown[] }).queue).toHaveLength(1);
    warmer.beforeRender(camera, []);
    expect(warmMeshes()).toHaveLength(1);
  });

  it("waits for a view camera before drawing", () => {
    void warmer.add([{ mesh: "builtin:cube", material: "", castShadows: false, receiveShadows: true, blended: false }]);
    warmer.beforeRender(null, []);
    expect(warmMeshes()).toHaveLength(0);
    warmer.beforeRender(camera, []);
    expect(warmMeshes()).toHaveLength(1);
    expect(warmMeshes()[0]!.material).toBe(fallback); // no material asset: what a renderer without one draws
  });
});

describe("warm batch sizing (ADR 0080)", () => {
  it("doubles while a batch's effects are cheap, and scales to the budget when they aren't", () => {
    expect(nextBatchSize(4, 2, 24, 12)).toBe(8); // effects mostly shared: grow
    expect(nextBatchSize(16, 0, 24, 12)).toBe(24); // capped
    expect(nextBatchSize(4, 48, 24, 12)).toBe(1); // 48 ms of a 12 ms budget for 4 meshes: one at a time
    expect(nextBatchSize(8, 24, 24, 12)).toBe(4); // twice the budget: half the size
    expect(nextBatchSize(1, 200, 24, 12)).toBe(1); // never below one
  });

  it("times the engine's effect creation", () => {
    const engine = new NullEngine();
    const clock = effectClock(engine);
    const before = clock.ms();
    const original = (engine as unknown as { createEffect: unknown }).createEffect;
    expect(original).not.toBeUndefined();
    clock.dispose();
    expect(clock.ms()).toBe(before);
    engine.dispose();
  });
});

describe("the warmer draws the variants the scene will (ADR 0106, 0108)", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  beforeEach(() => {
    babylon = new NullEngine();
    scene = new Scene(babylon);
    camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    camera.setTarget(Vector3.Zero());
  });
  afterEach(() => {
    scene.dispose();
    babylon.dispose();
  });

  const warmerWith = (mode: "auto" | "thin" | "off", variants: PBRMaterial[] = []) => {
    const shared = new PBRMaterial("material:a", scene);
    const disposed: string[] = [];
    const warmer = new PipelineWarmer({
      scene,
      materials: {
        material: () => shared,
        slotMaterials: () => () => shared,
        isGraph: () => true,
        fogless: () => false,
        loading: () => false,
        instancing: () => mode,
        warmVariants: () => variants.map((material) => ({ material, dispose: () => disposed.push(material.name) })),
      },
    });
    return { warmer, disposed };
  };
  const warm = (warmer: PipelineWarmer) => warmer.add([{ mesh: "builtin:cube", material: "asset:a.material.json", castShadows: true, receiveShadows: true, blended: false }]);

  it("draws instanced materials as an instance of a hidden source", () => {
    const { warmer } = warmerWith("auto");
    void warm(warmer);
    const casters: AbstractMesh[] = [];
    warmer.beforeRender(camera, casters);
    const instance = scene.meshes.find((m) => m.name.startsWith(WARM_PREFIX) && m.name.endsWith(":instance"))!;
    expect(instance).toBeTruthy();
    expect((instance as InstancedMesh).sourceMesh.isVisible).toBe(false);
    expect(casters).toEqual([instance]);
    warmer.dispose();
  });

  it("draws thin materials as a thin instance", () => {
    const { warmer } = warmerWith("thin");
    void warm(warmer);
    warmer.beforeRender(camera, []);
    const mesh = scene.meshes.find((m) => m.name.startsWith(WARM_PREFIX)) as Mesh;
    expect(mesh.thinInstanceCount).toBe(1);
    warmer.dispose();
  });

  it("draws every keyword variant it's given and disposes them with the batch", async () => {
    const v1 = new PBRMaterial("variant1", scene), v2 = new PBRMaterial("variant2", scene);
    const { warmer, disposed } = warmerWith("off", [v1, v2]);
    void warm(warmer);
    await placeVariants(warmer, scene, camera);
    expect(scene.meshes.filter((m) => m.name.startsWith(WARM_PREFIX)).map((m) => m.material?.name)).toEqual(["material:a", "variant1", "variant2"]);
    warmer.dispose();
    expect(disposed).toEqual(["variant1", "variant2"]);
  });
});

describe("the warmer draws a model's material slots (ADR 0080, 0089)", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let camera: TargetCamera;
  const lamp = () => `data:application/octet-stream;base64,${readFileSync(new URL("../../../samples/playground3d/models/lamp.glb", import.meta.url)).toString("base64")}`;
  beforeEach(() => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "models/lamp.glb": lamp() }));
    babylon = new NullEngine();
    scene = new Scene(babylon);
    camera = new TargetCamera("view", new Vector3(0, 2, 10), scene);
    camera.setTarget(Vector3.Zero());
  });
  afterEach(() => {
    scene.dispose();
    babylon.dispose();
  });

  it("draws each model mesh with its slots' materials, and varies every slot's material", async () => {
    const meshes = await loadMeshes("asset:models/lamp.glb");
    const slots = materialSlots(meshes);
    expect(slots.length).toBeGreaterThan(1);
    const rock = new PBRMaterial("material:rock", scene);
    const cache = new WeakMap<object, BabylonMaterial>();
    const multis = new WeakMap<object, Map<string, MultiMaterial>>();
    const probeCopies = new Map<PBRMaterial, PBRMaterial>();
    const keywordOf = new Map<BabylonMaterial, PBRMaterial>();
    const warmer = new PipelineWarmer({
      scene,
      materials: {
        material: () => null,
        slotMaterials: (w) => {
          // As the renderer: slot i draws `materials[i]`, else the model's own.
          const pick = new Map(slots.map((s, i) => [s.surface, w.materials?.[i] ? rock : null]));
          return (src, mesh) => {
            const m = modelBaseMaterial(scene, cache, src, (s) => pick.get(s) ?? null, multis)!;
            if (m instanceof MultiMaterial) modelSubMeshes(src, mesh);
            return m;
          };
        },
        isGraph: () => false,
        fogless: () => false,
        loading: () => false,
        instancing: () => "off",
        warmVariants: (m) => {
          let v = keywordOf.get(m);
          if (!v) keywordOf.set(m, (v = new PBRMaterial(`${m.name}:keyword`, scene)));
          return [{ material: v, dispose: () => {} }];
        },
      },
      probeVariants: (base) => {
        let p = probeCopies.get(base);
        if (!p) probeCopies.set(base, (p = new PBRMaterial(`${base.name}:probe`, scene)));
        return [p];
      },
    });
    const rockSlot = slots.findIndex((s) => s.name === "Metal");
    const materials = slots.map((_, i) => (i === rockSlot ? "asset:rock.material.json" : ""));
    void warmer.add([{ mesh: "asset:models/lamp.glb", material: "", materials, castShadows: false, receiveShadows: true, blended: false }]);
    await placeVariants(warmer, scene, camera);
    const warm = scene.meshes.filter((m) => m.name.startsWith(WARM_PREFIX));
    const drawn = warm.map((m) => m.material!);
    // The slot's material is drawn, alone (a one-material mesh) or as a multi-material's part.
    const copy = (m: BabylonMaterial) => /:(keyword|probe)$/.test(m.name);
    const all = drawn.filter((m) => !copy(m)).flatMap((m) => (m instanceof MultiMaterial ? m.subMaterials : [m]));
    expect(all).toContain(rock);
    // Every slot's material gets its keyword copies, drawn on a mesh of its own.
    for (const m of new Set(all)) expect(drawn).toContain(keywordOf.get(m!));
    // A multi-material is drawn with its submeshes, and its parts get no probe copies (the renderer makes none).
    const multi = warm.find((m) => m.material instanceof MultiMaterial);
    if (multi) {
      expect(multi.subMeshes.length).toBeGreaterThan(1);
      for (const part of (multi.material as MultiMaterial).subMaterials) {
        const alone = warm.some((m) => m.material === part);
        if (!alone) expect(drawn).not.toContain(probeCopies.get(part as PBRMaterial));
      }
    }
    // A one-material mesh gets its probe copy.
    const single = warm.find((m) => m.material instanceof PBRMaterial && !m.material.name.endsWith(":keyword") && !m.material.name.endsWith(":probe"))!;
    expect(drawn).toContain(probeCopies.get(single.material as PBRMaterial));
    warmer.dispose();
  });
});
