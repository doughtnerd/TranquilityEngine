/**
 * The geometry pass's per-pixel flags (ADR 0785 §6.6), renderer-neutral. The normal target's alpha (a half float) holds
 * them as a small whole number, written by the geometry configuration from the draw's material and `MeshRenderer`:
 * the depth attachment is `depth32float` without stencil, so the stencil can't carry them. Half floats hold whole
 * numbers to 2048 exactly, so up to 11 bits fit; a reader rounds the alpha and tests a bit.
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

/** Bit 0: the pixel's surface receives DBuffer decals (`MeshRenderer.receiveDecals` and a queue that reads them). */
export const GEOMETRY_FLAG_RECEIVES_DECALS = 1;

/**
 * Bit 1: the pixel's surface takes a planar reflection probe (ADR 0785 §1.4): SSR's resolve and the traced reflections'
 * ray classification skip it.
 */
export const GEOMETRY_FLAG_PLANAR_RECEIVER = 2;

/** The flags a pixel's normal-target alpha holds (the alpha rounded to a whole number). */
export function geometryFlags(receivesDecals: boolean, planarReceiver: boolean): number {
  return (receivesDecals ? GEOMETRY_FLAG_RECEIVES_DECALS : 0) | (planarReceiver ? GEOMETRY_FLAG_PLANAR_RECEIVER : 0);
}

/**
 * The readers' test, in KSL (compiled into SSR's passes, `babylon/ssrShaders.ts`, and the traced reflections' kernel,
 * `gi/gather.ts`): whether a pixel whose normal-target alpha is `flags` takes a planar probe (ADR 0785 §1.4, T24).
 * Rounds the alpha (a filtered or blended read lands between whole numbers) and tests bit 1.
 */
export const GEOMETRY_FLAG_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KB, mycoPlanarReceiverPixel, KF flags) {
  return (KU(max(flags, 0.0) + 0.5) & ${GEOMETRY_FLAG_PLANAR_RECEIVER}u) != 0u;
}
`);
