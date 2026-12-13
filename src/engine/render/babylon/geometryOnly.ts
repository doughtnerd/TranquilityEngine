/**
 * Passes that write surface data and no lighting (ADR 0732): the geometry pass (view depth, normals, motion vectors,
 * reflectivity, albedo) and the write-back into it. Babylon draws them with the full lit material, so every draw
 * compiled and bound the lights, their shadow maps, the environment, fog, probe volumes and lightmaps for a colour
 * nothing keeps: the costliest pass of the frame on the main thread. While such a pass runs (or checks whether it's
 * ready, which compiles its effects), the scene has no lights and no environment, and the engine's shading plugins leave
 * their code out (`drawsGeometryOnly`). Unreal's and Unity HDRP's depth and normal prepasses draw without lighting too.
 *
 * Babylon keeps defines and effects per render pass, so the lit passes' own are untouched.
 *
 * Not public API (ADR 0010).
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { Scene } from "@babylonjs/core/scene.js";

/** Babylon 9.32's fields behind `lightsEnabled` and `environmentTexture`, whose setters mark every material dirty. */
interface SceneLighting {
  _lightsEnabled: boolean;
  _environmentTexture: BaseTexture | null;
}

/** What each scene had before the geometry-only pass it is drawing now. */
const drawing = new WeakMap<Scene, SceneLighting>();

/** Whether `scene` is drawing a pass that writes surface data only: plugins that only shade leave their code and bindings out. */
export function drawsGeometryOnly(scene: Scene): boolean {
  return drawing.has(scene);
}

/** Make `renderer`'s passes geometry-only: between its `initRender` and `finishRender`, drawing or checking readiness. */
export function drawGeometryOnly(renderer: ObjectRenderer, scene: Scene): void {
  const s = scene as unknown as SceneLighting;
  renderer.onInitRenderingObservable.add(() => {
    // Already held when a pass before threw on its way: keep what the scene really had.
    if (!drawing.has(scene)) drawing.set(scene, { _lightsEnabled: s._lightsEnabled, _environmentTexture: s._environmentTexture });
    s._lightsEnabled = false;
    s._environmentTexture = null;
  });
  renderer.onFinishRenderingObservable.add(() => {
    const had = drawing.get(scene);
    if (!had) return;
    drawing.delete(scene);
    s._lightsEnabled = had._lightsEnabled;
    s._environmentTexture = had._environmentTexture;
  });
}
