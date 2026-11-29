// The Input dialog (ADR 0433): every action set and context of the project in one place, opened from File › Input…
// or by opening an `.actions.json` or `.input.json` file. The left list has the sets (asset sets editable, code sets
// read-only) and the contexts, each A to Z, with + to add: a new entry stays at the end, its name selected for typing,
// until the name is committed. Right-click or F2 on an entry: Rename in place, Duplicate, Copy id, Delete (code sets and
// the default context can't be renamed or deleted). The right pane shows the selected set (`ActionSetView`) or context
// (`ContextView`) and lays out by its own width, so it stays readable with History open.
//
// Every edit is one step of one history across the files it touches (`InputDialogHistory`), written at once: Undo,
// Redo and History in the header, Ctrl+Z / Ctrl+Shift+Z while the dialog has focus (it registers as the active
// history). Writing a file goes through the project, which tells `Assets.notifyChanged`, so a playing World picks the
// change up; the footer says Saving…, Saved, or Live (saved and applied to Play). Making, naming and deleting a set or
// context are steps of the same history (`inputDialogFiles.ts`), with a set's `input.actionSets` entry in the same
// step; Delete asks nothing and shows a toast whose Undo brings the file (and its entry) back. Mapping cards fold to
// their heads; the folds last while the dialog is open.
import { useMemo, useRef, useState } from "preact/hooks";
import { Input } from "../../../engine/input/Input";
import { usePanelHistory, type UndoHistory } from "../../panelHistory";
import { contextUsersIn, inputDialogEdits, inputDialogHistoryOf, inputDialogView, keyOfSet } from "../../inputDialogEdits";
import { DEFAULT_CONTEXT_PATH } from "../../inputDialogModel";
import type { EditorProject } from "../../projects";
import { currentProject, docVersion, playState } from "../../state";
import { UndoTree } from "../../widgets/undoTree/UndoTree";
import { ContextMenu, type MenuEntry } from "../../widgets/ContextMenu";
import { inputDialog } from "../../dialogState";
import { UndoToasts, createToastQueue } from "../../widgets/UndoToast";
import { ActionSetView } from "./ActionSetView";
import { ContextView } from "./ContextView";
import { ListEntry } from "./InputListEntry";
import { inputDialogRename } from "../../inputDialogIntent";
import "./inputDialog.css";

const NO_FOLDS: ReadonlySet<number> = new Set();

/** A key per project, so another project's dialog starts afresh. */
const projectKeys = new WeakMap<EditorProject, number>();
let projectCount = 0;

/** What the dialog showed last, for File › Input… (which asks for no file). */
let lastShown = "";

export function InputDialog() {
  const request = inputDialog.value;
  const project = currentProject.value;
  if (request === null || !project) return null;
  let key = projectKeys.get(project);
  if (key === undefined) projectKeys.set(project, (key = ++projectCount));
  return <InputDialogBody key={key} project={project} request={request} />;
}

