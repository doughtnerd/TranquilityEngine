import { GameBehavior, PostProcessing, behavior } from "myco";

/**
 * Keeps ambient occlusion on. The harness's colour set turns it off on every camera (compare.mjs `SETS`), as it is not
 * under test in the other scenes; here it is. The World is paused; this runs on its frames.
 */
@behavior("fixture.KeepOcclusion")
export class KeepOcclusion extends GameBehavior {
  update(): void {
    this.node.getComponent(PostProcessing)!.ambientOcclusion = true;
  }
}
