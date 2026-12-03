/**
 * A ready-made rebinding screen (ADR 0337, Rewired's Control Mapper): `UIControlMapper` builds a
 * panel of UI elements as its node's children listing a player's actions with their keyboard and
 * gamepad bindings (glyph and label, following the device family the player last used), and
 * rebinds the one the player clicks through `PlayerInput.rebind` (an empty cell gets a binding
 * added), unbinds the focused one (Delete, Backspace, or the Unbind button for the cell last
 * focused), reports conflicts, resets to the defaults and saves with `saveBindings`. A chord
 * ("Shift + B") is one cell whose rebind takes the keys or buttons pressed together. With
 * `showAccessibility` it also edits the player's accessibility settings (invert Y, sensitivity,
 * hold-to-toggle, repeat, stick dead zone), which Save writes with the bindings.
 *
 * Every cell, toggle, stepper button and Unbind, Reset and Save is a focusable `UIButton`, driven by
 * the game UI's focus navigation (ADR 0340): the mouse clicks, and the arrow keys, d-pad and left
 * stick (`navigate`) move focus while Enter, Space and the south button (`submit`) click the focused
 * button. The mapper keeps no selection of its own and acts on clicks only. Its screen takes focus
 * when it appears (its own canvas has `autoFocus`; under a game's canvas it focuses its first cell
 * unless something on that canvas has focus), and a player's presses don't move focus while their
 * rebind waits (navigation skips a player with a pending rebind). The focused element always shows
 * `accentColor` as its border, even after the mouse moved focus, because Delete, Backspace and
 * Unbind act on it; its `focusColor` fill (`hoverColor`) shows only while navigating, as on any
 * button. Delete and Backspace are read as the player's device events while one of its cells has
 * focus: they're the screen's editing keys, like a text field's, not game actions (an action set
 * for them would show up in every list of actions, this screen's included).
 *
 * It is drawn by a built-in Svelte component (ADR 0423 wave B), `@myco/ui/ControlMapper.svelte`, mounted by a
 * `UIView` on a child node it makes: the mapper works out what the screen shows each frame and passes it in as the
 * view's props, and finds the rendered buttons by id (its cells', toggles', steppers', Unbind's, Reset's and Save's
 * `UIButton`s). The view has a screen canvas of its own (`sortOrder` 100, `autoFocus`); under a game's canvas, the
 * view's canvas takes that canvas's settings and draws just above it. Its node belongs to the mapper: it isn't in the
 * scene file and goes when the mapper does. The editor and Vitest compile the component with the engine's build; a game
 * build compiles it into the game's own code when the project uses a control mapper (ADR 0425).
 *
 * Its parts (ADR 0531): `controlMapper/rows.ts` works out the binding rows from the player's prompts,
 * `controlMapper/settings.ts` the accessibility rows and what their clicks write, `controlMapper/view.ts` the view's
 * model, and `controlMapper/text.ts` holds the words. This file is the component: its fields, the frame, what each
 * click does (rebind, unbind, reset, save) and where focus goes.
 */
import { Component } from "../../../engine/core/Component";
import { Color } from "../../../engine/core/math";
import { component, field, getComponentClass } from "../../../engine/core/registry";
import { defineBuiltinSystem, SimulationSystemGroup } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import type { GameObject } from "../../../engine/core/GameObject";
import { DEFAULT_CONTEXT } from "../../../engine/input/contexts";
import { control } from "../../../engine/input/controls";
import { DeviceEvents, InputDevice } from "../../../engine/input/deviceEntities";
import { InputPlayers, type PlayerInput } from "../../../engine/input/facade";
import { ControlledBy } from "../../../engine/input/players";
import { controlGroup } from "../../../engine/input/prompts";
import { DEFAULT_REBIND_CANCEL, RebindResults, cancelRebind, type RebindResult } from "../../../engine/input/rebind";
import { UIButton, UICanvas, UIPanel, type UILength } from "../../../engine/ui/components";
import { uiInteractions } from "../../../engine/ui/interactions";
import { canvasAbove } from "../../../engine/ui/navigation";
import { UIView } from "./UIView";
import { actsOn, boundLabel, cellsOf, chordLabel, firstCell, focusedCell, holdsCell, syncedRows, type CellState, type RowState, type UIControlMapperDevice } from "./controlMapper/rows";
import { changedSettings, settingsNav, showSettings, syncedSettings, type SettingOp, type SettingState, type UIControlMapperSettingKind } from "./controlMapper/settings";
import { commaList, defaultText, fill, titleCase, type UIControlMapperText } from "./controlMapper/text";
import { viewModel } from "./controlMapper/view";

