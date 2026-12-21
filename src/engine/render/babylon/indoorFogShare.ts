/**
 * What a camera keeps of the World's analytic fog on the Babylon backend (ADR 0814): the fog feature thins the scene's
 * distance and height fog by it, and the sky its drawn height fog, so both ask here and agree whatever order they run
 * in. Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { Graphics } from "../Graphics";
import type { Fog } from "../components";
import { indoorFogScale } from "../indoorFog";
import { froxelQuality } from "../volumetricGrid";
import { hasSceneFrame } from "./sceneDepthRegistry";

/** Whether `fog` is volumetric in `scene` this frame (ADR 0675): its `volumetric`, a grid on this tier, and a frame graph to run it. */
export function volumetricFogRuns(scene: Scene, fog: Fog | null): boolean {
  return !!fog?.volumetric && !!froxelQuality(Graphics.tier.volumetricFog ?? "off") && hasSceneFrame(scene);
}

/**
 * The share of `fog`'s density `camera` sees (ADR 0814): what the World's IndoorFog zones leave a camera inside them,
 * where the fog is analytic; 1 where it is volumetric (its shadows keep it out of a room), and without a camera.
 */
export function indoorFogShareFor(world: World, scene: Scene, fog: Fog | null, camera: TargetCamera | null): number {
  if (!fog || !camera || volumetricFogRuns(scene, fog)) return 1;
  camera.getViewMatrix(); // refreshes globalPosition
  const p = camera.globalPosition;
  return indoorFogScale(world, p.x, p.y, p.z);
}
