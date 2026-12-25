/**
 * Transparent surfaces with `depthPrepass` (ADR 0779 §3, §4; Godot 4's `depth_prepass_alpha`) in the geometry pass: they
 * draw there as opaque surfaces do (depth written, no blending), their pixels below the prepass threshold discarded, so
 * the scene depth, SSAO, contact shadows and the fog's apply see them where they are solid enough. Godot draws them in
 * its depth prepass with the same cut (`servers/rendering/renderer_rd/shaders/forward_clustered/
 * scene_forward_clustered.glsl`: under `USE_OPAQUE_PREPASS`, alpha below `opaque_prepass_threshold`, 0.99, discards)
 * before its alpha pass blends them.
 *
 * Every other transparent draw stays out of the geometry pass (the table of §4: no scene depth), which Babylon's geometry
 * renderer would otherwise draw blended into its targets.
 *
 * Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { ObjectRenderer } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { SmartArray } from "@babylonjs/core/Misc/smartArray.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { drawBlends, drawTakesPart } from "./queues";
import type { SlotContribution } from "../feature/slots";

/** Godot's opaque prepass threshold (`depth_prepass_alpha`): pixels at or above it are solid enough for the scene depth. */
export const DEPTH_PREPASS_ALPHA = 0.99;

class PrepassDefines extends MaterialDefines {
  MYCO_PREPASS_ALPHA = false;
}

/** @internal The geometry pass's cut for a transparent surface with `depthPrepass`, after its alpha is known. */
export class MycoDepthPrepassAlphaPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoDepthPrepassAlpha", 250, new PrepassDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoDepthPrepassAlphaPlugin";
  }

  /** It binds nothing (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: PrepassDefines, scene: Scene, mesh: AbstractMesh): void {
    defines.MYCO_PREPASS_ALPHA = drawsGeometryOnly(scene) && drawsDepthPrepass(mesh, this._material);
  }

  /** The same text in both languages. */
  override slotContribution(): SlotContribution {
    return {
      owner: this.name,
      slots: [
        { slot: "fragment.alpha", wgsl: `#ifdef MYCO_PREPASS_ALPHA\nif (alpha < ${DEPTH_PREPASS_ALPHA}) { discard; }\n#endif\n` },
      ],
    };
  }
}

/** A blended draw that takes part in the geometry pass: a transparent surface with `depthPrepass`. */
const drawsDepthPrepass = (mesh: AbstractMesh, material: Material): boolean => drawBlends(mesh, material) && drawTakesPart(mesh, material, "geometryPass");

interface ActiveMark {
  _internalAbstractMeshDataInfo: { _isActiveIntermediate: boolean };
}

/**
 * Make `renderer` (a geometry pass) draw, of its transparent submeshes, only those with `depthPrepass`, as opaque ones
 * draw (depth written, no blending; any order: they only write depth and surface data). The others are skipped, their
 * "active this pass" mark cleared as Babylon's own skips do (`scenePasses.ts`, `releaseUndrawn`).
 */
export function drawDepthPrepassTransparents(renderer: ObjectRenderer): void {
  renderer.customRenderTransparentSubMeshes = (list: SmartArray<SubMesh>) => {
    for (let k = 0; k < list.length; k++) {
      const subMesh = list.data[k]!;
      const material = subMesh.getMaterial();
      if (material && drawsDepthPrepass(subMesh.getMesh(), material)) subMesh.render(false);
      else (subMesh.getEffectiveMesh() as unknown as ActiveMark)._internalAbstractMeshDataInfo._isActiveIntermediate = false;
    }
  };
}

// Every PBR material made after this module loads carries the plugin (compiled in only for such a draw in a geometry pass).
const registerDepthPrepassAlpha = (): void => RegisterMaterialPlugin("MycoDepthPrepassAlpha", (material: Material) => (material instanceof PBRMaterial ? new MycoDepthPrepassAlphaPlugin(material) : null));
registerDepthPrepassAlpha();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerDepthPrepassAlpha);
