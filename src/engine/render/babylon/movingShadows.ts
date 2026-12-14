/**
 * Materials whose shadow moves by itself: their vertex code reads the time, so a shadow map that keeps what it drew
 * (ADR 0741) draws their casters every frame.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";

const moving = new WeakSet<Material>();

/** `material`'s vertices move with the time. */
export function markShadowMoves(material: Material): void {
  moving.add(material);
}

/** Whether what draws with `material` casts a shadow that moves by itself. */
export function shadowMoves(material: Material | null | undefined): boolean {
  if (!material) return false;
  return moving.has(material) || (material instanceof MultiMaterial && material.subMaterials.some((m) => !!m && moving.has(m)));
}
