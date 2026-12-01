/**
 * The device snapshot (ADR 0310, 0335): the Engine's one keyboard and pointer, its touchscreen and
 * pen, and its gamepads, shared by its Worlds.
 *
 * - **Input end** (`DeviceEventSink`): adapters (the DOM listener, `domDevices.ts`; the gamepad
 *   adapters, `webGamepads.ts` and `tauriGamepads.ts`) report device events as they happen; keys,
 *   buttons, movement, scroll, touches, pen samples and gamepad changes queue, timestamped, until
 *   the next snapshot.
 * - **Snapshot** (`beginFrame`, ADR 0011 step 2): once per Engine frame, applies the queue, then the
 *   routing step. A key, button or touch reads down in a frame it's held at the end of or went down
 *   in (a tap between two frames isn't lost), and the queue is applied so that every press shows
 *   (ADR 0336, build notes): **one press per control per frame, with a frame that reads it up between
 *   two** (a press of a control that read down this frame or last waits for the next frame), and
 *   **every press with what was held at that moment** (a key or button held when another went down
 *   this frame keeps reading held: its release waits for the next frame, so a chord's modifier lifted
 *   after its key still counts). An event that waits keeps its place: it and every event queued after
 *   it (on that device kind) are applied from the next frame, in order. So N presses of one key
 *   inside a frame play out over the next 2N frames, none merged or lost.
 * - **Routing step** (ADR 0069): each router (the UI core) is handed what the pointer did this frame
 *   and answers what it claims; this frame's mouse presses over claimed UI then go to the UI until
 *   they're released, and so do the primary touch and the pen's buttons pressed in that frame (the
 *   DOM adapter reports them as the pointer too).
 * - **Reading end**: what the game sees after routing, which the `Input` getters and each World's
 *   input systems (`deviceEntities.ts`, ADR 0335) read, plus the frame's raw device events.
 *
 * The keyboard and pointer, the routing step and the raw events are here; each other device's state and rules are
 * in its own module (ADR 0531): `touchscreenState.ts`, `penState.ts`, `gamepadState.ts`.
 *
 * Nothing here is public API: scripts read `Input` and actions; `Input.inject` is the input end.
 */
import { Vector2 } from "../core/math";
import { normalizeKey } from "./controls";
import { Gamepads, type GamepadInfo, type GamepadSnapshot } from "./gamepadState";
import { Pen, type PenSnapshot } from "./penState";
import { Touchscreen, type TouchscreenSnapshot } from "./touchscreenState";
import type { TriggerEffect } from "./triggerEffects";

export { normalizeKey };
export type { GamepadInfo, GamepadSnapshot, PenSnapshot, TouchscreenSnapshot };

/** Output to gamepads (rumble, trigger effects, lights, sensors), sent by the adapter that reports them. */
export interface GamepadOutput {
  rumble(id: number, low: number, high: number, durationMs: number): void;
  triggerRumble?(id: number, left: number, right: number, durationMs: number): void;
  /** An adaptive trigger effect (DualSense through WebHID). */
  triggerEffect?(id: number, trigger: "left" | "right", effect: TriggerEffect): void;
  setLed?(id: number, r: number, g: number, b: number): void;
  setSensors?(id: number, enabled: boolean): void;
}

/** The device id the keyboard, pointer, touchscreen and pen have in raw events (gamepads have their adapter's ids, ≥ 0). */
export const KEYBOARD_DEVICE = -1;
export const POINTER_DEVICE = -2;
export const TOUCH_DEVICE = -3;
export const PEN_DEVICE = -4;

/** One raw device event of this frame, after routing (`DeviceEvents`, rebinding, recording). */
export interface RawDeviceEvent {
  /** `KEYBOARD_DEVICE`, `POINTER_DEVICE`, `TOUCH_DEVICE`, `PEN_DEVICE`, or a gamepad's id. */
  readonly device: number;
  /** A control path: `<Keyboard>/space`, `<Pointer>/button0`, `<Gamepad>/buttonSouth`, `<Gamepad>/leftStickX`, `<Gamepad>/touchpad0`, `<Touch>/touch0`, `<Pen>/tip`. */
  readonly control: string;
  readonly value: number;
  /** `performance.now()` milliseconds when the adapter reported it. */
  readonly time: number;
}

