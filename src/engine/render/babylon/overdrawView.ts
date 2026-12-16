/**
 * The scene view's transparent overdraw view on the Babylon backend (ADR 0674): the draws' half. The maths and
 * the encoding are renderer-neutral KSL (`render/overdraw.ts`); this is Babylon's glue.
 *
 * - `setOverdrawView(scene, camera)` turns the view on for one camera (the editor's scene view) or off (null).
 *   Turning it on or off recompiles the scene's materials once; while it is on every material compiles
 *   `mycoOverdrawOut` in (`MYCO_OVERDRAW`), and the uniform `mycoOverdraw.x` says, per camera drawing, whether
 *   to use it, so other cameras (the camera preview inset, reflection probe captures) draw as they always do.
 * - Every PBR and standard material carries the plugin below once this module loads (dormant until the view is
 *   on): built-in, physical and graph materials, the 2D quad materials (sprites, tiles, 2D particles), water,
 *   decals. A transparent draw counts a layer and is blended additively (its depth test kept); an opaque one
 *   shows grey. (Editor-only meshes, the grid and axes, are Babylon line meshes it can't reach: the renderer
 *   leaves them out of the view.)
 * - Custom `ShaderMaterial`s use the hook at the end (`overdrawShader`, `useOverdraw`): the kernel particle
 *   draws (transparent) and the sky (opaque).
 *
 * The finish pass shows the count (`finishShader.ts`, `CameraView.overdraw` in `cameraView.ts`).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { OVERDRAW_OUTPUT } from "../overdraw";
import type { ShaderSource } from "../shaderSource/shaderSource";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { drawBlends } from "./queues";

/** The camera each scene shows the overdraw view for (absent: off). */
const viewCameras = new WeakMap<Scene, Camera>();

/**
 * @internal Show the overdraw view for `camera` (the scene view's), or turn it off (null). Turning it on or off
 * marks the scene's materials dirty so they compile the overdraw output in or out; moving it to another camera
 * changes only a uniform.
 */
export function setOverdrawView(scene: Scene, camera: Camera | null): void {
  const was = viewCameras.has(scene);
  if (camera) viewCameras.set(scene, camera);
  else viewCameras.delete(scene);
  if (was === !!camera) return;
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
  for (const m of shaderUsers.get(scene) ?? []) syncDefine(m, scene);
}

/** Whether the scene shows the overdraw view (its materials compile the output in only then). */
export function overdrawOn(scene: Scene): boolean {
  return viewCameras.has(scene);
}

/** Whether the camera drawing now is the one the scene shows the overdraw view for. */
function drawingOverdraw(scene: Scene): boolean {
  const camera = viewCameras.get(scene);
  return !!camera && scene.activeCamera === camera;
}

class OverdrawDefines extends MaterialDefines {
  MYCO_OVERDRAW = false;
  MYCO_OVERDRAW_TRANSPARENT = false;
}

/** @internal The overdraw output on one PBR or standard material. */
export class MycoOverdrawPlugin extends MycoMaterialPlugin {
  /** PBR materials write `finalColor`, standard ones `color`. */
  private readonly pbr: boolean;

  constructor(material: PBRMaterial | StandardMaterial) {
    // Last of the engine's plugins (fog 220, soft particles 230): it replaces the colour they made.
    super(material, "MycoOverdraw", 1000, new OverdrawDefines());
    this.pbr = material instanceof PBRMaterial;
    this.registerForExtraEvents = true; // hardBindForSubMesh: the blend is set on every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoOverdrawPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: OverdrawDefines, scene: Scene, mesh: AbstractMesh): void {
    const on = overdrawOn(scene);
    defines.MYCO_OVERDRAW = on;
    defines.MYCO_OVERDRAW_TRANSPARENT = on && drawBlends(mesh, this._material);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return { ubo: [{ name: "mycoOverdraw", size: 4, type: "vec4" }], fragment: "" };
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    ubo.updateFloat4("mycoOverdraw", drawingOverdraw(scene) ? 1 : 0, 0, 0, 0);
  }

