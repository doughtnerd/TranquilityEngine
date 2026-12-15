/**
 * Reading controls for one player (ADR 0336, 0337, 0549): the devices paired with the player, what a control reads
 * on them now (+Y up for sticks, the d-pad, deltas, scroll and pen tilt), and what a compiled mapping's source reads
 * (a D-pad's vector, an Axis's -1..1, a chord's control while its modifiers are held), skipping consumed controls.
 * Each read also says which device family gave its value (prompts follow the last one a player used).
 */
import type { World } from "../core/World";
import type { CompiledMapping } from "./bindingTable";
import { PRESS_POINT, type Control } from "./controls";
import { DeviceKind, GamepadState, InputDevice, PenState, TouchState, deviceNodes } from "./deviceEntities";
import { devices, mouseKey } from "./devices";
import { PRIMARY_TOUCH } from "./touchscreenState";

/** The devices paired with one player, by kind. */
export interface Paired {
  keyboard: boolean;
  keyboardFamily: number;
  pointer: boolean;
  pointerFamily: number;
  /** The paired touchscreen's and pen's state (`TouchState`, `PenState`), or null. */
  touch: Record<string, number> | null;
  touchFamily: number;
  pen: Record<string, number> | null;
  penFamily: number;
  readonly pads: { view: Record<string, number>; family: number }[];
}

/** An empty `Paired` to fill with `pairedDevices` (reused frame to frame). */
export const newPaired = (): Paired => ({ keyboard: false, keyboardFamily: 0, pointer: false, pointerFamily: 1, touch: null, touchFamily: 6, pen: null, penFamily: 7, pads: [] });

/** Fills `out` with the connected devices paired with player `index`. */
export function pairedDevices(world: World, index: number, out: Paired): Paired {
  out.keyboard = out.pointer = false;
  out.touch = out.pen = null;
  out.pads.length = 0;
  for (const d of deviceNodes(world)) {
    if (!d.isValid) continue;
    const data = d.getData(InputDevice)!;
    if (data.player !== index || !data.connected) continue;
    if (data.kind === DeviceKind.keyboard) {
      out.keyboard = true;
      out.keyboardFamily = data.family;
    } else if (data.kind === DeviceKind.pointer) {
      out.pointer = true;
      out.pointerFamily = data.family;
    } else if (data.kind === DeviceKind.touch) {
      out.touch = d.getData(TouchState) as Record<string, number> | null;
      out.touchFamily = data.family;
    } else if (data.kind === DeviceKind.pen) {
      out.pen = d.getData(PenState) as Record<string, number> | null;
      out.penFamily = data.family;
    } else {
      const view = d.getData(GamepadState) as Record<string, number> | null;
      if (view) out.pads.push({ view, family: data.family });
    }
  }
  return out;
}

export const magnitude = (v: Float32Array, dims = 3): number => Math.sqrt(v[0] * v[0] + (dims > 1 ? v[1] * v[1] : 0) + (dims > 2 ? v[2] * v[2] : 0));

const scratchPad = new Float32Array(3);
const part = new Float32Array(3);

/**
 * Reads `c` for a player into `out` (components; +Y up for sticks, the d-pad, deltas, scroll and pen tilt). Returns the
 * family of the device read: a held key's keyboard, a paired pointer, touchscreen or pen, the gamepad with the largest
 * non-zero reading; -1 when none.
 */
