/**
 * One action's phases, frame to frame (ADR 0336, 0337, 0549): its mappings' combined value and trigger state go
 * through the action-level modifiers and the player's accessibility settings (sensitivity, Y inversion, hold to
 * toggle, repeat), then become the frame's phase flags. Knows nothing about devices, players or the ECS.
 */
import { ActionPhase, EDGE_FLAGS, type ActionInfo, type ActionSetDef } from "./actions";
import { actionKey, namesAction } from "./actionNames";
import { PRESS_POINT } from "./controls";
import { magnitude } from "./controlReading";
import type { Modifier } from "./modifiers";
import type { InputAccessibility } from "./profiles";

/** One action's state for one player. */
export interface ActionState {
  readonly set: ActionSetDef;
  readonly action: ActionInfo;
  /** This frame's values and flags. */
  readonly frame: Float32Array;
  frameFlags: number;
  /** Edge flags since the last tick, and delta sums since the last tick. */
  pendingFlags: number;
  readonly pendingSum: Float32Array;
  additive: boolean;
  /** Last frame's trigger state (0 none, 1 ongoing, 2 triggered), whether actuated, the actuated time. */
  state: number;
  held: boolean;
  elapsed: number;
  /** It triggered since its triggers started (so stopping completes it rather than cancelling). */
  fired: boolean;
  /** holdToToggle: the latch, and whether the button was down last frame. */
  latched: boolean;
  wasDown: boolean;
  /** Repeat (accessibility): seconds since it became triggered, and when it performs next. */
  repeatTime: number;
  nextRepeat: number;
}

export function newActionState(set: ActionSetDef, action: ActionInfo): ActionState {
  return { set, action, frame: new Float32Array(3), frameFlags: 0, pendingFlags: 0, pendingSum: new Float32Array(3), additive: false, state: 0, held: false, elapsed: 0, fired: false, latched: false, wasDown: false, repeatTime: 0, nextRepeat: 0 };
}

/** An action's mappings this frame, combined: the largest value (and the family that gave it), the furthest trigger state, any pulse. */
export interface Accum {
  readonly value: Float32Array;
  /** The largest value's length; -1 while no mapping has run. */
  mag: number;
  state: number;
  pulse: boolean;
  family: number;
}

export const newAccum = (): Accum => ({ value: new Float32Array(3), mag: -1, state: 0, pulse: false, family: -1 });

/** Shape a value to the action's kind: buttons take a vector's length, axes its X. */
export function coerce(kind: ActionInfo["kind"], v: Float32Array, sourceDims: number): void {
  if (kind === "button") {
    const m = sourceDims > 1 ? magnitude(v) : Math.abs(v[0]);
    v[0] = Math.min(1, m);
    v[1] = v[2] = 0;
  } else if (kind === "axis") {
    v[1] = v[2] = 0;
  } else if (kind === "vec2") v[2] = 0;
}

/** Whether a value of an action of `kind` is actuated: a button past the press point, anything else not zero. */
export function actuated(kind: ActionInfo["kind"], v: Float32Array): boolean {
  if (kind === "button") return v[0] >= PRESS_POINT;
  return magnitude(v) > 1e-4;
}

/**
 * Settles `s`'s frame from its combined mappings `acc`: action modifiers `mods` and accessibility `a11y` on the value,
 * then its phase flags. Writes `s.frame`, `s.frameFlags`, the pending tick edges and sums; returns the flags.
 */
export function settleAction(s: ActionState, acc: Accum, mods: readonly Modifier[] | undefined, a11y: InputAccessibility, dt: number): number {
  const { set, action } = s;
  const v = acc.value;
  if (acc.mag < 0) v.fill(0);
  if (mods) for (const mod of mods) mod(v, action.valueFields.length, dt);
  const sens = a11y.sensitivity?.[action.name] ?? a11y.sensitivity?.[actionKey(set, action)];
  if (sens !== undefined) for (let i = 0; i < 3; i++) v[i] *= sens;
  if (namesAction(a11y.invertY, set, action)) {
    if (action.valueFields.length > 1) v[1] = -v[1];
    else v[0] = -v[0];
  }
  let held = actuated(action.kind, v);
  let state = acc.state;
  if (action.kind === "button" && namesAction(a11y.holdToToggle, set, action)) {
    if (held && !s.wasDown) s.latched = !s.latched;
    s.wasDown = held;
    held = s.latched;
    v[0] = held ? 1 : 0;
    state = held ? 2 : 0;
  }
  // Repeat (accessibility): a button kept triggered performs again after `delay`, then every `interval`.
  let repeat = false;
  const rep = a11y.repeat?.enabled === false ? undefined : a11y.repeat;
  if (state === 2 && s.state !== 2) {
    s.repeatTime = 0;
    s.nextRepeat = Math.max(0, rep?.delay ?? 0);
  } else if (state === 2 && rep && action.kind === "button" && rep.interval > 0 && (!rep.actions || namesAction(rep.actions, set, action))) {
    s.repeatTime += dt;
    if (s.repeatTime + 1e-9 >= s.nextRepeat) {
      repeat = true;
      while (s.nextRepeat <= s.repeatTime + 1e-9) s.nextRepeat += rep.interval;
    }
  }
  let flags = 0;
  if (held) flags |= ActionPhase.held;
  if (held && !s.held) flags |= ActionPhase.pressed;
  if (!held && s.held) flags |= ActionPhase.released;
  if (s.state === 0 && state > 0) flags |= ActionPhase.started;
  if (state === 1) flags |= ActionPhase.ongoing;
  if (state === 2) flags |= ActionPhase.triggered;
  if ((state === 2 && s.state !== 2) || (state === 2 && (acc.pulse || repeat))) flags |= ActionPhase.performed;
  if (s.state > 0 && state === 0) flags |= s.fired ? ActionPhase.completed : ActionPhase.canceled;
  if (state === 2) s.fired = true;
  else if (state === 0) s.fired = false;
  s.elapsed = held ? s.elapsed + dt : 0;
  s.held = held;
  s.state = state;
  s.frame.set(v);
  s.frameFlags = flags;
  s.pendingFlags |= flags & EDGE_FLAGS;
  if (s.additive) for (let i = 0; i < 3; i++) s.pendingSum[i] += v[i];
  return flags;
}
