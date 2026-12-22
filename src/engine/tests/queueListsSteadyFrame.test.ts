// ADR 0732, 0779 §2: a split render pass's later passes draw from lists refilled once a frame, when the camera's cull
// has run (the blended meshes, the decals; ADR 0816 §5). Their object renderers watch the lists Babylon's way (`_ObserveArray`): a `push` into a list that was empty
// marks every submesh of the scene light-dirty, so refilling them with `push` every frame made every draw of every pass
// work out its defines again (the night city: about a quarter of the main thread). A steady frame marks nothing.
//
// A frame graph can't build on a NullEngine, so, as renderQueueOrder.test.ts, this drives the passes' object renderers
// as the frame graph's render context does, and says when the cull task has run (it keeps every mesh).
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { addViewTargets } from "../render/babylon/geometryPasses";
import { stampSurface } from "../render/babylon/queues";
import { addScenePasses } from "../render/babylon/scenePasses";
import { planCameraPasses } from "../render/passPlan";
import { surfaceOf } from "../render/surfaceRules";
import { shaderText } from "./pbrShaderSource";

describe("a split render pass's queue lists on a steady frame", () => {
  let dispose = (): void => {};
  afterEach(() => dispose());

  it("refilling the blended and decal lists marks no submesh of the scene dirty", async () => {
    const engine = new NullEngine();
    (engine as unknown as { buildTextureLayout(): number[] }).buildTextureLayout = () => []; // the object renderer's constructor uses it
    const scene = new Scene(engine);
    const camera = new FreeCamera("view", Vector3.Zero(), scene);
    camera.setTarget(new Vector3(0, 0, 1));
    scene.activeCamera = camera;
    const graph = new FrameGraph(scene, false);
    dispose = () => {
      graph.dispose();
      scene.dispose();
      engine.dispose();
    };
    const cull = new FrameGraphCullObjectsTask("cull", graph, scene);
    const objects = cull.outputObjectList; // what the cull leaves: every mesh (its pass can't run here)
    objects.meshes = scene.meshes;
    objects.particleSystems = [];
    const { clear } = addViewTargets(graph, { index: 0, size: { width: 4, height: 4 }, plan: planCameraPasses(null), samples: 1, depth: true, overdraw: false });
    const passes = addScenePasses(graph, scene, { index: 0, camera, clear, depth: clear.outputDepthTexture, cull, shadowGenerators: [], reads: [], beforeDraw: () => {}, splitTransparent: () => {}, diffuse: null, prepass: null, decals: true, transmissive: true });
    const plane = (name: string, z: number, material: PBRMaterial): Mesh => {
      const m = CreatePlane(name, { size: 1 }, scene);
      m.position.z = z;
      m.material = material;
      return m;
    };
    const wall = plane("wall", 5, new PBRMaterial("wall", scene));
    const glassMaterial = new PBRMaterial("glass", scene);
    glassMaterial.alpha = 0.5;
    glassMaterial.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    stampSurface(glassMaterial, surfaceOf("transparent", "alpha", false, 0, true));
    plane("glass", 3, glassMaterial);
    await shaderText(wall.material!, wall);
    const defines = wall.subMeshes[0]!.materialDefines!;
    expect(defines.isDirty).toBe(false);

    // The passes' renderers take the lists as the frame graph's tasks give them (`objectList.meshes`), every frame.
    const transparent = passes.transparent!.objectRenderer;
    const decals = passes.decals!.objectRenderer;
    for (let frame = 0; frame < 3; frame++) {
      scene.render(false); // a new frame
      cull.onAfterTaskExecute.notifyObservers(cull); // its cull has run: the lists are filled again from what it left
      transparent.renderList = passes.transparent!.objectList.meshes;
      decals.renderList = passes.decals!.objectList.meshes;
      expect(transparent.renderList!.map((m) => m.name)).toEqual(["glass"]);
      expect(transparent.renderList).toBe(passes.transparent!.objectList.meshes); // kept from frame to frame
      expect(defines.isDirty, `frame ${frame}: the wall's draw went dirty`).toBe(false);
    }
    // The lists still follow what's in view.
    glassMaterial.dispose();
    scene.getMeshByName("glass")!.dispose();
    scene.render(false);
    cull.onAfterTaskExecute.notifyObservers(cull);
    expect(passes.transparent!.objectList.meshes!.length).toBe(0);
  });
});
