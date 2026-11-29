// The Hierarchy's UI element rows (ADR 0423 wave C, 0543): the tree view's adapter for the elements a node's UIViews
// rendered from their Svelte components, and the label that follows one being dragged.
import { deleteSelected } from "../deleteSelection";
import { HIERARCHY_TREE, openUIViewElementMenu, uiTreeKey } from "../hierarchyMenus";
import type { HierarchyView } from "../hierarchyView";
import { selectUIElement } from "../inspectorTarget";
import { setMember } from "../signalSets";
import { openScene, selectedUIElement } from "../state";
import { startUIViewElementDrag, uiDropDescription, uiElementDrag } from "../uiElementDrag";
import { renameUIViewElement, whyNotEditViewElement } from "../uiViewEdits";
import { resolveUIViewElement, viewRowAncestry, whyViewOnly, type UIViewRow, type UIViewRows } from "../uiViews";
import { renameRow, type TreeRow } from "../widgets/TreeView";
import { DragGhost } from "./AssetDragOverlay";

/** A node's views' rendered elements (ADR 0423 wave C), under its own children; none while searching. */
export function uiElementRows(view: HierarchyView, views: readonly UIViewRows[]): TreeRow[] {
  if (views.length === 0) return [];
  const selectedKey = selectedUIElement.value;
  const opened = selectedKey ? new Set(viewRowAncestry(views, selectedKey) ?? []) : new Set<string>();
  return views.flatMap((v) => v.rows.map((r) => uiViewElementRow(view, r, v.file, opened)));
}

/**
 * An element a UIView rendered from a Svelte component (ADR 0423 wave C): rendered from the file, not saved in the
 * scene, so it's marked as the file's. Clicking selects it; the menu creates inside it,
 * renames (its id), duplicates and deletes; dragging reorders it within its file. `{#each}` rows, snippets and child
 * components' insides select, but are view-only (their rows say why).
 */
function uiViewElementRow(view: HierarchyView, row: UIViewRow, viewFile: string, opened: ReadonlySet<string>): TreeRow {
  const uiExpanded = view.uiExpanded;
  const open = uiExpanded.value.has(row.key) || opened.has(row.key);
  const key = uiTreeKey(row.key);
  const scene = openScene.peek();
  const viewOnly = scene ? whyViewOnly(scene.sync, row.ref) : null;
  const renamable = !!scene && !whyNotEditViewElement(scene, row.ref);
  const drop = uiElementDrag.value?.target?.row === row.key ? uiElementDrag.value.target.mode : null;
  const where = `${row.file}:${row.ref.line}${row.file === viewFile ? "" : ` (inside ${viewFile})`}`;
  return {
    key,
    label: row.label,
    expandable: row.children.length > 0,
    open,
    children: open ? row.children.map((c) => uiViewElementRow(view, c, viewFile, opened)) : undefined,
    selected: selectedUIElement.value === row.key,
    className: `ui-element ui-view-element${viewOnly ? " view-only" : ""}`,
    attrs: { "data-ui-key": row.key },
    title: `<${row.tag}> from ${where}. Rendered from the Svelte component, not saved in the scene; ${viewOnly ? `view-only: ${viewOnly}.` : "edits are written to the file."}`,
    icon: (
      <span class="ui-element-icon" aria-hidden="true">
        ◇
      </span>
    ),
    drop,
    dragging: uiElementDrag.value?.key === row.key,
    setOpen: (on) => setMember(uiExpanded, row.key, on),
    select: () => selectUIElement(row.ref),
    menu: (x, y) => {
      selectUIElement(row.ref);
      openUIViewElementMenu(x, y, row.ref, view);
    },
    activate: () => {
      if (renamable) renameRow(HIERARCHY_TREE, key, view);
    },
    rename: renamable
      ? (() => {
          const initial = (scene && resolveUIViewElement(scene.sync, row.ref)?.id) ?? "";
          return {
            value: initial,
            label: "Element id",
            placeholder: "id",
            commit: (value: string) => {
              if (value.trim() !== initial) renameUIViewElement(row.ref, value);
            },
          };
        })()
      : null,
    remove: () => void deleteSelected(),
    drag: viewOnly ? undefined : (e) => startUIViewElementDrag(e, row.ref, row.key, row.label),
  };
}

/** The label following a dragged UI element, saying what releasing will do (or why it can't). */
export function UIElementDragGhost() {
  const drag = uiElementDrag.value;
  if (!drag) return null;
  return (
    <DragGhost x={drag.x} y={drag.y} invalid={!drag.target}>
      {uiDropDescription(drag)}
    </DragGhost>
  );
}


