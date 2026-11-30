// The Hierarchy's scene node rows (ADR 0278, 0550): the tree view's adapter for the open scene's nodes, prefab
// instances' inner nodes included (their edits are overrides), with each row's badge and editor-only hide and lock
// toggles. A node's bone rows and UI view element rows go under its children (HierarchyBoneRows.tsx,
// HierarchyElementRows.tsx).
import type { Signal } from "@preact/signals";
import { pathKey, type SceneDocument } from "../document";
import { deleteSelected } from "../deleteSelection";
import { whyNotEdit } from "../editGate";
import { openHierarchyMenu } from "../hierarchyMenus";
import { dropMode, selectionInside, type HierarchyView } from "../hierarchyView";
import { renameNode } from "../nodeEdits";
import { nodeDrag, startNodeDrag } from "../nodeDrag";
import { instanceInnerNodes, parseKey, type InnerNode } from "../nodeKey";
import { isHidden, isLocked, nodeFlags, setHidden, setLocked } from "../nodeVisibility";
import { openPrefabFrom } from "../prefabTabs";
import { sceneDisplayName } from "../projectPath";
import { setMember } from "../signalSets";
import { isSelected, openScene, type OpenScene } from "../state";
import type { TreeRow } from "../widgets/TreeView";
import { boneRows } from "./HierarchyBoneRows";
import { uiElementRows } from "./HierarchyElementRows";

/** The open scene's top-level rows. */
export function sceneRows(view: HierarchyView, scene: OpenScene): TreeRow[] {
  return scene.doc.roots().flatMap((id) => sceneNodeRow(view, scene, id) ?? []);
}

/** A scene node's row (a prefab instance's with its inner nodes), or null when the search hides it. */
function sceneNodeRow(view: HierarchyView, scene: OpenScene, id: string): TreeRow | null {
  if (!view.shown(id)) return null;
  const doc = scene.doc;
  const node = doc.node(id);
  const ui = view.viewsAt(id);
  if (node.prefab) {
    const inner = instanceInnerNodes(doc, id);
    const overrides = node.overrides?.length ?? 0;
    return nodeRow(view, scene, {
      key: id,
      name: node.name ?? id,
      inactive: node.active === false,
      expandable: inner.length > 0 || ui.length > 0,
      open: view.expanded.value.has(id) || selectionInside(id) || (!!view.filter.value && inner.some((n) => view.shown(pathKey(n.path)))),
      openSet: view.expanded,
      badge: { text: sceneDisplayName(node.prefab), title: `${node.prefab}${overrides ? ` · ${overrides} override${overrides === 1 ? "" : "s"}` : ""}`, modified: overrides > 0 },
      children: () => [...inner.flatMap((n) => innerNodeRow(view, scene, n) ?? []), ...uiElementRows(view, ui)],
    });
  }
  const children = doc.children(id);
  const bones = boneRows(view, scene, id);
  return nodeRow(view, scene, {
    key: id,
    name: node.name ?? id,
    inactive: node.active === false,
    expandable: children.length > 0 || ui.length > 0 || bones.length > 0,
    open: !view.collapsed.value.has(id) || selectionInside(id) || (!!view.filter.value && children.some((c) => view.shown(c))),
    collapseSet: view.collapsed,
    children: () => [...bones, ...children.flatMap((c) => sceneNodeRow(view, scene, c) ?? []), ...uiElementRows(view, ui)],
  });
}

/** A node inside a prefab instance: selectable, and its edits are overrides. */
function innerNodeRow(view: HierarchyView, scene: OpenScene, node: InnerNode): TreeRow | null {
  const key = pathKey(node.path);
  if (!view.shown(key)) return null;
  const ui = view.viewsAt(key);
  const bones = boneRows(view, scene, key);
  return nodeRow(view, scene, {
    key,
    name: node.name,
    inner: true,
    inactive: !node.active,
    expandable: node.children.length > 0 || ui.length > 0 || bones.length > 0,
    open: (node.prefab ? view.expanded.value.has(key) : !view.collapsed.value.has(key)) || selectionInside(key) || (!!view.filter.value && node.children.some((c) => view.shown(pathKey(c.path)))),
    ...(node.prefab ? { openSet: view.expanded } : { collapseSet: view.collapsed }),
    badge: node.prefab ? { text: sceneDisplayName(node.prefab), title: node.prefab, modified: false } : undefined,
    children: () => [...bones, ...node.children.flatMap((c) => innerNodeRow(view, scene, c) ?? []), ...uiElementRows(view, ui)],
  });
}

