/**
 * A crowd view's history (ADR 0786 §3.2, §4.5 step 2; T19): culling tests agents against last frame's depth pyramid
 * through last frame's view-projection (`CrowdCullView.pyramidClip`), both in render space. On a rebase frame the agents'
 * rows are relative to the new origin while the pyramid was drawn relative to the old one, so the kept matrix is moved
 * with the space: `P_old × translate(O_new − O_old)` (`core/renderOrigin.ts`'s `rebaseTransform`), which maps a point of
 * the new render space to the pixel it had. Renderer-neutral, no Babylon. Internal: not public API.
 */
import { rebaseTransform } from "../../core/renderOrigin";
import { OriginFollower, type RenderOriginFrame } from "../renderOrigin";

/** What one view keeps from frame to frame for its occlusion test. */
export class CrowdViewHistory {
  private readonly kept = new Float32Array(16);
  private readonly origin = new OriginFollower();

  /**
   * The matrix to test this frame's agents against the pyramid with: `clip`, the view-projection the pyramid was drawn
   * with last frame (render space of that frame, column-major), moved into the render space of `frame` (every rebase
   * since the last call). Null when there is no pyramid (`clip` null): no occlusion test. Call it every frame. The
   * returned array is valid until the next call.
   */
  held(clip: ArrayLike<number> | null, frame: RenderOriginFrame): Float32Array | null {
    const moved = this.origin.follow(frame);
    if (!clip) return null;
    for (let i = 0; i < 16; i++) this.kept[i] = clip[i]!;
    if (moved) rebaseTransform(this.kept, 0, this.origin.dx, this.origin.dy, this.origin.dz);
    return this.kept;
  }
}
