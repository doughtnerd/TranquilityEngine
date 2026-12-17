/**
 * The night-city bench's route to the many-lights reference mode (ADR 0783 §11, the turn's convergence gate): not
 * public API. The player installs it on the page only when the page was opened with the bench's flags (`?bench=`,
 * `src/player/main.ts`), as `globalThis.__mycoBench.lightsReference(on)`; while on, the game's first canvas camera runs
 * reference mode (as the editor's "Lights reference" view does on the scene view's camera). No Babylon. Internal.
 */
let reference = false;

/** @internal Turn the bench's reference mode on or off. */
export function setBenchLightsReference(on: boolean): void {
  reference = on;
}

/** @internal Whether the bench asked for reference mode. */
export function benchLightsReference(): boolean {
  return reference;
}
