/**
 * The one default light rig (ADR 0277, 0589): what lights a World without Lights or an Environment map, and every asset
 * thumbnail and live preview, so an asset looks the same in its tile, its Inspector preview, a prefab and the scene
 * view. The World's lighting rig (`lighting.ts`) and its environment (`environmentRig.ts`) build and reset their
 * defaults from it; previews light their scenes with it directly.
 */
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * @internal The default light rig (ADR 0277): a World without Light components gets the ambient light and
 * the sun, a World without an Environment map the studio room at `studio`; every asset thumbnail and preview
 * lights with the same. Intensities are Babylon's (linear, no tone mapping).
 */
export const DEFAULT_RIG = {
  /** A soft ambient light, the same from every direction (a hemispheric light with a white ground colour). */
  ambient: 0.35,
  /** A white sun from above and in front (`DEFAULT_SUN`). */
  sun: 1,
  /** The studio room's reflections and image-based light (`studioCube.ts`). */
  studio: 0.4,
} as const;

/** @internal The default sun's direction: where its light goes (world space, from above and in front). Don't change it in place. */
export const DEFAULT_SUN: Readonly<Vector3> = new Vector3(-4, -10, 6).normalize();

/** Toward the default sun (unit, world space): the main light shader graphs read when no directional light lights the scene. */
export const DEFAULT_SUN_TOWARD: readonly [number, number, number] = [-DEFAULT_SUN.x, -DEFAULT_SUN.y, -DEFAULT_SUN.z];

/**
 * @internal The default rig's lights in `scene` (ADR 0277): the ambient light and the sun, named `<prefix>.ambient`
 * and `<prefix>.sun`. A World's rig turns them off while it has Lights; previews keep them.
 */
export function addDefaultLights(scene: Scene, prefix: string): { ambient: HemisphericLight; sun: DirectionalLight } {
  const ambient = new HemisphericLight(`${prefix}.ambient`, new Vector3(0, 1, 0), scene);
  ambient.intensity = DEFAULT_RIG.ambient;
  ambient.groundColor = new Color3(1, 1, 1); // an ambient light: the same from every direction
  ambient.specular = Color3.Black();
  const sun = new DirectionalLight(`${prefix}.sun`, DEFAULT_SUN.clone(), scene);
  sun.intensity = DEFAULT_RIG.sun;
  return { ambient, sun };
}

/**
 * @internal Light `scene` with a ready studio room at the default rig's intensity (ADR 0277). Only a ready
 * texture: prefiltering swaps a cube's GPU texture when it finishes, and a material that bound the first one
 * on WebGPU would keep drawing with it once it's destroyed.
 */
export function useDefaultStudio(scene: Scene, studio: BaseTexture): void {
  scene.environmentTexture = studio;
  scene.environmentIntensity = DEFAULT_RIG.studio;
}