export function readControl(c: Control, paired: Paired, out: Float32Array): number {
  out[0] = out[1] = out[2] = 0;
  const s = c.source;
  if (s.device === "keyboard") {
    if (paired.keyboard && devices.isHeld(s.key)) {
      out[0] = 1;
      return paired.keyboardFamily;
    }
    return -1;
  }
  if (s.device === "pointer") {
    if (!paired.pointer) return -1;
    if (s.read === "button") out[0] = devices.isHeld(mouseKey(s.button)) ? 1 : 0;
    else if (s.read === "delta") {
      out[0] = devices.movementX;
      out[1] = -devices.movementY;
    } else if (s.read === "scroll") {
      out[0] = devices.scrollX;
      out[1] = -devices.scrollY;
    } else {
      out[0] = devices.pointerX;
      out[1] = devices.pointerY;
    }
    return paired.pointerFamily;
  }
  if (s.device === "touch") {
    const t = paired.touch;
    if (!t) return -1;
    switch (s.read) {
      case "press": {
        const bit = 1 << (s.slot < 0 ? PRIMARY_TOUCH : s.slot);
        out[0] = (t.held | t.down) & bit ? 1 : 0;
        break;
      }
      case "position":
        out[0] = s.slot < 0 ? t.primaryX : t[`x${s.slot}`];
        out[1] = s.slot < 0 ? t.primaryY : t[`y${s.slot}`];
        break;
      case "delta":
        out[0] = t.primaryDeltaX;
        out[1] = 0 - t.primaryDeltaY; // never -0
        break;
      case "pinch":
        out[0] = t.pinch;
        break;
      case "swipe":
        out[0] = t.swipeX;
        out[1] = 0 - t.swipeY;
        break;
      case "count":
        out[0] = t.count;
        break;
    }
    return paired.touchFamily;
  }
  if (s.device === "pen") {
    const p = paired.pen;
    if (!p) return -1;
    switch (s.read) {
      case "button":
        out[0] = (p.held | p.down) & (1 << s.bit) ? 1 : 0;
        break;
      case "position":
        out[0] = p.x;
        out[1] = p.y;
        break;
      case "delta":
        out[0] = p.deltaX;
        out[1] = 0 - p.deltaY;
        break;
      case "tilt":
        out[0] = p.tiltX;
        out[1] = 0 - p.tiltY;
        break;
      case "pressure":
        out[0] = p.pressure;
        break;
      case "twist":
        out[0] = p.twist;
        break;
      case "inRange":
        out[0] = p.inRange;
        break;
    }
    return paired.penFamily;
  }
  // Gamepads: the paired pad with the largest reading.
  let best = -1;
  let family = -1;
  const tmp = scratchPad;
  for (const pad of paired.pads) {
    const v = pad.view;
    tmp[0] = tmp[1] = tmp[2] = 0;
    switch (s.read) {
      case "button":
        tmp[0] = padButton(v, s.index);
        break;
      case "axis":
        tmp[0] = s.index === 1 || s.index === 3 ? -v[`a${s.index}`] : v[`a${s.index}`];
        break;
      case "stick":
        tmp[0] = v[`a${s.x}`];
        tmp[1] = -v[`a${s.y}`];
        break;
      case "dpad":
        tmp[0] = padButton(v, 15) - padButton(v, 14);
        tmp[1] = padButton(v, 12) - padButton(v, 13);
        break;
      case "gyro":
        tmp[0] = v.gyroX;
        tmp[1] = v.gyroY;
        tmp[2] = v.gyroZ;
        break;
      case "accel":
        tmp[0] = v.accelX;
        tmp[1] = v.accelY;
        tmp[2] = v.accelZ;
        break;
      case "touchpad":
        tmp[0] = (v.tpHeld | v.tpDown) & (1 << s.finger) ? 1 : 0;
        break;
      case "touchpadPosition":
        // Where the finger is while it touches (and in the frame it lifts); 0, 0 otherwise, so a
        // finger that lifted doesn't keep an action actuated or outweigh another pad's.
        if ((v.tpHeld | v.tpDown | v.tpUp) & (1 << s.finger)) {
          tmp[0] = v[`tp${s.finger}X`];
          tmp[1] = v[`tp${s.finger}Y`];
        }
        break;
    }
    const m = tmp[0] * tmp[0] + tmp[1] * tmp[1] + tmp[2] * tmp[2];
    if (m > best) {
      best = m;
      out.set(tmp);
      if (m > 0) family = pad.family;
    }
  }
  return family;
}

/**
 * Whether `c`, a button-like control, went down in this very frame on a device paired with the player (ADR 0756): a
 * press edge, as against a control that was already held. False for controls without one (sticks, pointer deltas).
 */
export function wentDownThisFrame(c: Control, paired: Paired): boolean {
  const s = c.source;
  if (s.device === "keyboard") return paired.keyboard && devices.wentDown(s.key);
  if (s.device === "pointer") return paired.pointer && s.read === "button" && devices.wentDown(mouseKey(s.button));
  if (s.device === "touch") return !!paired.touch && s.read === "press" && ((paired.touch.down >> (s.slot < 0 ? PRIMARY_TOUCH : s.slot)) & 1) === 1;
  if (s.device === "pen") return !!paired.pen && s.read === "button" && ((paired.pen.down >> s.bit) & 1) === 1;
  if (s.device === "gamepad" && s.read === "button") return paired.pads.some((p) => ((p.view.down >> s.index) & 1) === 1);
  return false;
}

/** A gamepad button's value; one pressed and released inside the frame reads fully pressed (it went down this frame, as a key tapped between frames reads held). */
function padButton(v: Record<string, number>, index: number): number {
  const bit = 1 << index;
  return v.down & bit && !(v.held & bit) ? 1 : v[`b${index}`];
}

/**
 * Reads mapping `m`'s source into `out`, before its modifiers; controls in `consumed` read 0. Returns the family of the
 * last control read that named one (`readControl`), or -1.
 */
export function readSource(m: CompiledMapping, paired: Paired, consumed: ReadonlySet<number>, out: Float32Array): number {
  out[0] = out[1] = out[2] = 0;
  let family = -1;
  const one = (c: Control): number => {
    if (consumed.has(c.id)) return 0;
    const f = readControl(c, paired, part);
    if (f >= 0) family = f;
    return c.dimensions === 1 ? part[0] : magnitude(part);
  };
  const src = m.source;
  if (src.kind === "single") {
    if (consumed.has(src.control.id)) return family;
    return readControl(src.control, paired, out);
  } else if (src.kind === "dpad") {
    out[0] = one(src.right) - one(src.left);
    out[1] = one(src.up) - one(src.down);
  } else if (src.kind === "axis") {
    out[0] = one(src.positive) - one(src.negative);
  } else {
    for (const mod of src.modifiers) if (one(mod) < PRESS_POINT) return family;
    if (consumed.has(src.control.id)) return family;
    const f = readControl(src.control, paired, out);
    if (f >= 0) family = f;
  }
  return family;
}
