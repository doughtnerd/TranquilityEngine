/**
 * The Babylon side of the render queues (ADR 0779 §1). Every material the engine builds has its resolved `Surface`
 * stamped here by the module that maps it (built-ins, graphs, models, water, glass, decals, particles, 2D); everything
 * that decides behaviour by a draw's queue (the split passes, SSAO, contact shadows, fog, culling, the overdraw view…)
 * asks this module instead of reading `needAlphaBlendingForMesh` or `transparencyMode` itself. A guard test keeps those
 * reads here.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { OPAQUE_SURFACE, type Surface } from "../renderQueue";

const surfaces = new WeakMap<Material, Surface>();

/** Record a material's resolved surface. The mapping module calls this whenever it (re)applies the material's settings. */
export function stampSurface(material: Material, surface: Surface): void {
  surfaces.set(material, surface);
}

/**
 * A material's surface: the stamped one, or, for a material nothing stamped (Babylon's own, the editor's), the one its
 * Babylon state implies.
 */
export function surfaceOfMaterial(material: Material): Surface {
  const stamped = surfaces.get(material);
  if (stamped) return stamped;
  if (material.needAlphaBlending()) return { ...OPAQUE_SURFACE, kind: "transparent" };
  if (material.needAlphaTesting()) return { ...OPAQUE_SURFACE, kind: "cutout" };
  return OPAQUE_SURFACE;
}
