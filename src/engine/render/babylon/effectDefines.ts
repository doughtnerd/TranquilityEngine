/**
 * Whether a compiled effect was compiled with a define, read from its defines text (cached per effect).
 *
 * A material plugin binds the textures its shader declares from what the *drawn* effect was compiled with, never from
 * the submesh's current defines: while a new variant compiles, Babylon draws with the previous effect (shader
 * hot-swapping) though the defines already describe the new one, and a WebGPU bind group that lacks a texture its
 * shader declares, or holds a disposed one, fails the whole draw.
 *
 * Not public API (ADR 0010).
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";

const cache = new WeakMap<Effect, Map<string, boolean>>();

/** @internal Whether `effect` was compiled with `#define name` (with or without a value); false without an effect. */
export function compiledWith(effect: Effect | null | undefined, name: string): boolean {
  if (!effect) return false;
  let known = cache.get(effect);
  if (!known) cache.set(effect, (known = new Map()));
  let on = known.get(name);
  if (on === undefined) {
    on = new RegExp(`^#define ${name}(?:\\s|$)`, "m").test(effect.defines);
    known.set(name, on);
  }
  return on;
}