export type { UIControlMapperText, UIControlMapperDevice, UIControlMapperSettingKind };

/** One binding cell: what it shows and the button that rebinds it. */
export interface UIControlMapperCell {
  /** The action of the cell's row. */
  readonly action: string;
  readonly device: UIControlMapperDevice;
  /** The control's label ("Space", "A", "Shift+B"), or the `none` text when the device has no binding. */
  readonly label: string;
  /** The glyphs' icon keys. */
  readonly icons: readonly string[];
  /** The rebind part (`control`, `up`…), or null when there's no binding to rebind. */
  readonly part: string | null;
  /** True when the action has no binding for this device: rebinding the cell adds one. */
  readonly adds: boolean;
  /** A chord (modifiers and a main control): its rebind takes the controls pressed together. */
  readonly chord: boolean;
  /** True when another listed action's binding for this device uses the same control. */
  readonly conflict: boolean;
  /** The button: click it (or focus it and press Enter, Space or the south button) to rebind; focus it and press Delete or Backspace to unbind. */
  readonly button: UIButton;
}

/** One row: an action, or one part of a composite binding (Move Up, Move Down…). */
export interface UIControlMapperRow {
  readonly action: string;
  /** The composite part the row is for (`up`, `negative`…), or null. */
  readonly part: string | null;
  readonly label: string;
  readonly keyboard: UIControlMapperCell | null;
  readonly gamepad: UIControlMapperCell | null;
  /** The button that resets the action's bindings to its defaults (`PlayerInput.resetBindings(action)`, ADR 0656): on the action's first row only, else null. Focusable, like the cells. */
  readonly reset: UIButton | null;
}

/** One accessibility row: a toggle (On/Off) or a stepper (− value +). */
export interface UIControlMapperSetting {
  readonly setting: UIControlMapperSettingKind;
  /** The action it's for (invert Y, sensitivity, hold-to-toggle), or null. */
  readonly action: string | null;
  readonly label: string;
  /** What it shows: the `on` or `off` text, or the stepper's value ("1.5×", "0.4 s", "15%"). */
  readonly value: string;
  /** False for the repeat steppers while repeat is off. */
  readonly enabled: boolean;
  /** A toggle's button, or null for a stepper. These buttons are focusable, like the cells. */
  readonly toggle: UIButton | null;
  /** A stepper's buttons, or null for a toggle. */
  readonly decrease: UIButton | null;
  readonly increase: UIButton | null;
}

/** What a button of the screen does when clicked. */
type Target =
  | { readonly kind: "cell"; readonly row: number; readonly cell: CellState }
  | { readonly kind: "resetAction"; readonly action: string }
  | { readonly kind: "setting"; readonly row: SettingState; readonly op: SettingOp }
  | { readonly kind: "unbind" | "reset" | "save" };

interface Built {
  /** The node of the view it draws with. */
  root: GameObject;
  view: UIView;
  /** The game's canvas above it, or null when its view's canvas is its own screen canvas. */
  above: UICanvas | null;
  /** Bumped when the rows' shape changes: the view makes their elements afresh. */
  rowsGeneration: number;
  settingsGeneration: number;
  settingsSignature: string;
  settings: SettingState[];
  unbind: UIButton | null;
  reset: UIButton | null;
  save: UIButton | null;
  signature: string;
  rows: RowState[];
  /** The view has mounted its component. */
  mounted: boolean;
  /** The model last passed to the view, as JSON. */
  shown: string;
  /** After the rows' shape changed: where focus goes once the view has drawn them. */
  anchor: { row: number; device: UIControlMapperDevice; focused: boolean } | null;
  /** After the settings' shape changed while one of them had focus: focus goes back to the cells once drawn. */
  refocusSettings: boolean;
}

/** The status line: its words, made when shown (from the mapper's `text` then), and whether it's a warning or says there's no player. */
interface StatusLine {
  readonly text: () => string;
  readonly warning: boolean;
  readonly noPlayer: boolean;
}

/** The built-in component the screen is drawn with (ADR 0423 wave B). */
export const CONTROL_MAPPER_COMPONENT = "@myco/ui/ControlMapper.svelte";