/** A movement or sensor reading that isn't a finite number reads 0 (a NaN would stick in summed deltas and smoothing). */
const finiteOr0 = (v: number): number => (Number.isFinite(v) ? v : 0);

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** What an adapter reports. Positions and movement are in CSS pixels, the pointer relative to the canvas. */
export interface DeviceEventSink {
  keyDown(key: string): void;
  keyUp(key: string): void;
  buttonDown(button: number): void;
  buttonUp(button: number): void;
  /** The pointer is at canvas pixels now (not queued: a press reads where it happened). */
  pointerAt(x: number, y: number): void;
  move(dx: number, dy: number): void;
  scroll(dx: number, dy: number): void;
  /** The devices lost focus: everything held is released. */
  releaseAll(): void;
  /** A gamepad was plugged in (or was already there when the adapter started). */
  gamepadConnected(info: GamepadInfo): void;
  gamepadDisconnected(id: number): void;
  /** A gamepad button's value, 0..1 (digital buttons send 0 or 1). `index` is the wire index. */
  gamepadButton(id: number, index: number, value: number): void;
  /** A gamepad axis's value, -1..1, +Y down (wire convention). */
  gamepadAxis(id: number, index: number, value: number): void;
  /** Motion sensors (the SDL adapter): gyro in rad/s, accelerometer in m/s². */
  gamepadSensor(id: number, kind: "gyro" | "accel", x: number, y: number, z: number): void;
  /**
   * A touchpad finger (0 or 1; DualSense, DualShock 4): `down` while it touches (each move reports
   * it again), false when it lifts. `x`, `y` are 0..1 of the touchpad, origin top-left, +Y down.
   */
  gamepadTouch(id: number, finger: number, down: boolean, x: number, y: number): void;
  /** The battery: `level` 0..1, or -1 when unknown or wired without a battery; `charging` while plugged in. */
  gamepadBattery(id: number, level: number, charging: boolean): void;
  /**
   * A finger touched the touchscreen at canvas pixels. `id` is the adapter's (the DOM's `pointerId`),
   * the same until it lifts. The DOM adapter also reports the primary touch as the pointer.
   */
  touchStart(id: number, x: number, y: number): void;
  touchMove(id: number, x: number, y: number): void;
  /** The finger lifted (or the browser cancelled it) at canvas pixels. */
  touchEnd(id: number, x: number, y: number): void;
  /**
   * Where the pen is, hovering or touching: canvas pixels, pressure 0..1, tilt in degrees (-90..90,
   * +X right, +Y toward the user) and twist in degrees (0..359), as a `PointerEvent` reports them.
   * The DOM adapter also reports the pen as the pointer.
   */
  penAt(x: number, y: number, pressure: number, tiltX: number, tiltY: number, twist: number): void;
  /** A pen button: 0 the tip touching, 1 the barrel button, 2 the eraser touching (`PEN_BUTTONS`). */
  penButtonDown(button: number): void;
  penButtonUp(button: number): void;
  /** The pen left the range where it's sensed: its buttons are released. */
  penLeave(): void;
}

/** What the pointer did this frame, before routing: handed to each router. */
export interface PointerFrame {
  /** Canvas pixels. */
  readonly x: number;
  readonly y: number;
  /** The button went down this frame. */
  down(button: number): boolean;
  /** The button is held (it went down in this frame or an earlier one, and hasn't been released). */
  held(button: number): boolean;
  /** The button was released this frame. */
  up(button: number): boolean;
  /** What drives the pointer this frame (ADR 0427: a touch or pen drag scrolls, the mouse's doesn't): the pen while its tip is down, the primary touch while it's down, else the mouse. */
  readonly pointerType: "mouse" | "touch" | "pen";
  /** The wheel this frame, CSS pixels (+y down), before any claim. */
  readonly wheelX: number;
  readonly wheelY: number;
  /** This frame's key presses and releases (`Input`'s key names), in order, before any claim (ADR 0426: the focused UI element's `keydown`/`keyup`). */
  readonly keys: readonly { readonly key: string; readonly down: boolean }[];
  /** True while a key is held (modifiers for UI events). */
  keyHeld(key: string): boolean;
}

/**
 * What a router takes this frame: the pointer (it's over interactable UI), the keyboard (a text field
 * is typing), and single key presses (`keys`: Tab or Escape that left a text field), which stay the
 * UI's until released.
 */
