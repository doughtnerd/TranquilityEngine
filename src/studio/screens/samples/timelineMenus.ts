// The Sample panel's context menus (spec §4.1.5–4.1.6, ADR 0362 item 4, ADR 0530): a marker's, a loop's, a reserved
// range's (Trim, Pickup, Link, Tail) and a snippet's. Plain functions over a context: the panel passes the edits, the
// commit and what the menus open (the inline editor, the Inspector's note) and plays, and shows what they return.
import { markColourOf } from "../../../engine/audio/markColour";
import type { ReservedRange, SampleEdits, SampleLoop, SampleMarker } from "../../../engine/audio/sample/types";
import { SEPARATOR, tidyEntries, type MenuEntry } from "../../../editor/widgets/ContextMenu";
import {
  convertMarker, deleteMarker, hasFixedName, loopName, MARKER_TYPE_NAMES, MARKER_TYPE_ORDER, removeLoop, resetTrim, setRangeLook, snippets, tapeSnippet, toggleSnippet, updateLoop,
  updateMarker, type SampleEdit,
} from "./sampleEditing";
import { detachMarker, markerDiff, revertLoop, revertMarker } from "./sampleFile";
import { MARKER_PRESETS, RANGE_PRESETS, rangeLook, selectionSpan, snippetMenu, type SampleSelection, type SnippetAction } from "./sampleView";

type At = { readonly x: number; readonly y: number };

/** What the menus read and do. */
export interface TimelineMenuContext {
  /** The edits the panel shows. */
  readonly edits: SampleEdits;
  /** The source's length, seconds. */
  readonly length: number;
  readonly readOnly: boolean;
  /** The custom colours saved in the colour pickers. */
  readonly savedColours: readonly string[];
  /** The edits now (a menu stays open while other edits land). */
  now(): SampleEdits;
  commit(r: SampleEdit): void;
  select(s: SampleSelection): void;
  /** Open the inline editor at `at`; `keep` gets the text kept. */
  editText(at: At, label: string, value: string, keep: (text: string) => void, multiline?: boolean): void;
  /** Select a reserved range and put the caret in its Inspector note. */
  focusRangeNote(range: ReservedRange): void;
  /** A source time as the panel's time display shows it. */
  timeText(t: number): string;
  play(s: SampleSelection): void;
  zoomToSelection(): void;
  addLoopHere(t: number): void;
  saveSnippet(index: number): void;
  closeGap(index: number): void;
}

/** A menu: its accessible label and entries. */
export interface TimelineMenu {
  readonly label: string;
  readonly entries: MenuEntry[];
}

/** A Colour submenu: Default, the presets, the saved custom colours, then Custom colour… */
export function colourMenu(ctx: TimelineMenuContext, current: number | string | undefined, set: (c: number | string | null) => void): MenuEntry[] {
  return [
    { id: "c-default", label: "Default", checked: current === undefined, run: () => set(null) },
    ...MARKER_PRESETS.map((p) => ({ id: `c-${p.name}`, label: p.name, checked: current === p.series, run: () => set(p.series) })),
    ...ctx.savedColours.map((hex) => ({ id: `c-${hex}`, label: hex, checked: current === hex, run: () => set(hex) })),
    SEPARATOR,
    { id: "c-custom", label: "Custom colour…", title: "Pick any colour in the Inspector's colour row", run: () => undefined },
  ];
}

/** Rename marker `m` in the inline editor at `at` under `label` (a cue's says so by default); an empty name is dropped. */
export function renameMarker(ctx: TimelineMenuContext, m: SampleMarker, at: At, label = m.type === "cue" ? "Cue name" : "Name"): void {
  ctx.editText(at, label, m.name, (t) => t.trim() && ctx.commit(updateMarker(ctx.edits, m.id, { name: t.trim() })));
}

