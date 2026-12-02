/**
 * @internal What the screen UI pass draws (ADR 0076, 0666): Babylon layers in order, each over the whole canvas or, for
 * a UI layer (an element with `will-change`), in its rectangle. The UI drawing gives them; the frame graph draws them.
 * Babylon types stay inside this folder (ADR 0010).
 */
import type { Layer } from "@babylonjs/core/Layers/layer.js";
import type { Viewport } from "@babylonjs/core/Maths/math.viewport.js";

export interface ScreenLayer {
  readonly layer: Layer;
  /** Where on the canvas it draws (Babylon's viewport: fractions of the canvas, y up from the bottom); null: all of it. */
  readonly viewport: Viewport | null;
}

/** The hook a frame graph calls each frame for the screen UI's layers, bottom first. */
export type ScreenLayersHook = () => readonly ScreenLayer[];
