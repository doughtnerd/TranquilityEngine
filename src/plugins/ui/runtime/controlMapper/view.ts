/**
 * What the control mapper's view draws (ADR 0423 wave B, 0531): `ControlMapper.svelte`'s `model` prop, plain data
 * made from the rows, the accessibility rows, the status line and the mapper's look fields.
 */
import { formatCssPercent } from "../../../../engine/core/colorSpace";
import type { Color } from "../../../../engine/core/math";
import { InputGlyphs } from "../../../../engine/input/glyphs";
import type { UILength } from "../../../../engine/ui/components";
import { actsOn, type CellState, type RowState } from "./rows";
import type { SettingState } from "./settings";
import type { UIControlMapperText } from "./text";

interface ViewCell {
  id: string;
  label: string;
  glyphs: { asset: string; width: number; height: number }[];
  tone: "text" | "muted" | "warning";
  waiting: boolean;
  interactable: boolean;
}
interface ViewButton {
  id: string;
  interactable: boolean;
}
export interface ViewModel {
  title: string;
  headers: { action: string; keyboard: string | null; gamepad: string | null };
  /** `reset`: the action's Reset button (its first row only), interactable while there's something to reset (ADR 0661). */
  rows: { key: string; label: string; keyboard: ViewCell | null; gamepad: ViewCell | null; reset: ViewButton | null }[];
  /** The rows' reset buttons' words. */
  resetAction: string;
  accessibility: string | null;
  settings: { key: string; label: string; value: string; enabled: boolean; toggle: ViewButton | null; decrease: ViewButton | null; increase: ViewButton | null }[];
  decrease: string;
  increase: string;
  status: string;
  statusWarning: boolean;
  unbind: { label: string; enabled: boolean };
  reset: string;
  save: string;
  look: { width: string; fontSize: number; glyphSize: number; colors: Record<string, string> };
}

/** The mapper's look fields. */
export interface ViewLook {
  readonly title: string;
  readonly width: UILength;
  readonly fontSize: number;
  readonly glyphSize: number;
  readonly backgroundColor: Color;
  readonly cellColor: Color;
  readonly hoverColor: Color;
  readonly pressedColor: Color;
  readonly accentColor: Color;
  readonly textColor: Color;
  readonly mutedColor: Color;
  readonly warningColor: Color;
}

/** What the screen shows this frame. */
export interface ViewState {
  readonly text: UIControlMapperText;
  readonly keyboard: boolean;
  readonly gamepad: boolean;
  readonly rows: readonly RowState[];
  /** Bumped when the rows' (or settings') shape changes: the view makes their elements afresh. */
  readonly rowsGeneration: number;
  readonly settings: readonly SettingState[];
  readonly settingsGeneration: number;
  /** The cell waiting for a press, or null. */
  readonly waiting: CellState | null;
  readonly status: string;
  readonly statusWarning: boolean;
  /** Unbind has a binding to remove. */
  readonly unbindable: boolean;
}

/** Its CSS colour, exact for the colour fields' values. */
const css = (c: Color): string => formatCssPercent([c.r, c.g, c.b], c.a);

/** The view's model: everything as plain data, its look from the mapper's fields. */
export function viewModel(s: ViewState, look: ViewLook): ViewModel {
  const t = s.text;
  const cell = (c: CellState | null): ViewCell | null => {
    if (!c) return null;
    const waiting = s.waiting === c;
    const pressText = c.chord ? (c.device === "keyboard" ? t.pressChordKey : t.pressChordButton) : c.device === "keyboard" ? t.pressKey : t.pressButton;
    const glyphs = waiting ? [] : c.icons.map((k) => InputGlyphs.get(k)).filter((g) => g !== null).map((g) => ({ asset: g.asset, width: g.width, height: g.height }));
    // A cell with nothing to rebind or add isn't interactable, so navigation skips it.
    return { id: c.id, label: waiting ? pressText : c.label, glyphs, tone: waiting ? "text" : c.conflict ? "warning" : c.part ? "text" : "muted", waiting, interactable: actsOn(c) };
  };
  const side = (id: string | null, interactable: boolean) => (id ? { id, interactable } : null);
  const w = String(look.width).trim();
  return {
    title: look.title,
    headers: { action: t.action, keyboard: s.keyboard ? t.keyboard : null, gamepad: s.gamepad ? t.gamepad : null },
    rows: s.rows.map((r, i) => ({ key: `${s.rowsGeneration}-${i}`, label: r.label, keyboard: cell(r.keyboard), gamepad: cell(r.gamepad), reset: side(r.resetId, r.resettable) })),
    resetAction: t.resetAction,
    accessibility: s.settings.length > 0 ? t.accessibility : null,
    settings: s.settings.map((r, i) => ({ key: `${s.settingsGeneration}-${i}`, label: r.label, value: r.value, enabled: r.enabled, toggle: side(r.ids.toggle, true), decrease: side(r.ids.decrease, r.enabled), increase: side(r.ids.increase, r.enabled) })),
    decrease: t.decrease,
    increase: t.increase,
    status: s.status,
    statusWarning: s.statusWarning,
    unbind: { label: t.unbind, enabled: s.unbindable },
    reset: t.reset,
    save: t.save,
    look: {
      width: /^-?\d+(\.\d+)?$/.test(w) ? `${w}px` : w,
      fontSize: look.fontSize,
      glyphSize: look.glyphSize,
      colors: { background: css(look.backgroundColor), cell: css(look.cellColor), hover: css(look.hoverColor), pressed: css(look.pressedColor), accent: css(look.accentColor), text: css(look.textColor), muted: css(look.mutedColor), warning: css(look.warningColor) },
    },
  };
}
