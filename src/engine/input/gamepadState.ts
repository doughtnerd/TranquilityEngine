/**
 * The gamepads' part of the device snapshot (ADR 0310, 0336, 0531): the pads connected, their queue of buttons,
 * axes, sensors, touchpad fingers and battery reports, and the keys' press rules for their buttons and fingers.
 * `devices.ts` owns the snapshot and hands this its queue; adapters' gamepad reports are checked and clamped here.
 */
import { clampFinite } from "./clampFinite";
import { GAMEPAD_AXES, GAMEPAD_BUTTONS, PRESS_POINT, TOUCHPAD_FINGERS, type DeviceFamily } from "./controls";

/** A gamepad an adapter reports. `id` is the adapter's (SDL's instance id, or the Gamepad API index). */
export interface GamepadInfo {
  readonly id: number;
  readonly name: string;
  readonly vendor?: number;
  readonly product?: number;
  readonly family?: DeviceFamily;
  /** What it can do (the SDL adapter knows; the browser doesn't). */
  readonly sensors?: boolean;
  readonly rumble?: boolean;
  readonly triggerRumble?: boolean;
  readonly led?: boolean;
}

/** A gamepad as the snapshot sees it. Arrays are indexed by wire index (`controls.ts`). */
export interface GamepadSnapshot {
  readonly info: GamepadInfo;
  readonly family: DeviceFamily;
  readonly buttons: Float32Array;
  readonly axes: Float32Array;
  /** Bit i: button i held (value ≥ PRESS_POINT), went down this frame, went up this frame. */
  held: number;
  down: number;
  up: number;
  readonly gyro: Float32Array;
  readonly accel: Float32Array;
  /** Touchpad fingers (bit i: finger i): touching, touched down this frame, lifted this frame. */
  touchHeld: number;
  touchDown: number;
  touchUp: number;
  /** Each finger's position, 0..1 of the touchpad (origin top-left, +Y down); its last one after it lifts. */
  readonly touchX: Float32Array;
  readonly touchY: Float32Array;
  /** Battery charge 0..1, or -1 when unknown (or wired without a battery). */
  battery: number;
  /** Plugged in and charging (or full). */
  charging: boolean;
}

type PadEvent =
  | { kind: "connect"; info: GamepadInfo; time: number }
  | { kind: "disconnect"; id: number; time: number }
  | { kind: "button"; id: number; index: number; value: number; time: number }
  | { kind: "axis"; id: number; index: number; value: number; time: number }
  | { kind: "sensor"; id: number; sensor: "gyro" | "accel"; x: number; y: number; z: number; time: number }
  | { kind: "touch"; id: number; finger: number; down: boolean; x: number; y: number; time: number }
  | { kind: "battery"; id: number; level: number; charging: boolean; time: number };

/** A raw event's parts: the pad's id, the control path, the value and when it was reported. */
export type PadRawEvent = (device: number, control: string, value: number, time: number) => void;

function newPad(info: GamepadInfo): GamepadSnapshot {
  return {
    info,
    family: info.family ?? "generic",
    buttons: new Float32Array(GAMEPAD_BUTTONS.length),
    axes: new Float32Array(GAMEPAD_AXES.length),
    held: 0,
    down: 0,
    up: 0,
    gyro: new Float32Array(3),
    accel: new Float32Array(3),
    touchHeld: 0,
    touchDown: 0,
    touchUp: 0,
    touchX: new Float32Array(TOUCHPAD_FINGERS),
    touchY: new Float32Array(TOUCHPAD_FINGERS),
    battery: -1,
    charging: false,
  };
}

/** The connected gamepads and their queue. */
export class Gamepads {
  private readonly queue: PadEvent[] = [];
  private readonly pads = new Map<number, GamepadSnapshot>();
  /** Gamepads connected and disconnected this frame. */
  readonly connectedThisFrame: GamepadSnapshot[] = [];
  readonly disconnectedThisFrame: GamepadSnapshot[] = [];

  // --- Queueing an adapter's reports (`DeviceEventSink`'s gamepad methods) ---------------------

  connect(info: GamepadInfo, time: number): void {
    this.queue.push({ kind: "connect", info, time });
  }

  disconnect(id: number, time: number): void {
    this.queue.push({ kind: "disconnect", id, time });
  }

  button(id: number, index: number, value: number, time: number): void {
    if (index >= 0 && index < GAMEPAD_BUTTONS.length) this.queue.push({ kind: "button", id, index, value: clampFinite(value, 0, 1), time });
  }

  axis(id: number, index: number, value: number, time: number): void {
    if (index >= 0 && index < GAMEPAD_AXES.length) this.queue.push({ kind: "axis", id, index, value: clampFinite(value, -1, 1), time });
  }

  sensor(id: number, sensor: "gyro" | "accel", x: number, y: number, z: number, time: number): void {
    this.queue.push({ kind: "sensor", id, sensor, x, y, z, time });
  }

