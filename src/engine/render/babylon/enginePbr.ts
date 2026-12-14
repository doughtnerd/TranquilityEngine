/**
 * The engine's PBR material base (ADR 0075, 0164, 0694): every PBR material the Babylon backend makes for engine
 * geometry (material assets, model surfaces, previews, 2D layers, water) starts here, so they share the tangent frame,
 * the light count and the light falloff.
 */
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
// Fixes for Babylon's own PBR shader bugs, on every PBR material (ADR 0222).
import "./babylonShaderFixes";
// Shadow maps within the device's fragment-texture limit, on every PBR material (ADR 0709).
import "./shadowBudget";
import "./steadyDraws"; // draws that are the same as last frame's skip repeated work (ADR 0732)
import "./steadyMaterials"; // and a material that has not changed is not bound again (ADR 0735)
import "./replayedDraws"; // nor does Babylon run for an opaque draw that is last frame's (ADR 0737)
import "./instanceGroups"; // passes take a mesh's instances as one group (ADR 0736)
import "./drawWrapperGuard"; // a draw wrapper given an effect always has a material context (WebGPU)

/**
 * A PBR material for engine geometry. Front faces are Babylon's left-handed default (ADR 0164): the
 * engine's meshes wind as Babylon's builders do, so a triangle's right-hand-rule normal points inward.
 */
export function pbr(name: string, scene: Scene): PBRMaterial {
  const m = new PBRMaterial(name, scene);
  useEngineTangentFrame(m);
  m.maxSimultaneousLights = 8; // Babylon's default is 4
  useEngineLightFalloff(m);
  useSpecularAntiAliasing(m);
  return m;
}

/**
 * ADR 0724: geometric specular anti-aliasing, as HDRP's (Kaplanyan): roughness widens where the normal changes across a
 * pixel, so distant normal-mapped, wet and metal surfaces don't sparkle. Babylon's own (`SPECULARAA`), from the
 * normal's screen derivatives.
 */
export function useSpecularAntiAliasing(m: PBRMaterial): void {
  m.enableSpecularAntiAliasing = true;
}

/**
 * Light the material as the Light component says: point and spot lights fade with the square of
 * distance to nothing at their `range`, and a spot's edge is as soft as its `spotSoftness`. That is
 * Babylon's glTF falloff (KHR_lights_punctual, as three.js lit); its default physical falloff ignores
 * both the range and a spot's inner angle, so every spot drew as the same soft blob. The clustered
 * lights (ADR 0079) follow the material's falloff too.
 */
export function useEngineLightFalloff(m: PBRMaterial): void {
  m.useGLTFLightFalloff = true;
}

/**
 * Normal maps' tangent frame: Babylon derives it from screen derivatives, and in a left-handed world
 * screen x × screen y points away from the viewer, which turns its tangent and bitangent round (the
 * engine's normal maps are +X along u, +Y along v, as glTF). Inverting both turns them back; clear
 * coat normal maps follow the same flags. `babylonWinding.test.ts` checks the sign.
 */
function useEngineTangentFrame(m: PBRMaterial): void {
  m.invertNormalMapX = true;
  m.invertNormalMapY = true;
}
