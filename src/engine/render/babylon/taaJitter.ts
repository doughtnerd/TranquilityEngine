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
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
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

/** A camera's jitter this frame, in its internal pixels (`cameraJitter`). */
export interface PixelJitter {
  x: number;
  y: number;
}

const cameraJitters = new WeakMap<Camera, PixelJitter>();

/**
 * The offset TAA or the upscaler moves `camera`'s passes by this frame, in its internal pixels along the image's axes
 * (rows up from NDC y = −1; clip space × size / 2): written each frame before the graph runs (`updateScreenSpacePasses`),
 * zero for a camera neither jitters. Passes that read the jittered geometry and rebuild its surfaces (the many-lights
 * pass, ADR 0783) take it out. The object is the camera's own, made on first use: read it, don't keep another.
 */
export function cameraJitter(camera: Camera): PixelJitter {
  let j = cameraJitters.get(camera);
  if (!j) cameraJitters.set(camera, (j = { x: 0, y: 0 }));
  return j;
}
