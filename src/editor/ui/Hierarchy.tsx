// The Hierarchy panel (ADR 0026, 0543): the open scene's header, search and node tree, or a running World's live tree.
// Its view state and rules are hierarchyView.ts's, its menus hierarchyMenus.ts's; the tree's rows come from the
// adapters beside it (scene nodes, bones, UI view elements).
import type { Signal } from "@preact/signals";
import { Panel, usePanelValue } from "../widgets/panel/Panel";
import { showSceneSettings } from "../inspectorTarget";
import { docVersion, openScene } from "../state";
import { HierarchyMenu } from "./HierarchyMenu";
import { HIERARCHY_TREE, openCreateMenu, openHierarchyMenu } from "../hierarchyMenus";
import { dropMode, HierarchyView } from "../hierarchyView";
import { watchUIViews } from "../uiViews";
import "./hierarchy.css";
import { liveInspecting } from "../runtimeInspect";
import { RuntimeHierarchy, WorldPicker } from "./RuntimeHierarchy";
import { TreeView } from "../widgets/TreeView";
import { EmptyState } from "../widgets/EmptyState";
import { UIElementDragGhost } from "./HierarchyElementRows";
import { sceneRows } from "./HierarchyNodeRows";

/**
 * The open scene's node tree, read from the document (ADR 0026). Prefab instances expand to the
 * nodes inside them, read from their prefab files; those are selectable and edit as overrides.
 * The header has the scene's name, a Create ("+") menu and a search box; rows and empty space
 * have a right-click menu; each row has editor-only hide and lock toggles. Rows are drawn by the tree view
 * (ADR 0278): arrow keys move, F2 renames, Delete deletes.
 */
export function Hierarchy() {
  const view = usePanelValue("hierarchy.view", () => new HierarchyView());
  docVersion.value; // re-render when the document changes
  watchUIViews();
  if (liveInspecting())
    return (
      <Panel>
        <RuntimeHierarchy />
      </Panel>
    ); // a live World of the running game
  const scene = openScene.value;
  if (!scene)
    return (
      <Panel>
        <EmptyState compact title="No scene open" />
      </Panel>
    );
  const filter = view.filter.value;
  return (
    <Panel>
      <div
        class="hierarchy-view"
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("input")) return;
          e.preventDefault();
          openHierarchyMenu(e.clientX, e.clientY, null, view);
        }}
      >
        <WorldPicker />
        <div class="hierarchy-header">
          <div
            class={`scene-name${dropMode(null) === "root" ? " drop-into" : ""}`}
            title={`${scene.path}: click for the scene's settings`}
            role="button"
            tabIndex={0}
            onClick={showSceneSettings}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                showSceneSettings();
              }
            }}
          >
            {scene.path.split("/").pop()}
            {scene.stack.dirty && " •"}
          </div>
          <button
            class="hierarchy-add"
            aria-label="Create node"
            title="Create a node"
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              openCreateMenu(r.left, r.bottom + 2, view);
            }}
          >
            +
          </button>
        </div>
        <HierarchySearch query={view.query} />
        <TreeView tree={HIERARCHY_TREE} label="Scene nodes" rows={sceneRows(view, scene)} owner={view} multiselectable />
        {filter && filter.matches.size === 0 && <EmptyState compact title={`No nodes match “${view.query.value.trim()}”`} />}
        <HierarchyMenu owner={view} />
        <UIElementDragGhost />
      </div>
    </Panel>
  );
}

function HierarchySearch({ query }: { query: Signal<string> }) {
  return (
    <input
      type="search"
      class="hierarchy-search"
      placeholder="Search (t:Type for components)"
      aria-label="Search nodes"
      value={query.value}
      onInput={(e) => (query.value = (e.currentTarget as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (query.value) query.value = "";
        else (e.currentTarget as HTMLInputElement).blur();
      }}
    />
  );
}
