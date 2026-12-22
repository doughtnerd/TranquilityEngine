/**
 * When a camera's temporal history must start again (ADR 0685): temporal anti-aliasing blends each frame into the
 * frames before it, reprojected by motion vectors. A camera cut (a teleport, a projection change) leaves nothing to
 * reproject, so the history resets rather than smear the old view over the new one. Pure and renderer-neutral: the
 * Babylon frame graph feeds it each camera's pose once a frame and resets its TAA task when it says so.
 */
import { rebaseTransform } from "../core/renderOrigin";
import { OriginFollower, type RenderOriginFrame } from "./renderOrigin";

/** The farthest a camera may move in one frame, in metres, before it counts as a cut (ADR 0685's `taaResetDistance`). */
export const TAA_RESET_DISTANCE = 5;

/** Matrix elements that differ by more than this share of their size (or this much near zero) count as changed. */
const EPSILON = 1e-5;

/**
 * One camera's last pose, and whether its new one is a cut. Holds its own buffers: a step allocates nothing.
 */
export class CameraCutDetector {
  private readonly eye = new Float64Array(3);
  private readonly view = new Float64Array(16);
  private readonly projection = new Float64Array(16);
  private seen = false;
  /** The render origin the last pose is in; after `step`, the move it took in (zeros when none). */
  readonly origin = new OriginFollower();

  /**
   * Record this frame's pose (the camera's world position, its view and projection matrices, 16 numbers each) and say
   * whether it is a cut from the last: the first pose after `forget`, a projection that changed, or a move further than
   * `resetDistance`. A `resetDistance` of 0 or less makes any change of view a cut, turning included (the editor's
   * navigation: ADR 0685 resets the history on each step so the view never smears). With the frame's render `origin`
   * (ADR 0786 §3.2), a rebase since the last step moves the last pose with it first (`rebase`), so it isn't a cut.
   */
  step(x: number, y: number, z: number, view: ArrayLike<number>, projection: ArrayLike<number>, resetDistance = TAA_RESET_DISTANCE, origin?: RenderOriginFrame): boolean {
    const e = this.eye;
    if (origin && this.origin.follow(origin) && this.seen) this.rebase(this.origin.dx, this.origin.dy, this.origin.dz);
    let cut = !this.seen;
    if (!cut) {
      const dx = x - e[0]!, dy = y - e[1]!, dz = z - e[2]!;
      const moved = dx * dx + dy * dy + dz * dz;
      if (resetDistance > 0) cut = moved > resetDistance * resetDistance;
      else cut = moved > 0 || changed(this.view, view);
      if (!cut) cut = changed(this.projection, projection);
    }
    e[0] = x;
    e[1] = y;
    e[2] = z;
    copy(this.view, view);
    copy(this.projection, projection);
    this.seen = true;
    return cut;
  }

  /**
   * The render origin moved by `(dx, dy, dz)` (ADR 0786 §3.2): the last pose is given in the new render space, so a
   * rebase frame isn't a cut and the history goes on.
   */
  rebase(dx: number, dy: number, dz: number): void {
    const e = this.eye;
    e[0] = e[0]! - dx;
    e[1] = e[1]! - dy;
    e[2] = e[2]! - dz;
    rebaseTransform(this.view, 0, dx, dy, dz);
  }

  /**
   * Forget the last pose: the next `step` is a cut. For a history that was rebuilt, and for a cut the pose can't show:
   * another camera drawing the view (ADR 0821, `CameraView.cut`), which may stand where the last one did.
   */
  forget(): void {
    this.seen = false;
  }
}

function changed(last: Float64Array, next: ArrayLike<number>): boolean {
  for (let k = 0; k < 16; k++) {
    const a = last[k]!, b = next[k]!;
    if (Math.abs(a - b) > EPSILON * Math.max(1, Math.abs(a), Math.abs(b))) return true;
  }
  return false;
}

function copy(into: Float64Array, from: ArrayLike<number>): void {
  for (let k = 0; k < 16; k++) into[k] = from[k]!;
}