  touch(id: number, finger: number, down: boolean, x: number, y: number, time: number): void {
    if (Number.isInteger(finger) && finger >= 0 && finger < TOUCHPAD_FINGERS) this.queue.push({ kind: "touch", id, finger, down: !!down, x: clampFinite(x, 0, 1), y: clampFinite(y, 0, 1), time });
  }

  battery(id: number, level: number, charging: boolean, time: number): void {
    const known = Number.isFinite(level) && level >= 0;
    this.queue.push({ kind: "battery", id, level: known ? Math.min(1, level) : -1, charging: !!charging, time });
  }

  // --- The snapshot -----------------------------------------------------------------------------

  /**
   * Apply the queue to this frame (the snapshot step): one press per button or finger per frame, and a button held
   * while another went down stays held through it (the keys' rules; an event that waits holds every one after it).
   * Each press and release, and an axis crossing the press point, is reported to `emit` as a raw event.
   */
  apply(emit: PadRawEvent): void {
    this.connectedThisFrame.length = 0;
    this.disconnectedThisFrame.length = 0;
    // Last frame's presses (buttons, touchpad fingers), for the one-press-per-frame rule the keys follow.
    const lastDown = new Map<GamepadSnapshot, [number, number]>();
    for (const pad of this.pads.values()) {
      lastDown.set(pad, [pad.down, pad.touchDown]);
      pad.down = pad.up = pad.touchDown = pad.touchUp = 0;
    }
    let applied = 0;
    for (; applied < this.queue.length; applied++) {
      const ev = this.queue[applied];
      if (ev.kind === "connect") {
        if (this.pads.has(ev.info.id)) continue;
        const pad = newPad(ev.info);
        this.pads.set(ev.info.id, pad);
        this.connectedThisFrame.push(pad);
        continue;
      }
      const pad = this.pads.get(ev.id);
      if (!pad) continue;
      if (ev.kind === "disconnect") {
        this.pads.delete(ev.id);
        this.disconnectedThisFrame.push(pad);
      } else if (ev.kind === "button") {
        const bit = 1 << ev.index;
        const pressed = ev.value >= PRESS_POINT;
        if (pressed && !(pad.held & bit) && (pad.down | pad.up | (lastDown.get(pad)?.[0] ?? 0)) & bit) break;
        if (!pressed && pad.held & bit && pad.down && !(pad.down & bit)) break;
        pad.buttons[ev.index] = ev.value;
        if (pressed && !(pad.held & bit)) {
          pad.held |= bit;
          pad.down |= bit;
          emit(ev.id, `<Gamepad>/${GAMEPAD_BUTTONS[ev.index]}`, ev.value, ev.time);
        } else if (!pressed && pad.held & bit) {
          pad.held &= ~bit;
          pad.up |= bit;
          emit(ev.id, `<Gamepad>/${GAMEPAD_BUTTONS[ev.index]}`, ev.value, ev.time);
        }
      } else if (ev.kind === "axis") {
        const before = pad.axes[ev.index];
        pad.axes[ev.index] = ev.value;
        // An axis crossing the press point counts as an event (rebinding a stick direction).
        if (Math.abs(ev.value) >= PRESS_POINT && (Math.abs(before) < PRESS_POINT || Math.sign(ev.value) !== Math.sign(before))) {
          emit(ev.id, `<Gamepad>/${GAMEPAD_AXES[ev.index]}`, ev.value, ev.time);
        }
      } else if (ev.kind === "touch") {
        const bit = 1 << ev.finger;
        if (ev.down && !(pad.touchHeld & bit) && (pad.touchDown | pad.touchUp | (lastDown.get(pad)?.[1] ?? 0)) & bit) break;
        pad.touchX[ev.finger] = ev.x;
        pad.touchY[ev.finger] = ev.y;
        const control = `<Gamepad>/touchpad${ev.finger}`;
        if (ev.down && !(pad.touchHeld & bit)) {
          pad.touchHeld |= bit;
          pad.touchDown |= bit;
          emit(ev.id, control, 1, ev.time);
        } else if (!ev.down && pad.touchHeld & bit) {
          pad.touchHeld &= ~bit;
          pad.touchUp |= bit;
          emit(ev.id, control, 0, ev.time);
        }
      } else if (ev.kind === "battery") {
        pad.battery = ev.level;
        pad.charging = ev.charging;
      } else {
        const v = ev.sensor === "gyro" ? pad.gyro : pad.accel;
        v[0] = ev.x;
        v[1] = ev.y;
        v[2] = ev.z;
      }
    }
    this.queue.splice(0, applied);
  }

  // --- Reading ----------------------------------------------------------------------------------

  values(): IterableIterator<GamepadSnapshot> {
    return this.pads.values();
  }

  get(id: number): GamepadSnapshot | undefined {
    return this.pads.get(id);
  }

  /** Forget what's held and queued (the pads stay connected). */
  reset(): void {
    this.queue.length = 0;
    for (const pad of this.pads.values()) {
      pad.buttons.fill(0);
      pad.axes.fill(0);
      pad.held = pad.down = pad.up = 0;
      pad.touchHeld = pad.touchDown = pad.touchUp = 0;
    }
  }
}