/** The screen's editing keys, read as the player's device events while one of its cells has focus. */
const UNBIND = new Set(["<Keyboard>/delete", "<Keyboard>/backspace"]);

const live = new Set<UIControlMapper>();
let warnedNoUI = false;

/**
 * A rebinding screen for one player: put it on any node (it draws on a screen canvas of its own, or
 * just above a game's canvas it's under). Rows list the actions (`actions`, or every defined action), one per
 * part for a composite binding (Move Up, Move Down…), with a keyboard and a gamepad cell. Clicking
 * a cell (with the mouse, or `submit` on it after focus navigation brought focus there) waits for
 * the player's next press (`PlayerInput.rebind`, adding a binding when the cell is empty; Escape
 * cancels, as does hiding or removing the screen, or changing `player`, while it waits) and shows
 * any conflict. Delete or Backspace on the focused cell, or **Unbind** (for the cell last
 * focused), removes its binding (`PlayerInput.unbind`). **Reset to defaults** drops the
 * player's changes; **Save** writes them with `saveBindings`.
 */
@component("engine.UIControlMapper")
export class UIControlMapper extends Component {
  /** The player's index. */
  @field(Number) player = 0;
  /** The actions to list, comma-separated (`"jump, move, game.Vehicle:honk"`); empty lists every action of every action set but the engine's UI actions (`engine.UIActions`, listed only when named here). */
  @field(String) actions = "";
  /** Keep focus in the screen (its canvas's `modal`) while it's shown. Only for the canvas it makes; under a game's canvas, set that canvas's `modal`. */
  @field(Boolean) modal = false;
  /** Show the keyboard (and mouse) column. */
  @field(Boolean) keyboard = true;
  /** Show the gamepad column. */
  @field(Boolean) gamepad = true;
  /** Profile name for `saveBindings` (empty: `player<index>`). */
  @field(String) profile = "";
  /** Seconds to wait for a press before giving up (0: wait until a press or a cancel control). */
  @field(Number) timeout = 10;
  /**
   * The controls that cancel a rebind, comma-separated (`"<Keyboard>/escape, <Gamepad>/start"`). Empty: the engine's
   * default, Escape and the gamepad's back button (`<Gamepad>/select`, ADR 0656).
   */
  @field(String) cancelControls = "";
  /** Show the accessibility section below the bindings: the rows the next four fields ask for, then repeat and the stick dead zone. */
  @field(Boolean) showAccessibility = false;
  /** Vector or axis actions with an Invert Y toggle, comma-separated (`"look"`). */
  @field(String) invertYActions = "";
  /** Actions with a sensitivity stepper, comma-separated. */
  @field(String) sensitivityActions = "";
  /** Button actions with a press-to-toggle switch (hold-to-toggle), comma-separated. */
  @field(String) holdToToggleActions = "";
  /** The button actions that repeat when repeat is on, comma-separated (empty: every button action). */
  @field(String) repeatActions = "";
  @field(String) title = "Controls";
  /** The panel's width in UI pixels (`720`), a percentage, or `"auto"`. */
  @field(String) width: UILength = "720";
  @field(Number) fontSize = 18;
  /** Glyph height in UI pixels. */
  @field(Number) glyphSize = 30;
  @field(Color) backgroundColor = new Color(0.1, 0.11, 0.13, 0.96);
  @field(Color) cellColor = new Color(0.24, 0.27, 0.32, 1);
  @field(Color) hoverColor = new Color(0.33, 0.36, 0.43, 1);
  @field(Color) pressedColor = new Color(0.17, 0.19, 0.23, 1);
  /** The focused button's border (shown after mouse use too), and the cell waiting for a press. */
  @field(Color) accentColor = new Color(0.36, 0.62, 1, 1);
  @field(Color) textColor = Color.white;
  @field(Color) mutedColor = new Color(1, 1, 1, 0.6);
  /** Conflicting bindings and warnings. */
  @field(Color) warningColor = new Color(1, 0.72, 0.3, 1);

  /** Words it shows (change them to translate). Display names for actions go in `actionLabels`. */
  text: UIControlMapperText = defaultText();
  /** Display names by action name (`{ jump: "Jump", "game.Vehicle:honk": "Horn" }`); others are title-cased. */
  actionLabels: Record<string, string> = {};

