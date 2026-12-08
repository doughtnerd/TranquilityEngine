// Internal (ADR 0698 §3): making materials and passes without Babylon's scene-wide dirty marking, where it can't matter.
// Babylon types stay inside this folder (ADR 0010).
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * `make` with the scene's dirty marking off. Babylon marks submeshes dirty by walking all the scene's meshes: each
 * property a material copy is given marks every submesh drawn with that material (a brand-new copy has none), and a new
 * object renderer's `disableImageProcessing` marks every material (a new renderer has its own render pass, which no
 * submesh has drawn in yet). In the tech demo's Play load those walks took about 1.5 s. Babylon's own switch
 * (`blockMaterialDirtyMechanism`) marks every material dirty when it's turned back on, so this uses its internal one,
 * which doesn't. Only for work whose marks can't reach anything drawn.
 */
export function unmarked<T>(scene: Scene, make: () => T): T {
  const s = scene as unknown as { blockMaterialDirtyMechanism: boolean; _forceBlockMaterialDirtyMechanism?(value: boolean): void };
  if (typeof s._forceBlockMaterialDirtyMechanism !== "function") return make();
  const was = s.blockMaterialDirtyMechanism;
  s._forceBlockMaterialDirtyMechanism(true);
  try {
    return make();
  } finally {
    s._forceBlockMaterialDirtyMechanism(was);
  }
}
