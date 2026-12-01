// One Hierarchy panel's view state and its rules (ADR 0174, 0550): which rows are open, the search, how a click or
// arrow key changes the selection, which rows open because the selection is inside them, and where a drag would drop.
// `ui/Hierarchy.tsx` turns the open scene into the tree view's rows with these.
import { computed, signal } from "@preact/signals";
import { pathKey } from "./document";
import { assetDrag } from "./assetDrag";
import { filterHierarchy } from "./hierarchyFilter";
import { uiTreeKey } from "./hierarchyMenus";
import { nodeDrag } from "./nodeDrag";
import { isInnerKey } from "./nodeKey";
import { ancestorKeys } from "./selectionModel";
import { clickSelection } from "./selectMode";
import { inspectorTarget, select } from "./inspectorTarget";
import { docVersion, openScene, selectedKeys } from "./state";
import { KeyedSets } from "./signalSets";
import { selectedUIViewRef, uiViewVersion, viewRows, type UIViewRows } from "./uiViews";
import type { TreeSelect } from "./widgets/TreeView";

/** Where bone rows' tree keys start (ADR 0373): they aren't nodes, so selection ranges and drops skip them. */
export const BONE_ROW = "bone:";

/** Rows that are scene nodes (not UI view elements or bones): the rows a Shift range runs over. */
const isNodeRow = (key: string) => !key.startsWith(uiTreeKey("")) && !key.startsWith(BONE_ROW);

/** Whose rows a Hierarchy's open and closed sets hold: the open scene tab's (by its file path). */
const sceneOwner = () => openScene.value?.path ?? "";

/**
 * One Hierarchy panel's view state (ADR 0174): each copy of the panel has its own, so expanding a row or
 * searching in one doesn't change another. The default: every scene node expanded, prefab instances'
 * inner nodes and UI views' element rows closed (they can hold hundreds of rows), no search.
 */
export class HierarchyView {
  /** Collapsed scene nodes of the open scene, by path key (each scene tab keeps its own). */
  readonly collapsed = new KeyedSets(sceneOwner);
  /** The open scene's prefab instances showing their inner nodes, by path key (instances start collapsed; per scene tab). */
  readonly expanded = new KeyedSets(sceneOwner);
  /** UI element rows the user opened (they start closed: a view can have hundreds). */
  readonly uiExpanded = signal<ReadonlySet<string>>(new Set());
  /** Bone rows the user opened (ADR 0373: they start closed, a rig has dozens). */
  readonly boneExpanded = signal<ReadonlySet<string>>(new Set());
  /** The search box text: words match names, `t:Type` component types (`hierarchyFilter.ts`). */
  readonly query = signal("");
  /** Where a Shift+click range starts: the last row clicked without Shift. */
  private anchor: string | null = null;
  /** Which rows match the search and which show (null: no search, every row shows). */
  readonly filter = computed(() => {
    docVersion.value;
    const scene = openScene.value, query = this.query.value;
    return scene && query.trim() ? filterHierarchy(scene.doc, query) : null;
  });

  /** False for rows the search hides. */
  shown(key: string): boolean {
    return this.filter.value?.visible.has(key) ?? true;
  }

  /**
   * A row picked by a click or an arrow key (the one list click rule, `clickSelection`): it alone, Ctrl/Cmd toggles
   * it, Shift selects the scene rows showing from the anchor (Ctrl+Shift adds them).
   */
  selectRow(key: string, how: TreeSelect): void {
    const next = clickSelection(how.visible.filter(isNodeRow), selectedKeys.peek(), this.anchor, key, { shift: how.range, toggle: how.toggle });
    this.anchor = next.anchor;
    select(next.selected, key);
  }

  /** A row's menu opening: the row joins the selection's place (it alone, unless it's already selected). */
  selectForMenu(key: string): void {
    if (selectedKeys.peek().includes(key)) return;
    this.anchor = key;
    select([key], key);
  }

  /** The views on the node at `key`, with the elements each rendered (ADR 0423 wave C; none while searching: the search is over scene nodes). */
  viewsAt(key: string): UIViewRows[] {
    uiViewVersion.value; // re-read when a view renders again or hot-reloads
    const scene = openScene.value;
    if (!scene || this.filter.value) return [];
    return viewRows(scene.sync, key).filter((v) => v.rows.length > 0);
  }
}

/** True if `host` is the node at `key` or below it (inner nodes of instances included). */
function under(host: string, key: string): boolean {
  const scene = openScene.value;
  return host === key || host.startsWith(`${key}/`) || (!!scene && ancestorKeys(scene.doc, host).includes(key));
}

/** True if something selected (a node, a UI view element, a bone) is strictly inside the node at `key`, so it opens. */
export function selectionInside(key: string): boolean {
  if (selectedKeys.value.some((k) => k.startsWith(`${key}/`) || (isInnerKey(k) && !!openScene.value && ancestorKeys(openScene.value.doc, k).includes(key)))) return true;
  const ref = selectedUIViewRef();
  if (ref && under(ref.host, key)) return true;
  const t = inspectorTarget.value;
  return t.kind === "bone" && under(pathKey(t.path), key);
}

/** How a dragged asset or node would land relative to the row `key` (null: the scene itself), if it's the target. */
export function dropMode(key: string | null): "into" | "before" | "after" | "root" | null {
  const asset = assetDrag.value?.target;
  const t = asset ? (asset.kind === "hierarchy" ? asset.drop : null) : nodeDrag.value?.target;
  return t && t.row === key ? t.mode : null;
}
