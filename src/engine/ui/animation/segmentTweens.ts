/**
 * The UI animator's adapter to the tween backend (ADR 0424; split out of the animator by ADR 0527): it opens one
 * backend (a World id in its module), runs a keyframe segment as a tween easing through its timing function's curve
 * (each loaded curve held while a tween uses it), pauses, resumes and kills them, and after each update hands each
 * running segment its output decoded as the field's value. Only this module speaks the backend's wire (columns, ops,
 * passes, time modes); the animator decides which segments run here and when.
 */
import type { UITimingFunction } from "../document/animationValues";
import { openTweenBackend, type TweenBackend } from "../../tween/backend";
import { CurveCache } from "../../tween/curveCache";
import { PASS_NORMAL } from "../../tween/wasm/wire/core";
import { EASE_LINEAR, KIND_VALUE, OP_KILL, OP_PAUSE, OP_RESUME, TIME_UNSCALED } from "../../tween/wasm/wire/tween";
import type { AnimatedPair } from "./animatedValues";
import { cachedTimingCurve, timingKey } from "./timingCurves";

/** What a segment running on a tween holds (a track of the animator). Zero handle: no tween. */
export interface TweenSlot {
  /** The tween's handle, or 0. */
  handle: number;
  /** The curve its tween eases through (a reference held in the curve cache), or 0. */
  curve: number;
  /** Its output column, or 0. */
  column: number;
  /** How its output reads back: set by the animator for the segment. */
  pair: AnimatedPair | null;
  /** Its value after the last update, or undefined (the animator clears it each frame). */
  out: unknown;
}

/** The segments of one World's UI animations on the tween backend. */
export class UISegmentTweens {
  private backend: TweenBackend | null = null;
  /** The backend's curves the tweens ease through, each held while a tween uses it. */
  private curves: CurveCache | null = null;
  private opening: Promise<void> | null = null;
  private disposed = false;
  private readonly byColumn = new Map<number, TweenSlot>();
  private nextColumn = 1;

  /** Opens the backend (once); resolves when it's open, or can't open here (values are then eased without it). */
  open(): Promise<void> {
    this.opening ??= openTweenBackend().then(
      (b) => {
        if (this.disposed) b?.dispose();
        else if (b) {
          this.backend = b;
          this.curves = new CurveCache(b);
        }
      },
      (err: unknown) => console.error("[myco] couldn't open the tween backend for UI animation:", err),
    );
    return this.opening;
  }

  /** The backend is open: segments can start on it. */
  get live(): boolean {
    return this.backend !== null;
  }

  /**
   * Runs a segment from `slot.pair`'s from to its to over `duration` seconds after `delay`, easing through `timing`
   * (`reversed`: traversed backwards). False when it can't (no backend, or the backend refused it).
   */
  start(slot: TweenSlot, timing: UITimingFunction, reversed: boolean, duration: number, delay: number): boolean {
    const backend = this.backend;
    const p = slot.pair;
    if (!backend || !p) return false;
    const column = this.nextColumn;
    this.nextColumn = this.nextColumn >= 0xfffffff0 ? 1 : this.nextColumn + 1;
    const ease = this.ease(timing, reversed);
    const handle = backend.create({
      hostId: column,
      column,
      valueKind: KIND_VALUE,
      width: p.width,
      ease,
      flags: 0,
      timeMode: TIME_UNSCALED,
      loops: 1,
      duration,
      delay,
      speed: 1,
      from0: p.from[0], from1: p.from[1] ?? 0, from2: p.from[2] ?? 0, from3: p.from[3] ?? 0,
      to0: p.to[0], to1: p.to[1] ?? 0, to2: p.to[2] ?? 0, to3: p.to[3] ?? 0,
    });
    if (!handle) {
      if (ease !== EASE_LINEAR) this.curves!.release(ease);
      return false;
    }
    slot.handle = handle;
    slot.curve = ease;
    slot.column = column;
    this.byColumn.set(column, slot);
    return true;
  }

  /** Kills a slot's tween (if it has one) and gives back what it held. */
  stop(slot: TweenSlot): void {
    if (slot.handle && this.backend) this.backend.control(slot.handle, OP_KILL);
    this.forget(slot);
  }

  /** Gives back a slot's column and curve without killing its tween (it reached its end). */
  forget(slot: TweenSlot): void {
    if (slot.column) this.byColumn.delete(slot.column);
    if (slot.curve) this.curves?.release(slot.curve);
    slot.curve = 0;
    slot.handle = 0;
    slot.column = 0;
  }

  /** Pauses or resumes a slot's tween. */
  pause(slot: TweenSlot, paused: boolean): void {
    if (slot.handle && this.backend) this.backend.control(slot.handle, paused ? OP_PAUSE : OP_RESUME);
  }

  /** Advances the backend (unscaled time) and writes each running slot's output to its `out`. */
  update(deltaTime: number, unscaledDeltaTime: number): void {
    const backend = this.backend;
    if (!backend) return;
    backend.update(PASS_NORMAL, deltaTime, unscaledDeltaTime);
    const rows = backend.rows();
    for (let i = 0; i < rows.count; i++) {
      const slot = this.byColumn.get(rows.columns[i]);
      if (slot && slot.handle && slot.column === rows.columns[i] && slot.pair) slot.out = slot.pair.decode(rows.values, i * 4);
    }
  }

  /** Closes the backend; later starts do nothing. */
  dispose(): void {
    this.disposed = true;
    this.curves?.releaseAll();
    this.curves = null;
    this.backend?.dispose();
    this.backend = null;
  }

  /**
   * The tween easing of a timing function in a direction: linear, or a reference to its loaded curve (linear when it
   * can't load; tried again next time). A curve reference is the slot's to give back (`forget`).
   */
  private ease(tf: UITimingFunction, reversed: boolean): number {
    const curve = cachedTimingCurve(tf, reversed);
    return curve ? this.curves!.acquire(curve, timingKey(tf, reversed)) : EASE_LINEAR;
  }
}
