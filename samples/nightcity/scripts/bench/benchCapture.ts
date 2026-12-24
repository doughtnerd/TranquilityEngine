// The proof stations' picture captures (check 1's CoreStation.ts and check 2's SeamStation.ts): a list of shots, each a label
// and a side, taken one after another with time stopped. For each shot the station draws its side for CAPTURE_HOLD frames,
// then the canvas is read (`toDataURL`, in an animation frame right after the engine drew, as the bench's capture mode does)
// until it is not blank (CAPTURE_TRIES at most). Each capture is a console line `[nightcity-capture] <label> <PNG data URL>`
// that tools/render-core-proof/run.mjs saves and compares (tools/render-core-proof/picture.mjs); the station's report lists
// what was taken (`CaptureReport`).
//
// The browser's own API and the public `Graphics.frameStats` only.
import { Graphics } from "myco";
import type { Slot } from "./coreSchedule";

const PREFIX = "[nightcity-bench]";
/** The line a capture is sent in: `[nightcity-capture] <label> <PNG data URL>`. */
export const CAPTURE_PREFIX = "[nightcity-capture]";
/** Frames the camera and the side are held before a capture is read, and the animation frames tried for a non-blank one. */
const CAPTURE_HOLD = 24;
const CAPTURE_TRIES = 40;

/** One capture to take: its label (no spaces), the slot drawn and that slot's side's name. */
export interface CaptureShot {
  readonly label: string;
  readonly slot: Slot;
  readonly side: string;
}

/** One capture the page sent (the image itself travels in its own console line). */
export interface CaptureReport {
  readonly label: string;
  /** The side drawn. */
  readonly side: string;
  readonly ok: boolean;
  /** The animation frames it took to read a non-blank canvas. */
  readonly tries: number;
  /** The data URL's length. */
  readonly chars: number;
  /** `Graphics.frameStats.drawCalls` and `.triangles` of the last frame drawn before the read: what the side drew. */
  readonly drawCalls: number;
  readonly triangles: number;
}

/** A sequence of captures, stepped once a frame by the station. */
export class CaptureSequence {
  private index = 0;
  private held = 0;
  private tries = 0;
  private waiting = false;
  private data: string | null = null;
  private calls = 0;
  private triangles = 0;
  readonly taken: CaptureReport[] = [];

  constructor(private readonly shots: readonly CaptureShot[]) {}

  /**
   * One frame of the captures: returns the shot whose side this frame must draw (the station sets the side and holds the
   * camera), or null when every capture is taken.
   */
  frame(): CaptureShot | null {
    const c = this.shots[this.index];
    if (!c) return null;
    if (this.waiting) return c; // the animation-frame callback has not run yet
    if (this.data !== null) {
      const data = this.data;
      this.data = null;
      const ok = data.length >= minCaptureChars();
      if (ok || this.tries >= CAPTURE_TRIES) {
        if (ok) console.log(`${CAPTURE_PREFIX} ${c.label} ${data}`);
        this.taken.push({ label: c.label, side: c.side, ok, tries: this.tries, chars: data.length, drawCalls: this.calls, triangles: this.triangles });
        this.index++;
        this.held = 0;
        this.tries = 0;
        return this.shots[this.index] ?? null;
      }
    }
    if (++this.held < CAPTURE_HOLD) return c;
    this.tries++;
    this.waiting = true;
    requestAnimationFrame(() => {
      this.waiting = false;
      const stats = Graphics.frameStats;
      this.calls = stats.drawCalls;
      this.triangles = stats.triangles;
      try {
        this.data = document.querySelector("canvas")?.toDataURL("image/png") ?? "";
      } catch (err) {
        console.warn(`${PREFIX} the capture failed:`, err);
        this.data = "";
      }
    });
    return c;
  }
}

/** A blank canvas encodes to a few KB; a frame of the city to hundreds. */
function minCaptureChars(): number {
  const canvas = document.querySelector("canvas");
  return Math.max(20_000, Math.floor((canvas?.width ?? 0) * (canvas?.height ?? 0) * 0.02));
}
