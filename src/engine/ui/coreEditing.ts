/**
 * ADR 0515: the editable text (`contentEditable`, ADR 0429) the UI core is editing: its selection, where a press puts
 * the caret, and what it shows (caret or selection rectangles). Not public API.
 */
import type { World } from "../core/World";
import type { UIComponentType, UIText } from "./components";
import { uiEventRecord } from "./events";
import { uiInteractions } from "./interactions";
import { caretAt, indexAt, selectionRects, type RunMeasure, type UIInlineLayout } from "./text/inlineLayout";
import type { UITextEdit } from "./textEntry";
import type { UIInlineEditing } from "./uiCoreTypes";
import { toLocal, type Entry } from "./coreEntries";

/** ADR 0429: an editable text being edited: its selection (`anchor` to `focus`, offsets in its text), the hidden text area's text, what's shown. */
export interface EditState extends UITextEdit {
  readonly entry: Entry;
  anchor: number;
  focus: number;
  text: string;
  /** A press is selecting by dragging. */
  dragging: boolean;
  /** The selection changed here, to be put into the hidden text area. */
  selectionChanged: boolean;
  shown: UIInlineEditing | null;
  shownFor: UIInlineLayout | null;
  shownAnchor: number;
  shownFocus: number;
}

export class UIEditableText {
  /** The editable text being edited. */
  state: EditState | null = null;

  constructor(
    private readonly runWidth: RunMeasure,
    /** True while a component is laid out (a released text gets no `blur`). */
    private readonly live: (c: UIComponentType) => boolean,
    /** The text entry lets go of its hidden text area. */
    private readonly stopTyping: () => void,
  ) {}

  /** The editable text a press on `e` edits: the text it is or is a run of, when that text is editable. */
  editableOf(e: Entry | null): Entry | null {
    let at = e;
    while (at?.inlineIn) at = at.inlineIn;
    return at && at.kind === "text" && (at.comp as UIText).contentEditable && at.run?.runs ? at : null;
  }

  /** The offset in an editable text nearest a canvas UI pixel point. */
  indexAt(e: Entry, ux: number, uy: number): number {
    const laid = e.inline;
    const run = e.run;
    if (!laid || !run?.runs) return 0;
    const [lx, ly] = toLocal(e, ux, uy);
    const inset = laid.inset ?? { x: 0, y: 0 };
    return indexAt(laid, run.runs, lx - e.box.x - inset.x, ly - e.box.y - inset.y, this.runWidth, run.direction);
  }

  /** A press on an editable text: it starts (or goes on) being edited, the caret where the press was (Shift extends the selection). */
  begin(world: World, e: Entry, ux: number, uy: number, extend: boolean): void {
    const index = this.indexAt(e, ux, uy);
    if (this.state && this.state.entry !== e) this.end();
    if (this.state) {
      if (!extend) this.state.anchor = index;
      this.state.focus = index;
      this.state.dragging = true;
      this.state.selectionChanged = true;
      return;
    }
    this.state = { entry: e, anchor: index, focus: index, text: e.run!.text, dragging: true, selectionChanged: true, shown: null, shownFor: null, shownAnchor: -1, shownFocus: -1 };
    uiInteractions(world).emit(uiEventRecord("focus", e.comp));
  }

  /** The editable text stops being edited: `blur` (and `focusout`) on it, and the hidden text area lets go. */
  end(): void {
    const ed = this.state;
    if (!ed) return;
    this.state = null;
    if (this.live(ed.entry.comp)) uiInteractions(ed.entry.comp._world).queue(uiEventRecord("blur", ed.entry.comp));
    this.stopTyping();
  }

  /** Editing ends once its text is gone, hidden, out of a canvas, or no longer an editable text with runs. */
  check(): void {
    const ed = this.state;
    if (ed && (!this.live(ed.entry.comp) || !ed.entry.canvas || !ed.entry.box.visible || !ed.entry.run?.runs || !(ed.entry.comp as UIText).contentEditable)) this.end();
  }

  /** What an editable text being edited shows (the same object while nothing changes), or null for any other element. */
  shownOn(e: Entry): UIInlineEditing | null {
    const ed = this.state;
    if (!ed || ed.entry !== e || !e.inline || !e.run?.runs) return null;
    if (ed.shown && ed.shownFor === e.inline && ed.shownAnchor === ed.anchor && ed.shownFocus === ed.focus) return ed.shown;
    const runs = e.run.runs, laid = e.inline, dir = e.run.direction;
    const a = Math.min(ed.anchor, ed.focus, laid.text.length), b = Math.min(Math.max(ed.anchor, ed.focus), laid.text.length);
    ed.shown = a === b ? { caret: caretAt(laid, runs, a, this.runWidth, dir), selection: [] } : { caret: null, selection: selectionRects(laid, runs, a, b, this.runWidth, dir) };
    ed.shownFor = laid;
    ed.shownAnchor = ed.anchor;
    ed.shownFocus = ed.focus;
    return ed.shown;
  }
}
