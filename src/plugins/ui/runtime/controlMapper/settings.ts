/**
 * The control mapper's accessibility section (ADR 0337, 0531): which rows it shows (per listed action, then repeat
 * and the stick dead zone), what each shows from the player's `InputAccessibility`, the settings a toggle or stepper
 * click writes, and the row-by-row focus neighbours of its buttons. It reads and returns plain data: the mapper
 * owns the buttons and writes the result to the player.
 */
import { DEFAULT_STICK_DEADZONE } from "../../../../engine/input/evaluate";
import type { InputAccessibility } from "../../../../engine/input/profiles";
import type { UIButton } from "../../../../engine/ui/components";
import { commaList, fill, type UIControlMapperText } from "./text";

/** An accessibility setting the screen edits. */
export type UIControlMapperSettingKind = "invertY" | "sensitivity" | "holdToToggle" | "repeat" | "repeatDelay" | "repeatInterval" | "deadzone";

/** An accessibility row as the mapper keeps it. */
export interface SettingState {
  setting: UIControlMapperSettingKind;
  action: string | null;
  label: string;
  value: string;
  enabled: boolean;
  /** The element ids of its buttons (a toggle's, or a stepper's two). */
  ids: { toggle: string | null; decrease: string | null; increase: string | null };
  toggle: UIButton | null;
  decrease: UIButton | null;
  increase: UIButton | null;
}

/** What a click on one of a row's buttons does. */
export type SettingOp = "toggle" | "decrease" | "increase";

/** Repeat's delay and interval. */
interface RepeatTiming {
  readonly delay: number;
  readonly interval: number;
}

/** Repeat's timing until the player sets their own. */
const DEFAULT_REPEAT: RepeatTiming = { delay: 0.4, interval: 0.1 };

/** Whether the player's repeat is on: set, and not switched off (`enabled: false` keeps its timing, ADR 0656). */
const repeatOn = (a: InputAccessibility): boolean => !!a.repeat && a.repeat.enabled !== false;

/** Stepper ranges: step, least and most. */
const STEPPERS: Record<"sensitivity" | "repeatDelay" | "repeatInterval" | "deadzone", { step: number; min: number; max: number }> = {
  sensitivity: { step: 0.1, min: 0.1, max: 5 },
  repeatDelay: { step: 0.05, min: 0, max: 2 },
  repeatInterval: { step: 0.05, min: 0.05, max: 1 },
  deadzone: { step: 0.05, min: 0, max: 0.9 },
};

/** The mapper's fields that pick the rows. */
export interface SettingFields {
  readonly showAccessibility: boolean;
  readonly invertYActions: string;
  readonly sensitivityActions: string;
  readonly holdToToggleActions: string;
}

/** The rows wanted, in order: per listed action, then repeat and the dead zone (none unless `showAccessibility`). */
function wantedSettings(f: SettingFields): { setting: UIControlMapperSettingKind; action: string | null }[] {
  if (!f.showAccessibility) return [];
  return [
    ...commaList(f.invertYActions).map((action) => ({ setting: "invertY" as const, action })),
    ...commaList(f.sensitivityActions).map((action) => ({ setting: "sensitivity" as const, action })),
    ...commaList(f.holdToToggleActions).map((action) => ({ setting: "holdToToggle" as const, action })),
    { setting: "repeat", action: null },
    { setting: "repeatDelay", action: null },
    { setting: "repeatInterval", action: null },
    { setting: "deadzone", action: null },
  ];
}

/** The settings rows wanted: a signature of their shape, and fresh row states for it (their buttons not drawn yet). */
export function syncedSettings(f: SettingFields | null): { readonly signature: string; fresh(): SettingState[] } {
  const want = f ? wantedSettings(f) : [];
  return {
    signature: want.map((w) => `${w.setting}/${w.action ?? ""}`).join(","),
    fresh: () =>
      want.map((w, i) => {
        const toggle = w.setting === "invertY" || w.setting === "holdToToggle" || w.setting === "repeat";
        const ids = toggle ? { toggle: `setting-${i}-toggle`, decrease: null, increase: null } : { toggle: null, decrease: `setting-${i}-decrease`, increase: `setting-${i}-increase` };
        return { setting: w.setting, action: w.action, label: "", value: "", enabled: true, ids, toggle: null, decrease: null, increase: null };
      }),
  };
}

/** Write each row's label, value and whether it's enabled from the player's settings. */
export function showSettings(rows: readonly SettingState[], a: InputAccessibility, t: UIControlMapperText, labelOf: (action: string) => string): void {
  const num = (v: number) => String(Math.round(v * 100) / 100);
  for (const r of rows) {
    const action = r.action ? labelOf(r.action) : "";
    r.enabled = true;
    switch (r.setting) {
      case "invertY":
      case "holdToToggle": {
        r.label = fill(r.setting === "invertY" ? t.invertY : t.holdToToggle, { action });
        r.value = (a[r.setting] ?? []).includes(r.action!) ? t.on : t.off;
        break;
      }
      case "repeat":
        r.label = t.repeat;
        r.value = repeatOn(a) ? t.on : t.off;
        break;
      case "sensitivity":
        r.label = fill(t.sensitivity, { action });
        r.value = fill(t.multiplier, { value: (a.sensitivity?.[r.action!] ?? 1).toFixed(1) });
        break;
      case "repeatDelay":
      case "repeatInterval": {
        const key = r.setting === "repeatDelay" ? "delay" : "interval";
        r.label = r.setting === "repeatDelay" ? t.repeatDelay : t.repeatInterval;
        r.value = fill(t.seconds, { value: num(a.repeat?.[key] ?? DEFAULT_REPEAT[key]) });
        r.enabled = repeatOn(a);
        break;
      }
      case "deadzone":
        r.label = t.deadzone;
        r.value = fill(t.percent, { value: Math.round((a.deadzone ?? DEFAULT_STICK_DEADZONE) * 100) });
        break;
    }
  }
}

