import { errorStatus } from "../messages";
import { Panel } from "../widgets/panel/Panel";
import { effect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type * as Monaco from "monaco-editor";
import { fileName } from "../projectPath";
import { activeScript, bufferRewrites, bufferTexts, changedUnderBuffer, closeScript, codeFiles, dirtyScripts, editBuffer, isLibraryTab, openScripts, reloadBuffer, revealAt, saveBuffer, showScript, tabKeyOf } from "../code/codeBuffers";
import { loadMonaco } from "../code/codeState";
import { openScriptExternally, saveCodeFile } from "../codeFiles";
import { openScript } from "../openScript";
import { currentProject, docVersion, scriptsVersion, status } from "../state";
import { codeAppearance } from "../theme";
import { isScriptPath } from "../projectPaths";
import { confirmInEditor } from "../confirm";
import { EmptyState } from "../widgets/EmptyState";

/**
 * The Code panel (ADR 0030): project scripts, JSON, JavaScript and TypeScript modules (such as
 * a project's Node tools, `tools/*.mjs`), Markdown and text files in tabs, edited with Monaco,
 * which loads the first time the panel shows. Ctrl/Cmd+S saves (a script, or JSON a script
 * imports, reloads scripts); a dot marks unsaved edits, and "changed on disk" a file another app changed underneath
 * them, with Reload from disk (ADR 0651). Read-only projects open files read-only. Go to definition opens the file
 * defined in: a project file's tab, or a read-only tab for the engine's, a package's or TypeScript's declarations.
 * A view of the Code buffers (code/codeBuffers.ts, ADR 0308), which own the tabs and unsaved text.
 */
export function CodePanel() {
  const project = currentProject.value;
  const tabs = openScripts.value;
  const active = activeScript.value;
  const dirty = dirtyScripts.value;
  scriptsVersion.value; // the tabs follow reloads (a deleted script)
  docVersion.value; // and outside changes to text files (the "changed on disk" marker)
  if (!project) return <Panel><EmptyState compact title="No project open" /></Panel>;
  const files = codeFiles(project);
  if (tabs.length === 0) {
    return (
      <Panel>
        <EmptyState
          compact
          title={
            project.scripts.size > 0
              ? "Double-click a script, JSON, JavaScript or text file in the Assets panel to open it."
              : project.root === null
                ? "This project has no scripts."
                : "This project has no scripts yet: add .ts files under scripts/."
          }
        />
      </Panel>
    );
  }
  return (
    <Panel>
      <div class="code-panel">
        <div class="code-tabs" role="tablist" aria-label="Open scripts">
          {tabs.map((path) => (
            <div key={path} class={`code-tab${path === active ? " active" : ""}`} role="tab" aria-selected={path === active} title={tabTitle(path)} onClick={() => showScript(path)}>
              <span class="code-tab-name">{safeDecode(fileName(path))}</span>
              {dirty.has(path) && (
                <span class="code-tab-dirty" aria-label="unsaved changes">
                  ●
                </span>
              )}
              {isLibraryTab(path) ? null : !files.has(path) ? (
                <span class="code-tab-gone">(deleted)</span>
              ) : (
                changedUnderBuffer(path) && (
                  <span class="code-tab-changed" title={`${path} changed on disk (another app or git) after you started editing it.`}>
                    changed on disk
                  </span>
                )
              )}
              <button
                class="code-tab-close"
                aria-label={`Close ${fileName(path)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(path);
                }}
              >
                ×
              </button>
            </div>
          ))}
          {(!project.canSave || (active !== null && isLibraryTab(active))) && <span class="code-readonly">read-only</span>}
          {active && files.has(active) && changedUnderBuffer(active) && (
            <button class="code-external" title={`Replace your unsaved changes to ${active} with its text on disk. Undo in the editor brings them back.`} onClick={() => reloadFromDisk(active)}>
              Reload from disk
            </button>
          )}
          {active && !isLibraryTab(active) && project.fileSystem?.openExternally && (
            <button
              class="code-external"
              title={
                isScriptPath(active)
                  ? `Open ${active} in your code editor (the system's app for .ts files). Changes saved there reload here.`
                  : `Open ${active} with the system's app for its file type. Reopen the project to see changes saved there.`
              }
              onClick={() => void openScriptExternally(active)}
            >
              Open Externally
            </button>
          )}
        </div>
        <MonacoHost />
      </div>
    </Panel>
  );
}

/** `decodeURIComponent`, or the text as it is where it isn't valid percent-encoding. */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** A tab's tooltip: its project path, or a declaration file's path (`node_modules/myco/index.d.ts`). */
const tabTitle = (tab: string): string => (isLibraryTab(tab) ? `${safeDecode(new URL(tab).pathname.slice(1))} (read-only)` : tab);

/** Close a tab, asking first if it has unsaved edits (closing drops them; the model returns to the file). */
async function closeTab(path: string): Promise<void> {
  if (dirtyScripts.value.has(path)) {
    const answer = await confirmInEditor({
      title: `Close ${fileName(path)}?`,
      message: "It has unsaved changes, which will be lost.",
      confirmLabel: "Discard changes",
      danger: true,
    });
    if (!answer.ok) return;
  }
  closeScript(path);
}

/** Reload from disk (ADR 0651): the buffer takes the file's text on disk; Undo in the editor brings the unsaved text back. */
function reloadFromDisk(path: string): void {
  if (reloadBuffer(path)) status.value = { kind: "info", text: `Reloaded ${fileName(path)} from disk. Undo in the editor brings your changes back.` };
}

/**
 * Save the file showing (Ctrl/Cmd+S in the editor). When another app changed the file underneath the unsaved edits
 * (ADR 0650), asks before overwriting that change.
 */
async function saveActive(): Promise<void> {
  const path = activeScript.value;
  if (!path || !currentProject.value?.canSave) return;
  const overwrite = async () =>
    (
      await confirmInEditor({
        title: `Overwrite ${fileName(path)}?`,
        message: `${path} changed on disk (another app or git) after you started editing it. Saving replaces that change with your version.`,
        confirmLabel: "Overwrite",
        danger: true,
      })
    ).ok;
  try {
    await saveBuffer(path, saveCodeFile, overwrite);
  } catch (err) {
    status.value = errorStatus(`Couldn't save ${path}`, err);
  }
}

function MonacoHost() {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // The file being opened, while Monaco loads or its model is made: an overlay says so.
  const [opening, setOpening] = useState<string | null>(activeScript.peek());
  useEffect(() => {
    let editor: Monaco.editor.IStandaloneCodeEditor | null = null;
    let stop: (() => void) | null = null;
    let cancelled = false;
    loadMonaco()
      .then(({ monaco, modelFor, syncProject, libraryModel, openDefinitionsWith }) => {
        if (cancelled || !host.current) return;
        editor = monaco.editor.create(host.current, {
          theme: "myco",
          automaticLayout: true,
          fontFamily: codeAppearance.peek().font,
          fontSize: codeAppearance.peek().size,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          tabSize: 2,
          model: null,
        });
        const e = editor;
        // Ctrl+S and Cmd+S both save, whatever platform Monaco thinks it's on.
        const onSaveKey = (k: KeyboardEvent) => {
          if (!(k.ctrlKey || k.metaKey) || k.altKey || (k.key ?? "").toLowerCase() !== "s") return;
          k.preventDefault();
          k.stopPropagation();
          void saveActive();
        };
        host.current.addEventListener("keydown", onSaveKey, true);
        // Go to definition in another file opens its tab there.
        const opener = openDefinitionsWith((tab, at) => openScript(tab, at));
        // The code font follows Settings > Appearance.
        const stopFont = effect(() => {
          const { font, size } = codeAppearance.value;
          e.updateOptions({ fontFamily: font, fontSize: size });
          monaco.editor.remeasureFonts();
        });
        const applyReveal = () => {
          const at = revealAt.peek();
          const showing = e.getModel();
          if (!at || activeScript.peek() !== at.path || !showing || tabKeyOf(showing.uri) !== at.path) return;
          revealAt.value = null;
          e.setPosition({ lineNumber: at.line, column: at.column });
          e.revealLineInCenter(at.line);
          e.focus();
        };
        const watchers = new Map<string, Monaco.IDisposable>();
        // Follow the project's scripts, the buffers' text, the tab showing, and read-only-ness.
        const stopFiles = effect(() => {
          const project = currentProject.value;
          scriptsVersion.value;
          bufferRewrites.value;
          const path = activeScript.value;
          if (!project) return;
          // Another project's files replace the last one's (models and the JSON the TypeScript service knows).
          const files = bufferTexts(project);
          syncProject(project, files);
          const library = path !== null && isLibraryTab(path);
          e.updateOptions({ readOnly: !project.canSave || library });
          if (!path) {
            setOpening(null);
            return e.setModel(null);
          }
          // A declaration file's tab shows its library's model (null once the service no longer has it).
          const model = library ? libraryModel(path) : modelFor(path, files.get(path) ?? "");
          if (!model) {
            setOpening(null);
            return e.setModel(null);
          }
          if (!library && !watchers.has(path)) {
            // The buffer takes what's typed (unsaved while it differs from the file on disk).
            watchers.set(path, model.onDidChangeContent(() => editBuffer(path, model.getValue())));
            model.onWillDispose(() => {
              watchers.get(path)?.dispose();
              watchers.delete(path);
            });
          }
          if (e.getModel() !== model) e.setModel(model);
          applyReveal();
          // Clear the overlay once the file has drawn.
          requestAnimationFrame(() => activeScript.peek() === path && setOpening(null));
        });
        // Go to a line asked for (a type error clicked in the Play check's dialog), once its file shows.
        const stopReveal = effect(() => {
          revealAt.value;
          activeScript.value;
          applyReveal();
        });
        stop = () => {
          opener.dispose();
          stopFiles();
          stopFont();
          stopReveal();
        };
      })
      .catch((err) => setFailed(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
      stop?.();
      editor?.dispose();
    };
  }, []);
  if (failed) return <p class="kit-note" role="alert">Couldn't load the code editor: {failed}</p>;
  return (
    <div class="code-editor-wrap">
      <div ref={host} class="code-editor" />
      {opening && (
        <div class="code-loading" role="status">
          <span class="spinner" aria-hidden="true" />
          Opening {fileName(opening)}…
        </div>
      )}
    </div>
  );
}
