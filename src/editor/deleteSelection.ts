// Deleting the selected nodes from the open scene, asking first when other nodes reference them
// (unless the user chose not to be asked again).
import { deleteNodes, describeReference, referencesInto, whyNotDeletable } from "./hierarchyEdit";
import { isInnerKey, liveKeys, parseKey } from "./nodeKey";
import { askBeforeClearingReferences } from "./preferences";
import { topmostKeys } from "./selectionModel";
import { writeRemoveNode } from "./overrideWriter";
import { openScene, selectedKeys, status } from "./state";
import { editableNow, whyNotEdit } from "./editGate";
import { select } from "./inspectorTarget";
import { confirmInEditor } from "./confirm";
import { selectedUIViewRef } from "./uiViews";
import { deleteUIViewElement, whyNotEditViewElement } from "./uiViewEdits";
import type { SceneDocument } from "./document";
import { undoStep } from "./undoStep";

const TO_DO = "delete nodes";

/** The selected nodes Delete acts on: only nodes still in the scene (an undo or a prefab edit can take selected inner nodes away); children go with their parents. */
const deletedKeys = (doc: SceneDocument): string[] => topmostKeys(doc, liveKeys(doc, selectedKeys.value));

/**
 * Why the selected nodes can't be deleted together, or null: nodes inside prefab instances go as overrides (ADR 0086),
 * only on their own; other nodes need to be in the scene.
 */
function whyNotDeleteKeys(doc: SceneDocument, keys: readonly string[]): string | null {
  if (keys.length === 0) return "select something first";
  if (keys.every(isInnerKey)) return null;
  if (keys.some(isInnerKey)) return "can't delete nodes inside a prefab together with others";
  for (const key of keys) {
    const reason = whyNotDeletable(doc, key);
    if (reason) return keys.length === 1 ? reason : `${key}: ${reason}`;
  }
  return null;
}

/**
 * Why Delete can't act on the selection now, or null: the rule `deleteSelected` applies, which the Edit menu and the
 * Hierarchy's menu show. A selected UI view element (ADR 0423 wave C) goes by its own rule.
 */
export function whyNotDeleteSelected(): string | null {
  const viewEl = selectedUIViewRef();
  const open = openScene.value;
  if (viewEl) return whyNotEditViewElement(open, viewEl);
  const gate = whyNotEdit({ kind: "scene" }, TO_DO);
  if (gate || !open) return gate ?? "open a scene first";
  return whyNotDeleteKeys(open.doc, deletedKeys(open.doc));
}

/** Delete the selected nodes (and their children) as one undo step. Returns true if they were deleted. */
export async function deleteSelected(): Promise<boolean> {
  const viewEl = selectedUIViewRef();
  if (viewEl) return deleteUIViewElement(viewEl); // an element a UIView rendered (ADR 0423 wave C): from its .svelte source
  if (!openScene.value || selectedKeys.value.length === 0) return false;
  const scene = editableNow({ kind: "scene" }, TO_DO); // not while playing (ADR 0247)
  if (!scene) return false;
  const keys = deletedKeys(scene.doc);
  if (keys.length === 0) return false;
  const refused = whyNotDeleteKeys(scene.doc, keys);
  if (refused) {
    status.value = { kind: "info", text: `Can't delete: ${refused}.` };
    return false;
  }
  if (keys.every(isInnerKey)) {
    // Nodes inside prefab instances go as `removeNode` overrides (ADR 0086).
    undoStep(scene.stack, keys.length === 1 ? "Remove node" : `Remove ${keys.length} nodes`, () => {
      for (const key of keys) scene.stack.execute(writeRemoveNode(scene.doc, parseKey(key)));
    });
    select([]);
    status.value = { kind: "info", text: `Removed ${keys.length === 1 ? "the node" : `${keys.length} nodes`} from the prefab instance. Undo restores them.` };
    return true;
  }
  const name = keys.length === 1 ? (scene.doc.node(keys[0]).name ?? keys[0]) : `${keys.length} nodes`;
  const refs = referencesInto(scene.doc, keys);
  const labels = refs.map((r) => describeReference(scene.doc, r));
  if (refs.length > 0 && askBeforeClearingReferences.value) {
    const answer = await confirmInEditor({
      title: `Delete ${name}?`,
      message: `${refs.length === 1 ? "This reference" : `These ${refs.length} references`} to ${keys.length === 1 ? "it" : "them"} will be set to None. Undo restores them.`,
      items: labels,
      confirmLabel: "Delete",
      optionLabel: "Don't ask again",
    });
    if (!answer.ok) return false;
    if (answer.option) askBeforeClearingReferences.value = false;
  }
  // The scene may have changed while the dialog was open.
  if (openScene.value !== scene || !keys.every((k) => scene.doc.has(k))) return false;
  deleteNodes(scene, keys);
  select(liveKeys(scene.doc, selectedKeys.peek()));
  status.value =
    refs.length === 0
      ? { kind: "info", text: `Deleted ${name}.` }
      : {
          kind: "info",
          text: `Deleted ${name} and set ${refs.length === 1 ? "1 reference" : `${refs.length} references`} to None: ${labels.join("; ")}.`,
          ...(askBeforeClearingReferences.value
            ? {}
            : {
                action: {
                  label: "Ask before clearing references",
                  run: () => (askBeforeClearingReferences.value = true),
                  done: "You'll be asked before deleting a node clears references to it.",
                },
              }),
        };
  return true;
}
