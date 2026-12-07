import { Panel } from "../widgets/panel/Panel";
import { listComponents } from "../../engine/editor";
import { pathKey, type NodePath } from "../document";
import "./inspector-fields.css";
import { TextInput } from "./fieldRows";
import { inFileOrder } from "../componentEdits";
import { deleteSelected } from "../deleteSelection";
import { AddComponentMenu } from "./AddComponentMenu";
import { AssetInspector } from "./AssetInspector";
import { inspectorTarget } from "../inspectorTarget";
import "./inspectorSections.builtin";
import { RuntimeInspector } from "./RuntimeInspector";
import { UIViewElementInspector } from "./UIViewElementInspector";
import { nodeHeader, renameNode, revertNameAndActive, setNodesActive } from "../nodeEdits";
import { docVersion, type OpenScene } from "../state";
import { skeletonBones, type BoneInspectorProps, type SkeletonBonesContribution } from "../contributions";
import { lazyComponent, type LazyComponent } from "../widgets/lazy";
import { EmptyState } from "../widgets/EmptyState";
import { ComponentCard } from "./ComponentCard";
import { MissingComponents, NodeIdField, NodeLayer, NodeTags, PrefabActionsBar } from "./NodeSections";
import { SceneReadOnlyNote, SceneSettings } from "./SceneSettings";
import { sameComponent } from "../componentNames";

/**
 * What the Inspector shows (ADR 0242, `inspectorTarget`): a live World's node while playing, an
 * asset, a UI element a view rendered, the selected nodes or the open scene's settings.
 */
export function Inspector() {
  const target = inspectorTarget.value;
  switch (target.kind) {
    case "live": return <Panel><RuntimeInspector /></Panel>; // a live World of the running game (ADR 0022, 0124)
    case "asset": return <Panel><AssetInspector path={target.path} /></Panel>; // a file selected in the Assets panel (ADR 0040, 0143)
    case "uiViewElement": return <Panel><UIViewElementInspector /></Panel>; // an element a UIView rendered (ADR 0423 wave C)
    case "bone": return <Panel><BoneInspector provider={target.provider} scene={target.scene} path={target.path} bone={target.bone} /></Panel>; // a Skeleton's bone (ADR 0373)
    case "nodes":
      return target.paths.length > 1 ? <Panel><MultiInspector scene={target.scene} paths={[...target.paths]} /></Panel> : <NodeInspector scene={target.scene} path={target.paths[0]} />;
    case "sceneSettings": return <Panel><SceneSettings scene={target.scene} /></Panel>;
    case "nothing": return <Panel><EmptyState compact title="Nothing selected" /></Panel>;
  }
}

/** Each bone contribution's Inspector view, loaded on first use (ADR 0083). */
const boneViews = new WeakMap<SkeletonBonesContribution, LazyComponent<BoneInspectorProps>>();

/** A selected bone (ADR 0373), shown by the view of the plugin listing it; nothing once that plugin is gone. */
function BoneInspector(props: BoneInspectorProps & { provider: string }) {
  const { provider, ...rest } = props;
  const contribution = skeletonBones.get(provider);
  if (!contribution) return <EmptyState compact title="Nothing selected" />;
  let View = boneViews.get(contribution);
  if (!View) boneViews.set(contribution, (View = lazyComponent(contribution.inspector)));
  return <View {...rest} />;
}

/**
 * The selected node's components with their declared fields and live values (ADR 0022, 0026).
 * Every edit is a command on the open document, so it can be undone. On a prefab instance, or a
 * node inside one, edits become overrides: overridden fields are marked and can be reverted, and
 * the instance's overrides can be applied to the prefab file. With several nodes selected
 * (`MultiInspector`) it shows the components they all have; fields that differ show a dash, and
 * an edit sets every selected node in one undo step.
 */
