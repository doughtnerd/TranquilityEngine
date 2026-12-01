/**
 * The control mapper's binding rows (ADR 0337, 0531): which actions it lists, a row per action (or per composite
 * part), and each row's keyboard and gamepad cell worked out from the player's prompts — label, glyphs, the part a
 * rebind targets, whether the cell adds a binding, and conflicts between listed cells. It reads the player's
 * bindings and nothing of the screen: the mapper owns the buttons and what clicking them does.
 */
import { actionKey, resolveAction } from "../../../../engine/input/actionNames";
import { actionSets } from "../../../../engine/input/actions";
import { GAMEPAD_FAMILIES, control, type DeviceFamily } from "../../../../engine/input/controls";
import { DeviceKind, InputDevice } from "../../../../engine/input/deviceEntities";
import type { PlayerInput } from "../../../../engine/input/facade";
import { familyName } from "../../../../engine/input/players";
import { controlLabel, type InputPrompt } from "../../../../engine/input/prompts";
import type { UIButton } from "../../../../engine/ui/components";
import { commaList, type UIControlMapperText } from "./text";

/** A device column. */
export type UIControlMapperDevice = "keyboard" | "gamepad";

/** A binding cell as the mapper keeps it. */
export interface CellState {
  action: string;
  device: UIControlMapperDevice;
  label: string;
  icons: readonly string[];
  part: string | null;
  adds: boolean;
  context: string | null;
  controls: readonly string[];
  chord: boolean;
  conflict: boolean;
  /** The element id the view gives its button. */
  id: string;
  /** The rendered button (found by `id` once the view has drawn the row). */
  button: UIButton | null;
}

export interface RowState {
  action: string;
  part: string | null;
  label: string;
  keyboard: CellState | null;
  gamepad: CellState | null;
  /** The element id of the button resetting the action's bindings (ADR 0656): on the action's first row only, else null. */
  resetId: string | null;
  /** That button, once the view has drawn the row. */
  reset: UIButton | null;
  /** The action has binding changes for that button to drop (`PlayerInput.hasBindingChanges`, ADR 0661); else it's disabled. */
  resettable: boolean;
}

/** One cell's worth of a prompt. */
interface Entry {
  readonly part: string;
  readonly label: string;
  readonly icons: readonly string[];
  readonly controls: readonly string[];
  readonly chord: boolean;
}

/** A row wanted this frame, before it's matched to the row states. */
interface WantedRow {
  readonly action: string;
  readonly part: string | null;
  readonly label: string;
  readonly keyboard: { readonly entry: Entry | null; readonly context: string | null; readonly adds: boolean };
  readonly gamepad: { readonly entry: Entry | null; readonly context: string | null; readonly adds: boolean };
}

/** What the rows depend on besides the player: the mapper's fields and words. */
export interface RowOptions {
  /** The `actions` field. */
  readonly actions: string;
  readonly keyboard: boolean;
  readonly gamepad: boolean;
  readonly text: Pick<UIControlMapperText, "none" | "parts" | "chord">;
  /** An action's display name. */
  readonly labelOf: (action: string) => string;
}

/** The UI actions' set (ADR 0340): listed only when `actions` names it. */
const UI_ACTIONS_SET = "engine.UIActions";

/** A listed action: its name as written, and whether any action set has it. */
interface Listed {
  readonly name: string;
  readonly known: boolean;
}

/**
 * The actions listed: the `actions` field's, each action once (a second name for the same one, bare or
 * `"set.Id:action"`, would list it twice and show it in conflict with itself), else every action (a set's name only
 * when another set has it too).
 */
function listedActions(field: string): Listed[] {
  const listed = commaList(field);
  if (listed.length) {
    const seen = new Set<string>();
    const out: Listed[] = [];
    for (const name of listed) {
      const found = resolveAction(name);
      const key = found ? actionKey(found.set, found.action) : name;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, known: found !== null });
    }
    return out;
  }
  // The engine's UI actions aren't the game's: listed only when named.
  const sets = actionSets().filter((s) => s.id !== UI_ACTIONS_SET);
  const count = new Map<string, number>();
  for (const s of sets) for (const a of s.actions) count.set(a.name, (count.get(a.name) ?? 0) + 1);
  return sets.flatMap((s) => s.actions.map((a) => ({ name: count.get(a.name)! > 1 ? `${s.id}:${a.name}` : a.name, known: true })));
}