  override hardBindForSubMesh(_ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    // Babylon sets the material's blend just before binding it, on every draw: additive replaces it here.
    if (drawingOverdraw(scene) && drawBlends(subMesh.getMesh(), this._material)) engine.setAlphaMode(Constants.ALPHA_ONEONE, true);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const dialect = shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl";
    const c = this.pbr ? "finalColor" : "color";
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef MYCO_OVERDRAW\n${OVERDRAW_OUTPUT.text(dialect, { declarations: "omit" })}#endif\n`,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `#ifdef MYCO_OVERDRAW\n${c} = mycoOverdrawOut(${c});\n#endif\n`,
    };
  }
}

// Every PBR and standard material made after this module loads carries the plugin (dormant until the view is on).
const registerOverdraw = (): void =>
  RegisterMaterialPlugin("MycoOverdraw", (material: Material) => (material instanceof PBRMaterial || material instanceof StandardMaterial ? new MycoOverdrawPlugin(material) : null));
registerOverdraw();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerOverdraw);

// --- the hook for custom shaders ----------------------------------------------------------------------------

/** How a custom shader's draws show in the view: counted (transparent) or grey (opaque). */
export type OverdrawKind = "transparent" | "opaque";

/** ShaderMaterials using the overdraw output, per scene, so turning the view on or off recompiles them. */
const shaderUsers = new WeakMap<Scene, Set<ShaderMaterial>>();
const DEFINE = "#define MYCO_OVERDRAW";

function syncDefine(m: ShaderMaterial, scene: Scene): void {
  const defines = m.options.defines;
  const i = defines.indexOf(DEFINE);
  const on = overdrawOn(scene);
  if (on === i >= 0) return;
  if (on) defines.push(DEFINE);
  else defines.splice(i, 1);
  m.markDirty(true);
}

/**
 * The overdraw output for a custom shader's fragment stage (ADR 0250 source): declare `source.text(dialect)` at
 * the top level, list `uniforms`, put `defines` in the material's defines once, and end the fragment with
 * `#ifdef MYCO_OVERDRAW` `color = mycoOverdrawOut(color);` `#endif`. Pair with `useOverdraw`.
 */
export function overdrawShader(kind: OverdrawKind): { source: ShaderSource; uniforms: string[]; defines: string[] } {
  return { source: OVERDRAW_OUTPUT, uniforms: ["mycoOverdraw"], defines: kind === "transparent" ? ["#define MYCO_OVERDRAW_TRANSPARENT"] : [] };
}

/**
 * Keep a ShaderMaterial (whose fragment uses `overdrawShader`) in step with its scene's overdraw view: the define
 * follows the scene, and each bind sets the uniform for the camera drawing and, for a transparent draw while it
 * is the view's, the additive blend. Returns a function that stops (also done when the material is disposed).
 */
export function useOverdraw(material: ShaderMaterial, scene: Scene, kind: OverdrawKind): () => void {
  let set = shaderUsers.get(scene);
  if (!set) shaderUsers.set(scene, (set = new Set()));
  set.add(material);
  syncDefine(material, scene);
  const bound = material.onBindObservable.add(() => {
    const effect = material.getEffect();
    if (!effect || !overdrawOn(scene)) return;
    const active = drawingOverdraw(scene);
    effect.setFloat4("mycoOverdraw", active ? 1 : 0, 0, 0, 0);
    // Babylon set the material's blend just before binding it: additive replaces it for this draw.
    if (active && kind === "transparent") scene.getEngine().setAlphaMode(Constants.ALPHA_ONEONE, true);
  });
  const stop = (): void => {
    set!.delete(material);
    material.onBindObservable.remove(bound);
  };
  material.onDisposeObservable.addOnce(stop);
  return stop;
}
