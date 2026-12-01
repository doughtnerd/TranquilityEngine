/**
 * The touchscreen's part of the device snapshot (ADR 0310, 0336, 0531): its queue of touches, the slots fingers
 * take, the primary touch, swipes and pinch, the one-press-per-frame rule the keys follow, and what the UI took.
 * `devices.ts` owns the snapshot and routing and hands this its queue and the routing answer.
 */
import { TOUCH_SLOTS } from "./controls";

/** A swipe: the primary touch lifted within this many seconds of touching down… */
export const SWIPE_MAX_SECONDS = 0.5;
/** …at least this many CSS pixels from where it touched down. */
export const SWIPE_MIN_DISTANCE = 40;

/** Bit `PRIMARY_TOUCH` of the touch bitmasks is the primary touch; bits 0–9 are fingers by slot. */
export const PRIMARY_TOUCH = TOUCH_SLOTS;

const PRIMARY = 1 << PRIMARY_TOUCH;

/**
 * The touchscreen as the game sees it this frame (after routing). Fingers keep the slot they took
 * when they touched down (the lowest free one) until they lift. The **primary** touch is the one
 * that touched down when no other finger was down; it stays primary until it lifts, and the next
 * primary is the next finger down after every finger has lifted (the browser's `isPrimary`).
 */
export interface TouchscreenSnapshot {
  /** Bits 0–9: the finger in that slot is down (held), touched down this frame, lifted this frame; bit 10 (`PRIMARY_TOUCH`): the primary touch. */
  readonly held: number;
  readonly down: number;
  readonly up: number;
  /** Fingers down. */
  readonly count: number;
  /** Each slot's position in canvas pixels (its last one after it lifts). */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly primaryX: number;
  readonly primaryY: number;
  /** The primary touch's movement this frame, CSS pixels, +Y down. */
  readonly primaryDeltaX: number;
  readonly primaryDeltaY: number;
  /** How much the distance between the two lowest-slot fingers grew this frame, CSS pixels (negative: pinching in). */
  readonly pinch: number;
  /**
   * A swipe ended this frame: the primary touch's stroke from touch-down to lift, CSS pixels (+Y down), when it
   * was quick (`SWIPE_MAX_SECONDS`) and long enough (`SWIPE_MIN_DISTANCE`); 0 otherwise.
   */
  readonly swipeX: number;
  readonly swipeY: number;
}

type TouchEvent = { kind: "start" | "move" | "end"; id: number; x: number; y: number; time: number };

/** The touchscreen's state before routing. */
export class Touchscreen {
  private readonly queue: TouchEvent[] = [];
  /** Each slot's adapter id (-1: free). A slot freed this frame is reused from the next. */
  private readonly ids = new Int32Array(TOUCH_SLOTS).fill(-1);
  private held = 0;
  private down = 0;
  private up = 0;
  /** Bits lifted this frame: their slots are freed, and the UI's claim on them dropped, next frame. */
  private ended = 0;
  /** Bits the UI took (the primary touch and its finger, pressed over UI) until they lift. */
  private ui = 0;
  private primaryId = -1;
  private primarySlot = -1;
  private dx = 0;
  private dy = 0;
  private pinchA = -1;
  private pinchB = -1;
  private pinchDistance = 0;
  /** This frame's touch-downs and lifts, by slot, for the raw events. */
  private readonly changes: { slot: number; value: number; time: number }[] = [];
  /** What the game sees. */
  readonly view = { held: 0, down: 0, up: 0, count: 0, x: new Float32Array(TOUCH_SLOTS), y: new Float32Array(TOUCH_SLOTS), primaryX: 0, primaryY: 0, primaryDeltaX: 0, primaryDeltaY: 0, pinch: 0, swipeX: 0, swipeY: 0 };
  /** Where and when the primary touch touched down (swipes), and this frame's swipe. */
  private startX = 0;
  private startY = 0;
  private startTime = 0;
  private sx = 0;
  private sy = 0;

  /** Queue an adapter's touch (`DeviceEventSink.touchStart`, `touchMove`, `touchEnd`). */
  push(kind: TouchEvent["kind"], id: number, x: number, y: number, time: number): void {
    this.queue.push({ kind, id, x, y, time });
  }

  /** The primary touch is down, or touched down or lifted this frame (before routing): it drives the pointer. */
  get drivesPointer(): boolean {
    return ((this.held | this.down | this.up) & PRIMARY) !== 0;
  }

  private slotOf(id: number): number {
    for (let i = 0; i < TOUCH_SLOTS; i++) if (this.ids[i] === id && this.held & (1 << i)) return i;
    return -1;
  }

