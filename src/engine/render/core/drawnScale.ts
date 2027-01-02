// How much smaller than it is shown a planned frame's canvas is drawn (`Graphics.frameStats.scale`): the planner's answer
// (`plan_views`), which holds to what the tier asks only where the anti-aliasing makes every camera's picture whole.
import { VIEW, VIEW_KIND_CAMERA, VIEW_KIND_PREVIEW, VIEW_KIND_SCENE } from "./abi";
import type { CoreHost } from "./CoreHost";

/**
 * The drawn size over the shown size, each way, of `host`'s planned frame of `views` view rows: its first canvas view's
 * (one for the whole canvas), 1 with none. Allocates nothing.
 */
export function drawnScale(host: CoreHost, views: number): number {
  const { kind, drScale } = host.table(VIEW);
  for (let row = 0; row < views && row < kind.length; row++) {
    const k = kind[row];
    if (k === VIEW_KIND_CAMERA || k === VIEW_KIND_SCENE || k === VIEW_KIND_PREVIEW) return drScale[row]!;
  }
  return 1;
}