export interface InputClaim {
  readonly pointer?: boolean;
  readonly keyboard?: boolean;
  readonly keys?: readonly string[];
  /** The wheel (ADR 0427): a UI scroller took this frame's scroll, so `scrolling` reads zero for the game. */
  readonly wheel?: boolean;
}

export type InputRouter = (pointer: PointerFrame) => InputClaim | void;

/** The key name `Input` gives a pointer button. */
export const mouseKey = (button: number): string => `mouse${button}`;
const isMouseKey = (k: string) => /^mouse\d+$/.test(k);

/** A key or pointer button change; a pointer button's carries where the pointer was then (`x`, `y`, canvas pixels). */
type QueuedEvent = { down: boolean; key: string; time: number; x?: number; y?: number };

class DeviceSnapshot implements DeviceEventSink {
  private readonly queue: QueuedEvent[] = [];
  private readonly heldKeys = new Set<string>();
  private readonly downNow = new Set<string>();
  private readonly upNow = new Set<string>();
  /** Last frame's `downNow`: a key read down then (pressed, maybe released too) isn't pressed again until a frame reads it up. */
  private readonly lastDown = new Set<string>();
  private readonly pointer = new Vector2();
  /**
   * Where the pointer was at the last pointer button change applied this frame, or null when none was: the frame's
   * pointer position then, so a press or release that waited in the queue reads where it happened, not where the
   * pointer has moved since (two quick taps on two buttons during a long frame each hit their own).
   */
  private pressAt: Vector2 | null = null;
  private readonly pendingMove = new Vector2();
  private readonly moved = new Vector2();
  private readonly pendingScroll = new Vector2();
  private readonly scrolled = new Vector2();
  private readonly routers: InputRouter[] = [];
  private pointerToUI = false;
  private keyboardToUI = false;
  /** A router took this frame's wheel (a UI scroller scrolled by it). */
  private wheelToUI = false;
  /** Mouse buttons pressed over UI and still held: the game doesn't see them held or released. */
  private readonly uiHeld = new Set<string>();
  /** This frame's mouse presses and releases that went to the UI. */
  private readonly uiDown = new Set<string>();
  private readonly uiUp = new Set<string>();
  /** Keys whose press a router took (`InputClaim.keys`): the game doesn't see them until they're released, nor the release. */
  private readonly uiKeys = new Set<string>();
  private readonly uiKeyUp = new Set<string>();
  private readonly pads = new Gamepads();
  private readonly rawEvents: RawDeviceEvent[] = [];
  /** The adapter that reports gamepads sends their output too. */
  output: GamepadOutput | null = null;
  /** Bumped on every snapshot. */
  frame = 0;
  /** True while an adapter reports a keyboard and pointer (the DOM adapter, or `Input.inject`). */
  hasKeyboardAndPointer = false;
  /** True once an adapter has reported a touch, or a pen, until the devices are reset. */
  hasTouch = false;
  hasPen = false;
  private readonly touchscreen = new Touchscreen();
  private readonly penDevice = new Pen();
  /** Adapters that read their devices by polling (the Gamepad API), called first in each snapshot. */
  private readonly pollers = new Set<() => void>();

  // --- Input end --------------------------------------------------------------------------------

  keyDown(key: string): void {
    this.queue.push({ down: true, key: normalizeKey(key), time: now() });
  }

  keyUp(key: string): void {
    this.queue.push({ down: false, key: normalizeKey(key), time: now() });
  }

  buttonDown(button: number): void {
    this.queue.push({ down: true, key: mouseKey(button), time: now(), x: this.pointer.x, y: this.pointer.y });
  }

  buttonUp(button: number): void {
    this.queue.push({ down: false, key: mouseKey(button), time: now(), x: this.pointer.x, y: this.pointer.y });
  }

  pointerAt(x: number, y: number): void {
    // A position that isn't a number is no report: the pointer stays where it was.
    if (Number.isFinite(x) && Number.isFinite(y)) this.pointer.set(x, y);
  }

  move(dx: number, dy: number): void {
    this.pendingMove.set(this.pendingMove.x + finiteOr0(dx), this.pendingMove.y + finiteOr0(dy));
  }

