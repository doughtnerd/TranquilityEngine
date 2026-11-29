/**
 * The generators' seed rules (ADR 0360 §7). The draws come from the engine's one mulberry32 (`core/random`, ADR 0491),
 * the same generator the playlist runtime's World uses, so the blip randomiser gives the same parameters for the same
 * seed on every machine.
 *
 * Pure; no plugin, no DOM.
 */
import type { Draw } from "../../core/random";

/** The largest seed (seeds are u32, as the GEN record carries them). */
export const MAX_SEED = 0xffffffff;

/** A u32 seed from a draw. */
export const seedFrom = (draw: Draw): number => Math.floor(draw() * 4294967296) >>> 0;
