// What the Input dialog (ADR 0433, 0533) reads and does, apart from drawing it: its history per project, its view of the
// project's sets and contexts as the dialog's edits leave them (queued writes included), and every edit as one step of
// that history: set and action edits (with the contexts they touch), context edits, making, naming, duplicating and
// deleting set and context files. The dialog (`ui/input/InputDialog.tsx`) renders and passes in what it shows the user
// through (`InputDialogUi`): messages, undo toasts and the selection.
import { inputActionSets, type InputActionSetInfo } from "../engine/editor";
import { ACTION_SET_EXTENSION, type ActionSetFile } from "../engine/input/actionAssets";
import type { ActionKind } from "../engine/input/actions";
import type { InputContextSpec } from "../engine/input/contextTypes";
import type { NodeEntry, SceneFile } from "../engine/scene/SceneLoader";
import { actionSetFileName } from "./actionSetCreate";
import { addAction, formatActionSet, freeActionName, newActionSet, parseActionSet, removeAction, renameAction, setActionType, setSetId, whyNotSetId } from "./actionSetModel";
import { openScenePaths, whyNotDeletableAsset } from "./assetDelete";
import { assetDocumentsDeleted } from "./assetDocuments";
import { codeBuffersDeleted } from "./code/codeBuffers";
import { freeFilePathAmong } from "./freePath";
import { INPUT_CONTEXT_EXTENSION } from "./inputContextKind";
import { actionRefFor, emptyInputContext, formatInputContext, parseInputContext, typeForMapping } from "./inputContextModel";
import { deleteFileEdits, makeFileEdits, moveFileEdits, type DialogFiles } from "./inputDialogFiles";
import { InputDialogHistory, type FileEdit } from "./inputDialogHistory";
import { inputDialogRename } from "./inputDialogIntent";
import {
  DEFAULT_CONTEXT_PATH,
  contextEntries,
  contextUsers,
  freeSetId,
  mapInDefault,
  mappedIn,
  renameInContexts,
  renameSetInContexts,
  retypeInContexts,
  scriptMappings,
  setEntries,
  setInfos,
  type ContextChange,
  type ContextEntry,
  type ContextUser,
  type MappedIn,
  type SetEntry,
} from "./inputDialogModel";
import { isSceneFile } from "./projectPath";
import type { EditorProject } from "./projects";
import { docVersion, openScene } from "./state";

/** Each project's dialog history: kept while the project is open, across closing and opening the dialog. */
const histories = new WeakMap<EditorProject, InputDialogHistory>();

/** The dialog's history for `project` (made on first use): writes and deletes go through the project. */
export function inputDialogHistoryOf(project: EditorProject): InputDialogHistory {
  let h = histories.get(project);
  if (!h) {
    h = new InputDialogHistory({
      read: (p) => project.textOf(p),
      write: async (p, t) => {
        const made = !project.files.includes(p);
        await project.writeText(p, t);
        if (made) docVersion.value++; // the Assets panel lists it
      },
      remove: async (p) => {
        await project.deleteFile(p);
        codeBuffersDeleted([p]); // a Code panel tab on it closes
        docVersion.value++;
        await assetDocumentsDeleted([p]);
      },
    });
    histories.set(project, h);
  }
  return h;
}

const codeKey = (id: string) => `code:${id}`;
/** A set's key in the dialog's list: its file, or `code:<id>` for a set a script defines. */
export const keyOfSet = (s: SetEntry): string => s.path ?? codeKey(s.id);

/** The project's sets and contexts as the dialog's edits leave them (a file being made is listed, one being deleted isn't). */
export interface InputDialogView {
  readonly files: string[];
  readonly dialogFiles: DialogFiles;
  readonly sets: SetEntry[];
  readonly contexts: ContextEntry[];
  readonly infos: InputActionSetInfo[];
  readonly scripts: ReturnType<typeof scriptMappings>;
  readonly mapped: Map<string, MappedIn[]>;
  /** The sets the action picker offers: their ids, whether they're editable, their actions. */
  readonly pickerSets: { id: string; editable: boolean; actions: InputActionSetInfo["actions"] }[];
  /** The ids of the asset sets (the ones a rename must not take). */
  readonly ids: string[];
}