function NodeInspector(props: { scene: OpenScene; path: NodePath }) {
  const { scene, path } = props;
  docVersion.value; // re-render when the document changes
  const paths = [path];
  const header = nodeHeader(scene, paths);
  const inner = header.inner;

  const id = path[0];
  const entry = scene.doc.node(id);
  const node = scene.sync.nodeFor(path);
  const components = node ? inFileOrder(scene.doc, id, listComponents(node)) : [];
  const key = pathKey(path);
  return (
    <Panel>
      <div class="inspector-body">
        <SceneReadOnlyNote scene={scene} />
        <div class="node-header">
          <input
            type="checkbox"
            class={header.activeOverridden ? "overridden" : undefined}
            checked={header.active === true}
            aria-label="Active"
            title={inner ? "Inside a prefab instance: switching it is an override" : undefined}
            onChange={(e) => setNodesActive(scene, paths, (e.currentTarget as HTMLInputElement).checked)}
          />
          <TextInput
            class={`node-name${inner ? " inner-name" : ""}${header.nameOverridden ? " overridden" : ""}`}
            value={header.names[0]}
            label="Name"
            onCommit={(name) => renameNode(scene, path, name)}
          />
          {(header.nameOverridden || header.activeOverridden) && (
            <button
              class="revert node-revert"
              aria-label="Revert name and active"
              title="Name or active overridden in this scene. Revert to the prefab's"
              onClick={() => revertNameAndActive(scene, paths)}
            >
              ↺
            </button>
          )}
          {!inner && (
            <button class="delete-node" title="Delete this node and its children (Delete)" aria-label="Delete node" onClick={() => void deleteSelected()}>
              Delete
            </button>
          )}
        </div>
        <dl class="node-meta">
          <dt>Id</dt>
          <dd>{inner ? key : <NodeIdField scene={scene} id={id} />}</dd>
          {entry.prefab && (
            <>
              <dt>{inner ? "Inside" : "Prefab"}</dt>
              <dd>{entry.prefab}</dd>
            </>
          )}
        </dl>
        <NodeLayer scene={scene} paths={[path]} />
        <NodeTags scene={scene} paths={[path]} />
        <PrefabActionsBar scene={scene} paths={paths} />
        {components.map((c) => (
          <ComponentCard key={`${key}/${c.type}#${c.index}`} scene={scene} paths={[path]} infos={[c]} siblings={components} />
        ))}
        <MissingComponents scene={scene} path={path} />
        {node && <AddComponentMenu scene={scene} targets={[{ path, node }]} />}
      </div>
    </Panel>
  );
}

/** Several nodes: their names, a shared active toggle, Delete, and the components they all have. */
function MultiInspector(props: { scene: OpenScene; paths: NodePath[] }) {
  const { scene, paths } = props;
  const nodes = paths.map((p) => scene.sync.nodeFor(p));
  const lists = nodes.map((n) => (n ? listComponents(n) : []));
  // Components every node has, matched by type and index, in the active (last) node's order.
  const shared = lists[lists.length - 1].filter((c) => lists.every((l) => l.some((o) => sameComponent(o, c))));
  const header = nodeHeader(scene, paths);
  const names = header.names;
  const anyInner = header.inner;
  const key = paths.map(pathKey).join("|");
  return (
    <div class="inspector-body">
      <SceneReadOnlyNote scene={scene} />
      <PrefabActionsBar scene={scene} paths={paths} />
      <div class="node-header">
        <input
          type="checkbox"
          checked={header.active === true}
          indeterminate={header.active === "mixed"}
          aria-label="Active"
          title={anyInner ? "Nodes inside a prefab instance are switched as overrides" : undefined}
          onChange={(e) => setNodesActive(scene, paths, (e.currentTarget as HTMLInputElement).checked)}
        />
        <span class="node-name multi-name">{paths.length} nodes selected</span>
        {!anyInner && (
          <button class="delete-node" title="Delete these nodes and their children (Delete)" aria-label="Delete nodes" onClick={() => void deleteSelected()}>
            Delete
          </button>
        )}
      </div>
      <p class="multi-names" title={names.join(", ")}>
        {names.join(", ")}
      </p>
      <NodeLayer scene={scene} paths={paths} />
      <NodeTags scene={scene} paths={paths} />
      {shared.length === 0 && <EmptyState compact title="No components in common" />}
      {shared.map((c) => (
        <ComponentCard
          key={`${key}/${c.type}#${c.index}`}
          scene={scene}
          paths={paths}
          infos={lists.map((l) => l.find((o) => sameComponent(o, c))!)}
        />
      ))}
      <AddComponentMenu scene={scene} targets={paths.flatMap((path, i) => (nodes[i] ? [{ path, node: nodes[i]! }] : []))} />
    </div>
  );
}
