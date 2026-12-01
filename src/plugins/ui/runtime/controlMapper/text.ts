/**
 * The control mapper's words (ADR 0337, 0531): the texts it shows, which a game changes to translate it, and the
 * string handling its fields need (filling `{name}` templates, title-casing action names, reading comma lists).
 */

export interface UIControlMapperText {
  keyboard: string;
  gamepad: string;
  action: string;
  /** The button that unbinds the focused cell, or the one last focused. */
  unbind: string;
  reset: string;
  /** A row's button resetting the action's bindings to the defaults (ADR 0656). */
  resetAction: string;
  save: string;
  /** In the cell being rebound. */
  pressKey: string;
  pressButton: string;
  /** The status line while waiting; `{cancel}` is the cancel key's label. */
  waitingKey: string;
  waitingButton: string;
  /** No binding for that device. */
  none: string;
  bound: string;
  canceled: string;
  /** `{control}` and `{actions}` are filled in. */
  conflict: string;
  /** After unbinding; `{action}` is filled in. */
  unbound: string;
  resetDone: string;
  /** After a row's reset; `{action}` is filled in. */
  resetActionDone: string;
  saved: string;
  saveFailed: string;
  noPlayer: string;
  /** Part names of composite bindings, after the action's name ("Move Up"). */
  parts: Record<string, string>;
  /** Between a chord's controls ("Shift + B"). */
  chord: string;
  /** In a chord's cell being rebound. */
  pressChordKey: string;
  pressChordButton: string;
  /** The status line while waiting for a chord; `{cancel}` is the cancel key's label. */
  waitingChordKey: string;
  waitingChordButton: string;
  /** The accessibility section's heading and rows; `{action}` is the action's display name. */
  accessibility: string;
  invertY: string;
  sensitivity: string;
  holdToToggle: string;
  repeat: string;
  repeatDelay: string;
  repeatInterval: string;
  deadzone: string;
  /** A toggle's value. */
  on: string;
  off: string;
  /** A stepper's buttons. */
  decrease: string;
  increase: string;
  /** Stepper values: `{value}` is the number. */
  multiplier: string;
  seconds: string;
  percent: string;
}

const DEFAULT_TEXT: UIControlMapperText = {
  keyboard: "Keyboard",
  gamepad: "Gamepad",
  action: "Action",
  unbind: "Unbind",
  reset: "Reset to defaults",
  resetAction: "Reset",
  save: "Save",
  pressKey: "Press a key…",
  pressButton: "Press a button…",
  waitingKey: "Press a key… ({cancel} to cancel)",
  waitingButton: "Press a button… ({cancel} to cancel)",
  none: "—",
  bound: "{action}: {control}",
  canceled: "Canceled.",
  conflict: "{control} is also bound to {actions}.",
  unbound: "{action}: unbound.",
  resetDone: "Bindings reset to the defaults.",
  resetActionDone: "{action}: reset to the defaults.",
  saved: "Saved.",
  saveFailed: "Couldn't save the bindings.",
  noPlayer: "There's no player {player}.",
  parts: { up: "Up", down: "Down", left: "Left", right: "Right", negative: "−", positive: "+" },
  chord: " + ",
  pressChordKey: "Press the keys…",
  pressChordButton: "Press the buttons…",
  waitingChordKey: "Hold the keys together, then let go… ({cancel} to cancel)",
  waitingChordButton: "Hold the buttons together, then let go… ({cancel} to cancel)",
  accessibility: "Accessibility",
  invertY: "{action}: Invert Y",
  sensitivity: "{action}: Sensitivity",
  holdToToggle: "{action}: Press to toggle",
  repeat: "Repeat held buttons",
  repeatDelay: "Repeat delay",
  repeatInterval: "Repeat interval",
  deadzone: "Stick dead zone",
  on: "On",
  off: "Off",
  decrease: "−",
  increase: "+",
  multiplier: "{value}×",
  seconds: "{value} s",
  percent: "{value}%",
};

/** A fresh copy of the default words (each mapper changes its own). */
export const defaultText = (): UIControlMapperText => ({ ...DEFAULT_TEXT, parts: { ...DEFAULT_TEXT.parts } });

/** `template` with each `{name}` that `values` has filled in; others are left as they are. */
export const fill = (template: string, values: Record<string, string | number>): string => template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

/** "jumpHigh" → "Jump High". */
export const titleCase = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** A comma-separated field's entries, trimmed, empty ones dropped. */
export const commaList = (field: string): string[] =>
  field
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
