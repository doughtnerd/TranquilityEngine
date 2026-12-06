/**
 * The TAA jitter, per camera (ADR 0685). Babylon's TAA moves every vertex by a sub-pixel offset through a material
 * plugin, and its `TAAMaterialManager` keeps that offset per material: each TAA post-process makes a manager that claims
 * every material of its scene, and registers a factory, under one global name, that claims every material made
 * afterwards in any scene. So one camera's jitter reached every view that drew the same materials (in play mode the
 * editor's scene view, anti-aliased, jittered what the game view drew without TAA: its picture never settled), and the
 * Inspector's previews and thumbnails, in scenes of their own.
 *
 * Here one manager per scene holds the offset its materials read (`sceneJitter`), and the TAA task (`temporalAA.ts`)
 * sets it only while its own camera's pass draws.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import type { Vector2 } from "@babylonjs/core/Maths/math.vector.js";
import { TAAMaterialManager } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/taaMaterialManager.js";
import type { Scene } from "@babylonjs/core/scene.js";

/** The global name Babylon registers each manager's factory under. */
const BABYLON_FACTORY = "TAAJitter";

/** What this module reads of Babylon's manager beyond its typings. */
interface ManagerInternals {
  _getPlugin(material: Material): MaterialPluginBase | null;
}

const managers = new WeakMap<Scene, TAAMaterialManager>();

/** The scene's manager, made on first use, with a factory that claims the scene's own new materials only. */
function sceneManager(scene: Scene): TAAMaterialManager {
  let manager = managers.get(scene);
  if (!manager) {
    // A mesh without a material reads `scene.defaultMaterial`, whose first read makes one, which the factory claims,
    // which marks its meshes dirty, which reads it again: the stack overflowed. Made first, it exists.
    void scene.defaultMaterial;
    const made = new TAAMaterialManager(scene);
    UnregisterMaterialPlugin(BABYLON_FACTORY);
    const name = `MycoTAAJitter${scene.uid}`;
    const claim = made as unknown as ManagerInternals;
    RegisterMaterialPlugin(name, (m) => (m.getScene() === scene ? claim._getPlugin(m) : null));
    scene.onDisposeObservable.addOnce(() => {
      UnregisterMaterialPlugin(name);
      made.dispose();
      managers.delete(scene);
    });
    made.jitter.set(0, 0);
    managers.set(scene, made);
    manager = made;
  }
  return manager;
}

/**
 * The offset the scene's materials read, in clip space (x, y). Set it before a TAA camera's own pass draws and back to
 * zero after; zero everywhere else. The vector is the scene's own: set it, don't keep another.
 */
export function sceneJitter(scene: Scene): Vector2 {
  return sceneManager(scene).jitter;
}
