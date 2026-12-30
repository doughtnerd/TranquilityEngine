import { GameBehavior, Graphics, behavior } from "myco";

/**
 * Keeps global illumination switched on. The harness switches it off in every set (babylon/page.mjs `configureEngine`),
 * as it is not under test in the other scenes; here it is. The World is paused; this runs on its frames.
 */
@behavior("fixture.KeepGlobalIllumination")
export class KeepGlobalIllumination extends GameBehavior {
  update(): void {
    Graphics.globalIllumination = true;
  }
}