  private built: Built | null = null;
  /** The binding cell last focused: what Unbind acts on once focus has moved to it. */
  private lastCell: CellState | null = null;
  /** Under a game's canvas: the first cell has been given focus since the screen became active. */
  private focusGiven = false;
  /** The rebind waited for, and the player node it was started for (it ends with that node). */
  private waiting: { action: string; device: UIControlMapperDevice; cell: CellState; player: GameObject } | null = null;
  /** The status line, worked out from `text` and `actionLabels` when shown, so it follows a change of language. */
  private statusLine: StatusLine = { text: () => "", warning: false, noPlayer: false };
  private lastConflicts: readonly string[] = [];
  private saving = 0;

  // --- What scripts read ------------------------------------------------------------------------

  /** The rows as last shown (empty before the first frame). */
  get rows(): readonly UIControlMapperRow[] {
    return (this.built?.rows ?? []).map((r) => ({ action: r.action, part: r.part, label: r.label, keyboard: r.keyboard && cellView(r.keyboard), gamepad: r.gamepad && cellView(r.gamepad), reset: r.reset }));
  }

  /** The accessibility rows as last shown (empty unless `showAccessibility`). */
  get settings(): readonly UIControlMapperSetting[] {
    return (this.built?.settings ?? []).map((r) => ({ setting: r.setting, action: r.action, label: r.label, value: r.value, enabled: r.enabled, toggle: r.toggle, decrease: r.decrease, increase: r.increase }));
  }

  /** The rebind being waited for, or null. */
  get rebinding(): { readonly action: string; readonly device: UIControlMapperDevice } | null {
    return this.waiting ? { action: this.waiting.action, device: this.waiting.device } : null;
  }

  /** The status line ("Press a key… (Esc to cancel)", a conflict, "Saved."). */
  get status(): string {
    return this.statusLine.text();
  }

  /** The conflicts the last rebind reported, as `"<context>: <action>"`. */
  get conflicts(): readonly string[] {
    return this.lastConflicts;
  }

  /**
   * The binding cell that has focus (ADR 0340), or null when focus is elsewhere (an accessibility
   * row, a button, another screen). Delete and Backspace unbind it. To move focus, set a cell's
   * `button.focused`.
   */
  get focusedCell(): UIControlMapperCell | null {
    const c = this.built && focusedCell(this.built.rows);
    return c ? cellView(c) : null;
  }

  /** The Unbind, Reset and Save buttons (null before the first frame). Unbind acts on the focused binding cell, or the one last focused. */
  get unbindButton(): UIButton | null {
    return this.built?.unbind ?? null;
  }

  get resetButton(): UIButton | null {
    return this.built?.reset ?? null;
  }

  get saveButton(): UIButton | null {
    return this.built?.save ?? null;
  }

  // --- Lifecycle --------------------------------------------------------------------------------

  /** @internal */
  override _onActivate(): void {
    live.add(this);
    this.focusGiven = false;
    if (this.built?.root.isValid) this.built.root.setActive(true);
  }

  /** @internal */
  override _onDeactivate(): void {
    live.delete(this);
    this.dropWait();
    if (this.built?.root.isValid) this.built.root.setActive(false);
  }

  /** @internal */
  override _onDetach(): void {
    live.delete(this);
    this.dropWait();
    const root = this.built?.root;
    this.built = null;
    // Called while the World flushes its destroys: queue the tree (that flush picks it up).
    if (root?.isValid) root.world._destroyNode(root.entity);
  }

  // --- The frame --------------------------------------------------------------------------------

  /** @internal Read the player's bindings, handle clicks, presses and rebind results, and update the view. */
  _frame(world: World): void {
    if (getComponentClass("engine.UIPanel") !== UIPanel) {
      // The UI plugin is off (ADR 0140): there are no UI elements to build.
      if (!warnedNoUI) console.warn("[myco] UIControlMapper needs the UI plugin, which is disabled.");
      warnedNoUI = true;
      return;
    }
    const built = (this.built ??= this.build(world));
    this.copyCanvas(built);
    // The view mounts once the UI cascade has loaded (the first time a World has a view).
    if (!built.mounted) return;
    const input = InputPlayers.get(this.player);
    const finished = this.collectResults(input);
    this.syncRows(built, input);
    this.syncSettings(built, input);
    this.render(built);
    this.giveFocus(world, built);
    this.noteFocusedCell(built);
    if (input && !this.waiting && !finished) this.handleInput(built, input);
    this.noteFocusedCell(built);
    this.render(built);
  }

