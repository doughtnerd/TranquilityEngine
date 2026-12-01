/**
 * The pen's part of the device snapshot (ADR 0310, 0336, 0531): its queue of samples and button changes, position,
 * pressure, tilt and twist, the keys' press rules for its buttons, and what the UI took. `devices.ts` owns the
 * snapshot and routing and hands this its queue and the routing answer.
 */
import { clampFinite } from "./clampFinite";
import { PEN_BUTTONS } from "./controls";

/** The pen as the game sees it this frame (after routing). */
export interface PenSnapshot {
  /** Bit i: `PEN_BUTTONS[i]` (tip, barrel, eraser) held, went down this frame, went up this frame. */
  readonly held: number;
  readonly down: number;
  readonly up: number;
  /** Canvas pixels, and the movement this frame (+Y down). */
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0..1 (0 while hovering). */
  readonly pressure: number;
  /** -1..1 (±90°): +X tilted right, +Y tilted toward the user (the W3C convention). */
  readonly tiltX: number;
  readonly tiltY: number;
  /** Rotation about its own axis, 0..1 of a turn. */
  readonly twist: number;
  /** Hovering or touching within range. */
  readonly inRange: boolean;
}

type PenEvent =
  | { kind: "at"; x: number; y: number; pressure: number; tiltX: number; tiltY: number; twist: number; time: number }
  | { kind: "down" | "up"; bit: number; time: number }
  | { kind: "leave"; time: number };

/** Bit of the tip in the button masks. */
const TIP = 1;

/** The pen's state before routing. */
export class Pen {
  private readonly queue: PenEvent[] = [];
  private held = 0;
  private down = 0;
  private up = 0;
  /** Buttons the UI took (pressed in a frame the pointer was over UI) until they're released. */
  private ui = 0;
  private readonly changes: { bit: number; value: number; time: number }[] = [];
  readonly view = { held: 0, down: 0, up: 0, x: 0, y: 0, deltaX: 0, deltaY: 0, pressure: 0, tiltX: 0, tiltY: 0, twist: 0, inRange: false };

  /** Queue where the pen is (`DeviceEventSink.penAt`). */
  at(x: number, y: number, pressure: number, tiltX: number, tiltY: number, twist: number, time: number): void {
    this.queue.push({ kind: "at", x, y, pressure, tiltX, tiltY, twist, time });
  }

  /** Queue a button change (`PEN_BUTTONS` index); other indices are ignored. */
  button(button: number, down: boolean, time: number): void {
    if (button >= 0 && button < PEN_BUTTONS.length) this.queue.push({ kind: down ? "down" : "up", bit: button, time });
  }

  /** Queue the pen leaving range. */
  leave(time: number): void {
    this.queue.push({ kind: "leave", time });
  }

  /** The tip is down, or went down or up this frame (before routing): the pen drives the pointer. */
  get drivesPointer(): boolean {
    return ((this.held | this.down | this.up) & TIP) !== 0;
  }

  /** Apply the queue to this frame (the snapshot step). */
  apply(): void {
    const v = this.view;
    this.ui &= this.held;
    const lastDown = this.down;
    this.down = this.up = 0;
    v.deltaX = v.deltaY = 0;
    this.changes.length = 0;
    const release = (bit: number, time: number) => {
      if (!(this.held & (1 << bit))) return;
      this.held &= ~(1 << bit);
      this.up |= 1 << bit;
      this.changes.push({ bit, value: 0, time });
    };
    let applied = 0;
    for (; applied < this.queue.length; applied++) {
      const ev = this.queue[applied];
      if (ev.kind === "at") {
        // A position that isn't a number keeps the last one (it would make every later delta NaN).
        const x = Number.isFinite(ev.x) ? ev.x : v.x;
        const y = Number.isFinite(ev.y) ? ev.y : v.y;
        if (v.inRange) {
          v.deltaX += x - v.x;
          v.deltaY += y - v.y;
        }
        v.x = x;
        v.y = y;
        v.pressure = clampFinite(ev.pressure, 0, 1);
        v.tiltX = clampFinite(ev.tiltX / 90, -1, 1);
        v.tiltY = clampFinite(ev.tiltY / 90, -1, 1);
        v.twist = Number.isFinite(ev.twist) ? (((ev.twist % 360) + 360) % 360) / 360 : 0;
        v.inRange = true;
      } else if (ev.kind === "down") {
        const bit = 1 << ev.bit;
        if (this.held & bit) continue;
        // The keys' rules: one press per button per frame, and a button held while another went down stays held through it.
        if ((lastDown | this.down | this.up) & bit) break;
        this.held |= bit;
        this.down |= bit;
        this.changes.push({ bit: ev.bit, value: 1, time: ev.time });
      } else if (ev.kind === "up") {
        const bit = 1 << ev.bit;
        if (this.held & bit && this.down && !(this.down & bit)) break;
        release(ev.bit, ev.time);
      } else {
        for (let i = 0; i < PEN_BUTTONS.length; i++) release(i, ev.time);
        v.inRange = false;
        v.pressure = 0;
      }
    }
    this.queue.splice(0, applied);
  }

  /** After routing: buttons pressed this frame while the pointer is over claimed UI are the UI's until released. */
  route(pointerToUI: boolean): void {
    if (pointerToUI) this.ui |= this.down;
    const v = this.view;
    v.held = this.held & ~this.ui;
    v.down = this.down & ~this.ui;
    v.up = this.up & ~this.ui;
  }

  /** This frame's button changes the game sees (after routing), as raw events' controls (`<Pen>/tip`). */
  rawEvents(emit: (control: string, value: number, time: number) => void): void {
    for (const c of this.changes) if (!(this.ui & (1 << c.bit))) emit(`<Pen>/${PEN_BUTTONS[c.bit]}`, c.value, c.time);
  }

  releaseAll(time: number): void {
    // Held buttons, and buttons whose press still waits in the queue without its release.
    let down = this.held;
    for (const ev of this.queue) {
      if (ev.kind === "down") down |= 1 << ev.bit;
      else if (ev.kind === "up") down &= ~(1 << ev.bit);
      else if (ev.kind === "leave") down = 0;
    }
    for (let i = 0; i < PEN_BUTTONS.length; i++) if (down & (1 << i)) this.queue.push({ kind: "up", bit: i, time });
  }

  reset(): void {
    this.queue.length = 0;
    this.held = this.down = this.up = this.ui = 0;
    this.changes.length = 0;
    const v = this.view;
    v.held = v.down = v.up = 0;
    v.deltaX = v.deltaY = v.pressure = 0;
    v.inRange = false;
  }
}
