/**
 * @internal The cameras a core frame draws, one rule for what writes the views (`viewRows.ts`) and what says something of
 * a view before the core has planned them (`occlusionRows.ts`), without Babylon.
 */
import type { World } from "../../../core/World";
import { Camera } from "../../camera";
import { MAX_VIEW_REQUESTS } from "../ViewRequests";

/**
 * Puts the frame's cameras into `into`, in the World's order, and cuts it to them: every canvas camera that may draw,
 * active and enabled, with no render texture (a render-texture camera is task F27's), its node not in the editor's edit
 * mode; at most `MAX_VIEW_REQUESTS`. Whether there were more. Allocates nothing once `into` has grown.
 */
export function frameCameras(world: World, into: Camera[]): boolean {
  const all = world._componentsOfType(Camera);
  // filled in place and cut to length once (task O1): emptied and pushed again, the list's room was given back and
  // taken again every frame
  let n = 0, more = false;
  for (let i = 0; i < all.length; i++) {
    const c = all[i]!;
    if (!c.isActiveAndEnabled || c.targetTexture !== "" || world.inEditMode(c.gameObject.entity)) continue;
    if (n === MAX_VIEW_REQUESTS) {
      more = true;
      break;
    }
    if (n < into.length) into[n] = c;
    else into.push(c);
    n++;
  }
  if (into.length !== n) into.length = n;
  return more;
}

/**
 * The row of the view table the core plans `cameras[i]`'s view into: its place by ascending `depth`, held as the 32-bit
 * float a view request holds, and among equals by the list's order (`render-plan`'s `views.rs`).
 */
export function viewRowOf(cameras: readonly Camera[], i: number): number {
  const depth = Math.fround(cameras[i]!.depth);
  let row = 0;
  for (let k = 0; k < cameras.length; k++) {
    const other = Math.fround(cameras[k]!.depth);
    if (other < depth || (other === depth && k < i)) row++;
  }
  return row;
}
