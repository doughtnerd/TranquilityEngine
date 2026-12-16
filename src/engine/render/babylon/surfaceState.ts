/**
 * A resolved surface (ADR 0779 §3) as Babylon material state: the transparency mode and, for a blended surface, the
 * blend equation; then the surface stamped (`queues.ts`), so everything that asks a draw's queue gets it. Each material
 * keeps the rule it was authored with, so a renderer's copy that changes colour at run time re-resolves by the same
 * rule (only an `auto` surface follows runtime alpha). Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import type { Surface, SurfaceBlend } from "../renderQueue";
import type { SurfaceRule } from "../surfaceRules";
import { stampSurface, surfaceOfMaterial } from "./queues";

/** Babylon's blend equation for a surface blend. */
export function blendAlphaMode(blend: SurfaceBlend): number {
  switch (blend) {
    case "premultiplied":
      return Constants.ALPHA_PREMULTIPLIED;
    case "additive":
      return Constants.ALPHA_ADD;
    case "multiply":
      return Constants.ALPHA_MULTIPLY;
    default:
      return Constants.ALPHA_COMBINE;
  }
}

/** Babylon's transparency mode for a surface kind. */
const transparencyModeOf = (surface: Surface): number =>
  surface.kind === "transparent" ? Material.MATERIAL_ALPHABLEND : surface.kind === "cutout" ? Material.MATERIAL_ALPHATEST : Material.MATERIAL_OPAQUE;

/**
 * Put `surface` on `m`: its transparency mode, its blend equation when blended, and the stamp. Call it whenever the
 * material's settings are (re)applied. Setting the same values again changes nothing (Babylon's setters compare).
 */
export function applySurface(m: Material, surface: Surface): void {
  m.transparencyMode = transparencyModeOf(surface);
  if (surface.kind === "transparent") m.alphaMode = blendAlphaMode(surface.blend);
  stampSurface(m, surface);
}

const rules = new WeakMap<Material, SurfaceRule>();

/** Keep the rule `m`'s surface was authored with (a material asset's `alphaMode`, a model surface's alpha mode…). */
export function setSurfaceRule(m: Material, rule: SurfaceRule): void {
  rules.set(m, rule);
}

/** The rule `m`'s surface was authored with, or undefined for a material nothing set one on. */
export const surfaceRuleOf = (m: Material): SurfaceRule | undefined => rules.get(m);

/**
 * A copy of `base` (Babylon's `clone`, which knows nothing of the stamp) draws as `base` does: its rule and resolved
 * surface come along. A base nothing authored keeps the copy unstamped too, so its surface is read from its state.
 */
export function copySurface(base: Material, copy: Material): void {
  const rule = rules.get(base);
  if (!rule) return;
  rules.set(copy, rule);
  stampSurface(copy, surfaceOfMaterial(base));
}