/**
 * The player's settings after a click on a row's button: a toggle flips, a stepper steps within its range. Turning
 * repeat off keeps its timing in the settings (`enabled: false`, so Save writes it, ADR 0656); turning it on lists
 * `repeatActions` (empty: every button action).
 */
export function changedSettings(cur: InputAccessibility, row: Pick<SettingState, "setting" | "action">, op: SettingOp, repeatActions: string): InputAccessibility {
  const next: InputAccessibility = {
    ...cur,
    ...(cur.invertY && { invertY: [...cur.invertY] }),
    ...(cur.holdToToggle && { holdToToggle: [...cur.holdToToggle] }),
    ...(cur.sensitivity && { sensitivity: { ...cur.sensitivity } }),
    ...(cur.repeat && { repeat: { ...cur.repeat } }),
  };
  const round = (v: number) => Math.round(v * 100) / 100;
  // Within the stepper's range, never the wrong way: a value past an end (a script's, a saved file's) stays put on a
  // step further out, and the step back in lands in range.
  const stepped = (kind: keyof typeof STEPPERS, value: number) => {
    const { step, min, max } = STEPPERS[kind];
    if (op === "increase") return value >= max ? value : round(Math.max(min, Math.min(max, value + step)));
    return value <= min ? value : round(Math.min(max, Math.max(min, value - step)));
  };
  switch (row.setting) {
    case "invertY":
    case "holdToToggle": {
      const list = next[row.setting] ?? [];
      next[row.setting] = list.includes(row.action!) ? list.filter((x) => x !== row.action) : [...list, row.action!];
      break;
    }
    case "repeat":
      if (repeatOn(next)) next.repeat!.enabled = false;
      else {
        const actions = commaList(repeatActions);
        next.repeat = { delay: next.repeat?.delay ?? DEFAULT_REPEAT.delay, interval: next.repeat?.interval ?? DEFAULT_REPEAT.interval, ...(actions.length && { actions }) };
      }
      break;
    case "sensitivity":
      next.sensitivity = { ...next.sensitivity, [row.action!]: stepped("sensitivity", next.sensitivity?.[row.action!] ?? 1) };
      break;
    case "repeatDelay":
      next.repeat!.delay = stepped("repeatDelay", next.repeat!.delay);
      break;
    case "repeatInterval":
      next.repeat!.interval = stepped("repeatInterval", next.repeat!.interval);
      break;
    case "deadzone":
      next.deadzone = stepped("deadzone", next.deadzone ?? DEFAULT_STICK_DEADZONE);
      break;
  }
  return next;
}

/** A button's explicit focus neighbours, by element id. */
export interface Nav {
  up: string | null;
  down: string | null;
  left: string | null;
  right: string | null;
}

/**
 * Up and down between the accessibility rows go row by row (explicit neighbours, ADR 0340): a
 * stepper's small − and + don't line up with a toggle's wide button, so the spatial search would skip
 * rows to reach the next small button straight below. A toggle goes to a stepper's −, a + to the
 * stepper's + or a toggle; disabled rows are passed over; the last row goes down to `below` (Reset). A
 * stepper's − and + go right and left to each other; leaving the section upwards is the search's.
 * Each button's neighbours, by element id.
 */
export function settingsNav(settings: readonly SettingState[], below: string): Map<string, Nav> {
  const out = new Map<string, Nav>();
  const rows = settings.map((r) => (r.ids.toggle ? [r.ids.toggle] : r.enabled ? [r.ids.decrease!, r.ids.increase!] : [])).filter((b) => b.length > 0);
  for (const r of settings) for (const id of [r.ids.toggle, r.ids.decrease, r.ids.increase]) if (id) out.set(id, { up: null, down: null, left: null, right: null });
  rows.forEach((ids, i) =>
    ids.forEach((id, column) => {
      const above = rows[i - 1];
      const next = rows[i + 1];
      const nav = out.get(id)!;
      nav.up = above ? above[Math.min(column, above.length - 1)] : null;
      nav.down = next ? next[Math.min(column, next.length - 1)] : below;
    }),
  );
  // A stepper's − and + are each other's neighbours across its value (else a wide toggle nearby can be nearer).
  for (const r of settings) {
    if (!r.ids.decrease || !r.ids.increase) continue;
    out.get(r.ids.decrease)!.right = r.ids.increase;
    out.get(r.ids.increase)!.left = r.ids.decrease;
  }
  return out;
}