  /** Focus the first cell once the rows are there, unless something on its canvas (the game's above it, or its view's own) has focus. */
  private giveFocus(world: World, built: Built): void {
    if (this.focusGiven || !built.rows.length) return;
    this.focusGiven = true;
    const canvas = built.above ?? built.view.root?.as(UICanvas) ?? null;
    const focused = uiInteractions(world).focused;
    if (focused?.node.isValid && focused.isActiveAndEnabled && canvasAbove(focused.owner) === canvas) return;
    const first = firstCell(built.rows);
    if (first?.button) first.button.focused = true;
  }

  /** Remember the focused binding cell: what Unbind acts on once focus has moved to the button. */
  private noteFocusedCell(built: Built): void {
    const c = focusedCell(built.rows);
    if (c) this.lastCell = c;
  }

  /**
   * The rebind waited for, once it finished: its result as the status line (true), or false while it waits. A rebind
   * whose player left (their node, and the rebind with it, is gone, even when a player has joined in their place)
   * never finishes: the wait is dropped. So is one for a player the screen no longer shows (`player` changed): it's
   * canceled.
   */
  private collectResults(input: PlayerInput | null): boolean {
    const w = this.waiting;
    if (!w) return false;
    let result: RebindResult | null = null;
    for (const r of RebindResults.read()) if (r.player === w.player && r.action === w.action) result = r;
    if (!result) {
      if (!w.player.isValid || input?.player !== w.player) this.dropWait();
      return false;
    }
    this.waiting = null;
    this.lastConflicts = result.conflicts;
    if (result.canceled || !result.control || !input) {
      this.setStatus(() => this.text.canceled);
      return true;
    }
    const label = result.chord.length > 1 ? chordLabel(input, w.device, result.chord, this.text.chord) : boundLabel(input, w.action, w.device, result.control);
    const conflicts = result.conflicts;
    if (conflicts.length) {
      const names = () =>
        conflicts.map((c) => {
          const colon = c.indexOf(": ");
          const ctx = c.slice(0, colon);
          const action = this.labelOf(c.slice(colon + 2));
          return ctx === DEFAULT_CONTEXT ? action : `${action} (${ctx})`;
        });
      this.setStatus(() => fill(this.text.conflict, { control: label, actions: names().join(", ") }), true);
    } else this.setStatus(() => fill(this.text.bound, { action: this.labelOf(w.action), control: label }));
    return true;
  }

  /**
   * Stop waiting, canceling the rebind if it's still the player's: a screen that's hidden, gone or showing another
   * player can't show its result, and the player's next press would be bound unseen (and, once shown again, the
   * screen would wait for a result that came while it wasn't looking).
   */
  private dropWait(): void {
    const w = this.waiting;
    if (!w) return;
    this.waiting = null;
    cancelRebind(w.player, w.action);
    this.setStatus(() => this.text.canceled);
  }

  private setStatus(text: () => string, warning = false, noPlayer = false): void {
    this.statusLine = { text, warning, noPlayer };
  }