/** The family the gamepad column is named for: the pad the player last used, else a paired pad's, else generic. */
function padFamily(input: PlayerInput): DeviceFamily {
  // Only a gamepad family names the column: a touch or pen press makes those the last family too.
  const last = input.lastFamily;
  if (GAMEPAD_FAMILIES.includes(last)) return last;
  for (const d of input.devices) {
    const data = d.getData(InputDevice)!;
    if (data.kind === DeviceKind.gamepad && data.connected) return familyName(data.family);
  }
  return "generic";
}

/** The family a column's labels and glyphs are named for. */
const familyOf = (input: PlayerInput, device: UIControlMapperDevice): DeviceFamily => (device === "keyboard" ? "keyboard" : padFamily(input));

function promptOf(input: PlayerInput, action: string, device: UIControlMapperDevice): InputPrompt | null {
  try {
    return input.prompt(action, familyOf(input, device));
  } catch {
    return null; // no such action: its row says so with the "none" text
  }
}

/** A prompt as cells: one per part for a d-pad or axis composite, else one for the whole binding. */
function entries(prompt: InputPrompt | null, chordText: string): Entry[] {
  if (!prompt) return [];
  const composite = prompt.parts.length > 1 && !prompt.parts.some((p) => p === "control");
  if (composite) return prompt.parts.map((part, i) => ({ part, label: prompt.labels[i], icons: [prompt.icons[i]], controls: [prompt.controls[i]], chord: false }));
  // A chord is one cell: its label and glyphs show the whole chord, and its rebind takes the controls pressed together.
  const chord = prompt.parts.length > 1;
  return [{ part: "control", label: chord ? prompt.labels.join(chordText) : prompt.label, icons: prompt.icons, controls: prompt.controls, chord }];
}

function wantedRows(input: PlayerInput | null, o: RowOptions): WantedRow[] {
  const want: WantedRow[] = [];
  if (!input) return want;
  for (const { name: action, known } of listedActions(o.actions)) {
    const kp = o.keyboard ? promptOf(input, action, "keyboard") : null;
    const gp = o.gamepad ? promptOf(input, action, "gamepad") : null;
    const ke = entries(kp, o.text.chord);
    const ge = entries(gp, o.text.chord);
    const n = Math.max(1, ke.length, ge.length);
    for (let i = 0; i < n; i++) {
      const k = ke.length > 1 || i === 0 ? (ke[i] ?? null) : null;
      const g = ge.length > 1 || i === 0 ? (ge[i] ?? null) : null;
      const part = n > 1 ? ((ke.length > 1 ? ke[i]?.part : undefined) ?? (ge.length > 1 ? ge[i]?.part : undefined) ?? null) : null;
      const name = o.labelOf(action);
      // A device with no binding at all for an action that exists: its cell on the action's first row adds one.
      want.push({
        action,
        part,
        label: part ? `${name} ${o.text.parts[part] ?? part}` : name,
        keyboard: { entry: k, context: kp?.context ?? null, adds: i === 0 && known && !kp },
        gamepad: { entry: g, context: gp?.context ?? null, adds: i === 0 && known && !gp },
      });
    }
  }
  return want;
}

const newCell = (row: number, action: string, device: UIControlMapperDevice): CellState => ({ action, device, label: "", icons: [], part: null, adds: false, context: null, controls: [], chord: false, conflict: false, id: `cell-${row}-${device}`, button: null });

/** The binding rows worked out this frame. */
export interface SyncedRows {
  /** Changes when the rows' shape changes (which actions and parts, which columns). */
  readonly signature: string;
  /** Fresh row states for that shape (their buttons not drawn yet); the caller keeps its own when the signature is the same. */
  fresh(): RowState[];
  /** Write this frame's contents (labels, glyphs, parts, conflicts) into row states of the same shape. */
  fillInto(rows: readonly RowState[]): void;
}

