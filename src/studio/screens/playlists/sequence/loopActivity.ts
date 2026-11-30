// Whether a loop is active at a moment of playback (ADR 0343, 0557): "always" loops, "held" loops until Release, and
// "parameter" loops while its game parameter's condition holds (an unbound one never turns active, as the lint says).
// The readout's run chip and pass conditions and the Async voice's cursor read it here, so they agree. Pure.
import type { LoopBehaviour } from "../../../../engine/audio/playlist/types";

/** What decides a loop's activity: Release pressed, and the game parameters' test values by name. */
export interface LoopState {
  readonly released: boolean;
  readonly values: Readonly<Record<string, number>>;
}

/** A parameter binding's condition at `values` (an absent parameter reads 0). */
export function bindingHolds(binding: NonNullable<LoopBehaviour["binding"]>, values: LoopState["values"]): boolean {
  const v = values[binding.parameter] ?? 0;
  return binding.op === ">" ? v > binding.value : v < binding.value;
}

/** The loop is active now. */
export function loopHolds(loop: Pick<LoopBehaviour, "active" | "binding">, st: LoopState): boolean {
  if (loop.active === "always") return true;
  if (loop.active === "held") return !st.released;
  return !!loop.binding && bindingHolds(loop.binding, st.values);
}