  /** Apply the queue to this frame (the snapshot step). */
  apply(): void {
    const v = this.view;
    for (let i = 0; i < TOUCH_SLOTS; i++) if (this.ended & (1 << i)) this.ids[i] = -1;
    this.ui &= ~this.ended;
    const lastDown = this.down;
    this.ended = this.down = this.up = 0;
    this.dx = this.dy = 0;
    this.sx = this.sy = 0;
    this.changes.length = 0;
    let applied = 0;
    for (; applied < this.queue.length; applied++) {
      const ev = this.queue[applied];
      if (ev.kind === "start") {
        if (this.slotOf(ev.id) >= 0) continue;
        let slot = -1;
        for (let i = 0; i < TOUCH_SLOTS && slot < 0; i++) if (this.ids[i] === -1) slot = i;
        if (slot < 0) continue; // more fingers than slots
        const bit = 1 << slot;
        // A position that isn't a number reads as the canvas origin for a new finger (and the last one for a moving finger).
        const x = Number.isFinite(ev.x) ? ev.x : 0;
        const y = Number.isFinite(ev.y) ? ev.y : 0;
        // One press per frame (the keys' rule): a touch that would take a slot, or be the primary touch, read down
        // this frame or last waits, with the events after it, for the next frame.
        const primary = this.primaryId === -1 && (this.held & ~PRIMARY) === 0;
        if ((lastDown | this.down | this.up) & (bit | (primary ? PRIMARY : 0))) break;
        this.ids[slot] = ev.id;
        this.held |= bit;
        this.down |= bit;
        v.x[slot] = x;
        v.y[slot] = y;
        this.changes.push({ slot, value: 1, time: ev.time });
        if (this.primaryId === -1 && (this.held & ~bit & ~PRIMARY) === 0) {
          this.primaryId = ev.id;
          this.primarySlot = slot;
          this.held |= PRIMARY;
          this.down |= PRIMARY;
          v.primaryX = x;
          v.primaryY = y;
          this.startX = x;
          this.startY = y;
          this.startTime = ev.time;
        }
        continue;
      }
      const slot = this.slotOf(ev.id);
      if (slot < 0) continue;
      const x = Number.isFinite(ev.x) ? ev.x : v.x[slot];
      const y = Number.isFinite(ev.y) ? ev.y : v.y[slot];
      if (ev.id === this.primaryId) {
        this.dx += x - v.primaryX;
        this.dy += y - v.primaryY;
        v.primaryX = x;
        v.primaryY = y;
      }
      v.x[slot] = x;
      v.y[slot] = y;
      if (ev.kind === "end") {
        const bit = 1 << slot;
        this.held &= ~bit;
        this.up |= bit;
        this.ended |= bit;
        this.changes.push({ slot, value: 0, time: ev.time });
        if (ev.id === this.primaryId) {
          const sx = x - this.startX;
          const sy = y - this.startY;
          if ((ev.time - this.startTime) / 1000 <= SWIPE_MAX_SECONDS && Math.hypot(sx, sy) >= SWIPE_MIN_DISTANCE) {
            this.sx += sx;
            this.sy += sy;
          }
          this.primaryId = -1;
          this.held &= ~PRIMARY;
          this.up |= PRIMARY;
          this.ended |= PRIMARY;
        }
      }
    }
    this.queue.splice(0, applied);
  }

  /** After routing: the primary touch pressed this frame over claimed UI is the UI's until it lifts. */
  route(pointerToUI: boolean): void {
    if (pointerToUI && this.down & PRIMARY) this.ui |= PRIMARY | (1 << this.primarySlot);
    const v = this.view;
    const game = ~this.ui;
    v.held = this.held & game;
    v.down = this.down & game;
    v.up = this.up & game;
    v.count = 0;
    let a = -1;
    let b = -1;
    for (let i = 0; i < TOUCH_SLOTS; i++) {
      if (!(v.held & (1 << i))) continue;
      v.count++;
      if (a < 0) a = i;
      else if (b < 0) b = i;
    }
    v.primaryDeltaX = this.dx;
    v.primaryDeltaY = this.dy;
    // A swipe whose touch the UI took is the UI's.
    const uiPrimary = (this.ui & PRIMARY) !== 0;
    v.swipeX = uiPrimary ? 0 : this.sx;
    v.swipeY = uiPrimary ? 0 : this.sy;
    // Pinch: the change in distance between the same two fingers since last frame.
    v.pinch = 0;
    if (b >= 0) {
      const d = Math.hypot(v.x[b] - v.x[a], v.y[b] - v.y[a]);
      if (this.pinchA === this.ids[a] && this.pinchB === this.ids[b]) v.pinch = d - this.pinchDistance;
      this.pinchA = this.ids[a];
      this.pinchB = this.ids[b];
      this.pinchDistance = d;
    } else this.pinchA = this.pinchB = -1;
  }

  /** This frame's touch-downs and lifts the game sees (after routing), as raw events' controls (`<Touch>/touch0`). */
  rawEvents(emit: (control: string, value: number, time: number) => void): void {
    for (const c of this.changes) if (!(this.ui & (1 << c.slot))) emit(`<Touch>/touch${c.slot}`, c.value, c.time);
  }

  /** Lift every finger (the devices lost focus). */
  releaseAll(time: number): void {
    for (let i = 0; i < TOUCH_SLOTS; i++) if (this.held & (1 << i)) this.queue.push({ kind: "end", id: this.ids[i], x: this.view.x[i], y: this.view.y[i], time });
    // Touches whose start still waits in the queue without their end.
    const waiting = new Map<number, TouchEvent>();
    for (const ev of this.queue) {
      if (ev.kind === "end") waiting.delete(ev.id);
      else waiting.set(ev.id, ev);
    }
    for (const [id, ev] of waiting) if (this.slotOf(id) < 0) this.queue.push({ kind: "end", id, x: ev.x, y: ev.y, time });
  }

  reset(): void {
    this.queue.length = 0;
    this.ids.fill(-1);
    this.held = this.down = this.up = this.ended = this.ui = 0;
    this.primaryId = this.primarySlot = this.pinchA = this.pinchB = -1;
    this.dx = this.dy = 0;
    this.changes.length = 0;
    const v = this.view;
    v.held = v.down = v.up = v.count = 0;
    v.primaryDeltaX = v.primaryDeltaY = v.pinch = 0;
  }
}