/** The rows for a player's bindings (none without a player). */
export function syncedRows(input: PlayerInput | null, o: RowOptions): SyncedRows {
  const want = wantedRows(input, o);
  return {
    signature: `${o.keyboard}|${o.gamepad}|${want.map((w) => `${w.action}/${w.part}`).join(",")}`,
    fresh: () =>
      want.map((w, i) => ({
        action: w.action,
        part: w.part,
        label: w.label,
        keyboard: o.keyboard ? newCell(i, w.action, "keyboard") : null,
        gamepad: o.gamepad ? newCell(i, w.action, "gamepad") : null,
        resetId: i === 0 || want[i - 1].action !== w.action ? `reset-${i}` : null,
        reset: null,
        resettable: false,
      })),
    fillInto(rows) {
      const uses = new Map<string, number>();
      want.forEach((w, i) => {
        const r = rows[i];
        r.label = w.label;
        r.resettable = r.resetId !== null && !!input && hasChanges(input, w.action);
        for (const [cell, wanted] of [
          [r.keyboard, w.keyboard],
          [r.gamepad, w.gamepad],
        ] as const) {
          if (!cell) continue;
          const entry = wanted.entry;
          cell.adds = wanted.adds;
          cell.label = entry?.label ?? o.text.none;
          cell.icons = entry?.icons ?? [];
          cell.part = entry?.part ?? null;
          cell.context = entry ? wanted.context : null;
          cell.controls = entry?.controls ?? [];
          cell.chord = entry?.chord ?? false;
          if (entry && entry.controls.length === 1) {
            const key = `${cell.device}|${entry.controls[0]}`;
            uses.set(key, (uses.get(key) ?? 0) + 1);
          }
        }
      });
      for (const cell of cellsOf(rows)) cell.conflict = cell.controls.length === 1 && (uses.get(`${cell.device}|${cell.controls[0]}`) ?? 0) > 1;
    },
  };
}

/** Whether the player has binding changes for `action`; true for an action no set has, so its Reset still says why it can't. */
function hasChanges(input: PlayerInput, action: string): boolean {
  try {
    return input.hasBindingChanges(action);
  } catch {
    return true;
  }
}

/** Every cell, row by row, keyboard before gamepad. */
export function* cellsOf(rows: readonly RowState[]): Generator<CellState> {
  for (const r of rows) {
    if (r.keyboard) yield r.keyboard;
    if (r.gamepad) yield r.gamepad;
  }
}

/** True when the cell rebinds or adds a binding (else navigation skips it). */
export const actsOn = (c: CellState): boolean => c.part !== null || c.adds;

/** True while `c` is one of the rows' cells (row states are replaced when the rows' shape changes). */
export const holdsCell = (rows: readonly RowState[], c: CellState | null): c is CellState => !!c && rows.some((r) => r.keyboard === c || r.gamepad === c);

/** The cell whose button has focus, or null. */
export function focusedCell(rows: readonly RowState[]): CellState | null {
  for (const c of cellsOf(rows)) if (c.button?.focused) return c;
  return null;
}

/** The first cell that does something (rebinds or adds), in a column or either, or null. */
export function firstCell(rows: readonly RowState[], device?: UIControlMapperDevice): CellState | null {
  for (const c of cellsOf(rows)) if ((!device || c.device === device) && actsOn(c)) return c;
  return null;
}

/** A control's label as the column's prompt for the action names it (after a rebind recompiles), else its path's name. */
export function boundLabel(input: PlayerInput, action: string, device: UIControlMapperDevice, path: string): string {
  const prompt = promptOf(input, action, device);
  const i = prompt?.controls.indexOf(path) ?? -1;
  if (prompt && i >= 0) return prompt.labels[i];
  return path.slice(path.indexOf("/") + 1);
}

/** Controls' labels joined as a chord ("Shift + B"), named for the column's family. */
export function chordLabel(input: PlayerInput, device: UIControlMapperDevice, paths: readonly string[], chordText: string): string {
  const family = familyOf(input, device);
  return paths.map((path) => (control(path) ? controlLabel(control(path)!, family) : path)).join(chordText);
}