export function markerMenu(ctx: TimelineMenuContext, m: SampleMarker, at: At): TimelineMenu {
  const { edits: e, readOnly: ro, length } = ctx;
  const diff = markerDiff(m);
  return {
    label: `${m.name} menu`,
    entries: tidyEntries([
      { kind: "group", label: `${MARKER_TYPE_NAMES[m.type]} · ${hasFixedName(m.type) ? MARKER_TYPE_NAMES[m.type] : m.name}` },
      !hasFixedName(m.type) && { id: "rename", label: m.type === "cue" ? "Rename cue…" : "Rename…", hint: "F2", disabled: ro, run: () => renameMarker(ctx, m, at) },
      { id: "note", label: m.note ? "Edit note…" : "Add note…", disabled: ro, run: () => ctx.editText(at, "Note", m.note ?? "", (t) => ctx.commit(updateMarker(e, m.id, { note: t })), true) },
      { kind: "group", label: "Type" },
      ...MARKER_TYPE_ORDER.map((t) => ({ id: `type-${t}`, label: MARKER_TYPE_NAMES[t], checked: m.type === t, disabled: ro, run: () => ctx.commit(updateMarker(e, m.id, { type: t })) })),
      m.type === "note" && SEPARATOR,
      m.type === "note" && { id: "colour", label: "Colour", disabled: ro, submenu: colourMenu(ctx, m.color, (c) => ctx.commit(updateMarker(e, m.id, { color: c }))), run: () => undefined },
      SEPARATOR,
      m.type === "note" && { id: "convert", label: m.end !== undefined ? "Convert to point" : "Convert to range", disabled: ro, run: () => ctx.commit(convertMarker(e, m.id, length)) },
      { id: "play", label: "Play from here", run: () => ctx.play({ kind: "marker", id: m.id }) },
      m.file && { id: "revert", label: "Revert to file", disabled: ro || diff.length === 0, run: () => ctx.commit(revertMarker(e, m.id)) },
      m.file && { id: "detach", label: "Detach from file", disabled: ro, run: () => ctx.commit(detachMarker(e, m.id)) },
      SEPARATOR,
      { id: "delete", label: "Delete", hint: "Del", danger: true, disabled: ro, run: () => (ctx.commit(deleteMarker(e, m.id)), ctx.select({ kind: "sample" })) },
    ]),
  };
}

const ACTIVE_WORD = { always: "Always", held: "While held", parameter: "Parameter" } as const;
const DIRECTION_WORD = { forward: "Forward", pingPong: "Alternating", backward: "Backward" } as const;
const EXIT_WORD = { finish: "Finish the pass", jump: "Jump now", crossfade: "Crossfade" } as const;

export function loopMenu(ctx: TimelineMenuContext, l: SampleLoop, at: At): TimelineMenu {
  const { edits: e, readOnly: ro } = ctx;
  const set = (patch: Parameters<typeof updateLoop>[2]) => ctx.commit(updateLoop(e, l.id, patch));
  return {
    label: `${loopName(e, l.id)} menu`,
    entries: tidyEntries([
      { kind: "group", label: loopName(e, l.id) },
      { id: "note", label: l.note ? "Edit note…" : "Add note…", disabled: ro, run: () => ctx.editText(at, "Note", l.note ?? "", (t) => set({ note: t }), true) },
      { id: "play", label: "Play loop", run: () => ctx.play({ kind: "loop", id: l.id }) },
      { kind: "group", label: "Active" },
      ...(["always", "held", "parameter"] as const).map((a) => ({ id: a, label: ACTIVE_WORD[a], checked: l.active === a, disabled: ro, run: () => set({ active: a }) })),
      { kind: "group", label: "Repeats" },
      ...[0, 1, 2, 4].map((n) => ({ id: `rep${n}`, label: n === 0 ? "∞ until it stops being active" : `${n} time${n === 1 ? "" : "s"}`, checked: l.count === n, disabled: ro, run: () => set({ count: n }) })),
      { kind: "group", label: "Direction" },
      ...(["forward", "pingPong", "backward"] as const).map((d) => ({ id: d, label: DIRECTION_WORD[d], checked: l.direction === d, disabled: ro, run: () => set({ direction: d }) })),
      l.active !== "always" && { kind: "group", label: "On exit" },
      ...(l.active !== "always"
        ? [
            ...(["finish", "jump", "crossfade"] as const).map((x) => ({ id: `exit-${x}`, label: EXIT_WORD[x], checked: l.exit === x, disabled: ro, run: () => set({ exit: x }) })),
            { id: "reentry", label: "Re-enter if active again", checked: l.reentry === "reenter", disabled: ro, run: () => set({ reentry: l.reentry === "reenter" ? "ignore" : "reenter" }) },
          ]
        : []),
      SEPARATOR,
      l.file && { id: "revert", label: "Revert to file", disabled: ro, run: () => ctx.commit(revertLoop(e, l.id)) },
      { id: "remove", label: "Remove loop", hint: "Del", danger: true, disabled: ro, run: () => (ctx.commit(removeLoop(e, l.id)), ctx.select({ kind: "sample" })) },
    ]),
  };
}

