// What the Playlist panel and the Inspector do to the open playlist's entries and effects (ADR 0343, 0350, 0517): add a
// sample, remove an entry (with Undo, or asking first when it holds entries), its curves and a Blend entry's weight curve
// in the curve editor, unlink the open playlist in a file that links it, and an effect's automation (the Automate
// button's curve editor and its menu). Each edit is one labelled undo step through the screen's `editOpen` / `editFile`.
import { signal } from "@preact/signals";
import { openCurveEditorDialog } from "../../../editor/widgets/curves/openCurveEditorDialog";
import { SEPARATOR, type MenuEntry } from "../../../editor/widgets/ContextMenu";
import { status } from "../../../editor/state";
import { effectSpec } from "../../../engine/audio/effects/catalogue";
import type { PlaylistBody } from "../../../engine/audio/playlist/types";
import type { EditResult } from "../../../editor/sdk/editResult";
import { toasts } from "../../shell/studioServices";
import { copiedCurves, pasteRefusal } from "./curveClipboard";
import { openCurveEditor, openWeightCurveEditor } from "./curveEditorAdapter";
import { applyEffectAutomationResult, bypassLanes, clearLanes, effectAutomationDialog, lanesOf, pasteLanes } from "./effectAutomation";
import { newPlaylistParameter } from "./newParameter";
import { addEntries, removeEntry, sampleEntry, setAutomation, setEntryUse } from "./playlistEdits";
import { askDelete, removeLinkEntry } from "./playlistFiles";
import { editAt, entryName, playlistTitle, sampleTitle } from "./playlistPaths";
import { allParameters, docFor, editContext, editFile, editOpen, openBody, openName, selectedEntry, target, testValues } from "./playlistsScreen";
import { replaceLinks } from "./structureEdits";

/** Add a sample to the open playlist as a new entry. */
export function addSample(path: string): void {
  editOpen("Add entry", (b) => addEntries(b, [sampleEntry(b, path)], editContext.peek()));
}

/** Add a sample to another playlist file (the Library's Add to). */
export function addSampleTo(playlist: string, sample: string): void {
  editFile(playlist, `Add ${sampleTitle(sample)}`, (r) => editAt(r, [], (b) => addEntries(b, [sampleEntry(b, sample)], editContext.peek())));
}

/**
 * Remove entry `i` of the open playlist: a link loses only the link, an embedded playlist with entries asks first, any
 * other entry goes at once with an Undo toast.
 */
export function removeAt(i: number): void {
  const t = target.peek();
  const b = openBody.peek();
  const e = b?.entries[i];
  if (!t || !b || !e) return;
  if (e.kind === "linked") return removeLinkEntry(t.file, t.indices, i);
  if (e.kind === "embedded" && e.embedded.type !== "clip" && e.embedded.entries.length) return askDelete({ kind: "entry", file: t.file, parent: t.indices, index: i }, entryName(e, i));
  const name = entryName(e, i);
  if (editOpen("Remove entry", (x) => removeEntry(x, i))) {
    selectedEntry.value = null;
    toasts.show({ text: `Removed ${name}.`, undo: () => docFor(t.file)?.undo() });
  }
}

/** Entry `i`'s curves in the shared curve editor (one undo step). */
export function editCurves(i: number): void {
  const e = openBody.peek()?.entries[i];
  if (!e) return;
  openCurveEditor({
    entry: entryName(e, i),
    context: openName.peek(),
    curves: e.curves,
    parameters: allParameters.peek(),
    values: testValues.peek(),
    newParameter: newPlaylistParameter,
    apply: (curves, label) => editOpen(label, (b) => setEntryUse(b, i, { curves })),
  });
}

/** ADR 0350: a Blend entry's weight curve in the shared curve editor (one undo step). */
export function editWeightCurve(i: number): void {
  const e = openBody.peek()?.entries[i];
  if (!e) return;
  openWeightCurveEditor({
    entry: entryName(e, i),
    context: openName.peek(),
    curve: e.weightCurve,
    apply: (curve) => editOpen(curve ? `Weight curve · ${entryName(e, i)}` : `Reset weight curve · ${entryName(e, i)}`, (b) => setEntryUse(b, i, { weightCurve: curve })),
  });
}

