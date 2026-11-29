// Internal (ADR 0076, 0080): a world-space UI canvas's plane and GUI texture, for the drawing layer (`ui.ts`) and the
// warm-up. Babylon types stay inside this folder (ADR 0010).
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import "@babylonjs/core/Materials/standardMaterial.js"; // the GUI's mesh material
import type { Scene } from "@babylonjs/core/scene.js";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import type { WarmContent } from "../../scene/warmUp";
import { WARM_PREFIX, type WarmItem } from "./warmUp";
import { quiet } from "./uiControls";

/**
 * A world canvas's plane (`width` x `height` metres) and its GUI texture (`w` x `h` pixels).
 * Facing: the plane's UVs run +x right and +y up, so seen from the node's +Z the texture reads upright.
 * The material doesn't cull, so the winding doesn't matter (the back reads mirrored, as a sign does).
 */
export function worldCanvasPlane(scene: Scene, name: string, width: number, height: number, w: number, h: number): { mesh: Mesh; adt: AdvancedDynamicTexture } {
  const mesh = CreatePlane(name, { width: Math.max(1e-6, width), height: Math.max(1e-6, height) }, scene);
  mesh.isPickable = false;
  mesh.doNotSyncBoundingInfo = false;
  const adt = AdvancedDynamicTexture.CreateForMesh(mesh, Math.max(1, w), Math.max(1, h), false);
  quiet(adt);
  const material = mesh.material as StandardMaterial | null;
  if (material) {
    material.disableLighting = true;
    material.backFaceCulling = false;
  }
  return { mesh, adt };
}

/** @internal A UI canvas's GUI container (and a world canvas's plane) is named this, then its node's name. */
export const CANVAS_PREFIX = "myco.canvas.";

/**
 * @internal ADR 0080: the warm items for `content`'s world-space UI: one world canvas plane (the UI
 * feature's, and before it loads the UI plugin's light warm factory, ADR 0154).
 */
export function worldCanvasWarm(scene: Scene, content: WarmContent): WarmItem[] {
  if (!content.worldUI) return [];
  return [{ key: "worldUI", build: (at) => warmWorldCanvas(scene, `${WARM_PREFIX}canvas`, at) }];
}

/**
 * ADR 0080: a world canvas's plane for the warm-up, made as `createWorldCanvas` makes one
 * (the GUI's material: emissive and opacity from its texture, unlit, not culled) and placed at `at`,
 * so drawing it once makes the pipelines world-space UI draws with.
 */
function warmWorldCanvas(scene: Scene, name: string, at: Matrix): { meshes: Mesh[]; ready(): boolean; dispose(): void } {
  const { mesh, adt } = worldCanvasPlane(scene, name, 1, 1, 2, 2);
  mesh.freezeWorldMatrix(at);
  return {
    meshes: [mesh],
    ready: () => mesh.isReady(true),
    dispose: () => {
      adt.dispose();
      mesh.dispose(false, true);
    },
  };
}