export function inputDialogView(project: EditorProject, history: InputDialogHistory): InputDialogView {
  const files = history.files(project.files);
  const readJson = (path: string): unknown => {
    const text = history.text(path);
    if (text === undefined) return project.assets.get(path);
    try {
      return JSON.parse(text);
    } catch {
      return project.assets.get(path);
    }
  };
  const engineSets = inputActionSets();
  const assetSets = files.filter((f) => f.endsWith(ACTION_SET_EXTENSION)).map((path) => ({ path, spec: parseActionSet(readJson(path), path).value }));
  const contexts = contextEntries(files.filter((f) => f.endsWith(INPUT_CONTEXT_EXTENSION)).map((path) => ({ path, spec: parseInputContext(readJson(path), path).value })));
  const sets = setEntries(assetSets, engineSets);
  const infos = setInfos(sets);
  const scripts = scriptMappings(engineSets);
  return {
    files,
    dialogFiles: { text: (p) => history.text(p), files },
    sets,
    contexts,
    infos,
    scripts,
    mapped: mappedIn(contexts, infos, scripts),
    pickerSets: infos.map((s) => ({ id: s.id, editable: s.source === "asset", actions: s.actions })),
    ids: sets.filter((s) => s.source === "asset").map((s) => s.id),
  };
}

/** Where new set and context files go: `input/` when the project has it (it always should: the default context is there). */
const folderFor = (project: EditorProject) => (project.folders.includes("input") ? "input" : "");

/** The project's scenes and prefabs as their nodes, the open scene as edited. */
function sceneFiles(project: EditorProject): { path: string; nodes: readonly NodeEntry[] }[] {
  const open = openScene.peek();
  return project.files
    .filter(isSceneFile)
    .flatMap((path) => {
      const file = path === open?.path ? open.doc.toJSON() : (project.assets.get(path) as SceneFile | undefined);
      return file && Array.isArray(file.nodes) ? [{ path, nodes: file.nodes }] : [];
    });
}

/** The nodes whose InputContext names `context`, in the project's scenes and prefabs (the open scene as edited). */
export const contextUsersIn = (project: EditorProject, context: ContextEntry): ContextUser[] => contextUsers(context, sceneFiles(project));

/** What the edits show the user through, and what the dialog shows now. */
export interface InputDialogUi {
  /** Say why something couldn't be done (null clears the message). */
  say(message: string | null): void;
  /** A toast whose Undo takes back step `seq` (none for null: nothing was recorded). */
  toast(text: string, seq: number | null): void;
  /** Show an entry, and focus one of a context's mappings. */
  select(key: string, mapping?: number | null): void;
  /** The entry shown now. */
  readonly shownKey: string;
  /** The new entry whose name is being typed (`inputDialogRename`), or null. */
  readonly renaming: string | null;
}

/** One set's edits (an asset set's: `entry.spec` is set). */
export interface SetOps {
  renameSet(id: string): void;
  addAction(): void;
  renameAction(from: string, to: string): void;
  retype(name: string, to: ActionKind): void;
  removeAction(name: string): void;
}

export interface InputDialogEdits {
  /** A set's whole file replaced (an edit the set view made), with the contexts it touched; the step's number, or null. */
  editSet(entry: SetEntry, next: ActionSetFile, label: string, changes?: readonly ContextChange[]): number | null;
  /** A context's whole file replaced; the step's number, or null. */
  editContext(path: string, next: InputContextSpec, label: string): number | null;
  setOps(entry: SetEntry): SetOps;
  /** Map one of a set's actions in the default context, and show that mapping. */
  mapInDefaultContext(entry: SetEntry, name: string): void;
  /** Remove one of a context's mappings (undoable from its toast). */
  removeMapping(context: ContextEntry, index: number): void;
  /** Add action `name` to asset set `set`, for a context's mapping `index`, which then names it. */
  createActionFor(context: ContextEntry, set: string, name: string, index: number): void;
  /** Make a new set holding action `name`, for a context's mapping `index`, which then names it. */
  newSetFor(context: ContextEntry, name: string, index: number): void;
  addSet(): void;
  addContext(): void;
  /** Rename an entry (a new entry's first name commits it: written and moved to a file named after it). */
  rename(key: string, name: string): void;
  duplicate(key: string): void;
  /** Delete a set or context file (and a set's `input.actionSets` entry) as one step, undoable from its toast. */
  remove(key: string): void;
  /** Whether an entry can be renamed and deleted (asset sets, contexts but the default; nothing while read-only). */
  canRename(key: string): boolean;
  /** Why an entry can't be renamed or deleted. */
  whyFixed(key: string): string;
}