  scroll(dx: number, dy: number): void {
    this.pendingScroll.set(this.pendingScroll.x + finiteOr0(dx), this.pendingScroll.y + finiteOr0(dy));
  }

  releaseAll(): void {
    const time = now();
    // Held keys, and keys whose press still waits in the queue without its release.
    const down = new Set(this.heldKeys);
    for (const ev of this.queue) {
      if (ev.down) down.add(ev.key);
      else down.delete(ev.key);
    }
    for (const k of down) this.queue.push(isMouseKey(k) ? { down: false, key: k, time, x: this.pointer.x, y: this.pointer.y } : { down: false, key: k, time });
    this.touchscreen.releaseAll(time);
    this.penDevice.releaseAll(time);
  }

  gamepadConnected(info: GamepadInfo): void {
    this.pads.connect(info, now());
  }

  gamepadDisconnected(id: number): void {
    this.pads.disconnect(id, now());
  }

  gamepadButton(id: number, index: number, value: number): void {
    this.pads.button(id, index, value, now());
  }

  gamepadAxis(id: number, index: number, value: number): void {
    this.pads.axis(id, index, value, now());
  }

  gamepadSensor(id: number, sensor: "gyro" | "accel", x: number, y: number, z: number): void {
    this.pads.sensor(id, sensor, finiteOr0(x), finiteOr0(y), finiteOr0(z), now());
  }

  gamepadTouch(id: number, finger: number, down: boolean, x: number, y: number): void {
    this.pads.touch(id, finger, down, x, y, now());
  }

  gamepadBattery(id: number, level: number, charging: boolean): void {
    this.pads.battery(id, level, charging, now());
  }

  touchStart(id: number, x: number, y: number): void {
    this.hasTouch = true;
    this.touchscreen.push("start", id, x, y, now());
  }

  touchMove(id: number, x: number, y: number): void {
    this.hasTouch = true;
    this.touchscreen.push("move", id, x, y, now());
  }

  touchEnd(id: number, x: number, y: number): void {
    this.hasTouch = true;
    this.touchscreen.push("end", id, x, y, now());
  }

  penAt(x: number, y: number, pressure: number, tiltX: number, tiltY: number, twist: number): void {
    this.hasPen = true;
    this.penDevice.at(x, y, pressure, tiltX, tiltY, twist, now());
  }

  penButtonDown(button: number): void {
    this.hasPen = true;
    this.penDevice.button(button, true, now());
  }

  penButtonUp(button: number): void {
    this.hasPen = true;
    this.penDevice.button(button, false, now());
  }

  penLeave(): void {
    this.hasPen = true;
    this.penDevice.leave(now());
  }

  // --- Snapshot and routing ---------------------------------------------------------------------

  /** Step 2 of the frame: apply queued events to this frame's snapshot, then route the pointer and keyboard. */
  beginFrame(): void {
    for (const poll of this.pollers) {
      try {
        poll();
      } catch (err) {
        console.error("[myco] A device adapter failed:", err);
      }
    }
    this.frame++;
    this.lastDown.clear();
    for (const k of this.downNow) this.lastDown.add(k);
    this.downNow.clear();
    this.upNow.clear();
    this.rawEvents.length = 0;
    const keyEvents: QueuedEvent[] = [];
    this.pressAt = null;
    // One press per key per frame, each with the keys held at that moment (see the module comment): an event that
    // would break that waits, with every event after it, for the next frame.
    let applied = 0;
    for (; applied < this.queue.length; applied++) {
      const ev = this.queue[applied];
      if (ev.down) {
        if (this.heldKeys.has(ev.key)) continue;
        if (this.downNow.has(ev.key) || this.upNow.has(ev.key) || this.lastDown.has(ev.key)) break;
        this.downNow.add(ev.key);
        this.heldKeys.add(ev.key);
        keyEvents.push(ev);
        this.notePress(ev);
      } else if (this.heldKeys.has(ev.key)) {
        if (this.downNow.size > 0 && !this.downNow.has(ev.key)) break;
        this.heldKeys.delete(ev.key);
        this.upNow.add(ev.key);
        keyEvents.push(ev);
        this.notePress(ev);
      }
    }
    this.queue.splice(0, applied);
    this.pads.apply((device, control, value, time) => this.rawEvents.push({ device, control, value, time }));
    this.touchscreen.apply();
    this.penDevice.apply();
    this.moved.copy(this.pendingMove);
    this.pendingMove.set(0, 0);
    this.scrolled.copy(this.pendingScroll);
    this.pendingScroll.set(0, 0);
    this.route(keyEvents);
    // Raw key and pointer-button events the game sees (after routing), for rebinding and recording.
    for (const ev of keyEvents) {
      const pointer = isMouseKey(ev.key);
      if (!this.gameSees(ev.key, ev.down ? this.uiDown : this.uiUp)) continue;
      this.rawEvents.push({
        device: pointer ? POINTER_DEVICE : KEYBOARD_DEVICE,
        control: pointer ? `<Pointer>/button${ev.key.slice(5)}` : `<Keyboard>/${ev.key}`,
        value: ev.down ? 1 : 0,
        time: ev.time,
      });
    }
    this.touchscreen.rawEvents((control, value, time) => this.rawEvents.push({ device: TOUCH_DEVICE, control, value, time }));
    this.penDevice.rawEvents((control, value, time) => this.rawEvents.push({ device: PEN_DEVICE, control, value, time }));
    this.rawEvents.sort((a, b) => a.time - b.time);
  }

