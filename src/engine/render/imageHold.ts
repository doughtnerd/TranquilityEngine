/**
 * ADR 0821 (gap 13): what a canvas shows in a frame its renderer can't draw.
 *
 * A change of pass layout rebuilds the frame graph over some frames (its passes' own shaders compile). Unreal blocks
 * for such a change; the image on screen stays until the next one. Clearing the canvas to the clear colour meanwhile
 * showed as a flash (the tech demo's orange). A canvas nothing draws to or clears in a frame keeps the image it shows,
 * on WebGPU (its texture isn't taken that frame) and on WebGL2 (its drawing buffer isn't touched), so a frame of a
 * rebuild leaves it alone.
 *
 * Not kept: before anything was drawn (the clear colour is the first-frame hold's picture, ADR 0120), at another
 * drawing-buffer size (the browser has cleared the canvas), and past `HOLD_MS`, when a build that long is a failing
 * one, which the clear colour shows as it did.
 */
export const HOLD_MS = 3000;

export class ImageHold {
  private width = 0;
  private height = 0;
  private since = -1;

  /** A frame that drew the canvas, at this drawing-buffer size. */
  drew(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.since = -1;
  }

  /** Whether the canvas shows a frame drawn at this drawing-buffer size (the browser clears it on a resize). */
  shows(width: number, height: number): boolean {
    return this.width !== 0 && width === this.width && height === this.height;
  }

  /** The canvas was cleared, or shows nothing worth keeping (no camera, a held first frame). */
  cleared(): void {
    this.width = this.height = 0;
    this.since = -1;
  }

  /**
   * A frame that can't draw: whether the canvas is left alone, keeping the image it shows. False means clear it (the
   * caller then says `cleared`). `now` in milliseconds. Allocates nothing.
   */
  keep(width: number, height: number, now: number): boolean {
    if (this.width === 0 || width !== this.width || height !== this.height) return false;
    if (this.since < 0) this.since = now;
    return now - this.since <= HOLD_MS;
  }
}