/** Unlink the open playlist in `file`: every link to it there becomes a copy of its own (one undo step of that file). */
export function unlinkIn(file: string): void {
  const t = target.peek();
  const body = openBody.peek();
  if (!t || !body || t.indices.length) return;
  editFile(file, `Unlink ${playlistTitle(t.file)} in ${playlistTitle(file)}`, (r) => ({ next: replaceLinks(r, t.file, "unlink", body) }));
}

// --- effect automation -------------------------------------------------------------------------------------------------

/** The body whose effects an Automate button edits: the open playlist's (entry null) or its embedded clip entry's. */
const automationOwner = (b: PlaylistBody, entry: number | null): PlaylistBody | null => {
  if (entry === null) return b;
  const e = b.entries[entry];
  return e?.kind === "embedded" ? e.embedded : null;
};
const editOwner = (entry: number | null, label: string, edit: (x: PlaylistBody) => EditResult<PlaylistBody>) => editOpen(label, (b) => (entry === null ? edit(b) : editAt(b, [entry], edit)));

/** An effect's Automate button (W11.3): its parameters and On in the curve editor, over voice time or a parameter. */
export function automateEffect(effectId: string, entry: number | null): void {
  const b = openBody.peek();
  const owner = b ? automationOwner(b, entry) : null;
  const effect = owner?.effects.find((f) => f.id === effectId);
  if (!owner || !effect) return;
  const dialog = effectAutomationDialog(effect, owner.automation, allParameters.peek(), testValues.peek());
  openCurveEditorDialog(document, {
    ...dialog.spec,
    title: "Effect automation",
    target: effectSpec(effect.type).label,
    context: openName.peek(),
    onCancel: () => {},
    onApply(result) {
      const r = applyEffectAutomationResult(dialog, owner.automation, result);
      if (r) editOwner(entry, r.label, (x) => setAutomation(x, r.automation));
    },
  });
}

/** The Automate button's curve menu, where it was opened (null: closed). */
export const automateMenu = signal<{ effectId: string; entry: number | null; at: { x: number; y: number } } | null>(null);

/**
 * The open Automate menu's title and items: Edit curves…, Copy, Paste, Turn automation off/on, Clear all automation.
 * Null when it's closed or its effect is gone. Tracks the open playlist and the curve clipboard.
 */
export function automateMenuEntries(writable: boolean): { label: string; entries: MenuEntry[] } | null {
  const m = automateMenu.value;
  const b = openBody.value;
  const owner = m && b ? automationOwner(b, m.entry) : null;
  const effect = owner?.effects.find((f) => f.id === m!.effectId);
  if (!m || !owner || !effect) return null;
  const label = effectSpec(effect.type).label;
  const lanes = lanesOf(owner.automation, effect.id);
  const off = lanes.length > 0 && lanes.every((a) => a.bypass);
  const refusal = pasteRefusal("effect");
  return {
    label: `${label} automation`,
    entries: [
      { kind: "group", label: `${label} automation` },
      { id: "edit", label: "Edit curves…", hint: "Click", run: () => automateEffect(effect.id, m.entry) },
      SEPARATOR,
      { id: "copy", label: "Copy curves", disabled: lanes.length === 0, title: lanes.length ? undefined : "No automation to copy", run: () => (copiedCurves.value = { kind: "effect", from: label, curves: { lanes } }) },
      { id: "paste", label: copiedCurves.value && !refusal ? `Paste curves from ${copiedCurves.value.from}` : "Paste curves", disabled: !writable || refusal !== null, title: refusal ?? undefined,
        run: () => {
          const next = pasteLanes(owner.automation, (copiedCurves.peek()!.curves as { lanes: PlaylistBody["automation"] }).lanes, effect);
          if (next) editOwner(m.entry, `Paste curves · ${label}`, (x) => setAutomation(x, next));
          else status.value = { kind: "info", text: `The copied curves don't fit ${label}'s parameters.` };
        } },
      { id: "off", label: off ? "Turn automation on" : "Turn automation off", disabled: !writable || lanes.length === 0, title: lanes.length ? "Keeps the curves; the effect uses its set values" : "No automation yet", run: () => editOwner(m.entry, `${off ? "Automation on" : "Automation off"} · ${label}`, (x) => setAutomation(x, bypassLanes(x.automation, effect.id, !off))) },
      { id: "clear", label: "Clear all automation", danger: true, disabled: !writable || lanes.length === 0, run: () => editOwner(m.entry, `Clear automation · ${label}`, (x) => setAutomation(x, clearLanes(x.automation, effect.id))) },
    ],
  };
}