  /** Call `poll` at the start of every snapshot (adapters that poll their devices). Returns its removal. */
  addPoller(poll: () => void): () => void {
    this.pollers.add(poll);
    return () => void this.pollers.delete(poll);
  }

  /** Run `router` in every snapshot, after the devices are read and before any World steps. Returns its removal. */
  addRouter(router: InputRouter): () => void {
    this.routers.push(router);
    return () => {
      const i = this.routers.indexOf(router);
      if (i >= 0) this.routers.splice(i, 1);
    };
  }

  private notePress(ev: QueuedEvent): void {
    if (ev.x !== undefined && ev.y !== undefined) (this.pressAt ??= new Vector2()).set(ev.x, ev.y);
  }

  /** The frame's pointer: where the last applied pointer button change happened, else where the pointer is. */
  private get framePointer(): Vector2 {
    return this.pressAt ?? this.pointer;
  }

  private route(keyEvents: readonly QueuedEvent[] = []): void {
    this.pointerToUI = false;
    this.keyboardToUI = false;
    this.wheelToUI = false;
    this.uiDown.clear();
    this.uiUp.clear();
    const pointerType = this.penDevice.drivesPointer ? "pen" : this.touchscreen.drivesPointer ? "touch" : "mouse";
    const keys = keyEvents.filter((e) => !isMouseKey(e.key)).map((e) => ({ key: e.key, down: e.down }));
    const frame: PointerFrame = {
      x: this.framePointer.x,
      y: this.framePointer.y,
      down: (b) => this.downNow.has(mouseKey(b)),
      held: (b) => this.heldKeys.has(mouseKey(b)),
      up: (b) => this.upNow.has(mouseKey(b)),
      pointerType,
      wheelX: this.scrolled.x,
      wheelY: this.scrolled.y,
      keys,
      keyHeld: (k) => this.heldKeys.has(k) || this.downNow.has(k),
    };
    for (const router of [...this.routers]) {
      try {
        const claim = router(frame);
        if (claim?.pointer) this.pointerToUI = true;
        if (claim?.keyboard) this.keyboardToUI = true;
        if (claim?.wheel) this.wheelToUI = true;
        for (const k of claim?.keys ?? []) this.uiKeys.add(normalizeKey(k));
      } catch (err) {
        console.error("[myco] UI input routing failed:", err);
      }
    }
    this.uiKeyUp.clear();
    for (const k of this.uiKeys) {
      if (this.heldKeys.has(k) || this.downNow.has(k)) continue;
      this.uiKeys.delete(k);
      if (this.upNow.has(k)) this.uiKeyUp.add(k);
    }
    for (const k of this.downNow) {
      if (!isMouseKey(k)) continue;
      if (this.pointerToUI) {
        this.uiDown.add(k);
        this.uiHeld.add(k);
      } else this.uiHeld.delete(k); // pressed in the game: the game's until released
    }
    for (const k of this.upNow) if (this.uiHeld.delete(k)) this.uiUp.add(k);
    for (const k of this.uiHeld) if (!this.heldKeys.has(k)) this.uiHeld.delete(k);
    this.touchscreen.route(this.pointerToUI);
    this.penDevice.route(this.pointerToUI);
  }