  /** An error's message as the status line, a warning. */
  private setError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.setStatus(() => message, true);
  }

  private labelOf(action: string): string {
    const bare = action.slice(action.lastIndexOf(":") + 1);
    return this.actionLabels[action] ?? this.actionLabels[bare] ?? titleCase(bare);
  }

  // --- Building ---------------------------------------------------------------------------------

  private build(world: World): Built {
    const above = canvasAbove(this.node);
    const root = world._createNode("ControlMapper", this.node.entity);
    const view = root.addBehavior(UIView, { component: `asset:${CONTROL_MAPPER_COMPONENT}`, props: { model: null } });
    const built: Built = { root, view, above, rowsGeneration: 0, settingsGeneration: 0, settingsSignature: "", settings: [], unbind: null, reset: null, save: null, signature: "", rows: [], mounted: false, shown: "", anchor: null, refocusSettings: false };
    void view.ready.then(() => (built.mounted = true));
    this.copyCanvas(built);
    return built;
  }

  /**
   * The view's canvas: its own screen canvas (above the game's UI, taking focus for this player when it appears), or,
   * under a game's canvas, that canvas's settings, drawn just above it. Focus doesn't jump there: the mapper gives its
   * first cell focus unless something on the game's canvas has it.
   */
  private copyCanvas(built: Built): void {
    const v = built.view;
    const above = built.above;
    if (above?.node.isValid) {
      v.mode = above.mode;
      if (v.referenceResolution.x !== above.referenceResolution.x || v.referenceResolution.y !== above.referenceResolution.y) v.referenceResolution = above.referenceResolution.clone();
      v.matchHeight = above.matchHeight;
      v.sortOrder = above.sortOrder + 1;
      v.pixelSize = above.pixelSize;
      // Its player is the game canvas's: the hierarchy's (ADR 0681), with no ControlledBy of its own.
      viewPlayerOf(built.root, null);
      v.autoFocus = false;
      v.modal = false;
      return;
    }
    v.mode = "screen";
    v.sortOrder = 100;
    v.autoFocus = true;
    viewPlayerOf(built.root, this.player);
    v.modal = this.modal;
  }

  /** Work out the rows from the player's bindings; new row states (drawn afresh) when their shape changed. */
  private syncRows(built: Built, input: PlayerInput | null): void {
    const rows = syncedRows(input, { actions: this.actions, keyboard: this.keyboard, gamepad: this.gamepad, text: this.text, labelOf: (a) => this.labelOf(a) });
    if (rows.signature !== built.signature) {
      built.signature = rows.signature;
      // Where the focused (else the last focused) cell was, to put focus back near it once the new rows are drawn.
      const was = focusedCell(built.rows) ?? this.lastCell;
      const at = was ? built.rows.findIndex((r) => r.keyboard === was || r.gamepad === was) : -1;
      built.anchor = was && at >= 0 ? { row: at, device: was.device, focused: !!was.button?.focused } : null;
      this.lastCell = null;
      built.rowsGeneration++;
      built.rows = rows.fresh();
    }
    rows.fillInto(built.rows);
    if (!input) this.setStatus(() => fill(this.text.noPlayer, { player: this.player }), true, true);
    else if (this.statusLine.noPlayer) this.setStatus(() => "");
  }

  /** The accessibility rows when the list changed (drawn afresh), and each one's value from the player's settings. */
  private syncSettings(built: Built, input: PlayerInput | null): void {
    const settings = syncedSettings(input ? this : null);
    if (settings.signature !== built.settingsSignature) {
      built.settingsSignature = settings.signature;
      // Focus on a row being removed goes back to the cells.
      if (built.settings.some((r) => [r.toggle, r.decrease, r.increase].some((b) => b?.focused))) built.refocusSettings = true;
      built.settingsGeneration++;
      built.settings = settings.fresh();
    }
    if (input?.player) showSettings(built.settings, input.accessibility, this.text, (a) => this.labelOf(a));
  }

  // --- Input ------------------------------------------------------------------------------------

  /** Every button of the screen with what clicking it does, in tree order: the rows' cells and resets, the accessibility rows', then Unbind, Reset and Save. */
  private targets(built: Built): { button: UIButton; target: Target }[] {
    const out: { button: UIButton; target: Target }[] = [];
    built.rows.forEach((r, row) => {
      for (const cell of [r.keyboard, r.gamepad]) if (cell?.button) out.push({ button: cell.button, target: { kind: "cell", row, cell } });
      if (r.reset) out.push({ button: r.reset, target: { kind: "resetAction", action: r.action } });
    });
    for (const s of built.settings) for (const op of ["toggle", "decrease", "increase"] as const) if (s[op]) out.push({ button: s[op], target: { kind: "setting", row: s, op } });
    for (const [button, kind] of [
      [built.unbind, "unbind"],
      [built.reset, "reset"],
      [built.save, "save"],
    ] as const)
      if (button) out.push({ button, target: { kind } });
    return out;
  }

  private handleInput(built: Built, input: PlayerInput): void {
    // A click, from the pointer or from `submit` on the focused button (navigation records it as a click).
    for (const { button, target } of this.targets(built)) {
      if (!button.clicked) continue;
      this.activate(built, input, target);
      if (this.waiting) return;
    }
    // Delete and Backspace on the focused cell, from the player's own devices.
    const focused = focusedCell(built.rows);
    if (!focused) return;
    for (const e of DeviceEvents.read()) {
      if (Math.abs(e.value) < 0.5 || !UNBIND.has(e.control) || e.device.getData(InputDevice)?.player !== input.index) continue;
      this.unbindCell(input, focused);
      return;
    }
  }

  private activate(built: Built, input: PlayerInput, target: Target): void {
    switch (target.kind) {
      case "unbind": {
        const cell = this.unbindTarget(built);
        if (cell) this.unbindCell(input, cell);
        return;
      }
      case "reset":
        input.resetBindings();
        this.lastConflicts = [];
        this.setStatus(() => this.text.resetDone);
        return;
      case "resetAction": {
        const action = target.action;
        try {
          input.resetBindings(action);
        } catch (err) {
          this.setError(err); // an action no set has (a name in `actions` with no such action)
          return;
        }
        this.lastConflicts = [];
        this.setStatus(() => fill(this.text.resetActionDone, { action: this.labelOf(action) }));
        return;
      }
      case "save": {
        const n = ++this.saving;
        input.saveBindings(this.profile || undefined).then(
          () => n === this.saving && this.setStatus(() => this.text.saved),
          (err: unknown) => {
            console.error("[myco] UIControlMapper: saving the bindings failed:", err);
            if (n === this.saving) this.setStatus(() => this.text.saveFailed, true);
          },
        );
        return;
      }
      case "setting":
        if (input.player) this.changeSetting(built, input, target.row, target.op);
        return;
      case "cell":
        this.rebindCell(built, input, target.row, target.cell);
        return;
    }
  }

  /** Wait for the player's next press for a cell (`PlayerInput.rebind`; an empty cell adds a binding). */
  private rebindCell(built: Built, input: PlayerInput, row: number, c: CellState): void {
    const player = input.player;
    if ((!c.part && !c.adds) || !player) return;
    const action = built.rows[row].action;
    const timeout = this.timeout > 0 ? this.timeout : undefined;
    const listed = commaList(this.cancelControls);
    const cancel = listed.length ? listed : DEFAULT_REBIND_CANCEL;
    try {
      const options = c.part ? { device: c.device, part: c.part, context: c.context ?? undefined } : { device: c.device, add: true };
      input.rebind(action, { ...options, cancel, timeout }).catch(() => {});
    } catch (err) {
      this.setError(err);
      return;
    }
    this.waiting = { action, device: c.device, cell: c, player };
    const t = () => this.text;
    const waitingText = () => (c.chord ? (c.device === "keyboard" ? t().waitingChordKey : t().waitingChordButton) : c.device === "keyboard" ? t().waitingKey : t().waitingButton);
    // The cancel control of the cell's devices names itself (Esc for a key, the back button for a pad), else the first.
    const own = cancel.find((path) => (control(path) ? controlGroup(control(path)!) === c.device : false)) ?? cancel[0];
    const cancelLabel = own ? chordLabel(input, c.device, [own], "") : "";
    this.setStatus(() => fill(waitingText(), { cancel: cancelLabel }));
  }

  /** The binding cell Unbind acts on: the focused one, else the one last focused (null when that's gone). */
  private unbindTarget(built: Built): CellState | null {
    const c = focusedCell(built.rows) ?? this.lastCell;
    return holdsCell(built.rows, c) ? c : null;
  }

  /** Remove a cell's binding (`PlayerInput.unbind`). */
  private unbindCell(input: PlayerInput, cell: CellState): void {
    if (!cell.part) return;
    const action = cell.action;
    try {
      input.unbind(action, { device: cell.device, context: cell.context ?? undefined });
    } catch (err) {
      this.setError(err);
      return;
    }
    this.lastConflicts = [];
    this.setStatus(() => fill(this.text.unbound, { action: this.labelOf(action) }));
  }

  /** Toggle or step a setting, writing the player's accessibility (Save writes it with the bindings). */
  private changeSetting(built: Built, input: PlayerInput, row: SettingState, op: SettingOp): void {
    if (!row.enabled) return;
    input.accessibility = changedSettings(input.accessibility, row, op, this.repeatActions);
    // Shown now, not next frame: the value text follows what was just written.
    this.syncSettings(built, input);
  }

  // --- Focus and drawing ------------------------------------------------------------------------

  /** After new rows are drawn: focus the same row (or the last) in the same column, else the column's first cell that does something. */
  private placeAnchor(built: Built): void {
    const anchor = built.anchor;
    built.anchor = null;
    if (!anchor || !built.rows.length) return;
    const r = built.rows[Math.min(anchor.row, built.rows.length - 1)];
    const same = anchor.device === "keyboard" ? r.keyboard : r.gamepad;
    const cell = same && actsOn(same) ? same : (firstCell(built.rows, anchor.device) ?? firstCell(built.rows));
    this.lastCell = cell;
    if (cell?.button && anchor.focused) cell.button.focused = true;
  }

  /** Put focus back on the cells (the one last focused, else the first) when the button that had it stops taking it. */
  private refocus(built: Built, leaving?: UIButton): void {
    const last = holdsCell(built.rows, this.lastCell) ? this.lastCell : null;
    const cell = last && last.button !== leaving && actsOn(last) ? last : firstCell(built.rows);
    const to = cell?.button && cell.button !== leaving ? cell.button : built.reset;
    if (to) to.focused = true;
  }

  /**
   * Pass the model to the view when it changed and draw it now, then find the rendered buttons. A button that stops
   * being interactable while focused hands focus back to the cells, so a d-pad player isn't left without it.
   */
  private render(built: Built): void {
    const model = viewModel(
      {
        text: this.text,
        keyboard: this.keyboard,
        gamepad: this.gamepad,
        rows: built.rows,
        rowsGeneration: built.rowsGeneration,
        settings: built.settings,
        settingsGeneration: built.settingsGeneration,
        waiting: this.waiting?.cell ?? null,
        status: this.statusLine.text(),
        statusWarning: this.statusLine.warning,
        unbindable: this.unbindTarget(built)?.part != null,
      },
      this,
    );
    const json = JSON.stringify(model);
    if (json === built.shown) return;
    built.shown = json;
    const view = built.view;
    view.props.model = model;
    view._flush();
    const at = (id: string | null) => (id ? (view.query(`#${id}`)?.as(UIButton) ?? null) : null);
    for (const c of cellsOf(built.rows)) c.button = at(c.id);
    for (const r of built.rows) r.reset = at(r.resetId);
    for (const s of built.settings) {
      s.toggle = at(s.ids.toggle);
      s.decrease = at(s.ids.decrease);
      s.increase = at(s.ids.increase);
    }
    built.unbind = at("unbind");
    built.reset = at("reset");
    built.save = at("save");
    for (const [id, nav] of settingsNav(built.settings, "reset")) {
      const b = at(id);
      if (!b) continue;
      const node = (to: string | null) => (to ? (at(to)?.node ?? null) : null);
      b.navUp = node(nav.up);
      b.navDown = node(nav.down);
      b.navLeft = node(nav.left);
      b.navRight = node(nav.right);
    }
    this.placeAnchor(built);
    if (built.refocusSettings) {
      built.refocusSettings = false;
      this.refocus(built);
    }
    const off: (UIButton | null)[] = [];
    for (const c of cellsOf(built.rows)) if (!actsOn(c)) off.push(c.button);
    for (const s of built.settings) if (!s.enabled) off.push(s.decrease, s.increase);
    for (const r of built.rows) if (!r.resettable) off.push(r.reset);
    if (!model.unbind.enabled) off.push(built.unbind);
    for (const b of off) if (b?.focused) this.refocus(built, b);
  }
}

/**
 * ADR 0681: the mapper owns its view's node, so it says whose it is: `ControlledBy { player }` on it, or none (null),
 * leaving the player to the hierarchy. Written only when it changes.
 */
function viewPlayerOf(node: GameObject, player: number | null): void {
  const by = node.getData(ControlledBy);
  if (player === null) {
    if (by) node.removeData(ControlledBy);
  } else if (!by) node.addData(ControlledBy, { player });
  else if (by.player !== player) by.player = player;
}

function cellView(c: CellState): UIControlMapperCell {
  return { action: c.action, device: c.device, label: c.label, icons: [...c.icons], part: c.part, adds: c.adds, chord: c.chord, conflict: c.conflict, button: c.button! };
}

function mappersOf(world: World): UIControlMapper[] {
  return [...live].filter((m) => m.node.isValid && m._world === world);
}

// After the UI's events (so clicks are read the frame scripts see them) and before behaviors' update.
defineBuiltinSystem({ name: "engine.UIControlMapper", group: SimulationSystemGroup, after: ["engine.UIHostEvents", "engine.InputFrame"], before: ["engine.UpdateScripts"], onUpdate: ({ world: w }) => mappersOf(w).forEach((m) => m._frame(w)) });
