// The Dialogue screen's Languages tab (ADR 0354 §1, §8, 0530): the project's languages (editable while no editor holds
// `project.json`), `audio.json`'s localisation, Normalise language and Duck Music under Voice. A view: it renders the
// screen and calls `languageActions.ts`.
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import type { EditorProject } from "../../../editor/projects";
import { status } from "../../../editor/state";
import { stringsPathKind } from "../../../engine/localisation/strings/format";
import { PROJECT_FILE } from "./dialogueProject";
import type { DialogueScreen } from "./dialogueScreen";
import { previewLanguage } from "./dialogueState";
import { duckMusic, editAudio, editLanguages, languagesAccessOf, normaliseLanguage, refreshEditorLock } from "./languageActions";
import { LanguagesView } from "./LanguagesView";
import { duckOffer, unnormalised } from "./voiceMix";

export function LanguagesTab(s: DialogueScreen) {
  return (
    <LockWatch project={s.project}>
      <div data-asset-document={PROJECT_FILE}>
        <LanguagesView
          languages={s.data.languages}
          access={languagesAccessOf(s)}
          localisation={s.data.localisation}
          audioReadOnly={s.mixDoc.readOnly}
          preview={s.preview}
          stringTables={s.project.files.filter((f) => stringsPathKind(f)?.kind === "table").length}
          unnormalised={Object.fromEntries(s.data.languages.list.map((l) => [l.code, unnormalised(s.data, l.code).length]))}
          duckOffer={duckOffer(s.audio, s.data)}
          onLanguages={(label, edit) => editLanguages(s, label, edit)}
          onAudio={(label, edit) => editAudio(s, label, edit)}
          onPreview={(code) => (previewLanguage.value = code)}
          onNormalise={(code) => void normaliseLanguage(s, code)}
          onDuck={(bus) => duckMusic(s, bus)}
          onEditInEditor={() => (status.value = { kind: "info", text: "Open Project Settings > Languages in the editor's window: it owns project.json while it has the project open." })}
        />
      </div>
    </LockWatch>
  );
}

/** Reads the editor's lock when the tab shows and whenever the window gets the focus. */
function LockWatch(props: { project: EditorProject; children: ComponentChildren }) {
  useEffect(() => {
    void refreshEditorLock(props.project);
    const onFocus = () => void refreshEditorLock(props.project);
    globalThis.addEventListener?.("focus", onFocus);
    return () => globalThis.removeEventListener?.("focus", onFocus);
  }, [props.project]);
  return <>{props.children}</>;
}
