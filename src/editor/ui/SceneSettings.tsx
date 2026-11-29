// The Inspector's scene views (ADR 0080, 0257): why the scene can't be edited now, and with no node selected, the open
// scene's own settings (its warm-up preload list).
import { useMemo, useState } from "preact/hooks";
import { listedFiles } from "../assetBrowser";
import { assetRefTarget } from "../assetRefValues";
import { editableNow, statusSentence, whyNotEdit } from "../editGate";
import { addToPreload, preloadCandidates, removeFromPreload } from "../scenePreload";
import { currentProject, docVersion, status, type OpenScene } from "../state";
import { EmptyState } from "../widgets/EmptyState";

/**
 * Why the scene document can't be edited now, over the Inspector's document view: during play it is
 * read-only (Unity's rule, ADR 0257), and the edit gate refuses every edit with the same words.
 */
export function SceneReadOnlyNote(props: { scene: OpenScene }) {
  const reason = whyNotEdit({ kind: "scene", scene: props.scene });
  return reason ? (
    <p class="inspector-read-only" role="status">
      {statusSentence(reason)} The running game is in the live World.
    </p>
  ) : null;
}

/**
 * With no node selected, the open scene's own settings: its warm-up preload list (ADR 0080), the
 * prefabs and materials scripts pick at runtime, so their shaders compile while the scene loads.
 */
export function SceneSettings(props: { scene: OpenScene }) {
  const { scene } = props;
  const list = scene.doc.preload;
  const [draft, setDraft] = useState("");
  const version = docVersion.value;
  const project = currentProject.value;
  const candidates = useMemo(() => preloadCandidates(listedFiles(project?.files ?? [])).filter((f) => !list.includes(f)), [project, version, project?.files, list]);
  const add = () => {
    const path = assetRefTarget(draft.trim());
    if (!path || !editableNow({ kind: "scene", scene })) return;
    if (list.includes(path)) status.value = { kind: "info", text: `${path} is already on the preload list.` };
    else if (!addToPreload(scene, path)) status.value = { kind: "error", text: `The preload list takes prefabs and materials (.prefab.json, .material.json), not ${path}.` };
    setDraft("");
  };
  return (
    <div class="inspector-body scene-settings">
      <SceneReadOnlyNote scene={scene} />
      <EmptyState compact title="Nothing selected" />
      <section class="component" aria-label="Scene settings">
        <h3>Scene settings</h3>
        <div class="scene-setting-label">Preload</div>
        <p class="scene-setting-hint">Prefabs and materials scripts spawn by a computed path. Their shaders compile while the scene loads, so they don't stall a frame the first time they draw.</p>
        <ul class="preload-list" aria-label="Preload list">
          {list.length === 0 && <li role="presentation"><EmptyState compact title="Nothing listed" body="The warm-up already covers the scene's own content and paths written in scripts." /></li>}
          {list.map((p) => (
            <li key={p}>
              <span class="preload-path" title={p}>
                {p}
              </span>
              <button class="remove-component" aria-label={`Remove ${p} from the preload list`} title="Remove" onClick={() => editableNow({ kind: "scene", scene }) && removeFromPreload(scene, p)}>
                ×
              </button>
            </li>
          ))}
        </ul>
        <div class="preload-add">
          <input
            type="text"
            list="preload-candidates"
            aria-label="Add to the preload list"
            placeholder="prefabs/boss.prefab.json"
            value={draft}
            onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
          />
          <button disabled={!draft.trim()} onClick={add}>
            Add
          </button>
          <datalist id="preload-candidates">
            {candidates.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </div>
      </section>
    </div>
  );
}
