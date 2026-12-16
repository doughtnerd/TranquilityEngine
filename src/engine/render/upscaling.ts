/**
 * Temporal upscaling's numbers (ADR 0780 §1.2, §1.5), renderer-neutral and pure: the modes and their ratios, the internal
 * size a camera draws at, the jitter sequence (Halton 2, 3) and its phase count, and the texture mip bias. The Babylon
 * upscaler (`babylon/upscaler.ts`) and the dynamic-resolution controller (`dynamicResolution.ts`) read these; nothing here
 * allocates.
 *
 * Ported from AMD FidelityFX FSR 2.2 (MIT, `GPUOpen-Effects/FidelityFX-FSR2` at `1680d1e`,
 * `src/ffx-fsr2-api/ffx_fsr2.cpp`): the ratios (`:1131-1146`), the phase count (`:1187-1192`), the jitter offset
 * (`:188-201`, `:1194-1210`), the phase-count step (`:916-928`); the mip bias from its README's "Mipmap biasing",
 * except at native (ADR 0780 decision D5: 0, as today's TAA). Godot 4 copies the same rules
 * (`servers/rendering/renderer_viewport.cpp:279-294`).
 */
import { UPSCALE_MODES, type UpscaleMode } from "../core/graphics";

export { UPSCALE_MODES, type UpscaleMode };

/** Output ÷ internal, per axis, for each mode (FSR 2's ratios). */
export const UPSCALE_RATIOS: Readonly<Record<UpscaleMode, number>> = Object.freeze({ nativeAA: 1, quality: 1.5, balanced: 1.7, performance: 2, ultraPerformance: 3 });

/** The mode's output ÷ internal ratio per axis (1 at native). */
export function upscaleRatio(mode: UpscaleMode): number {
  return UPSCALE_RATIOS[mode];
}

/** The mode's internal ÷ output scale per axis (1 at native): the most a camera draws, and dynamic resolution's maximum. */
export function upscaleScale(mode: UpscaleMode): number {
  return 1 / UPSCALE_RATIOS[mode];
}

/**
 * The internal size along one axis for an `output` size (pixels) drawn at `scale` (internal ÷ output). At 1 or above it
 * is the output itself (Native AA: no upscale, even on an odd size); below 1 it rounds to the nearest even number of
 * pixels (ADR 0780 §2.3: half-resolution targets of it stay exact), at least 2 and at most the output.
 */
export function internalSize(output: number, scale: number): number {
  const o = Math.max(1, Math.round(output));
  if (!(scale < 1)) return o;
  const s = Math.max(0, scale);
  const even = 2 * Math.round((o * s) / 2);
  return Math.min(o, Math.max(2, even));
}

/** Jitter phases at Native AA: today's TAA count (ADR 0780 §1.2; FSR 2's base count). */
const BASE_PHASES = 8;

/**
 * How many jitter phases the sequence has when `internal` pixels are upscaled to `output` along x: FSR 2's
 * `8 × (output / internal)²`, truncated (Quality 18, Balanced 23, Performance 32, Ultra Performance 72; 8 at native).
 */
export function jitterPhaseCount(internal: number, output: number): number {
  if (!(internal > 0) || !(output > 0)) return BASE_PHASES;
  const r = output / internal;
  return Math.max(1, Math.trunc(BASE_PHASES * r * r + 1e-9));
}

/**
 * The phase count one frame on, moving from `current` toward `target` by at most one a frame (FSR 2: a sequence whose
 * length jumps would revisit offsets), or straight to `target` on a reset (a cut, or the first frame: `current` ≤ 0).
 */
export function stepPhaseCount(current: number, target: number, reset = false): number {
  if (reset || current <= 0) return target;
  return target > current ? current + 1 : target < current ? current - 1 : current;
}

/** The Halton sequence's value at `index` (from 1) in `base`, in [0, 1). */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let i = Math.floor(index); i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

/**
 * Frame `index`'s jitter along one axis in internal pixels, in [−0.5, 0.5): Halton base 2 for x, 3 for y, over
 * `phaseCount` phases (FSR 2's `ffxFsr2GetJitterOffset`). In clip space the offset is `2 · offset / internalSize`.
 */
export function haltonOffset(index: number, phaseCount: number, base: 2 | 3): number {
  const n = Math.max(1, Math.floor(phaseCount));
  const i = ((Math.floor(index) % n) + n) % n;
  return halton(i + 1, base) - 0.5;
}

/**
 * The mip bias materials sample their textures with (ADR 0780 §1.2, decision D5) when `internal` pixels are upscaled to
 * `output`: FSR 2's `log2(internal / output) − 1` while upscaling, 0 at native (internal = output), plus the project's
 * `textureMipBias` offset.
 */
export function mipBias(internal: number, output: number, offset = 0): number {
  if (!(internal > 0) || !(output > 0) || internal >= output) return offset;
  return Math.log2(internal / output) - 1 + offset;
}