  /** Forget everything held and queued (the devices were detached). */
  reset(): void {
    this.pads.reset();
    this.rawEvents.length = 0;
    this.heldKeys.clear();
    this.downNow.clear();
    this.upNow.clear();
    this.lastDown.clear();
    this.queue.length = 0;
    this.pressAt = null;
    // The pointer that was here left with the adapter: a stale position would hover (and take touches for) the next one's UI.
    this.pointer.set(0, 0);
    this.moved.set(0, 0);
    this.pendingMove.set(0, 0);
    this.scrolled.set(0, 0);
    this.pendingScroll.set(0, 0);
    this.pointerToUI = false;
    this.keyboardToUI = false;
    this.wheelToUI = false;
    this.uiHeld.clear();
    this.uiDown.clear();
    this.uiUp.clear();
    this.uiKeys.clear();
    this.uiKeyUp.clear();
    this.touchscreen.reset();
    this.penDevice.reset();
    this.hasTouch = this.hasPen = false;
  }

  // --- Reading end: what the game sees after routing -------------------------------------------

  /** False for a key the UI took: a mouse button in `uiTook`, a key press a router claimed (until released), or any other key while a text field is focused. */
  private gameSees(k: string, uiTook: Set<string>): boolean {
    return isMouseKey(k) ? !uiTook.has(k) : !this.keyboardToUI && !this.uiKeys.has(k) && !this.uiKeyUp.has(k);
  }

  /** Held, including the frame it went down. `key` is normalized. */
  isHeld(key: string): boolean {
    return (this.heldKeys.has(key) || this.downNow.has(key)) && this.gameSees(key, this.uiHeld) && this.gameSees(key, this.uiDown);
  }

  wentDown(key: string): boolean {
    return this.downNow.has(key) && this.gameSees(key, this.uiDown);
  }

  wentUp(key: string): boolean {
    return this.upNow.has(key) && this.gameSees(key, this.uiUp);
  }

  get anyDown(): boolean {
    for (const k of this.downNow) if (this.gameSees(k, this.uiDown)) return true;
    return false;
  }

  get pointerOverUI(): boolean {
    return this.pointerToUI;
  }

  get keyboardOverUI(): boolean {
    return this.keyboardToUI;
  }

  /** Copies. */
  get pointerPosition(): Vector2 {
    return this.framePointer.clone();
  }

  get movement(): Vector2 {
    return this.moved.clone();
  }

  /** The wheel, zero in a frame a UI scroller took it (ADR 0427). */
  get scrolling(): Vector2 {
    return this.wheelToUI ? new Vector2() : this.scrolled.clone();
  }

  /** This frame's movement and scroll, without copying (CSS pixels, +y down). */
  get movementX(): number {
    return this.moved.x;
  }
  get movementY(): number {
    return this.moved.y;
  }
  get scrollX(): number {
    return this.wheelToUI ? 0 : this.scrolled.x;
  }
  get scrollY(): number {
    return this.wheelToUI ? 0 : this.scrolled.y;
  }
  get pointerX(): number {
    return this.framePointer.x;
  }
  get pointerY(): number {
    return this.framePointer.y;
  }

  /** The touchscreen this frame, after routing. */
  get touch(): TouchscreenSnapshot {
    return this.touchscreen.view;
  }

  /** The pen this frame, after routing. */
  get pen(): PenSnapshot {
    return this.penDevice.view;
  }

  /** The connected gamepads. */
  gamepads(): IterableIterator<GamepadSnapshot> {
    return this.pads.values();
  }

  gamepad(id: number): GamepadSnapshot | undefined {
    return this.pads.get(id);
  }

  /** Gamepads connected, and disconnected, in this snapshot. */
  get connectedThisFrame(): readonly GamepadSnapshot[] {
    return this.pads.connectedThisFrame;
  }
  get disconnectedThisFrame(): readonly GamepadSnapshot[] {
    return this.pads.disconnectedThisFrame;
  }

  /** This frame's raw device events the game sees, oldest first. */
  get events(): readonly RawDeviceEvent[] {
    return this.rawEvents;
  }
}

/** The Engine's devices. */
export const devices = new DeviceSnapshot();