export function inputDialogEdits(project: EditorProject, history: InputDialogHistory, view: InputDialogView, ui: InputDialogUi): InputDialogEdits {
  const { files, dialogFiles, sets, contexts, infos, ids } = view;
  const readOnly = !project.canSave;
  const textOf = (path: string) => history.text(path) ?? "";
  const record = (label: string, writes: readonly { path: string; text: string }[], fileEdits: readonly FileEdit[] = []): number | null => {
    if (readOnly) return null;
    ui.say(null);
    return history.record(label, [...fileEdits, ...writes.map((w) => ({ path: w.path, before: textOf(w.path), after: w.text }))]) ? history.current : null;
  };
  const contextWrites = (changes: readonly ContextChange[]) => changes.map((c) => ({ path: c.path, text: formatInputContext(c.spec) }));
  const editSet = (entry: SetEntry, next: ActionSetFile, label: string, changes: readonly ContextChange[] = []) =>
    entry.path ? record(label, [{ path: entry.path, text: formatActionSet(next) }, ...contextWrites(changes)]) : null;
  const editContext = (path: string, next: InputContextSpec, label: string) => record(label, [{ path, text: formatInputContext(next) }]);
  /** A free id for a new set, among every set the dialog lists (its queued files and renames included). */
  const newSetId = (base?: string) => freeSetId(sets.map((s) => s.id), base);
  /** A free path for a new set file named after `id`, in the folder new files go in. */
  const setPath = (id: string) => freeFilePathAmong(files, folderFor(project), actionSetFileName(id).slice(0, -ACTION_SET_EXTENSION.length), ACTION_SET_EXTENSION);
  const contextPath = (name: string) => freeFilePathAmong(files, folderFor(project), name, INPUT_CONTEXT_EXTENSION);

  const setOps = (entry: SetEntry): SetOps => {
    const spec = entry.spec!;
    return {
      renameSet: (id) => {
        if (id === entry.id) return;
        editSet(entry, setSetId(spec, id), `Rename ${entry.id} to ${id}`, renameSetInContexts(contexts, entry.id, id));
      },
      addAction: () => {
        const name = freeActionName(spec);
        editSet(entry, addAction(spec, name, "button"), `Add action ${name}`);
      },
      renameAction: (from, to) => editSet(entry, renameAction(spec, from, to), `Rename ${from} to ${to}`, renameInContexts(contexts, { set: entry.id, name: from }, to, infos)),
      retype: (name, to) => {
        const from = spec.actions.find((a) => a.name === name)?.type;
        if (!from || from === to) return;
        const changes = retypeInContexts(contexts, { set: entry.id, name }, from, to, infos);
        const seq = editSet(entry, setActionType(spec, name, to), `Change ${name} to ${to}`, changes);
        const notes = changes.flatMap((c) => c.notes);
        if (seq !== null) ui.toast(notes.length ? `Changed ${name} to ${to}. ${notes.join(" ")}` : `Changed ${name} to ${to}; its mappings needed no change.`, seq);
      },
      removeAction: (name) => ui.toast(`Removed ${name}`, editSet(entry, removeAction(spec, name), `Remove action ${name}`)),
    };
  };

  /** Make a file as a step of the history, then show it with its name selected for typing. */
  const addFile = (label: string, path: string, text: string) => {
    if (record(label, [], makeFileEdits(dialogFiles, path, text)) === null) return;
    inputDialogRename.value = path;
    ui.select(path);
  };
  /** A new entry's name committed: one step that writes the name and moves the file to a name after it (when that's free). */
  const commitNew = (key: string, name: string) => {
    inputDialogRename.value = null;
    const set = sets.find((s) => s.path === key);
    const context = contexts.find((c) => c.path === key);
    const folder = key.includes("/") ? key.slice(0, key.lastIndexOf("/") + 1) : "";
    const named = (fileName: string) => (/[\\/:*?"<>|]/.test(name) ? key : folder + fileName);
    let to = key;
    if (set?.spec && name !== set.id) {
      to = named(actionSetFileName(name));
      record(`Name ${name}`, [], moveFileEdits(dialogFiles, key, to, formatActionSet(setSetId(set.spec, name))));
    } else if (context && name !== context.spec.name) {
      to = named(`${name}${INPUT_CONTEXT_EXTENSION}`);
      record(`Name ${name}`, [], moveFileEdits(dialogFiles, key, to, formatInputContext({ ...context.spec, name })));
    }
    if (history.text(to) !== undefined) ui.select(to);
  };
  const canRename = (key: string) => !readOnly && (sets.some((s) => s.path === key) || contexts.some((c) => c.path === key && !c.isDefault));

  return {
    editSet,
    editContext,
    setOps,
    mapInDefaultContext(entry, name) {
      const def = contexts.find((c) => c.isDefault);
      if (!def) return ui.say(`There's no ${DEFAULT_CONTEXT_PATH} to map it in.`);
      if (editContext(def.path, mapInDefault(def.spec, actionRefFor(entry.id, name, infos)), `Map ${name} in default`) !== null) ui.select(def.path, def.spec.mappings.length);
    },
    removeMapping(context, index) {
      ui.toast(`Removed mapping ${index + 1}`, editContext(context.path, { ...context.spec, mappings: context.spec.mappings.filter((_, j) => j !== index) }, "Remove Mapping"));
    },
    createActionFor(context, set, name, index) {
      const target = sets.find((s) => s.id === set && s.source === "asset" && s.spec && s.path);
      const m = context.spec.mappings[index];
      if (!target || !m) return;
      const type = typeForMapping(m);
      const shared = infos.some((s) => s.id !== set && s.actions.some((a) => a.name === name));
      const mappings = context.spec.mappings.map((x, i) => (i === index ? { ...x, action: shared ? `${set}:${name}` : name } : x));
      const seq = record(`Add action ${name}`, [
        { path: target.path!, text: formatActionSet(addAction(target.spec!, name, type)) },
        { path: context.path, text: formatInputContext({ ...context.spec, mappings }) },
      ]);
      ui.toast(`Added ${name} (${type}) to ${target.path}`, seq);
    },
    newSetFor(context, name, index) {
      const m = context.spec.mappings[index];
      if (!m || readOnly) return;
      const id = newSetId();
      const path = setPath(id);
      const mappings = context.spec.mappings.map((x, i) => (i === index ? { ...x, action: name } : x));
      const seq = record(`New set ${id} with ${name}`, [{ path: context.path, text: formatInputContext({ ...context.spec, mappings }) }], makeFileEdits(dialogFiles, path, formatActionSet({ id, actions: [{ name, type: typeForMapping(m) }] })));
      ui.toast(`Made ${path} with ${name}; rename the set from the list.`, seq);
    },
    addSet() {
      const id = newSetId();
      addFile(`New action set ${id}`, setPath(id), formatActionSet(newActionSet(id)));
    },
    addContext() {
      const value = emptyInputContext();
      addFile("New context", contextPath(value.name), formatInputContext(value));
    },
    rename(key, name) {
      const set = sets.find((s) => s.path === key);
      const why = set && name !== set.id ? whyNotSetId(name, ids) : null;
      if (why) {
        if (key === ui.renaming) inputDialogRename.value = null;
        return ui.say(`Can't rename ${set!.id} to ${name}: ${why}`);
      }
      if (key === ui.renaming) return commitNew(key, name);
      if (set) return setOps(set).renameSet(name);
      const context = contexts.find((c) => c.path === key);
      if (context && !context.isDefault && name !== context.spec.name) editContext(key, { ...context.spec, name }, `Rename ${context.name} to ${name}`);
    },
    duplicate(key) {
      const set = sets.find((s) => keyOfSet(s) === key);
      const context = contexts.find((c) => c.path === key);
      let made: { path: string; text: string; label: string } | null = null;
      if (set) {
        const actions = set.spec?.actions ?? set.actions.map((a) => ({ name: a.name, type: a.kind, ...(a.consume !== undefined ? { consume: a.consume } : {}) }));
        const id = newSetId(`${set.id}Copy`);
        made = { path: setPath(id), text: formatActionSet({ ...(set.spec ?? {}), id, actions }), label: `Duplicate ${set.id}` };
      } else if (context) {
        const name = `${context.name} copy`;
        made = { path: contextPath(name), text: formatInputContext({ ...context.spec, name }), label: `Duplicate ${context.name}` };
      }
      if (made && record(made.label, [], makeFileEdits(dialogFiles, made.path, made.text)) !== null) ui.select(made.path);
    },
    remove(key) {
      const why = whyNotDeletableAsset(project, key, openScenePaths());
      if (why) return ui.say(`Can't delete ${key}: ${why}.`);
      const set = sets.find((s) => s.path === key);
      const context = contexts.find((c) => c.path === key);
      const users = context ? contextUsersIn(project, context) : [];
      const seq = record(`Delete ${set?.id ?? context?.name ?? key}`, [], deleteFileEdits(dialogFiles, key));
      if (seq === null) return;
      if (ui.shownKey === key) ui.select(DEFAULT_CONTEXT_PATH);
      const still = users.length ? ` ${users.length === 1 ? "A node's InputContext still names it" : `${users.length} nodes' InputContext still name it`}.` : "";
      ui.toast(`Deleted ${key}.${still}`, seq);
    },
    canRename,
    whyFixed: (key) => (readOnly ? "this project is read-only" : sets.some((s) => keyOfSet(s) === key) ? "it's defined in a script" : "every project has the default context"),
  };
}
