// The Inspector's node sections (ADR 0022, 0030, 0042, 0087, 0122): a top-level node's id field, its tags, the prefab
// actions for the selection, and the components whose type isn't registered. Each acts through the node, prefab and
// component edit models.
import { useState } from "preact/hooks";
import type { NodePath } from "../document";
import { disabledPluginOf, missingBadge, removeMissingComponent, whyNotRemovableMissing } from "../componentEdits";
import { componentShortName } from "../componentNames";
import { cleanTag, LAYER, setNodeLayer, setNodeTags, TAGS } from "../inspectorEdits";
import { resolveSettings } from "../../engine/core/settings";
import { layerChoices } from "../layerChoices";
import { applyPrefabOverrides, createPrefabFrom, openPrefabOf, prefabActions, renameNodeId, revertAllOverrides } from "../nodeEdits";
import { isOverridden } from "../overrideWriter";
import { currentProject, docVersion, type OpenScene } from "../state";
import { useDraftText } from "../widgets/draftText";

/** A top-level node's id, editable: commits on Enter or blur, reverts on Escape; a refused id shows why under the field. */
export function NodeIdField(props: { scene: OpenScene; id: string }) {
  const { scene, id } = props;
  // The refusal belongs to the node it was made on: selecting another node (another id, or another scene) drops it.
  const [refusal, setRefusal] = useState<{ scene: OpenScene; id: string; error: string | null } | null>(null);
  const error = refusal && refusal.scene === scene && refusal.id === id ? refusal.error : null;
  const { input } = useDraftText(id, (draft) => {
    setRefusal({ scene, id, error: draft === id ? null : renameNodeId(scene, id, draft) });
  });
  return (
    <>
      <input type="text" class={`node-id${error ? " invalid" : ""}`} aria-label="Id" aria-invalid={error ? true : undefined} aria-describedby={error ? "node-id-error" : undefined} {...input} />
      {error && (
        <div id="node-id-error" class="node-id-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

/**
 * A node's tags (ADR 0042) as chips: ✕ removes one, typing in the box and pressing Enter adds
 * one. With several nodes, tags only some have are dimmed; adding or removing acts on all. On a
 * prefab instance (or a node inside one) the tags are an override, which ↺ reverts.
 */
export function NodeTags(props: { scene: OpenScene; paths: NodePath[] }) {
  const { scene, paths } = props;
  const [draft, setDraft] = useState("");
  const lists = paths.map((p) => scene.sync.nodeFor(p)?.tags ?? []);
  const union = [...new Set(lists.flat())];
  const overridden = paths.some((p) => isOverridden(scene.doc, p, TAGS));
  const add = () => {
    const tag = cleanTag(draft);
    setDraft("");
    if (tag) setNodeTags(scene, paths, (cur) => (cur.includes(tag) ? cur : [...cur, tag]), `Add tag ${tag}`);
  };
  return (
    <div class={`node-tags${overridden ? " overridden" : ""}`} role="group" aria-label="Tags">
      <span class="node-tags-label">Tags</span>
      {union.map((tag) => {
        const partial = !lists.every((l) => l.includes(tag));
        return (
          <span key={tag} class={`tag-chip${partial ? " partial" : ""}`} title={partial ? "Only some of the selected nodes have this tag" : undefined}>
            <span class="tag-name">{tag}</span>
            <button aria-label={`Remove tag ${tag}`} title={`Remove ${tag}`} onClick={() => setNodeTags(scene, paths, (cur) => cur.filter((t) => t !== tag), `Remove tag ${tag}`)}>
              ✕
            </button>
          </span>
        );
      })}
      <input
        type="text"
        class="tag-input"
        aria-label="Add tag"
        placeholder={union.length === 0 ? "Add a tag…" : "+ tag"}
        value={draft}
        onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
          if (e.key === "Escape") setDraft("");
        }}
        onBlur={add}
      />
      {overridden && (
        <button class="revert" aria-label="Revert tags" title="Tags overridden in this scene. Revert to the prefab's tags" onClick={() => setNodeTags(scene, paths.filter((p) => isOverridden(scene.doc, p, TAGS)), () => undefined, "Revert tags")}>
          ↺
        </button>
      )}
    </div>
  );
}

/**
 * A node's layer (ADR 0695, Unity's Layer dropdown): the project's named layers, and the node's own if it's on an
 * unnamed one. With several nodes on different layers it shows a dash until one is picked. On a prefab instance (or a
 * node inside one) the layer is an override, which ↺ reverts.
 */
export function NodeLayer(props: { scene: OpenScene; paths: NodePath[] }) {
  const { scene, paths } = props;
  docVersion.value;
  const layers = resolveSettings(currentProject.value?.settings ?? {}).render.layers;
  const values = paths.map((p) => scene.sync.nodeFor(p)?.layer ?? 0);
  const mixed = values.some((v) => v !== values[0]);
  const choices = layerChoices(layers, mixed ? [] : [values[0]]);
  const overridden = paths.some((p) => isOverridden(scene.doc, p, LAYER));
  const MIXED_VALUE = "mixed";
  return (
    <div class={`node-layer${overridden ? " overridden" : ""}`}>
      <label class="node-layer-label" for="node-layer-select">
        Layer
      </label>
      <select
        id="node-layer-select"
        class="choice-input"
        aria-label="Layer"
        title="The node's layer: cameras and lights include or leave it out by their culling mask"
        value={mixed ? MIXED_VALUE : String(values[0])}
        onChange={(e) => {
          const picked = (e.currentTarget as HTMLSelectElement).value;
          if (picked !== MIXED_VALUE) setNodeLayer(scene, paths, Number(picked));
        }}
      >
        {mixed && (
          <option value={MIXED_VALUE} disabled>
            —
          </option>
        )}
        {choices.map((c) => (
          <option key={c.layer} value={String(c.layer)}>
            {c.label}
          </option>
        ))}
      </select>
      {overridden && (
        <button class="revert" aria-label="Revert layer" title="Layer overridden in this scene. Revert to the prefab's layer" onClick={() => setNodeLayer(scene, paths.filter((p) => isOverridden(scene.doc, p, LAYER)), undefined, "Revert layer")}>
          ↺
        </button>
      )}
    </div>
  );
}

/**
 * Components whose type isn't registered (their script was deleted, renamed or didn't load, ADR
 * 0030). The scene keeps their data; each card says so and can remove the component.
 */
export function MissingComponents(props: { scene: OpenScene; path: NodePath }) {
  docVersion.value; // a script reload rebuilds the scene without changing these props
  const { scene, path } = props;
  const missing = scene.sync.missingComponents(path);
  if (missing.length === 0) return null;
  const seen = new Map<string, number>();
  return (
    <>
      {missing.map((entry) => {
        const k = seen.get(entry.type) ?? 0;
        seen.set(entry.type, k + 1);
        const reason = whyNotRemovableMissing(scene.doc, path, entry.type, k);
        const name = componentShortName(entry.type);
        return (
          <section key={`${entry.type}#${k}`} class="component missing">
            <h3>
              <span class="missing-mark" aria-hidden="true">⚠</span>
              {name}
              <span class="badge">{missingBadge(entry.type)}</span>
              <button
                class="remove-component"
                aria-label={`Remove ${name}`}
                title={reason ? `Can't remove: ${reason}` : `Remove ${name} from this node`}
                disabled={reason !== null}
                onClick={() => removeMissingComponent(scene, path, entry.type, k)}
              >
                ✕
              </button>
            </h3>
            <p class="missing-note">
              {disabledPluginOf(entry.type) !== null ? (
                <>
                  The plugin {disabledPluginOf(entry.type)} is disabled in Project settings, so <code>{entry.type}</code> isn't available. Its data stays in the scene, and it comes back when the plugin is enabled.
                </>
              ) : (
                <>
              No script registers <code>{entry.type}</code>: it was deleted or renamed, or it didn't load. Its data stays in the scene, and it comes back
              when the script does.
                </>
              )}
            </p>
          </section>
        );
      })}
    </>
  );
}

/**
 * The prefab actions for the selection (ADR 0022, 0087, 0122): Create Prefab on plain nodes; on one
 * instance its override count, Apply, Revert All and Open Prefab; on a node inside an instance, Open
 * Prefab; on several instances, Apply. A disabled action's tooltip says why.
 */
export function PrefabActionsBar(props: { scene: OpenScene; paths: NodePath[] }) {
  docVersion.value; // its props don't change when overrides do, so read the document version
  const { scene, paths } = props;
  const project = currentProject.value;
  const actions = prefabActions(scene, project, paths);
  const { create, apply, revertAll, open } = actions;
  if (!create && !apply && !revertAll && !open) return null;
  const several = paths.length > 1;
  const count = actions.overrides;
  return (
    <div class="prefab-actions">
      {open && !revertAll && actions.prefab && <span class="override-count">Inside {actions.prefab.split("/").pop()}</span>}
      {revertAll && <span class="override-count">{count === 0 ? "No overrides" : `${count} override${count === 1 ? "" : "s"}`}</span>}
      {create && (
        <button
          disabled={create.whyNot !== null}
          title={
            create.whyNot ??
            (several ? "Save these nodes as one prefab (under a new Group root) and replace them with an instance" : "Save this node and its children as a prefab file, and make this node an instance of it")
          }
          onClick={() => void createPrefabFrom(scene, project, paths)}
        >
          Create Prefab
        </button>
      )}
      {apply && (
        <button
          disabled={apply.whyNot !== null}
          title={apply.whyNot ?? (several ? "Write the selected instances' overrides into their prefab files" : "Write this instance's overrides into the prefab file (updates every instance)")}
          onClick={() => void applyPrefabOverrides(scene, project, paths)}
        >
          Apply
        </button>
      )}
      {revertAll && (
        <button disabled={revertAll.whyNot !== null} title={revertAll.whyNot ?? "Remove all overrides: back to the prefab's values"} onClick={() => revertAllOverrides(scene, paths)}>
          Revert All
        </button>
      )}
      {open && (
        <button title="Edit the prefab itself in its own tab (Back returns here)" onClick={() => void openPrefabOf(scene, paths)}>
          Open Prefab
        </button>
      )}
    </div>
  );
}
