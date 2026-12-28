/**
 * @internal How many frames a World's surface asks for of its own in a row (task FX29, Q35 and Q39; `WorkerSurface.ts`,
 * "A frame owed"). A World that is paused, or draws on demand, asks for none, so when a frame was not drawn, or
 * something in it waits for the worker, the surface asks; and while the worker answers the same thing for good, each
 * answer would ask for the next frame, for ever.
 *
 * **The bound:** {@link MOST_ASKED} frames in a row that only the surface asked for. A frame of the World's own, a new
 * size, or a pipeline still being made (each ends made or failed: an event, however long the driver takes) begins the
 * count again. What has a count of its own ends inside it: a static cell waits 60 frames for a mesh the core refuses
 * (`frame/staticBlockRows.ts`), then draws without it.
 *
 * **Devices likewise:** a device lost within {@link SOON_MS} of the last frame sent may be that frame's doing, and the
 * frame a replacement is owed would take the next. {@link MAX_RESTARTS} in a row are owed one, as a worker is started again.
 */
import { MAX_RESTARTS } from "../restartBound";

/** The most frames in a row the surface asks for of its own: two seconds at 60 Hz, twice the longest count kept inside it. */
export const MOST_ASKED = 120;
/** A device lost this long after a frame, ms, is no longer put down to it (a driver's own reset takes a few seconds). */
const SOON_MS = 10_000;

/** See the file's header. One a surface. */
export class OwedFrames {
  private asked = 0;
  private devices = 0;

  /** A frame was sent: one the surface asked for (`own`), or the World's. */
  sent(own: boolean): void {
    if (own) this.asked++;
    else this.asked = this.devices = 0;
  }

  /** Something new is to be shown, or something waited for came nearer: the count of frames begins again. */
  again(): void {
    this.asked = 0;
  }

  /** Whether the surface may ask for another frame. */
  more(): boolean {
    return this.asked < MOST_ASKED;
  }

  /** The worker's device was replaced, lost `sinceMs` after the last frame sent. Whether a frame is owed to the new one. */
  deviceReplaced(sinceMs: number): boolean {
    if (sinceMs > SOON_MS) this.devices = 0;
    if (++this.devices > MAX_RESTARTS) return false;
    this.asked = 0;
    return true;
  }
}
