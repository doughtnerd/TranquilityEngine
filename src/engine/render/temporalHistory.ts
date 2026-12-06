/**
 * When a camera's temporal history must start again (ADR 0685): temporal anti-aliasing blends each frame into the
 * frames before it, reprojected by motion vectors. A camera cut (a teleport, a projection change) leaves nothing to
 * reproject, so the history resets rather than smear the old view over the new one. Pure and renderer-neutral: the
 * Babylon frame graph feeds it each camera's pose once a frame and resets its TAA task when it says so.
 */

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

  /**
   * Record this frame's pose (the camera's world position, its view and projection matrices, 16 numbers each) and say
   * whether it is a cut from the last: the first pose after `forget`, a projection that changed, or a move further than
   * `resetDistance`. A `resetDistance` of 0 or less makes any change of view a cut, turning included (the editor's
   * navigation: ADR 0685 resets the history on each step so the view never smears).
   */
  step(x: number, y: number, z: number, view: ArrayLike<number>, projection: ArrayLike<number>, resetDistance = TAA_RESET_DISTANCE): boolean {
    const e = this.eye;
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

  /** Forget the last pose: the next `step` is a cut (the history was rebuilt). */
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