function InputDialogBody(props: { project: EditorProject; request: string }) {
  const { project } = props;
  docVersion.value; // files, scripts and scenes change with it
  const history = inputDialogHistoryOf(project);
  history.version.value;
  const root = useRef<HTMLDivElement>(null);
  const toasts = useMemo(() => createToastQueue(), []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [menu, setMenu] = useState<{ key: string; at: { x: number; y: number } | Element } | null>(null);
  const [focusMapping, setFocusMapping] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** The mapping cards folded to their heads, by context path: kept while the dialog is open. */
  const [folds, setFolds] = useState<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  const readOnly = !project.canSave;
  const dialogView = inputDialogView(project, history);
  const { sets, contexts, infos, scripts, mapped, pickerSets, ids } = dialogView;

  // --- selection -----------------------------------------------------------------------------------
  const [selected, setSelected] = useState(() => props.request || lastShown || DEFAULT_CONTEXT_PATH);
  const lastRequest = useRef(props.request);
  if (props.request !== lastRequest.current) {
    lastRequest.current = props.request;
    if (props.request && props.request !== selected) setSelected(props.request);
  }
  const renaming = inputDialogRename.value;
  const selectedSet = sets.find((s) => keyOfSet(s) === selected);
  const selectedContext = contexts.find((c) => c.path === selected);
  const shown = selectedSet ?? selectedContext ?? contexts.find((c) => c.isDefault) ?? contexts[0] ?? sets[0];
  const shownKey = shown ? ("isDefault" in shown ? shown.path : keyOfSet(shown)) : "";
  lastShown = shownKey;
  const select = (key: string, mapping: number | null = null) => {
    setSelected(key);
    setFocusMapping(mapping);
    setMessage(null);
  };

  // --- history ---------------------------------------------------------------------------------------
  const moved = (result: ReturnType<typeof history.go>, verb: string) => {
    if (!result && verb) setMessage(`Couldn't ${verb}: a file changed outside the dialog since that step.`);
  };
  /** A toast whose Undo takes back the step `seq`, if it's still the current one. */
  const undoToast = (text: string, seq: number | null) => {
    if (seq === null) return;
    toasts.show({ text, undo: () => (history.current === seq ? moved(history.undo(), "undo") : setMessage("Later edits came after that one; use History to go back.")) });
  };
  const panelHistory = useMemo<UndoHistory>(
    () => ({
      name: "Input",
      get canUndo() {
        return !readOnly && history.canUndo;
      },
      get canRedo() {
        return !readOnly && history.canRedo;
      },
      get undoLabel() {
        return history.undoLabel;
      },
      get redoLabel() {
        return history.redoLabel;
      },
      undo: () => moved(history.undo(), "undo"),
      redo: () => moved(history.redo(), "redo"),
      back: () => moved(history.go("back"), "step back"),
      forward: () => moved(history.go("forward"), "step forward"),
      tree: {
        get states() {
          return history.states;
        },
        get current() {
          return history.current;
        },
        get saved() {
          return history.saved;
        },
        jumpTo: (seq) => moved(history.go(seq), "go there"),
        version: history.version,
      },
    }),
    [history, readOnly],
  );
  usePanelHistory(root, panelHistory);

  const edits = inputDialogEdits(project, history, dialogView, { say: setMessage, toast: undoToast, select, shownKey, renaming });
  const { editSet, editContext, rename, canRename } = edits;
  const [editing, setEditing] = useState<string | null>(null);
  const copyId = (key: string) => {
    const set = sets.find((s) => keyOfSet(s) === key);
    const text = set ? set.id : key;
    void navigator.clipboard?.writeText(text).then(
      () => toasts.show({ text: `Copied ${text}` }),
      () => setMessage(`Couldn't copy ${text}.`),
    );
  };
  const menuEntries = (key: string): MenuEntry[] => {
    const fixed = !canRename(key);
    const why = edits.whyFixed(key);
    return [
      { id: "rename", label: "Rename", hint: "F2", disabled: fixed, title: fixed ? why : undefined, run: () => setEditing(key) },
      { id: "duplicate", label: "Duplicate", disabled: readOnly, run: () => edits.duplicate(key) },
      { id: "copy", label: sets.some((s) => keyOfSet(s) === key) ? "Copy id" : "Copy path", run: () => copyId(key) },
      { id: "delete", label: "Delete", danger: true, disabled: fixed, title: fixed ? why : undefined, run: () => edits.remove(key) },
    ];
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const inField = !!(e.target as HTMLElement).closest("input, select, textarea");
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (inField) (e.target as HTMLElement).blur();
      else inputDialog.value = null;
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key ?? "").toLowerCase();
    // Undo and redo go on to the editor's shortcuts, which act on this dialog's history (registered above).
    if (mod && (key === "z" || key === "y")) return;
    e.stopPropagation(); // keep the editor's other shortcuts away from the scene
    // While the game plays, a plain key (not typed into a field, no Ctrl, Cmd or Alt) also reaches it, so a mapping's
    // live values can be watched with the dialog open (ADR 0433). The key's release bubbles to the game as usual.
    if (playState.value === "playing" && !inField && !mod && !e.altKey && !e.repeat && typeof e.key === "string") Input.inject.keyDown(e.key);
  };

  // --- what the right pane shows ----------------------------------------------------------------------------------
  const users = useMemo(() => (selectedContext ? contextUsersIn(project, selectedContext) : []), [selectedContext?.path, selectedContext?.spec.name, docVersion.value]);
  let view = null;
  if (shown && "isDefault" in shown) {
    view = (
      <ContextView
        key={shown.path}
        entry={shown}
        sets={infos}
        pickerSets={pickerSets}
        project={project.root ?? `bundled:${project.name}`}
        scripts={shown.isDefault ? scripts : []}
        users={users}
        projectReadOnly={readOnly}
        focus={focusMapping}
        folded={folds.get(shown.path) ?? NO_FOLDS}
        onFold={(i, f) => {
          const next = new Set(folds.get(shown.path));
          if (f) next.add(i);
          else next.delete(i);
          setFolds(new Map(folds).set(shown.path, next));
        }}
        onFocused={() => setFocusMapping(null)}
        onEdit={(next, label) => editContext(shown.path, next, label)}
        onRename={(name) => rename(shown.path, name)}
        onRemoveMapping={(i) => edits.removeMapping(shown, i)}
        onCreateAction={(set, name, i) => edits.createActionFor(shown, set, name, i)}
        onNewSet={(name, i) => edits.newSetFor(shown, name, i)}
      />
    );
  } else if (shown) {
    const ops = shown.spec ? edits.setOps(shown) : null;
    view = (
      <ActionSetView
        key={keyOfSet(shown)}
        entry={shown}
        ids={ids}
        mapped={mapped}
        projectReadOnly={readOnly}
        onEdit={(next, label) => editSet(shown, next, label)}
        onRenameSet={(id) => ops?.renameSet(id)}
        onAddAction={() => ops?.addAction()}
        onRenameAction={(from, to) => ops?.renameAction(from, to)}
        onRetype={(name, to) => ops?.retype(name, to)}
        onRemoveAction={(name) => ops?.removeAction(name)}
        onMapInDefault={(name) => edits.mapInDefaultContext(shown, name)}
        onJump={(path, index) => select(path, index >= 0 ? index : null)}
      />
    );
  }

  const status = history.failed.value ?? (history.saving.value ? "Saving…" : playState.value !== "edit" ? "Live: saved and applied to Play" : "Saved");
  const atEnd = <T,>(list: T[], key: (t: T) => string) => [...list.filter((t) => key(t) !== renaming), ...list.filter((t) => key(t) === renaming)];
  const entry = (key: string, label: string, meta: string, flags: { clash?: boolean; readOnly?: boolean }) => (
    <ListEntry
      key={key}
      label={label}
      meta={meta}
      clash={flags.clash}
      readOnlyEntry={flags.readOnly}
      selected={key === shownKey}
      editing={key === renaming || key === editing}
      canRename={canRename(key)}
      onSelect={() => select(key)}
      onMenu={(at) => setMenu({ key, at })}
      onEdit={() => canRename(key) && setEditing(key)}
      onCommit={(name) => {
        setEditing(null);
        if (name) rename(key, name);
        else if (key === renaming) inputDialogRename.value = null;
      }}
    />
  );
  return (
    <div class="dialog-backdrop input-dialog-backdrop">
      <div ref={root} class="input-dialog" role="dialog" aria-modal="true" aria-label="Input" tabIndex={-1} onKeyDown={onKeyDown}>
        <header class="input-dialog-head">
          <h2>Input</h2>
          <span class="input-dialog-project">{project.name}</span>
          <span class="input-dialog-spacer" />
          <span class="input-dialog-history" role="group" aria-label="History">
            <button aria-label="Undo" title={history.undoLabel ? `Undo ${history.undoLabel} (Ctrl+Z)` : "Nothing to undo"} disabled={!panelHistory.canUndo} onClick={panelHistory.undo}>
              ↶
            </button>
            <button aria-label="Redo" title={history.redoLabel ? `Redo ${history.redoLabel} (Ctrl+Shift+Z)` : "Nothing to redo"} disabled={!panelHistory.canRedo} onClick={panelHistory.redo}>
              ↷
            </button>
            <button aria-pressed={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
              History
            </button>
          </span>
          <button class="input-dialog-close" aria-label="Close" title="Close (Esc)" onClick={() => (inputDialog.value = null)}>
            ×
          </button>
        </header>
        <div class="input-dialog-body">
          <nav class="input-dialog-list" aria-label="Action sets and contexts">
            <div class="input-list-head">
              <h3>Action sets</h3>
              <button aria-label="New action set" title="New action set" disabled={readOnly} onClick={edits.addSet}>
                +
              </button>
            </div>
            <ul role="list" aria-label="Action sets">
              {atEnd(sets, keyOfSet).map((s) => entry(keyOfSet(s), s.id, s.source === "code" ? "read-only" : String(s.actions.length), { clash: s.clash, readOnly: s.source === "code" }))}
            </ul>
            <div class="input-list-head">
              <h3>Contexts</h3>
              <button aria-label="New context" title="New context" disabled={readOnly} onClick={edits.addContext}>
                +
              </button>
            </div>
            <ul role="list" aria-label="Contexts">
              {atEnd(contexts, (c) => c.path).map((c) => entry(c.path, c.name, c.isDefault ? "fallback" : String(c.spec.mappings.length), {}))}
            </ul>
          </nav>
          <main class="input-dialog-main">{view ?? <p class="input-note">Nothing to show yet.</p>}</main>
          {historyOpen && (
            <aside class="input-dialog-tree history-panel" aria-label="Edit history">
              <UndoTree states={history.states} current={history.current} marked={history.saved} markLabel="saved" label="Edit history of the Input dialog" onPick={(seq) => panelHistory.tree!.jumpTo(seq)} />
            </aside>
          )}
        </div>
        <footer class="input-dialog-foot">
          <span class={`input-dialog-status${history.failed.value ? " failed" : ""}`} role="status">
            {message ?? status}
          </span>
          <button onClick={() => (inputDialog.value = null)}>Close</button>
        </footer>
        <UndoToasts queue={toasts} />
        {menu && <ContextMenu entries={menuEntries(menu.key)} at={menu.at} label="Entry menu" onClose={() => setMenu(null)} />}
      </div>
    </div>
  );
}
