/**
 * How long a generator sounds (ADR 0360 §5, §8), read from wire-order values (`generatorWireValues`, a trigger's
 * `ResolvedGenerator.values`): the one model of the core's generator ends, which the runtime (a voice's known end) and the
 * offline render (how many frames to render) share.
 *
 * - **Endless**: an oscillator or synth whose `length` is 0 sounds until it is released or stopped.
 * - **Seconds**: a blip lasts its sfxr envelope (attack, sustain and decay of `p² × 100,000` ticks each, plus a tick a
 *   stage, at sfxr's 44.1 kHz control rate, in the core's f32: `audio_dsp::gen::blip`); an oscillator or synth its
 *   `length` plus its amp release; a silence its `length`.
 *
 * Pure; no plugin, no DOM.
 */
import { generatorParamIndex } from "./catalogue";
import type { GeneratorKind } from "./types";

/** sfxr's control rate: its envelope counts ticks of 1/44,100 s (`audio_dsp::gen::blip::SFXR_RATE`). */
export const SFXR_RATE = 44_100;

/** The value of parameter `name` of `kind` in wire-order `values` (0 when the kind has none). */
function valueOf(kind: GeneratorKind, values: readonly number[], name: string): number {
  const i = generatorParamIndex(kind, name);
  return i >= 0 ? (values[i] ?? 0) : 0;
}

/** True when a generator of `kind` with wire-order `values` sounds until released (an oscillator or synth with no `length`). */
export function generatorValuesEndless(kind: GeneratorKind, values: readonly number[]): boolean {
  if (kind !== "oscillator" && kind !== "synth") return false;
  return !(valueOf(kind, values, "length") > 0);
}

/** How a caller pads a released kind's end: its release times `releaseScale`, plus `margin` seconds. */
export interface ReleaseTail {
  readonly releaseScale: number;
  readonly margin: number;
}

const HEARD_TAIL: ReleaseTail = { releaseScale: 1, margin: 0 };

/**
 * Seconds a generator of `kind` with wire-order `values` lasts from its start, when it isn't endless (see the module
 * note). `tail` pads an oscillator's or synth's release (the offline render reaches further, to −60 dB).
 */
export function generatorSeconds(kind: GeneratorKind, values: readonly number[], tail: ReleaseTail = HEARD_TAIL): number {
  switch (kind) {
    case "blip": {
      const ticks = (p: number): number => Math.floor(Math.fround(Math.fround(p * p) * 100_000));
      return (ticks(valueOf(kind, values, "attack")) + ticks(valueOf(kind, values, "sustain")) + ticks(valueOf(kind, values, "decay")) + 3) / SFXR_RATE;
    }
    case "silence":
      return valueOf(kind, values, "length");
    default:
      return valueOf(kind, values, "length") + (tail.releaseScale * valueOf(kind, values, "release")) / 1000 + tail.margin;
  }
}
