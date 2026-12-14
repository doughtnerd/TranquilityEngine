// ADR 0736: passes take a mesh's instances as one group (`render/babylon/instanceGroups.ts`). Babylon's own renderer,
// meshes and instances on the null engine, which says it is WebGPU for the per-pass instance lists. What a pass draws
// is read where Babylon hands it over: the submeshes it is given to render, each with its instances.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pbr } from "../render/babylon/enginePbr";
import { keepOutOfSceneDepth } from "../render/babylon/sceneDepthRegistry";

let engine: NullEngine;
let scene: Scene;
let camera: FreeCamera;
let asked: string[];

beforeEach(() => {
  engine = new NullEngine();
  Object.defineProperty(engine, "isWebGPU", { value: true });
  scene = new Scene(engine);
  camera = new FreeCamera("camera", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  scene._intermediateRendering = true; // as a pass that draws into a texture
  asked = [];
});
afterEach(() => engine.dispose());

/** A box and `count` instances of it, named `name1`, `name2`… The box itself isn't in the passes' lists. */
function boxes(name: string, count: number) {
  const source = CreateBox(name, {}, scene);
  source.material = pbr(`${name} material`, scene);
  const instances = Array.from({ length: count }, (_, i) => source.createInstance(`${name}${i + 1}`));
  for (const m of [source, ...instances]) m.computeWorldMatrix(true);
  return { source, instances };
}

/** A pass over `list`, and what it draws when run: "source: its instances". */
function pass(list: AbstractMesh[], ready: (mesh: AbstractMesh) => boolean = () => true) {
  const renderer = new ObjectRenderer("pass", scene);
  renderer.renderList = list;
  renderer.forceLayerMaskCheck = true;
  renderer.customIsReadyFunction = (mesh) => {
    asked.push(mesh.name);
    return ready(mesh);
  };
  let drawn: string[] = [];
  renderer.customRenderFunction = (opaque, alphaTest, transparent) => {
    for (const queue of [opaque, alphaTest, transparent])
      queue.forEach((subMesh: SubMesh) => {
        const mesh = subMesh.getRenderingMesh();
        const batch = mesh._getInstancesRenderList(subMesh._id);
        const self = batch.renderSelf[subMesh._id] ? ["self"] : [];
        drawn.push(`${mesh.name}: ${[...self, ...(batch.visibleInstances[subMesh._id] ?? []).map((i) => i.name)].join(" ")}`);
        mesh._internalAbstractMeshDataInfo._isActiveIntermediate = false; // as drawing it does
      });
  };
  return (): string[] => {
    drawn = [];
    asked.length = 0;
    scene.incrementRenderId();
    renderer.initRender(64, 64);
    renderer.render();
    renderer.finishRender();
    return drawn;
  };
}

describe("instances in a pass (ADR 0736)", () => {
  it("draws every instance, asking one for each mesh", () => {
    const a = boxes("a", 3), b = boxes("b", 2), alone = boxes("alone", 0).source;
    const run = pass([a.instances[0]!, b.instances[0]!, alone, a.instances[1]!, b.instances[1]!, a.instances[2]!]);
    expect(run()).toEqual(["a: a1 a2 a3", "b: b1 b2", "alone: self"]);
    expect(asked).toEqual(["a1", "b1", "alone"]);
  });

  it("gives passes over one list the same instances, frame after frame", () => {
    const { instances } = boxes("a", 3);
    const first = pass(instances), second = pass(instances);
    for (let i = 0; i < 3; i++) expect([first(), second()]).toEqual([["a: a1 a2 a3"], ["a: a1 a2 a3"]]);
  });

  it("follows a list that changes", () => {
    const { instances } = boxes("a", 3);
    const list = [instances[0]!, instances[1]!];
    const run = pass(list);
    run();
    list.push(instances[2]!);
    expect(run()).toEqual(["a: a1 a2 a3"]);
  });

  it.each<[string, (m: AbstractMesh) => void]>([
    ["disabled", (m) => m.setEnabled(false)],
    ["invisible", (m) => (m.isVisible = false)],
    ["on a layer the camera leaves out", (m) => (m.layerMask = 2)],
  ])("leaves out an instance that is %s", (_what, change) => {
    camera.layerMask = 1;
    for (const gone of [0, 1]) {
      const { source, instances } = boxes("a", 3);
      for (const m of [source, ...instances]) m.layerMask = 1;
      change(instances[gone]!);
      expect(pass(instances)()).toEqual([`a: ${["a1", "a2", "a3"].filter((_, i) => i !== gone).join(" ")}`]);
    }
  });

  it("asks every instance when one is kept out of the scene depth", () => {
    const { instances } = boxes("a", 3);
    keepOutOfSceneDepth(instances[1]!, true);
    expect(pass(instances, (m) => m.name !== "a2")()).toEqual(["a: a1 a3"]);
    expect(asked).toEqual(["a1", "a2", "a3"]);
  });

  it("draws a mirrored instance by itself", () => {
    const { instances } = boxes("a", 3);
    instances[1]!.scaling.x = -1;
    instances[1]!.computeWorldMatrix(true);
    pass(instances)();
    expect(asked).toEqual(["a1", "a2", "a3"]);
  });

  it("draws none of a mesh that isn't ready", () => {
    const a = boxes("a", 2), b = boxes("b", 2);
    expect(pass([...a.instances, ...b.instances], (m) => m.name !== "a1")()).toEqual(["b: b1 b2"]);
  });

  it("draws what a pass chooses for itself", () => {
    const { instances } = boxes("a", 3);
    const renderer = new ObjectRenderer("shadow", scene);
    renderer.renderList = instances;
    const choose = () => [instances[2]!, instances[0]!];
    renderer.getCustomRenderList = choose;
    const drawn: string[] = [];
    renderer.customRenderFunction = (opaque) => opaque.forEach((s: SubMesh) => drawn.push((s.getRenderingMesh()._getInstancesRenderList(s._id).visibleInstances[s._id] ?? []).map((i) => i.name).join(" ")));
    scene.incrementRenderId();
    renderer.initRender(64, 64);
    renderer.render();
    renderer.finishRender();
    expect(drawn).toEqual(["a3 a1"]);
    expect(renderer.getCustomRenderList).toBe(choose);
  });
});