/** ADR 0362 item 4: a reserved range's Colour submenu (its default first) and its note, in the Inspector. */
function rangeLookEntries(ctx: TimelineMenuContext, range: ReservedRange): (MenuEntry | false)[] {
  const ro = ctx.readOnly;
  const look = rangeLook(ctx.edits, range);
  const defaultCss = rangeLook({}, range).css;
  const swatches = [{ name: "Default", color: defaultCss }, ...RANGE_PRESETS];
  return [
    SEPARATOR,
    {
      id: "colour", label: "Colour", disabled: ro, run: () => {},
      submenu: swatches.map((p) => ({ id: `colour-${p.name}`, label: p.name, checked: look.css === p.color, run: () => void ctx.commit(setRangeLook(ctx.now(), range, { colour: p.color === defaultCss ? null : markColourOf(p.color) })) })),
    },
    { id: "note", label: look.note ? "Edit note…" : "Add note…", disabled: ro, run: () => ctx.focusRangeNote(range) },
    look.note !== undefined && { id: "clearNote", label: "Clear note", disabled: ro, run: () => ctx.commit(setRangeLook(ctx.now(), range, { note: "" })) },
  ];
}

const RESERVED_NAME = { trim: "Trim", pickup: "Pickup", link: "Link", tail: "Tail" } as const;

/** Trim, Pickup, Link and Tail (reserved ranges): what they can do. */
export function reservedMenu(ctx: TimelineMenuContext, s: SampleSelection): TimelineMenu {
  const { edits: e, readOnly: ro } = ctx;
  const name = RESERVED_NAME[s.kind as keyof typeof RESERVED_NAME] ?? "Range";
  const span = selectionSpan(s, e, ctx.length);
  return {
    label: `${name} menu`,
    entries: tidyEntries([
      { kind: "group", label: name },
      { id: "play", label: `Play ${name.toLowerCase()}`, run: () => ctx.play(s) },
      { id: "zoom", label: `Zoom to the ${name.toLowerCase()}`, hint: "Z", run: () => ctx.zoomToSelection() },
      s.kind === "trim" && { id: "reset", label: "Reset to the whole file", disabled: ro || !e.trim, run: () => ctx.commit(resetTrim(e)) },
      s.kind !== "trim" && span && { id: "loop", label: "Add a loop here", disabled: ro, run: () => ctx.addLoopHere((span.start + span.end) / 2) },
      ...(s.kind === "trim" || s.kind === "pickup" || s.kind === "tail" ? rangeLookEntries(ctx, s.kind) : []),
    ]),
  };
}

/** Snippet `index`'s menu: Save as…, Tape left / right, Delete (toggle), Close gap; each refused one says why. */
export function snippetMenuOf(ctx: TimelineMenuContext, index: number): TimelineMenu {
  const { edits: e, readOnly: ro, length } = ctx;
  const run: Record<SnippetAction, () => void> = {
    save: () => ctx.saveSnippet(index),
    tapeLeft: () => ctx.commit(tapeSnippet(e, index, "left", length)),
    tapeRight: () => ctx.commit(tapeSnippet(e, index, "right", length)),
    toggle: () => ctx.commit(toggleSnippet(e, index, length)),
    closeGap: () => ctx.closeGap(index),
  };
  const s = snippets(e, length).find((y) => y.index === index);
  const items: MenuEntry[] = snippetMenu(e, length, index).map((item) => ({
    id: item.id,
    label: item.label,
    hint: item.id === "toggle" ? "Del" : undefined,
    disabled: ro || item.refused !== null,
    title: item.refused ?? undefined,
    danger: item.danger,
    run: run[item.id],
  }));
  const caption = s ? `${s.name} · ${ctx.timeText(s.start)} – ${ctx.timeText(s.end)}` : `Snippet ${index}`;
  return { label: `Snippet ${index} menu`, entries: tidyEntries([{ kind: "group", label: caption }, items[0], SEPARATOR, items[1], items[2], SEPARATOR, items[3], items[4]]) };
}
