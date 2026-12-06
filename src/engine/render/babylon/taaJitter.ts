/**
 * The TAA jitter, per camera (ADR 0685). Babylon's TAA moves every vertex by a sub-pixel offset through a material
 * plugin, and its `TAAMaterialManager` keeps that offset per material: each TAA post-process makes a manager that claims
 * every material of its scene, and registers a factory, under one global name, that claims every material made
 * afterwards in any scene. So one camera's jitter reached every view that drew the same materials (in play mode the
 * editor's scene view, anti-aliased, jittered what the game view drew without TAA: its picture never settled), and the
 * Inspector's previews and thumbnails, in scenes of their own.
 *
 * Here one manager per scene holds the offset its materials read, and it is zero except while a TAA camera's own pass
 * draws: `adoptJitter` takes a TAA post-process's manager away (its offsets go into a vector of its own) and returns the
 * hooks that put them into the scene's manager around that camera's pass.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { Vector2 } from "@babylonjs/core/Maths/math.vector.js";
import type { ThinTAAPostProcess } from "@babylonjs/core/PostProcesses/thinTAAPostProcess.js";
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

/** A stand-in for the manager a TAA post-process makes: it holds that post-process's offsets and claims nothing. */
class OwnJitter {
  readonly jitter = new Vector2();
  isEnabled = true;
  dispose(): void {}
}

/**
 * Take `post`'s jitter (set `reprojectHistory` first: that makes Babylon's manager) into a vector of its own; `begin`
 * puts it into the scene's materials before the camera's pass draws and `end` puts zero back after. Allocates nothing
 * per frame.
 */
export function adoptJitter(post: ThinTAAPostProcess, scene: Scene): { begin(): void; end(): void } {
  const internals = post as unknown as { _taaMaterialManager: { dispose(): void } | null };
  internals._taaMaterialManager?.dispose(); // its plugins let go of their materials
  UnregisterMaterialPlugin(BABYLON_FACTORY);
  const own = new OwnJitter();
  internals._taaMaterialManager = own;
  const manager = sceneManager(scene);
  const claim = manager as unknown as ManagerInternals;
  for (const m of scene.materials) claim._getPlugin(m); // back to the scene's manager
  return {
    begin: () => manager.jitter.copyFrom(own.jitter),
    end: () => manager.jitter.set(0, 0),
  };
}