interface NodeRowSpec {
  readonly key: string;
  readonly name: string;
  readonly inner?: boolean;
  readonly inactive: boolean;
  readonly expandable: boolean;
  readonly open: boolean;
  /** Where its open state lives: rows that start open record being closed, ones that start closed being opened. */
  readonly collapseSet?: Signal<ReadonlySet<string>>;
  readonly openSet?: Signal<ReadonlySet<string>>;
  readonly badge?: { text: string; title: string; modified: boolean };
  readonly children: () => TreeRow[];
}

/** A scene node row's look and edits: select, the menu, rename (an undoable document edit, an override inside an instance), Delete and the node drag. */
function nodeRow(view: HierarchyView, scene: OpenScene, spec: NodeRowSpec): TreeRow {
  const { key, name, badge } = spec;
  const doc = scene.doc;
  const filter = view.filter.value;
  const drop = dropMode(key);
  const classes = [
    spec.inactive && "inactive",
    spec.inner && "inner",
    filter && !filter.matches.has(key) && "filter-context", // shown only as an ancestor of a match
    isHidden(doc, key) && "scene-hidden",
    isLocked(doc, key) && "scene-locked",
  ].filter(Boolean);
  return {
    key,
    label: name,
    expandable: spec.expandable,
    open: spec.open,
    children: spec.expandable && spec.open ? spec.children() : undefined,
    selected: isSelected(key),
    className: classes.join(" "),
    attrs: { "data-key": key },
    title: spec.inner ? "Inside a prefab instance: edits become overrides" : undefined,
    drop: drop === "root" ? null : drop,
    dragging: nodeDrag.value?.keys.includes(key) ?? false,
    trailing: (
      <>
        {badge && (
          <span
            class={`badge${badge.modified ? " modified" : ""}`}
            title={`${badge.title} · double-click to open the prefab`}
            onDblClick={(e) => {
              e.stopPropagation();
              void openPrefabFrom(parseKey(key));
            }}
          >
            {badge.text}
            {badge.modified && " •"}
          </span>
        )}
        <RowFlags doc={doc} rowKey={key} name={name} />
      </>
    ),
    setOpen: (open) => {
      if (spec.collapseSet) setMember(spec.collapseSet, key, !open);
      else if (spec.openSet) setMember(spec.openSet, key, open);
    },
    select: (how) => view.selectRow(key, how),
    menu: (x, y) => {
      view.selectForMenu(key);
      openHierarchyMenu(x, y, key, view);
    },
    rename: whyNotEdit({ kind: "scene", scene })
      ? null
      : {
          value: name,
          label: "Node name",
          commit: (value) => {
            if (value.trim() !== "" && openScene.peek() === scene) renameNode(scene, parseKey(key), value);
          },
        },
    remove: () => void deleteSelected(),
    drag: (e) => startNodeDrag(e, key),
  };
}

/** The eye and lock toggles at the end of a row (editor-only, per user: `nodeVisibility.ts`). */
function RowFlags(props: { doc: SceneDocument; rowKey: string; name: string }) {
  const { doc, rowKey, name } = props;
  const flags = nodeFlags.value;
  const hiddenOwn = flags.hidden.has(rowKey), lockedOwn = flags.locked.has(rowKey);
  const hiddenInherited = !hiddenOwn && isHidden(doc, rowKey), lockedInherited = !lockedOwn && isLocked(doc, rowKey);
  const stop = (e: Event) => e.stopPropagation();
  return (
    <span class="row-flags" onPointerDown={stop} onDblClick={stop}>
      <button
        class={`row-flag eye${hiddenOwn ? " on" : ""}${hiddenInherited ? " inherited" : ""}`}
        aria-label={hiddenOwn ? `Show ${name}` : `Hide ${name}`}
        aria-pressed={hiddenOwn}
        title={hiddenInherited ? "Hidden in the Scene view with its parent" : hiddenOwn ? "Hidden in the Scene view (editor only). Click to show." : "Hide in the Scene view (editor only)"}
        onClick={(e) => {
          e.stopPropagation();
          setHidden(rowKey, !hiddenOwn);
        }}
      >
        {hiddenOwn || hiddenInherited ? "⊘" : "◉"}
      </button>
      <button
        class={`row-flag lock${lockedOwn ? " on" : ""}${lockedInherited ? " inherited" : ""}`}
        aria-label={lockedOwn ? `Unlock ${name}` : `Lock ${name}`}
        aria-pressed={lockedOwn}
        title={lockedInherited ? "Locked with its parent" : lockedOwn ? "Can't be picked in the Scene view. Click to unlock." : "Lock: stop picking it in the Scene view"}
        onClick={(e) => {
          e.stopPropagation();
          setLocked(rowKey, !lockedOwn);
        }}
      >
        {lockedOwn || lockedInherited ? "🔒" : "🔓"}
      </button>
    </span>
  );
}

